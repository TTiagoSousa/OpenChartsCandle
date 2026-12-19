import { BybitDerivatives, type DerivativesSource } from './derivatives';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import {
  decimalsOf,
  delay,
  PROBE_TIMEOUT_MS,
  signAs,
  stripPrefix,
  timedCheck,
  timeoutSignal,
  unconfiguredCheck,
  webCryptoSign,
  type MarketProvider,
  type Signer,
} from './provider';
import { firstMessage, reconnectingSocket } from './socket';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import type { DepthBook } from './depth';
import { bybitDepth } from './depth-feeds';

/**
 * A Bybit pelos dados públicos da API v5 (sem chave): todos os pares spot (BYBIT:BTCUSDT) e os
 * perpétuos lineares (BYBIT:BTCUSDT.P, o sufixo do TradingView). Os símbolos levam o prefixo
 * BYBIT: para não chocarem com os da Binance (o `Market` encaminha pelo símbolo); o prefixo e o
 * sufixo saem antes de se falar com a Bybit, e o sufixo escolhe a categoria (spot ou linear).
 * Se api.bybit.com falhar, tenta o domínio alternativo api.bytick.com.
 */

export const BYBIT_PREFIX = 'BYBIT:';
/** O sufixo dos perpétuos, como no TradingView. */
const PERP = '.P';

type Category = 'spot' | 'linear';

const sym = (base: string, precision: number, perpetual = false): MarketSymbol & { base: string } =>
  pairSymbol('bybit', 'BYBIT', `${BYBIT_PREFIX}${base}USDT${perpetual ? PERP : ''}`, base, 'USDT', precision, perpetual);

/** A lista de recurso do spot (sem rede). */
export const BYBIT_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1), sym('ETH', 2), sym('SOL', 2), sym('XRP', 4), sym('DOGE', 5)]);
/** A lista de recurso dos perpétuos (sem rede). */
export const BYBIT_PERP_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1, true), sym('ETH', 2, true), sym('SOL', 3, true)]);

const REST_HOSTS = ['https://api.bybit.com', 'https://api.bytick.com'];
const WS_HOSTS: Record<Category, string[]> = {
  spot: ['wss://stream.bybit.com/v5/public/spot', 'wss://stream.bytick.com/v5/public/spot'],
  linear: ['wss://stream.bybit.com/v5/public/linear', 'wss://stream.bytick.com/v5/public/linear'],
};
const PAGE = 1000; // a Bybit devolve no máximo 1000 velas por pedido
const PAGE_DELAY_MS = 60; // o limite público é largo (600 pedidos em 5 s), mas não vale a pena abusar
const PING_MS = 20_000; // a Bybit pede um ping a cada 20 s
const MAX_ARGS = 10; // tópicos por mensagem de subscrição (o limite do spot; serve também no linear)

/** Duração da vela (segundos) → intervalo da Bybit. */
const INTERVAL: Record<number, string> = {
  60: '1',
  180: '3',
  300: '5',
  900: '15',
  1800: '30',
  3600: '60',
  7200: '120',
  14400: '240',
  86400: 'D',
  604800: 'W',
};

/** [início em ms, abertura, máximo, mínimo, fecho, volume, valor]. */
type Kline = string[];

const toBar = (k: Kline): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

interface Envelope<T> {
  retCode: number;
  retMsg: string;
  result?: T;
}

export interface BybitInstrument {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  status: string;
  /** Só no linear: LinearPerpetual, LinearFutures… */
  contractType?: string;
  priceFilter?: { tickSize?: string };
}

/** Os pares spot em negociação de uma resposta de instruments-info. */
export function bybitSpotSymbols(list: BybitInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === 'Trading')
      .map((i) => pairSymbol('bybit', 'BYBIT', BYBIT_PREFIX + i.symbol, i.baseCoin, i.quoteCoin, decimalsOf(i.priceFilter?.tickSize))),
  );
}

/** Os perpétuos lineares em negociação (sem os de prazo) de uma resposta de instruments-info. */
export function bybitPerpSymbols(list: BybitInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === 'Trading' && i.contractType === 'LinearPerpetual')
      .map((i) =>
        pairSymbol('bybit', 'BYBIT', BYBIT_PREFIX + i.symbol + PERP, i.baseCoin, i.quoteCoin, decimalsOf(i.priceFilter?.tickSize), true),
      ),
  );
}

export interface BybitOptions {
  /** Uma lista fixa: não se pede a lista à Bybit. */
  symbols?: MarketSymbol[];
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
  /** Para os testes: outro `fetch` e outro `WebSocket`. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Assina pedidos com HMAC-SHA256 em hex. Por omissão usa o WebCrypto. */
  sign?: Signer;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
}

export class BybitProvider implements MarketProvider {
  readonly id = 'bybit' as const;
  readonly name = 'Bybit';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private sign: Signer;
  private pageDelay: number;
  /** O host que respondeu da última vez: os pedidos seguintes começam por ele. */
  private restIndex = 0;
  private wsIndex = 0;

