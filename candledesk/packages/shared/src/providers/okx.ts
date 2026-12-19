import { OkxDerivatives, type DerivativesSource } from './derivatives';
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
import { okxDepth } from './depth-feeds';

/**
 * A OKX pelos dados públicos da API v5 (sem chave): todos os pares spot (OKX:BTC-USDT) e os
 * perpétuos com margem em USDT (OKX:BTC-USDT-SWAP). Os símbolos são o instId da OKX com o
 * prefixo OKX:, que sai antes de se falar com a OKX (o spot e os perpétuos usam os mesmos
 * pedidos e canais; só muda o instId). As velas recentes vêm de
 * /market/candles (300 por pedido, só os últimos ~1440 períodos); as mais antigas de
 * /market/history-candles (100 por pedido, anos de histórico). As velas chegam pelo canal
 * "business" do WebSocket e as cotações pelo canal público.
 */

export const OKX_PREFIX = 'OKX:';

/** Os perpétuos acabam assim (BTC-USDT-SWAP). */
const SWAP = '-SWAP';

const sym = (base: string, precision: number, swap = false): MarketSymbol & { base: string } =>
  pairSymbol('okx', 'OKX', `${OKX_PREFIX}${base}-USDT${swap ? SWAP : ''}`, base, 'USDT', precision, swap);

/** A lista de recurso do spot (sem rede). */
export const OKX_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1), sym('ETH', 2), sym('SOL', 2), sym('XRP', 4), sym('DOGE', 5)]);
/** A lista de recurso dos perpétuos (sem rede). */
export const OKX_PERP_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1, true), sym('ETH', 2, true), sym('SOL', 2, true)]);

/** Um instrumento de /public/instruments (spot ou SWAP), só com o que se usa. */
export interface OkxInstrument {
  instId: string;
  state: string;
  tickSz: string;
  baseCcy?: string;
  quoteCcy?: string;
  /** Só nos SWAP: a moeda do contrato (BTC) e a da margem (USDT). */
  ctValCcy?: string;
  settleCcy?: string;
  ctType?: string;
}

/** Os pares spot em negociação. */
export function okxSpotSymbols(list: OkxInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.state === 'live' && i.baseCcy && i.quoteCcy)
      .map((i) => pairSymbol('okx', 'OKX', OKX_PREFIX + i.instId, i.baseCcy!, i.quoteCcy!, decimalsOf(i.tickSz))),
  );
}

/** Os perpétuos com margem em USDT em negociação (BTC-USDT-SWAP). */
export function okxSwapSymbols(list: OkxInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.state === 'live' && i.settleCcy === 'USDT' && i.instId.endsWith(SWAP))
      .map((i) => {
        const [base, quote] = i.instId.split('-');
        return pairSymbol('okx', 'OKX', OKX_PREFIX + i.instId, i.ctValCcy || base, quote || 'USDT', decimalsOf(i.tickSz), true);
      }),
  );
}

/** www.okx.com serve toda a gente nos dados públicos; my.okx.com é o domínio do EEE (chaves criadas lá). */
const REST_HOSTS = ['https://www.okx.com', 'https://my.okx.com'];
// Na porta 443 (a predefinida): a OKX avisa que a 8443 vai deixar de servir.
const WS_HOSTS = ['wss://ws.okx.com', 'wss://wseea.okx.com'];
const RECENT_PAGE = 300; // /market/candles
const HISTORY_PAGE = 100; // /market/history-candles
const PAGE_DELAY_MS = 110; // history-candles: 20 pedidos em 2 s
const PING_MS = 20_000; // a OKX fecha a ligação ao fim de 30 s sem nada

/** Duração da vela (segundos) → barra da OKX (dias e semanas em UTC, como as outras fontes). */
const BAR: Record<number, string> = {
  60: '1m',
  180: '3m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1H',
  7200: '2H',
  14400: '4H',
  86400: '1Dutc',
  604800: '1Wutc',
};

/** [início em ms, abertura, máximo, mínimo, fecho, volume na moeda base, …, confirmada]. */
type Candle = string[];

/** Nos SWAP a coluna 5 são contratos e a 6 é o volume na moeda base: usa-se essa, como no spot. */
const toBar = (k: Candle, swap = false): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +(swap ? (k[6] ?? k[5]) : k[5]),
});

const isSwap = (instId: string) => instId.endsWith(SWAP);

interface Envelope<T> {
  code: string;
  msg: string;
  data?: T;
}

export interface OkxOptions {
  /** Uma lista fixa: não se pede a lista à OKX. */
  symbols?: MarketSymbol[];
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
  /** Para os testes: outro `fetch` e outro `WebSocket`. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Assina pedidos com HMAC-SHA256 (a OKX quer base64). Por omissão usa o WebCrypto. */
  sign?: Signer;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
}

