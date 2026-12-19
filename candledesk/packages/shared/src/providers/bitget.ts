import { BitgetDerivatives, type DerivativesSource } from './derivatives';
import type { Bar, BarsBlock, BarsQuery, CheckResult, MarketSymbol, Quote } from '../types';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import { requestJson } from './http';
import { exchangeRestCheck, groupedBlock, groupedStream } from './mexc';
import { delay, PROBE_TIMEOUT_MS, stripPrefix, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { firstMessage, reconnectingSocket } from './socket';

/**
 * Baseado no OpenBar (MIT). A Bitget pelos dados públicos da API v2 (sem chave): todos os pares
 * spot (BITGET:BTCUSDT) e todos os perpétuos USDT (BITGET:BTCUSDT.P), de /api/v2/spot e
 * /api/v2/mix/market.
 *
 * As velas vêm de dois sítios: /candles (até 1000 por pedido) só chega a uns 30 dias, e guarda as
 * que abriram até endTime; /history-candles tem o resto, no máximo 200 por pedido e numa janela
 * de até ~90 dias, e só guarda as que fecharam até endTime (por isso pede-se uma vela além do
 * fim). Os dias e as semanas usam as variantes utc (abrem às 00:00 UTC; as outras às 16:00).
 * As 2 h fazem-se juntando as de 1 h. O stream público quer um "ping" em texto (um ping em JSON
 * fecha a ligação) e aceita no máximo 10 subscrições por mensagem.
 */

export const BITGET_PREFIX = 'BITGET:';
/** O sufixo dos perpétuos, como no TradingView. */
const PERP = '.P';
const PRODUCT = 'USDT-FUTURES';

const sym = (base: string, precision: number, perpetual = false): MarketSymbol & { base: string } =>
  pairSymbol('bitget', 'BITGET', `${BITGET_PREFIX}${base}USDT${perpetual ? PERP : ''}`, base, 'USDT', precision, perpetual);

/** A lista de recurso do spot (sem rede). */
export const BITGET_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 2), sym('ETH', 2), sym('SOL', 2), sym('XRP', 4), sym('DOGE', 5)]);
/** A lista de recurso dos perpétuos (sem rede). */
export const BITGET_PERP_SYMBOLS: MarketSymbol[] = sortPairs([sym('BTC', 1, true), sym('ETH', 2, true), sym('SOL', 3, true)]);

const REST = 'https://api.bitget.com/api/v2';
const WS_URL = 'wss://ws.bitget.com/v2/ws/public';
const PAGE = 1000; // /candles
const HISTORY_PAGE = 200; // /history-candles recusa mais (40020 no spot, 40053 nos perpétuos)
/** Até onde chega /candles; o resto está em /history-candles. */
const RECENT_MS = 30 * 86400_000;
/** A janela mais larga que /history-candles aceita (mais de ~90 dias dá 40017). */
const HISTORY_WINDOW_MS = 89 * 86400_000;
const PAGE_DELAY_MS = 60; // 20 pedidos por segundo
const PING_MS = 15_000; // a Bitget fecha ao fim de 2 min sem ping; pede um a cada 30 s
const MAX_ARGS = 10; // subscrições por mensagem
const PER_SOCKET = 50; // a Bitget recomenda menos de 50 canais por ligação

/** Os intervalos que a Bitget tem: o nome no spot e nos perpétuos (o stream usa o dos perpétuos). */
const GRANULARITY: Record<number, { spot: string; perp: string }> = {
  60: { spot: '1min', perp: '1m' },
  180: { spot: '3min', perp: '3m' },
  300: { spot: '5min', perp: '5m' },
  900: { spot: '15min', perp: '15m' },
  1800: { spot: '30min', perp: '30m' },
  3600: { spot: '1h', perp: '1H' },
  14400: { spot: '4h', perp: '4H' },
  86400: { spot: '1Dutc', perp: '1Dutc' },
  604800: { spot: '1Wutc', perp: '1Wutc' }, // semanas a começar à segunda
};
/** Os que se fazem juntando outros: intervalo → o de onde se faz. */
const DERIVED: Record<number, number> = { 7200: 3600 };