  constructor(options: BybitOptions = {}) {
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      fixed
        ? [{ load: async () => fixed, fallback: fixed }]
        : [
            { load: (signal) => this.spotInstruments(signal), fallback: BYBIT_SYMBOLS },
            { load: (signal) => this.perpInstruments(signal), fallback: BYBIT_PERP_SYMBOLS },
          ],
      options.catalog,
    );
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new BybitDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.sign = options.sign ?? webCryptoSign;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  /** Todos os pares spot e perpétuos lineares (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(BYBIT_PREFIX);
  }

  /** O símbolo como a Bybit o conhece (sem o prefixo nem o sufixo). */
  private native(symbol: string): string {
    const s = stripPrefix(symbol, BYBIT_PREFIX).toUpperCase();
    return s.endsWith(PERP) ? s.slice(0, -PERP.length) : s;
  }

  /** Os perpétuos (.P) estão na categoria linear; o resto no spot. */
  private category(symbol: string): Category {
    return symbol.toUpperCase().endsWith(PERP) ? 'linear' : 'spot';
  }

  private interval(tf: number): string {
    const iv = INTERVAL[tf];
    if (!iv) throw new Error(`Intervalo não suportado pela Bybit: ${tf} s`);
    return iv;
  }

  /** GET num dos hosts REST, a começar pelo que respondeu da última vez. */
  private async rest(path: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
    let lastError: unknown;
    for (let n = 0; n < REST_HOSTS.length; n++) {
      const i = (this.restIndex + n) % REST_HOSTS.length;
      try {
        const res = await this.fetchFn(REST_HOSTS[i] + path, { signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal), headers });
        // 403 = bloqueado na região (CloudFront), 451 idem: o outro domínio pode responder.
        if (res.status === 403 || res.status === 451 || res.status >= 500) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        this.restIndex = i;
        return res;
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /** GET que desembrulha a resposta da Bybit ({ retCode, retMsg, result }). */
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const res = await this.rest(path, signal);
    if (!res.ok) throw new Error(`Bybit respondeu HTTP ${res.status}`);
    const body = (await res.json()) as Envelope<T>;
    if (body.retCode !== 0 || !body.result) throw new Error(`Bybit: ${body.retMsg || `código ${body.retCode}`}`);
    return body.result;
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const interval = this.interval(query.tf);
    const symbol = encodeURIComponent(this.native(query.symbol));
    const category = this.category(query.symbol);
    let end = query.to * 1000 - 1; // o `end` da Bybit é inclusivo
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const limit = Math.min(PAGE, query.countBack - out.length);
      const result = await this.get<{ list?: Kline[] }>(
        `/v5/market/kline?category=${category}&symbol=${symbol}&interval=${interval}&end=${end}&limit=${limit}`,
        signal,
      );
      // A Bybit devolve das mais novas para as mais antigas.
      const rows = (result.list ?? []).map(toBar).filter((b) => b.time < query.to).reverse();
      if (!rows.length) return { bars: out, noMore: true };
      out = rows.concat(out);
      end = rows[0].time * 1000 - 1;
      if ((result.list ?? []).length < limit) return { bars: out, noMore: true };
      if (out.length < query.countBack) await delay(this.pageDelay, signal);
    }
    return { bars: out, noMore: false };
  }

