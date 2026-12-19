import { MexcDerivatives, type DerivativesSource } from './derivatives';
import type { Bar, BarsBlock, BarsQuery, CheckResult, MarketSymbol, Quote } from '../types';
import { aggregate, bucketStart } from '../time';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import { HttpError, requestJson } from './http';
import { parseMexcPush } from './mexc-proto';
import { decimalsOf, delay, PROBE_TIMEOUT_MS, stripPrefix, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { firstMessage, reconnectingSocket } from './socket';

/**
 * Baseado no OpenBar (MIT). A MEXC pelos dados públicos (sem chave): todos os pares spot
 * (MEXC:BTCUSDT) e todos os perpétuos USDT (MEXC:BTCUSDT.P).
 *
 * - O spot (api.mexc.com) tem a forma da Binance, mas com os seus nomes de intervalo e páginas
 *   de 500 velas, lidas a partir do início da janela (startTime..endTime). Os streams spot só
 *   vêm em protobuf (os de JSON foram desligados): lêem-se com o leitor mínimo de mexc-proto.ts,
 *   no máximo 30 subscrições por ligação.
 * - Os perpétuos (contract.mexc.com) têm uma API própria, com streams em JSON. Os símbolos
 *   separam a moeda da cotação (BTC_USDT) e o volume vem em contratos, que se convertem para a
 *   moeda base com o tamanho do contrato (0.0001 BTC).
 * - Os intervalos que a MEXC não tem (3 min, 2 h) fazem-se juntando os de 1 min e 1 h, também
 *   em tempo real.
 */

export const MEXC_PREFIX = 'MEXC:';
/** O sufixo dos perpétuos, como no TradingView. */
const PERP = '.P';

const sym = (base: string, precision: number, perpetual = false): MarketSymbol & { base: string } =>
  pairSymbol('mexc', 'MEXC', `${MEXC_PREFIX}${base}USDT${perpetual ? PERP : ''}`, base, 'USDT', precision, perpetual);

/** A lista de recurso do spot (sem rede). */
export const MEXC_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 2), sym('ETH', 2), sym('SOL', 2), sym('XRP', 4), sym('DOGE', 5)]);
/** A lista de recurso dos perpétuos (sem rede). */
export const MEXC_PERP_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1, true), sym('ETH', 2, true), sym('SOL', 2, true)]);

const REST = 'https://api.mexc.com';
const WS = 'wss://wbs-api.mexc.com/ws';
const PERP_REST = 'https://contract.mexc.com/api/v1/contract';
const PERP_WS = 'wss://contract.mexc.com/edge';
const PAGE = 500; // velas por pedido no spot
const PERP_PAGE = 2000; // e nos perpétuos
const PAGE_DELAY_MS = 100; // o spot aceita 500 pedidos em 10 s por caminho
/** A MEXC fecha as ligações sem ping há 30 s a 1 min; o OpenBar manda um a cada 15 s. */
const PING_MS = 15_000;
const SPOT_PER_SOCKET = 30; // a MEXC aceita 30 subscrições por ligação no spot
const PERP_PER_SOCKET = 50;

/** Os intervalos que a MEXC tem: o nome na REST spot e o dos streams e dos perpétuos. */
const NATIVE: Record<number, { spot: string; full: string }> = {
  60: { spot: '1m', full: 'Min1' },
  300: { spot: '5m', full: 'Min5' },
  900: { spot: '15m', full: 'Min15' },
  1800: { spot: '30m', full: 'Min30' },
  3600: { spot: '60m', full: 'Min60' },
  14400: { spot: '4h', full: 'Hour4' },
  86400: { spot: '1d', full: 'Day1' },
  604800: { spot: '1W', full: 'Week1' }, // semanas a começar à segunda
};
/** Os que se fazem juntando outros: intervalo → o de onde se faz. */
const DERIVED: Record<number, number> = { 180: 60, 7200: 3600 };

/** Um par spot de /api/v3/exchangeInfo, só com o que se usa. */
export interface MexcInstrument {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  /** A MEXC diz o passo de preço em casas decimais. */
  quotePrecision?: number;
  isSpotTradingAllowed?: boolean;
}

