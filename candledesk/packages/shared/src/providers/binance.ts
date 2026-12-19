import { BinanceDerivatives, type DerivativesSource } from './derivatives';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import type { DepthBook } from './depth';
import { binanceDepth } from './depth-feeds';
import { decimalsOf, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider, type Signer } from './provider';

/**
 * A Binance pelos dados públicos (sem chave), como no exemplo da documentação da biblioteca:
 * todos os pares spot em negociação (BTCUSDT, sem prefixo, como sempre) e os perpétuos USDⓈ-M
 * com o sufixo do TradingView (BTCUSDT.P). O spot tenta primeiro api.binance.com e, se falhar,
 * o espelho só de dados de mercado data-api.binance.vision, que responde em mais países (o
 * OpenBar usa-o pelo mesmo motivo). Os perpétuos vêm de fapi.binance.com e fstream.binance.com/market.
 */

/** O sufixo dos perpétuos, como no TradingView. */
export const PERP_SUFFIX = '.P';

const spot = (base: string, precision: number) => pairSymbol('binance', 'BINANCE', `${base}USDT`, base, 'USDT', precision);
const perp = (base: string, precision: number) =>
  pairSymbol('binance', 'BINANCE', `${base}USDT${PERP_SUFFIX}`, base, 'USDT', precision, true);

/** A lista de recurso do spot (sem rede). */
export const BINANCE_SYMBOLS: MarketSymbol[] = sortPairs([spot('BTC', 2), spot('ETH', 2), spot('SOL', 2)]);
/** A lista de recurso dos perpétuos (sem rede). */
export const BINANCE_PERP_SYMBOLS: MarketSymbol[] = sortPairs([perp('BTC', 1), perp('ETH', 2), perp('SOL', 2)]);

const REST_HOSTS = ['https://api.binance.com', 'https://data-api.binance.vision'];
const WS_HOSTS = ['wss://stream.binance.com:9443', 'wss://data-stream.binance.vision'];
const FUTURES_REST_HOSTS = ['https://fapi.binance.com'];
/** As velas e os tickers dos futuros estão no caminho /market (no antigo a ligação abre, mas não chega nada). */
const FUTURES_WS_HOSTS = ['wss://fstream.binance.com/market'];
const PAGE = 1000; // a Binance devolve no máximo 1000 velas por pedido (os futuros 1500, mas pesam mais)
/** Streams por ligação: a Binance aceita 1024, mas o endereço com todos fica enorme. */
const STREAMS_PER_SOCKET = 200;

/** Duração da vela (segundos) → intervalo da Binance. */
const INTERVAL: Record<number, string> = {
  60: '1m',
  180: '3m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1h',
  7200: '2h',
  14400: '4h',
  86400: '1d',
  604800: '1w',
};

type Kline = (string | number)[];

const toBar = (k: Kline): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

/** Um símbolo de exchangeInfo (spot ou futuros), só com o que se usa. */
export interface BinanceInstrument {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  contractType?: string;
  isSpotTradingAllowed?: boolean;
  filters?: { filterType: string; tickSize?: string }[];
}

const tickSize = (i: BinanceInstrument) => i.filters?.find((f) => f.filterType === 'PRICE_FILTER')?.tickSize;

/** Os pares spot em negociação de uma resposta de /api/v3/exchangeInfo. */
export function binanceSpotSymbols(list: BinanceInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === 'TRADING' && i.isSpotTradingAllowed !== false)
      .map((i) => pairSymbol('binance', 'BINANCE', i.symbol, i.baseAsset, i.quoteAsset, decimalsOf(tickSize(i)))),
  );
}

/** Os perpétuos em negociação de uma resposta de /fapi/v1/exchangeInfo (sem os de prazo). */
export function binancePerpSymbols(list: BinanceInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === 'TRADING' && i.contractType === 'PERPETUAL')
      .map((i) => pairSymbol('binance', 'BINANCE', i.symbol + PERP_SUFFIX, i.baseAsset, i.quoteAsset, decimalsOf(tickSize(i)), true)),
  );
}