export class OkxProvider implements MarketProvider {
  readonly id = 'okx' as const;
  readonly name = 'OKX';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private sign: Signer;
  private pageDelay: number;
  private restIndex = 0;
  private wsIndex = 0;

  constructor(options: OkxOptions = {}) {
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      fixed
        ? [{ load: async () => fixed, fallback: fixed }]
        : [
            { load: (signal) => this.spotInstruments(signal), fallback: OKX_SYMBOLS },
            { load: (signal) => this.swapInstruments(signal), fallback: OKX_PERP_SYMBOLS },
          ],
      options.catalog,
    );
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new OkxDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.sign = options.sign ?? webCryptoSign;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  /** Todos os pares spot e perpétuos USDT (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(OKX_PREFIX);
  }

  /** O instId como a OKX o conhece (BTC-USDT). */
  private native(symbol: string): string {
    return stripPrefix(symbol, OKX_PREFIX).toUpperCase();
  }

  private bar(tf: number): string {
    const bar = BAR[tf];
    if (!bar) throw new Error(`Intervalo não suportado pela OKX: ${tf} s`);
    return bar;
  }

  /** GET num dos hosts REST, a começar pelo que respondeu da última vez. */
  private async rest(path: string, signal?: AbortSignal): Promise<Response> {
    let lastError: unknown;
    for (let n = 0; n < REST_HOSTS.length; n++) {
      const i = (this.restIndex + n) % REST_HOSTS.length;
      try {
        const res = await this.fetchFn(REST_HOSTS[i] + path, { signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal) });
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

  /** GET que desembrulha a resposta da OKX ({ code, msg, data }). */
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const res = await this.rest(path, signal);
    if (res.status === 429) throw new Error('A OKX limitou os pedidos (HTTP 429)');
    if (!res.ok) throw new Error(`OKX respondeu HTTP ${res.status}`);
    const body = (await res.json()) as Envelope<T>;
    if (body.code !== '0' || !body.data) throw new Error(`OKX: ${body.msg || `código ${body.code}`}`);
    return body.data;
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const bar = this.bar(query.tf);
    const swap = isSwap(this.native(query.symbol));
    const instId = encodeURIComponent(this.native(query.symbol));
    let after = query.to * 1000; // `after` = mais antigas do que este instante (exclusivo)
    let history = false;
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const page = history ? HISTORY_PAGE : RECENT_PAGE;
      const limit = Math.min(page, query.countBack - out.length);
      const endpoint = history ? 'history-candles' : 'candles';
      const data = await this.get<Candle[]>(`/api/v5/market/${endpoint}?instId=${instId}&bar=${bar}&after=${after}&limit=${limit}`, signal);
      // Das mais novas para as mais antigas.
      const rows = data.map((k) => toBar(k, swap)).filter((b) => b.time < query.to).reverse();
      if (rows.length) {
        out = rows.concat(out);
        after = rows[0].time * 1000;
      }
      if (data.length < limit) {
        // /candles só tem as mais recentes: o resto vem do histórico. No histórico, acabou mesmo.
        if (history) return { bars: out, noMore: true };
        history = true;
      }
      if (out.length < query.countBack && history) await delay(this.pageDelay, signal);
    }
    return { bars: out, noMore: false };
  }