/** Um par spot de /spot/public/symbols ou um contrato de /mix/market/contracts, só com o que se usa. */
export interface BitgetInstrument {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  /** O do spot: "online". */
  status?: string;
  /** O dos perpétuos: "normal". */
  symbolStatus?: string;
  /** O dos perpétuos: "perpetual". */
  symbolType?: string;
  /** Casas decimais do preço: pricePrecision no spot, pricePlace nos perpétuos. */
  pricePrecision?: string;
  pricePlace?: string;
}

const places = (s: string | undefined) => {
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 ? n : 2;
};

/** Os pares spot em negociação. */
export function bitgetSpotSymbols(list: BitgetInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.status === 'online' && i.baseCoin && i.quoteCoin)
      .map((i) => pairSymbol('bitget', 'BITGET', BITGET_PREFIX + i.symbol, i.baseCoin, i.quoteCoin, places(i.pricePrecision))),
  );
}

/** Os perpétuos USDT em negociação (sem os de prazo). */
export function bitgetPerpSymbols(list: BitgetInstrument[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((i) => i.symbolStatus === 'normal' && i.symbolType === 'perpetual' && i.quoteCoin === 'USDT')
      .map((i) => pairSymbol('bitget', 'BITGET', BITGET_PREFIX + i.symbol + PERP, i.baseCoin, i.quoteCoin, places(i.pricePlace), true)),
  );
}

/** [início em ms, abertura, máximo, mínimo, fecho, volume na base, …], das mais antigas para as mais novas. */
type Row = string[];

const toBar = (r: Row): Bar => ({ time: Number(r[0]) / 1000, open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] });

/** As linhas em velas, ordenadas (uma linha estragada falha o pedido, como no OpenBar). */
function rowsToBars(rows: unknown): Bar[] {
  if (!Array.isArray(rows)) throw new Error('Bitget: velas inesperadas');
  return (rows as Row[])
    .map((r) => {
      if (!Array.isArray(r) || r.length < 6) throw new Error(`Bitget: vela com ${Array.isArray(r) ? r.length : 0} campos`);
      return toBar(r);
    })
    .sort((a, b) => a.time - b.time);
}

export interface BitgetOptions {
  /** Uma lista fixa: não se pede a lista à Bitget. */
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

export class BitgetProvider implements MarketProvider {
  readonly id = 'bitget' as const;
  readonly name = 'Bitget';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private now: () => number;
  private pageDelay: number;

  constructor(options: BitgetOptions = {}) {
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      fixed
        ? [{ load: async () => fixed, fallback: fixed }]
        : [
            { load: (signal) => this.loadSpot(signal), fallback: BITGET_SYMBOLS },
            { load: (signal) => this.loadPerps(signal), fallback: BITGET_PERP_SYMBOLS },
          ],
      options.catalog,
    );
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new BitgetDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.now = options.now ?? Date.now;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  /** Todos os pares spot e perpétuos USDT (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(BITGET_PREFIX);
  }

  private isPerp(symbol: string): boolean {
    return symbol.toUpperCase().endsWith(PERP);
  }

  /** O símbolo como a Bitget o conhece (sem o prefixo nem o sufixo). */
  private code(symbol: string): string {
    const s = stripPrefix(symbol, BITGET_PREFIX).toUpperCase();
    return s.endsWith(PERP) ? s.slice(0, -PERP.length) : s;
  }

  private granularity(tf: number, perp: boolean): string {
    const g = GRANULARITY[tf];
    if (!g) throw new Error(`Intervalo não suportado pela Bitget: ${tf} s`);
    return perp ? g.perp : g.spot;
  }