export interface BinanceOptions {
  /** Uma lista fixa: não se pede a lista à Binance. */
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` e outro `WebSocket`. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Assina pedidos com HMAC-SHA256 (o Node e o Electron passam o `crypto` deles). A Binance usa hex. */
  sign?: Signer;
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
}

export class BinanceProvider implements MarketProvider {
  readonly id = 'binance' as const;
  readonly name = 'Binance';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private sign?: BinanceOptions['sign'];
  /** O host que respondeu da última vez: os pedidos seguintes começam por ele. */
  private restIndex = 0;
  private wsIndex = 0;

  constructor(options: BinanceOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new BinanceDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.sign = options.sign;
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      fixed
        ? [{ load: async () => fixed, fallback: fixed }]
        : [
            { load: (signal) => this.loadSpot(signal), fallback: BINANCE_SYMBOLS },
            { load: (signal) => this.loadPerps(signal), fallback: BINANCE_PERP_SYMBOLS },
          ],
      options.catalog,
    );
  }

  /** Todos os pares spot em negociação e todos os perpétuos (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  /** Os perpétuos (BTCUSDT.P) são sempre desta fonte, mesmo fora da lista. */
  owns(symbol: string): boolean {
    return isPerp(symbol) && !symbol.includes(':');
  }

  private async loadSpot(signal: AbortSignal): Promise<MarketSymbol[]> {
    // Só os que estão em negociação e sem os conjuntos de permissões: a resposta fica muito mais pequena.
    const res = await this.rest(REST_HOSTS, '/api/v3/exchangeInfo?symbolStatus=TRADING&showPermissionSets=false', signal);
    if (!res.ok) throw new Error(`Binance respondeu HTTP ${res.status}`);
    const body = (await res.json()) as { symbols?: BinanceInstrument[] };
    return binanceSpotSymbols(body.symbols ?? []);
  }

  private async loadPerps(signal: AbortSignal): Promise<MarketSymbol[]> {
    const res = await this.rest(FUTURES_REST_HOSTS, '/fapi/v1/exchangeInfo', signal);
    if (!res.ok) throw new Error(`Binance futuros respondeu HTTP ${res.status}`);
    const body = (await res.json()) as { symbols?: BinanceInstrument[] };
    return binancePerpSymbols(body.symbols ?? []);
  }

  private interval(tf: number): string {
    const iv = INTERVAL[tf];
    if (!iv) throw new Error(`Intervalo não suportado pela Binance: ${tf} s`);
    return iv;
  }

  /** GET num dos hosts REST, a começar pelo que respondeu da última vez. */
  private async rest(hosts: string[], path: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
    let lastError: unknown;
    const first = hosts === REST_HOSTS ? this.restIndex : 0;
    for (let n = 0; n < hosts.length; n++) {
      const i = (first + n) % hosts.length;
      try {
        const res = await this.fetchFn(hosts[i] + path, { signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal), headers });
        // 451 = bloqueado na região: o espelho pode responder.
        if (res.status === 451 || res.status >= 500) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        if (hosts === REST_HOSTS) this.restIndex = i;
        return res;
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const interval = this.interval(query.tf);
    const futures = isPerp(query.symbol);
    const symbol = encodeURIComponent(native(query.symbol));
    const hosts = futures ? FUTURES_REST_HOSTS : REST_HOSTS;
    const path = futures ? '/fapi/v1/klines' : '/api/v3/klines';
    let endTime = query.to * 1000 - 1;
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const limit = Math.min(PAGE, query.countBack - out.length);
      const res = await this.rest(hosts, `${path}?symbol=${symbol}&interval=${interval}&limit=${limit}&endTime=${endTime}`, signal);
      if (!res.ok) throw new Error(`Binance respondeu HTTP ${res.status}`);
      const rows = (await res.json()) as Kline[];
      if (!rows.length) return { bars: out, noMore: true };
      out = rows.map(toBar).concat(out);
      endTime = Number(rows[0][0]) - 1;
      if (rows.length < limit) return { bars: out, noMore: true };
    }
    return { bars: out, noMore: false };
  }

  /**
   * Um WebSocket que volta a ligar sozinho (com espera crescente) e alterna entre os hosts.
   * `onReconnect` corre depois de uma ligação perdida, para o gráfico pedir o que faltou.
   */
  private stream(futures: boolean, path: string, onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let hadConnection = false;

    const connect = () => {
      if (stopped) return;
      const hosts = futures ? FUTURES_WS_HOSTS : WS_HOSTS;
      const host = hosts[this.wsIndex % hosts.length];
      ws = new this.WS(host + path);
      ws.onopen = () => {
        attempt = 0;
        if (hadConnection) onReconnect?.();
        hadConnection = true;
      };
      ws.onmessage = (e: MessageEvent) => {
        try {
          onMessage(JSON.parse(String(e.data)));
        } catch {
          /* mensagem estragada: ignora */
        }
      };
      ws.onclose = () => {
        if (stopped) return;
        attempt++;
        if (attempt % 2 === 0) this.wsIndex++; // à segunda falha seguida, experimenta o outro host
        const wait = Math.min(30_000, 500 * 2 ** attempt);
        timer = setTimeout(connect, wait);
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const interval = this.interval(tf);
    return this.stream(
      isPerp(symbol),
      `/ws/${native(symbol).toLowerCase()}@kline_${interval}`,
      (data) => {
        const k = (data as { k?: Record<string, string | number> }).k;
        if (!k) return;
        onBar({ time: Number(k.t) / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    const offs: (() => void)[] = [];
    for (const futures of [false, true]) {
      const group = mine.filter((s) => isPerp(s) === futures);
      // Várias ligações se forem muitos (a Binance aceita no máximo 1024 streams por ligação).
      for (let i = 0; i < group.length; i += STREAMS_PER_SOCKET) {
        const chunk = group.slice(i, i + STREAMS_PER_SOCKET);
        const ours = new Map(chunk.map((s) => [native(s), s]));
        const streams = [...ours.keys()].map((s) => `${s.toLowerCase()}@ticker`).join('/');
        offs.push(
          this.stream(futures, `/stream?streams=${streams}`, (data) => {
            const t = (data as { data?: Record<string, string> }).data;
            const symbol = t && ours.get(t.s);
            if (!t || !symbol) return;
            onQuote({ symbol, last: +t.c, change: +t.p, changePct: +t.P, open: +t.o, high: +t.h, low: +t.l, volume: +t.v });
          }),
        );
      }
    }
    return () => offs.forEach((off) => off());
  }

  /** O livro de ordens do spot ou dos perpétuos (fotografia por REST + diferenças do stream). */
  subscribeDepth(symbol: string, levels: number, onBook: (book: DepthBook) => void): () => void {
    return binanceDepth({ symbol, native: native(symbol), futures: isPerp(symbol), levels, onBook, WS: this.WS, fetch: this.fetchFn });
  }

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'binance.rest', provider: 'binance', label: 'Binance REST' }, async () => {
      const res = await this.rest(REST_HOSTS, '/api/v3/ping');
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'binance.ws', provider: 'binance', label: 'Binance WebSocket' }, () => this.probeSocket());

    const key = credentials?.key
      ? timedCheck({ id: 'binance.key', provider: 'binance', label: 'Binance chave de API' }, () => this.probeKey(credentials))
      : Promise.resolve<CheckResult>({
          id: 'binance.key',
          provider: 'binance',
          label: 'Binance chave de API',
          status: 'unconfigured',
          optional: true,
          latencyMs: null,
          checkedAt: new Date().toISOString(),
        });

    return Promise.all([rest, ws, key]);
  }

  /** Abre o stream do BTCUSDT e espera pela primeira mensagem. */
  private probeSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const host = WS_HOSTS[this.wsIndex % WS_HOSTS.length];
      const ws = new this.WS(`${host}/ws/btcusdt@trade`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Sem mensagens em ${PROBE_TIMEOUT_MS / 1000} s`));
      }, PROBE_TIMEOUT_MS);
      ws.onmessage = () => {
        clearTimeout(timer);
        ws.close();
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        ws.close();
        reject(new Error('A ligação foi recusada'));
      };
    });
  }

  /**
   * Confirma a chave com o pedido assinado mais pequeno (estado da conta). Só a chave sem
   * segredo não se consegue confirmar: fica "configurada" mas sem garantia.
   */
  private async probeKey(credentials: Credentials): Promise<Partial<CheckResult>> {
    if (!credentials.secret || !this.sign) {
      return { status: 'degraded', error: 'Falta o segredo: a chave não foi confirmada.' };
    }
    const query = `timestamp=${Date.now()}&recvWindow=10000`;
    const signature = await this.sign(credentials.secret, query);
    const res = await this.fetchFn(`${REST_HOSTS[0]}/api/v3/account?${query}&signature=${signature}&omitZeroBalances=true`, {
      headers: { 'X-MBX-APIKEY': credentials.key },
      signal: timeoutSignal(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { status: 'key_rejected', httpStatus: res.status, error: 'A Binance recusou a chave.' };
    if (res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { code?: number; msg?: string };
      // -2014/-2015: chave inválida, IP não autorizado ou sem permissão; -1022: assinatura errada.
      if (body.code === -2014 || body.code === -2015 || body.code === -1022) {
        return { status: 'key_rejected', httpStatus: res.status, error: body.msg ?? 'A Binance recusou a chave.' };
      }
      return { status: 'degraded', httpStatus: res.status, error: body.msg ?? `HTTP ${res.status}` };
    }
    if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
    return { httpStatus: res.status };
  }
}

/** É um perpétuo (BTCUSDT.P)? */
const isPerp = (symbol: string) => symbol.endsWith(PERP_SUFFIX);

/** O símbolo como a Binance o conhece (sem o sufixo dos perpétuos). */
const native = (symbol: string) => (isPerp(symbol) ? symbol.slice(0, -PERP_SUFFIX.length) : symbol).toUpperCase();