/** Um perpétuo de /contract/detail, só com o que se usa. */
export interface MexcContract {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  /** 0 = em negociação. */
  state: number;
  /** 1 = perpétuo. */
  futureType?: number;
  priceScale?: number;
  priceUnit?: number;
  /** Quanto vale um contrato na moeda base (0.0001 BTC). */
  contractSize?: number;
}

/** Os pares spot em negociação (estado "1"). */
export function mexcSpotSymbols(list: MexcInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === '1' && i.isSpotTradingAllowed !== false && i.baseAsset && i.quoteAsset)
      .map((i) => pairSymbol('mexc', 'MEXC', MEXC_PREFIX + i.symbol, i.baseAsset, i.quoteAsset, i.quotePrecision ?? 2)),
  );
}

/** Casas decimais de um passo de preço em número (0.1 → 1, 1e-7 → 7). */
const decimalsOfNumber = (n: number | undefined) => (n && n > 0 ? decimalsOf(n.toFixed(12)) : 2);

/** Os perpétuos USDT em negociação (estado 0). BTC_USDT → MEXC:BTCUSDT.P. */
export function mexcPerpSymbols(list: MexcContract[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((c) => c.state === 0 && c.quoteCoin === 'USDT' && (c.futureType ?? 1) === 1)
      .map((c) =>
        pairSymbol('mexc', 'MEXC', perpId(c.symbol), c.baseCoin, c.quoteCoin, c.priceScale ?? decimalsOfNumber(c.priceUnit), true),
      ),
  );
}

/** O nosso símbolo de um contrato (BTC_USDT → MEXC:BTCUSDT.P). */
const perpId = (contract: string) => MEXC_PREFIX + contract.replace('_', '') + PERP;

/** [início em ms, abertura, máximo, mínimo, fecho, volume, fim, valor]. */
type Kline = (string | number)[];

const toBar = (k: Kline): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

/** As velas dos perpétuos vêm em colunas, com os tempos em segundos, das mais antigas para as mais novas. */
interface PerpKlines {
  time?: number[];
  open?: number[];
  close?: number[];
  high?: number[];
  low?: number[];
  /** Em contratos. */
  vol?: number[];
}

/** O dia de um perpétuo, tanto na REST como no stream. */
interface PerpTicker {
  symbol: string;
  lastPrice: number;
  /** A variação desde o início do dia em UTC+8. */
  riseFallRate?: number;
  /** As variações por fuso; a primeira é a das últimas 24 h. */
  riseFallRatesOfTimezone?: number[];
  high24Price?: number;
  lower24Price?: number;
  /** Em contratos. */
  volume24?: number;
}

/**
 * Velas de `query.tf` feitas das de `base` (3 min de 1 min, 2 h de 1 h), como o OpenBar: pede
 * as que chegam para `countBack` e mais uma, e deixa de fora a mais antiga, que pode estar cortada.
 */
export async function groupedBlock(
  fetchBase: (query: BarsQuery, signal?: AbortSignal) => Promise<BarsBlock>,
  query: BarsQuery,
  base: number,
  signal?: AbortSignal,
): Promise<BarsBlock> {
  const n = Math.round(query.tf / base);
  const block = await fetchBase({ ...query, tf: base, countBack: (query.countBack + 1) * n }, signal);
  let bars = aggregate(block.bars, query.tf).filter((b) => b.time < query.to);
  if (!block.noMore && bars.length) bars = bars.slice(1);
  return { bars: bars.slice(-query.countBack), noMore: block.noMore && bars.length <= query.countBack };
}

/**
 * Velas de `tf` em tempo real feitas das de `base`: começa com as velas de `base` do período em
 * curso (pela REST) e junta cada vela de `base` que chega. Depois de uma ligação perdida volta a
 * pedir o período em curso.
 */