  /** GET que desembrulha a resposta da Bitget ({ code: "00000", msg, data }). */
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await requestJson<{ code?: string; msg?: string; data?: T }>(REST + path, {
      fetch: this.fetchFn,
      signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
    });
    if (body.code !== '00000' || body.data === undefined) throw new Error(`Bitget: ${body.code ?? ''} ${body.msg ?? 'resposta inesperada'}`.trim());
    return body.data;
  }

  private async loadSpot(signal: AbortSignal): Promise<MarketSymbol[]> {
    return bitgetSpotSymbols(await this.get<BitgetInstrument[]>('/spot/public/symbols', signal));
  }

  private async loadPerps(signal: AbortSignal): Promise<MarketSymbol[]> {
    return bitgetPerpSymbols(await this.get<BitgetInstrument[]>(`/mix/market/contracts?productType=${PRODUCT}`, signal));
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const base = DERIVED[query.tf];
    if (base) return groupedBlock((q, s) => this.nativeBars(q, s), query, base, signal);
    return this.nativeBars(query, signal);
  }

  /**
   * As velas que abriram antes de `to`. Dentro dos últimos 30 dias começa-se por /candles; o que
   * faltar vem de /history-candles. Se a história falhar depois de /candles ter dado alguma, fica
   * o que há: o próximo pedido, mais antigo, volta a tentar e diz o erro.
   */
  private async nativeBars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const perp = this.isPerp(query.symbol);
    const g = this.granularity(query.tf, perp);
    const symbol = encodeURIComponent(this.code(query.symbol));
    const extra = perp ? `&productType=${PRODUCT}` : '';
    let end = query.to * 1000 - 1; // inclusivo, em ms
    if (end < this.now() - RECENT_MS) return this.history(query, g, end, query.countBack, signal);