  /** Todos os pares spot e perpétuos USDT da OKX (pedidos agora, sem cache), já com o prefixo. */
  async instruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const [spot, swaps] = await Promise.all([this.spotInstruments(signal), this.swapInstruments(signal)]);
    return spot.concat(swaps);
  }

  private async spotInstruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    return okxSpotSymbols(await this.get<OkxInstrument[]>('/api/v5/public/instruments?instType=SPOT', signal));
  }

  private async swapInstruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    return okxSwapSymbols(await this.get<OkxInstrument[]>('/api/v5/public/instruments?instType=SWAP', signal));
  }

  /** Um WebSocket em `path` (/ws/v5/public ou /ws/v5/business) com as subscrições `args`. */
  private stream(path: string, args: Record<string, string>[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_HOSTS[this.wsIndex % WS_HOSTS.length] + path,
      onOpen: (send) => {
        // Em mensagens de 100 (a OKX limita o tamanho de cada pedido).
        for (let i = 0; i < args.length; i += 100) send(JSON.stringify({ op: 'subscribe', args: args.slice(i, i + 100) }));
      },
      onMessage,
      onReconnect,
      onFailover: () => this.wsIndex++,
      ping: { everyMs: PING_MS, payload: 'ping' },
    });
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const channel = `candle${this.bar(tf)}`;
    const instId = this.native(symbol);
    return this.stream(
      '/ws/v5/business',
      [{ channel, instId }],
      (data) => {
        const msg = data as { arg?: { channel?: string; instId?: string }; data?: Candle[] };
        if (msg.arg?.channel !== channel || msg.arg.instId !== instId || !Array.isArray(msg.data)) return;
        // Podem vir várias, das mais novas para as mais antigas.
        for (const k of [...msg.data].reverse()) onBar(toBar(k, isSwap(instId)));
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    if (!mine.length) return () => {};
    const ours = new Map(mine.map((s) => [this.native(s), s]));
    return this.stream(
      '/ws/v5/public',
      [...ours.keys()].map((instId) => ({ channel: 'tickers', instId })),
      (data) => {
        const msg = data as { arg?: { channel?: string }; data?: Record<string, string>[] };
        if (msg.arg?.channel !== 'tickers' || !Array.isArray(msg.data)) return;
        for (const t of msg.data) {
          const symbol = ours.get(t.instId);
          if (!symbol) continue;
          const last = +t.last;
          const open = +t.open24h;
          onQuote({
            symbol,
            last,
            change: open ? last - open : 0,
            changePct: open ? ((last - open) / open) * 100 : 0,
            open: open || undefined,
            high: +t.high24h,
            low: +t.low24h,
            // Nos SWAP o vol24h são contratos: o volume na moeda base é o volCcy24h.
            volume: isSwap(t.instId) ? +(t.volCcy24h ?? t.vol24h) : +t.vol24h,
          });
        }
      },
    );
  }

  /** O livro de ordens (canal books, 400 níveis); nos perpétuos em moeda base, não em contratos. */
  subscribeDepth(symbol: string, levels: number, onBook: (book: DepthBook) => void): () => void {
    return okxDepth({ symbol, instId: this.native(symbol), levels, onBook, WS: this.WS, fetch: this.fetchFn });
  }

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'okx.rest', provider: 'okx', label: 'OKX REST' }, async () => {
      const res = await this.rest('/api/v5/public/time');
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
      if (body.code !== '0') return { status: 'degraded', httpStatus: res.status, error: body.msg || 'Resposta inesperada' };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'okx.ws', provider: 'okx', label: 'OKX WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_HOSTS[this.wsIndex % WS_HOSTS.length] + '/ws/v5/public',
        JSON.stringify({ op: 'subscribe', args: [{ channel: 'tickers', instId: 'BTC-USDT' }] }),
        (d) => Array.isArray((d as { data?: unknown }).data),
        PROBE_TIMEOUT_MS,
      ),
    );

    const key = credentials?.key
      ? timedCheck({ id: 'okx.key', provider: 'okx', label: 'OKX chave de API' }, () => this.probeKey(credentials))
      : Promise.resolve(unconfiguredCheck('okx.key', 'okx', 'OKX chave de API', true));

    return Promise.all([rest, ws, key]);
  }

  /**
   * Confirma a chave com o saldo da conta. A assinatura é HMAC-SHA256 em base64 de
   * timestamp ISO + método + caminho, e a OKX pede também a frase-passe da chave. As chaves
   * criadas no domínio do EEE só existem lá: se www.okx.com disser que não a conhece, tenta-se
   * my.okx.com.
   */
  private async probeKey(credentials: Credentials): Promise<Partial<CheckResult>> {
    if (!credentials.secret || !credentials.passphrase) {
      return { status: 'degraded', error: 'Falta o segredo ou a frase-passe: a chave não foi confirmada.' };
    }
    const path = '/api/v5/account/balance';
    let result: Partial<CheckResult> = { status: 'offline', error: 'Sem resposta' };
    for (const host of REST_HOSTS) {
      const timestamp = new Date().toISOString();
      const signature = await signAs(this.sign, credentials.secret, `${timestamp}GET${path}`, 'base64');
      const res = await this.fetchFn(host + path, {
        headers: {
          'OK-ACCESS-KEY': credentials.key,
          'OK-ACCESS-SIGN': signature,
          'OK-ACCESS-TIMESTAMP': timestamp,
          'OK-ACCESS-PASSPHRASE': credentials.passphrase,
        },
        signal: timeoutSignal(PROBE_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
      if (res.ok && body.code === '0') return { httpStatus: res.status };
      // 50119 = a chave não existe (aqui): pode ser uma chave do EEE.
      if (body.code === '50119') {
        result = { status: 'key_rejected', httpStatus: res.status, error: body.msg || 'A OKX não conhece a chave.' };
        continue;
      }
      // 50100 congelada, 50105 frase-passe errada, 50110 IP não autorizado, 50111 chave inválida, 50113 assinatura errada.
      if (res.status === 401 || ['50100', '50105', '50110', '50111', '50113'].includes(body.code ?? '')) {
        return { status: 'key_rejected', httpStatus: res.status, error: body.msg || 'A OKX recusou a chave.' };
      }
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: body.msg || `HTTP ${res.status}` };
      return { status: 'degraded', httpStatus: res.status, error: body.msg || `código ${body.code}` };
    }
    return result;
  }
}