export function groupedStream(options: {
  tf: number;
  base: number;
  now: () => number;
  fetchBase: (query: BarsQuery) => Promise<BarsBlock>;
  subscribeBase: (onBar: (bar: Bar) => void, onResync: () => void) => () => void;
  onBar: (bar: Bar) => void;
  onResync?: () => void;
}): () => void {
  const { tf, base } = options;
  let key = -Infinity;
  let parts = new Map<number, Bar>();
  let stopped = false;

  const emit = () => {
    if (stopped || !parts.size) return;
    const sorted = [...parts.values()].sort((a, b) => a.time - b.time);
    options.onBar(aggregate(sorted, tf)[0]);
  };
  const put = (bar: Bar, fromStream: boolean): boolean => {
    const k = bucketStart(bar.time, tf);
    if (k < key) return false;
    if (k > key) {
      key = k;
      parts = new Map();
    }
    // O que chega pelo stream é mais recente do que a REST.
    if (!fromStream && parts.has(bar.time)) return false;
    parts.set(bar.time, { ...bar });
    return true;
  };
  const seed = async () => {
    try {
      const start = bucketStart(options.now() / 1000, tf);
      const block = await options.fetchBase({ symbol: '', tf: base, to: start + tf, countBack: Math.round(tf / base) });
      let changed = false;
      for (const b of block.bars) if (b.time >= start && put(b, false)) changed = true;
      if (changed) emit();
    } catch {
      /* sem o período em curso: começa nas velas que chegarem */
    }
  };

  void seed();
  const off = options.subscribeBase(
    (bar) => {
      if (put(bar, true)) emit();
    },
    () => {
      void seed();
      options.onResync?.();
    },
  );
  return () => {
    stopped = true;
    off();
  };
}

export interface MexcOptions {
  /** Uma lista fixa: não se pede a lista à MEXC. */
  symbols?: MarketSymbol[];
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
  /** Para os testes: outro `fetch`, outro `WebSocket` e outro relógio (ms). */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  now?: () => number;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
}

export class MexcProvider implements MarketProvider {
  readonly id = 'mexc' as const;
  readonly name = 'MEXC';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private now: () => number;
  private pageDelay: number;
  /** Tamanho de cada contrato (BTC_USDT → 0.0001), guardado quando se lê a lista ou o detalhe. */
  private sizes = new Map<string, number>();

  constructor(options: MexcOptions = {}) {
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      fixed
        ? [{ load: async () => fixed, fallback: fixed }]
        : [
            { load: (signal) => this.loadSpot(signal), fallback: MEXC_SYMBOLS },
            { load: (signal) => this.loadPerps(signal), fallback: MEXC_PERP_SYMBOLS },
          ],
      options.catalog,
    );
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new MexcDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.now = options.now ?? Date.now;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  /** Todos os pares spot e perpétuos USDT (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(MEXC_PREFIX);
  }

  private isPerp(symbol: string): boolean {
    return symbol.toUpperCase().endsWith(PERP);
  }

  /** O símbolo do spot como a MEXC o conhece (sem o prefixo nem o sufixo). */
  private code(symbol: string): string {
    const s = stripPrefix(symbol, MEXC_PREFIX).toUpperCase();
    return s.endsWith(PERP) ? s.slice(0, -PERP.length) : s;
  }

  /** O contrato de um perpétuo (MEXC:BTCUSDT.P → BTC_USDT). */
  private contract(symbol: string): string {
    const code = this.code(symbol);
    return code.endsWith('USDT') ? `${code.slice(0, -4)}_USDT` : code;
  }

  private native(tf: number): { spot: string; full: string } {
    const iv = NATIVE[tf];
    if (!iv) throw new Error(`Intervalo não suportado pela MEXC: ${tf} s`);
    return iv;
  }