  /** Todos os pares spot e perpétuos lineares da Bybit (pedidos agora, sem cache), já com o prefixo. */
  async instruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const [spot, perps] = await Promise.all([this.spotInstruments(signal), this.perpInstruments(signal)]);
    return spot.concat(perps);
  }

  private async spotInstruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const result = await this.get<{ list?: BybitInstrument[] }>('/v5/market/instruments-info?category=spot', signal);
    return bybitSpotSymbols(result.list ?? []);
  }

  /** O linear vem às páginas (até 1000 por pedido, com cursor). */
  private async perpInstruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const all: BybitInstrument[] = [];
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const result = await this.get<{ list?: BybitInstrument[]; nextPageCursor?: string }>(
        `/v5/market/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        signal,
      );
      all.push(...(result.list ?? []));
      cursor = result.nextPageCursor ?? '';
      if (!cursor || !result.list?.length) break;
    }
    return bybitPerpSymbols(all);
  }

  /** Um WebSocket público da categoria com os tópicos `topics`, a alternar de host quando falha. */
  private stream(category: Category, topics: string[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_HOSTS[category][this.wsIndex % WS_HOSTS[category].length],
      onOpen: (send) => {
        for (let i = 0; i < topics.length; i += MAX_ARGS) {
          send(JSON.stringify({ op: 'subscribe', args: topics.slice(i, i + MAX_ARGS) }));
        }
      },
      onMessage,
      onReconnect,
      onFailover: () => this.wsIndex++,
      ping: { everyMs: PING_MS, payload: JSON.stringify({ op: 'ping' }) },
    });
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const topic = `kline.${this.interval(tf)}.${this.native(symbol)}`;
    return this.stream(
      this.category(symbol),
      [topic],
      (data) => {
        const msg = data as { topic?: string; data?: Record<string, string | number>[] };
        if (msg.topic !== topic || !Array.isArray(msg.data)) return;
        for (const k of msg.data) {
          onBar({ time: Number(k.start) / 1000, open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume });
        }
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    const offs: (() => void)[] = [];
    for (const category of ['spot', 'linear'] as const) {
      const group = mine.filter((s) => this.category(s) === category);
      if (!group.length) continue;
      // O nome que a Bybit usa → o nosso (com prefixo e sufixo).
      const ours = new Map(group.map((s) => [this.native(s), s]));
      // No linear chega uma fotografia e depois só os campos que mudaram: junta-se aqui.
      const state = new Map<string, Record<string, string>>();
      offs.push(
        this.stream(category, [...ours.keys()].map((s) => `tickers.${s}`), (data) => {
          const msg = data as { topic?: string; type?: string; data?: Record<string, string> };
          const t = msg.data;
          if (!t || !t.symbol || !msg.topic?.startsWith('tickers.')) return;
          const symbol = ours.get(t.symbol);
          if (!symbol) return;
          const merged = msg.type === 'delta' ? { ...state.get(t.symbol), ...t } : t;
          state.set(t.symbol, merged);
          if (merged.lastPrice === undefined) return;
          const last = +merged.lastPrice;
          const prev = +merged.prevPrice24h;
          onQuote({
            symbol,
            last,
            change: prev ? last - prev : 0,
            changePct: +merged.price24hPcnt * 100,
            open: prev || undefined,
            high: +merged.highPrice24h,
            low: +merged.lowPrice24h,
            volume: +merged.volume24h,
          });
        }),
      );
    }
    return () => offs.forEach((off) => off());
  }

  /** O livro de ordens (orderbook.200) do spot ou dos perpétuos lineares. */
  subscribeDepth(symbol: string, levels: number, onBook: (book: DepthBook) => void): () => void {
    return bybitDepth({ symbol, native: this.native(symbol), category: this.category(symbol), levels, onBook, WS: this.WS, fetch: this.fetchFn });
  }

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'bybit.rest', provider: 'bybit', label: 'Bybit REST' }, async () => {
      const res = await this.rest('/v5/market/time');
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
      if (body.retCode !== 0) return { status: 'degraded', httpStatus: res.status, error: body.retMsg ?? 'Resposta inesperada' };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'bybit.ws', provider: 'bybit', label: 'Bybit WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_HOSTS.spot[this.wsIndex % WS_HOSTS.spot.length],
        JSON.stringify({ op: 'subscribe', args: ['tickers.BTCUSDT'] }),
        (d) => (d as { topic?: string }).topic === 'tickers.BTCUSDT',
        PROBE_TIMEOUT_MS,
      ),
    );

    const key = credentials?.key
      ? timedCheck({ id: 'bybit.key', provider: 'bybit', label: 'Bybit chave de API' }, () => this.probeKey(credentials))
      : Promise.resolve(unconfiguredCheck('bybit.key', 'bybit', 'Bybit chave de API', true));

    return Promise.all([rest, ws, key]);
  }

  /**
   * Confirma a chave com um pedido assinado pequeno (saldo da conta unificada). A assinatura é
   * HMAC-SHA256 em hex de timestamp + chave + recvWindow + query.
   */
  private async probeKey(credentials: Credentials): Promise<Partial<CheckResult>> {
    if (!credentials.secret) return { status: 'degraded', error: 'Falta o segredo: a chave não foi confirmada.' };
    const timestamp = String(Date.now());
    const recvWindow = '10000';
    const query = 'accountType=UNIFIED';
    const signature = await signAs(this.sign, credentials.secret, timestamp + credentials.key + recvWindow + query, 'hex');
    const res = await this.fetchFn(`${REST_HOSTS[this.restIndex]}/v5/account/wallet-balance?${query}`, {
      headers: {
        'X-BAPI-API-KEY': credentials.key,
        'X-BAPI-SIGN': signature,
        'X-BAPI-TIMESTAMP': timestamp,
        'X-BAPI-RECV-WINDOW': recvWindow,
      },
      signal: timeoutSignal(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { status: 'key_rejected', httpStatus: res.status, error: 'A Bybit recusou a chave.' };
    if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
    if (body.retCode === 0) return { httpStatus: res.status };
    // 10003 chave inválida, 10004 assinatura errada, 10005 sem permissão, 10010 IP não autorizado, 33004 chave expirada.
    if ([10003, 10004, 10005, 10010, 33004].includes(body.retCode ?? -1)) {
      return { status: 'key_rejected', httpStatus: res.status, error: body.retMsg ?? 'A Bybit recusou a chave.' };
    }
    return { status: 'degraded', httpStatus: res.status, error: body.retMsg ?? `código ${body.retCode}` };
  }
}