    const limit = Math.min(PAGE, query.countBack);
    const rows = await this.get<Row[]>(
      `/${perp ? 'mix' : 'spot'}/market/candles?symbol=${symbol}&granularity=${g}&limit=${limit}&endTime=${end}${extra}`,
      signal,
    );
    const recent = rowsToBars(rows).filter((b) => b.time * 1000 <= end);
    if (recent.length >= query.countBack) return { bars: recent.slice(-query.countBack), noMore: false };
    if (recent.length) end = recent[0].time * 1000 - 1;
    try {
      await delay(this.pageDelay, signal);
      const older = await this.history(query, g, end, query.countBack - recent.length, signal);
      return { bars: older.bars.concat(recent), noMore: older.noMore };
    } catch (error) {
      if (signal?.aborted || !recent.length) throw error;
      return { bars: recent, noMore: false };
    }
  }

  /**
   * /history-candles às páginas de 200, a recuar. Só guarda as velas que fecharam até endTime:
   * pede-se uma vela além de `end` (senão perdia-se uma em cada costura) e ficam só as que
   * abriram até `end`. A janela (startTime) tem no máximo ~90 dias: nos dias e semanas vêm menos
   * por página e continua-se. Uma página vazia é o início da cotação.
   */
  private async history(query: BarsQuery, g: string, end: number, limit: number, signal?: AbortSignal): Promise<BarsBlock> {
    const perp = this.isPerp(query.symbol);
    const symbol = encodeURIComponent(this.code(query.symbol));
    const extra = perp ? `&productType=${PRODUCT}` : '';
    const ms = query.tf * 1000;
    let out: Bar[] = [];
    while (end > 0 && out.length < limit) {
      const n = Math.min(HISTORY_PAGE, limit - out.length);
      const stop = end + ms;
      const start = Math.max(stop - Math.min((n + 2) * ms, HISTORY_WINDOW_MS), 0);
      const rows = await this.get<Row[]>(
        `/${perp ? 'mix' : 'spot'}/market/history-candles?symbol=${symbol}&granularity=${g}&limit=${n}&startTime=${start}&endTime=${stop}${extra}`,
        signal,
      );
      const page = rowsToBars(rows).filter((b) => b.time * 1000 <= end);
      if (!page.length) return { bars: out, noMore: true };
      out = page.concat(out);
      end = page[0].time * 1000 - 1;
      if (out.length < limit) await delay(this.pageDelay, signal);
    }
    return { bars: out.slice(-limit), noMore: end <= 0 };
  }

  /** Um WebSocket público com as subscrições `args`, a mandar "ping" em texto a cada 15 s. */
  private stream(args: Record<string, string>[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_URL,
      onOpen: (send) => {
        for (let i = 0; i < args.length; i += MAX_ARGS) send(JSON.stringify({ op: 'subscribe', args: args.slice(i, i + MAX_ARGS) }));
      },
      onMessage,
      onReconnect,
      ping: { everyMs: PING_MS, payload: 'ping' },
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

  /** O canal escreve o intervalo à maneira dos perpétuos, também no spot (candle1m, candle1H…). */
  private nativeStream(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const channel = `candle${this.granularity(tf, true)}`;
    const instId = this.code(symbol);
    const instType = this.isPerp(symbol) ? PRODUCT : 'SPOT';
    return this.stream(
      [{ instType, channel, instId }],
      (data) => {
        const m = data as { action?: string; arg?: { channel?: string; instId?: string; instType?: string }; data?: unknown };
        if (!m.action || m.arg?.channel !== channel || m.arg.instId !== instId || m.arg.instType !== instType) return;
        let bars: Bar[];
        try {
          bars = rowsToBars(m.data);
        } catch {
          return;
        }
        // A fotografia ao subscrever traz as velas anteriores: só conta a última.
        if (m.action === 'snapshot') bars = bars.slice(-1);
        for (const b of bars) onBar(b);
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    const offs: (() => void)[] = [];
    for (const perp of [false, true]) {
      const group = mine.filter((s) => this.isPerp(s) === perp);
      const instType = perp ? PRODUCT : 'SPOT';
      for (let i = 0; i < group.length; i += PER_SOCKET) {
        // O nome da Bitget → o nosso; o perpétuo guarda o .P (senão a cotação ia para o spot).
        const ours = new Map(group.slice(i, i + PER_SOCKET).map((s) => [this.code(s), s]));
        offs.push(
          this.stream(
            [...ours.keys()].map((instId) => ({ instType, channel: 'ticker', instId })),
            (data) => {
              const m = data as { action?: string; arg?: { channel?: string; instId?: string; instType?: string }; data?: Record<string, string>[] };
              if (!m.action || m.arg?.channel !== 'ticker' || m.arg.instType !== instType || !Array.isArray(m.data)) return;
              for (const t of m.data) {
                const symbol = ours.get(t.instId || t.symbol || m.arg.instId || '');
                if (!symbol || t.lastPr === undefined) continue;
                const last = +t.lastPr;
                // A variação das 24 h (change24h) é a que bate certo; o open24h do spot no stream não.
                const rate = Number(t.change24h);
                const open = Number.isFinite(rate) && rate > -1 ? last / (1 + rate) : +t.open24h;
                onQuote({
                  symbol,
                  last,
                  change: open ? last - open : 0,
                  changePct: open ? ((last - open) / open) * 100 : 0,
                  open: open || undefined,
                  high: +t.high24h,
                  low: +t.low24h,
                  volume: +t.baseVolume,
                });
              }
            },
          ),
        );
      }
    }
    return () => offs.forEach((off) => off());
  }

  async probe(): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'bitget.rest', provider: 'bitget', label: 'Bitget REST' }, () =>
      exchangeRestCheck(() => this.get<unknown>('/public/time', timeoutSignal(PROBE_TIMEOUT_MS))),
    );
    const ws = timedCheck({ id: 'bitget.ws', provider: 'bitget', label: 'Bitget WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_URL,
        JSON.stringify({ op: 'subscribe', args: [{ instType: 'SPOT', channel: 'ticker', instId: 'BTCUSDT' }] }),
        (d) => !!(d as { action?: string }).action && (d as { arg?: { instId?: string } }).arg?.instId === 'BTCUSDT',
        PROBE_TIMEOUT_MS,
      ),
    );
    return Promise.all([rest, ws]);
  }
}