  private get<T>(url: string, signal?: AbortSignal): Promise<T> {
    return requestJson<T>(url, { fetch: this.fetchFn, signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal) });
  }

  /** Os perpétuos respondem 200 com a sua própria palavra: { success, code, message, data }. */
  private async perpGet<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await this.get<{ success?: boolean; code?: number; message?: string; data?: T }>(PERP_REST + path, signal);
    if (!body.success || body.data === undefined) throw new Error(`MEXC futuros: ${body.code ?? ''} ${body.message ?? 'resposta inesperada'}`.trim());
    return body.data;
  }

  private async loadSpot(signal: AbortSignal): Promise<MarketSymbol[]> {
    const body = await this.get<{ symbols?: MexcInstrument[] }>(`${REST}/api/v3/exchangeInfo`, signal);
    return mexcSpotSymbols(body.symbols ?? []);
  }

  private async loadPerps(signal: AbortSignal): Promise<MarketSymbol[]> {
    const list = await this.perpGet<MexcContract[]>('/detail', signal);
    for (const c of list) if (c.contractSize) this.sizes.set(c.symbol, c.contractSize);
    return mexcPerpSymbols(list);
  }

  /** O tamanho do contrato, pedido uma vez. */
  private async size(contract: string, signal?: AbortSignal): Promise<number> {
    const known = this.sizes.get(contract);
    if (known) return known;
    const d = await this.perpGet<MexcContract>(`/detail?symbol=${encodeURIComponent(contract)}`, signal);
    if (!d.contractSize) throw new Error(`MEXC futuros: sem o tamanho do contrato de ${contract}`);
    this.sizes.set(contract, d.contractSize);
    return d.contractSize;
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const base = DERIVED[query.tf];
    if (base) return groupedBlock((q, s) => this.nativeBars(q, s), query, base, signal);
    return this.nativeBars(query, signal);
  }

  private nativeBars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    return this.isPerp(query.symbol) ? this.perpBars(query, signal) : this.spotBars(query, signal);
  }

  /**
   * O spot lê cada página a partir do início da janela até antes do fim: uma janela de n velas
   * tem no máximo n. Recua-se até haver `countBack`; uma página vazia é o início da cotação.
   */
  private async spotBars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const iv = this.native(query.tf).spot;
    const symbol = encodeURIComponent(this.code(query.symbol));
    const ms = query.tf * 1000;
    let endTime = query.to * 1000; // exclusivo
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const n = Math.min(PAGE, query.countBack - out.length);
      const rows = await this.get<Kline[]>(
        `${REST}/api/v3/klines?symbol=${symbol}&interval=${iv}&limit=${n}&startTime=${endTime - n * ms}&endTime=${endTime}`,
        signal,
      );
      const page = (Array.isArray(rows) ? rows : []).map(toBar).filter((b) => b.time * 1000 < endTime);
      if (!page.length) return { bars: out, noMore: true };
      out = page.concat(out);
      endTime = page[0].time * 1000;
      if (out.length < query.countBack) await delay(this.pageDelay, signal);
    }
    return { bars: out.slice(-query.countBack), noMore: false };
  }

  /** Os perpétuos: janelas de até 2000 velas (start..end em segundos), com o volume na moeda base. */
  private async perpBars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const iv = this.native(query.tf).full;
    const contract = this.contract(query.symbol);
    const size = await this.size(contract, signal);
    let to = query.to; // exclusivo
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const n = Math.min(PERP_PAGE, query.countBack - out.length);
      const k = await this.perpGet<PerpKlines>(
        `/kline/${encodeURIComponent(contract)}?interval=${iv}&start=${to - n * query.tf}&end=${to - 1}`,
        signal,
      );
      const page = perpColumns(k, size)
        .filter((b) => b.time < to)
        .slice(-n);
      if (!page.length) return { bars: out, noMore: true };
      out = page.concat(out);
      to = page[0].time;
      if (out.length < query.countBack) await delay(this.pageDelay, signal);
    }
    return { bars: out.slice(-query.countBack), noMore: false };
  }

  /**
   * Um WebSocket do spot: as mensagens são protobuf (binárias), as respostas em JSON. Volta a
   * ligar sozinho com espera crescente, manda PING a cada 15 s e fecha se deixar de ouvir a
   * MEXC durante três pings; "Not Subscribed" também fecha (o OpenBar trata-o como erro).
   */
  private spotStream(channels: string[], onPush: (push: ReturnType<typeof parseMexcPush>) => void, onReconnect?: () => void): () => void {
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let hadConnection = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    let last = 0;
    const stopPing = () => {
      if (ping) clearInterval(ping);
      ping = null;
    };
    const handle = (bytes: Uint8Array) => {
      try {
        onPush(parseMexcPush(bytes));
      } catch {
        /* mensagem estragada: ignora */
      }
    };

    const connect = () => {
      if (stopped) return;
      const socket = new this.WS(WS);
      ws = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        attempt = 0;
        last = Date.now();
        if (hadConnection) onReconnect?.();
        hadConnection = true;
        socket.send(JSON.stringify({ method: 'SUBSCRIPTION', params: channels }));
        stopPing();
        ping = setInterval(() => {
          if (Date.now() - last > PING_MS * 3) return socket.close();
          if (socket.readyState === 1) socket.send(JSON.stringify({ method: 'PING' }));
        }, PING_MS);
      };
      socket.onmessage = (e: MessageEvent) => {
        last = Date.now();
        const data: unknown = e.data;
        if (typeof data === 'string') {
          if (data.includes('Not Subscribed')) socket.close();
          return;
        }
        if (data instanceof ArrayBuffer) handle(new Uint8Array(data));
        else if (ArrayBuffer.isView(data)) handle(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        else if (typeof Blob !== 'undefined' && data instanceof Blob) void data.arrayBuffer().then((b) => handle(new Uint8Array(b)));
      };
      socket.onclose = () => {
        stopPing();
        if (stopped || ws !== socket) return;
        attempt++;
        retry = setTimeout(connect, Math.min(30_000, 500 * 2 ** attempt));
      };
      socket.onerror = () => socket.close();
    };

    connect();
    return () => {
      stopped = true;
      stopPing();
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }

  /** Um WebSocket dos perpétuos (JSON), com as subscrições `subs` e {"method":"ping"} a cada 15 s. */
  private perpStream(subs: unknown[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => PERP_WS,
      onOpen: (send) => subs.forEach((s) => send(JSON.stringify(s))),
      onMessage,
      onReconnect,
      ping: { everyMs: PING_MS, payload: JSON.stringify({ method: 'ping' }) },
    });
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const base = DERIVED[tf];
    if (base) {
      return groupedStream({
        tf,
        base,
        now: this.now,
        fetchBase: (q) => this.nativeBars({ ...q, symbol }),
        subscribeBase: (fn, resync) => this.nativeStream(symbol, base, fn, resync),
        onBar,
        onResync,
      });
    }
    return this.nativeStream(symbol, tf, onBar, onResync);
  }

  /** A MEXC não diz quando uma vela fecha: chega sempre a vela em curso. */
  private nativeStream(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const iv = this.native(tf).full;
    if (!this.isPerp(symbol)) {
      const channel = `spot@public.kline.v3.api.pb@${this.code(symbol)}@${iv}`;
      return this.spotStream(
        [channel],
        (p) => {
          const k = p.kline;
          if (!k || p.channel !== channel) return;
          onBar({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume });
        },
        onResync,
      );
    }
    const contract = this.contract(symbol);
    let size = this.sizes.get(contract) ?? 0;
    if (!size) void this.size(contract).then((s) => (size = s), () => undefined);
    return this.perpStream(
      [{ method: 'sub.kline', param: { symbol: contract, interval: iv } }],
      (data) => {
        const m = data as { channel?: string; symbol?: string; data?: Record<string, number | string> };
        const k = m.data;
        if (m.channel !== 'push.kline' || !k || (k.symbol ?? m.symbol) !== contract || k.interval !== iv) return;
        // Sem o tamanho do contrato ainda, o volume fica em contratos até chegar.
        onBar({ time: Number(k.t), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.q * (size || 1) });
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    const offs: (() => void)[] = [];

    const spot = mine.filter((s) => !this.isPerp(s));
    for (let i = 0; i < spot.length; i += SPOT_PER_SOCKET) {
      const ours = new Map(spot.slice(i, i + SPOT_PER_SOCKET).map((s) => [this.code(s), s]));
      const channels = [...ours.keys()].map((c) => `spot@public.miniTicker.v3.api.pb@${c}@24H`);
      offs.push(
        this.spotStream(channels, (p) => {
          const t = p.ticker;
          const symbol = t && ours.get(p.symbol);
          if (!t || !symbol) return;
          // A MEXC não diz a abertura: sai do preço e da variação.
          const open = t.price / (1 + t.rate);
          onQuote({ symbol, last: t.price, change: t.price - open, changePct: t.rate * 100, open, high: t.high, low: t.low, volume: t.volume });
        }),
      );
    }

    const perps = mine.filter((s) => this.isPerp(s));
    for (let i = 0; i < perps.length; i += PERP_PER_SOCKET) {
      const ours = new Map(perps.slice(i, i + PERP_PER_SOCKET).map((s) => [this.contract(s), s]));
      offs.push(
        this.perpStream(
          [...ours.keys()].map((c) => ({ method: 'sub.ticker', param: { symbol: c } })),
          (data) => {
            const m = data as { channel?: string; data?: PerpTicker };
            const t = m.data;
            const symbol = t && ours.get(t.symbol);
            if (m.channel !== 'push.ticker' || !t || !symbol) return;
            onQuote(perpQuote(symbol, t, this.sizes.get(t.symbol)));
          },
        ),
      );
    }
    return () => offs.forEach((off) => off());
  }

  async probe(): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'mexc.rest', provider: 'mexc', label: 'MEXC REST' }, () =>
      exchangeRestCheck(() => this.get<unknown>(`${REST}/api/v3/ping`, timeoutSignal(PROBE_TIMEOUT_MS))),
    );
    const channel = 'spot@public.miniTicker.v3.api.pb@BTCUSDT@24H';
    const ws = timedCheck({ id: 'mexc.ws', provider: 'mexc', label: 'MEXC WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS,
        JSON.stringify({ method: 'SUBSCRIPTION', params: [channel] }),
        // O stream é binário; a resposta à subscrição vem em JSON e chega para saber que está vivo.
        (d) => (d as { code?: number; msg?: string }).code === 0 && (d as { msg?: string }).msg === channel,
        PROBE_TIMEOUT_MS,
      ),
    );
    const perpRest = timedCheck({ id: 'mexc.perp.rest', provider: 'mexc', label: 'MEXC futuros REST' }, () =>
      exchangeRestCheck(() => this.perpGet<unknown>('/ping', timeoutSignal(PROBE_TIMEOUT_MS))),
    );
    const perpWs = timedCheck({ id: 'mexc.perp.ws', provider: 'mexc', label: 'MEXC futuros WebSocket' }, () =>
      firstMessage(
        this.WS,
        PERP_WS,
        JSON.stringify({ method: 'sub.ticker', param: { symbol: 'BTC_USDT' } }),
        (d) => (d as { channel?: string }).channel === 'push.ticker',
        PROBE_TIMEOUT_MS,
      ),
    );
    return Promise.all([rest, ws, perpRest, perpWs]);
  }
}

/** As colunas de /kline dos perpétuos em velas, com o volume na moeda base. */
function perpColumns(k: PerpKlines, size: number): Bar[] {
  const t = k.time ?? [];
  const cols = [k.open, k.high, k.low, k.close, k.vol];
  if (cols.some((c) => (c ?? []).length !== t.length)) throw new Error('MEXC futuros: colunas das velas com tamanhos diferentes');
  return t.map((time, i) => ({ time, open: k.open![i], high: k.high![i], low: k.low![i], close: k.close![i], volume: k.vol![i] * size }));
}

/** A cotação de um perpétuo: a variação das últimas 24 h é a primeira das por fuso. */
function perpQuote(symbol: string, t: PerpTicker, size = 1): Quote {
  const last = +t.lastPrice;
  const rate = t.riseFallRatesOfTimezone?.length ? +t.riseFallRatesOfTimezone[0] : +(t.riseFallRate ?? 0);
  const open = last / (1 + rate);
  return {
    symbol,
    last,
    change: last - open,
    changePct: rate * 100,
    open,
    high: t.high24Price,
    low: t.lower24Price,
    volume: t.volume24 !== undefined ? t.volume24 * size : undefined,
  };
}

/** Uma verificação REST: o código HTTP, e um limite de pedidos fica "degradado". */
export async function exchangeRestCheck(run: () => Promise<unknown>): Promise<Partial<CheckResult>> {
  try {
    await run();
    return { httpStatus: 200 };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { status: error.throttled ? 'degraded' : 'offline', httpStatus: error.status, error: error.message };
  }
}
