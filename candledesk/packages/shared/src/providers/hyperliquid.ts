// Baseado no OpenBar (MIT): github.com/margbug01/OpenBar, work/market/hyperliquid.go
import { HyperliquidDerivatives, type DerivativesSource } from './derivatives';
import { aggregate, bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { pairName, pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import { HttpError, requestJson } from './http';
import { delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { firstMessage, reconnectingSocket } from './socket';

/**
 * Os perpétuos da Hyperliquid pelos dados públicos, sem chave. Tudo vem de POST /info, com o
 * conjunto de dados em `type` (as velas são um pedido `candleSnapshot` com os parâmetros em
 * `req`). O tempo real vem de wss://api.hyperliquid.xyz/ws: {"method":"subscribe",
 * "subscription":{...}} e cada mensagem é {"channel", "data"}. A margem é USDC, por isso o
 * OpenBar (e o TradingView) chamam-lhes HYPERLIQUID:BTCUSDC.P. Como no OpenBar, entram também
 * os perpétuos dos dex dos construtores (HIP-3: ações, índices, matérias-primas), cujas moedas
 * levam o prefixo do dex (HYPERLIQUID:xyz:XYZ100USDC.P). As moedas distinguem maiúsculas
 * (kPEPE não é KPEPE). A Hyperliquid só guarda as últimas 5000 velas de cada intervalo; as
 * semanas fazem-se dos dias (as dela começam à quinta, as nossas à segunda).
 */

export const HYPERLIQUID_PREFIX = 'HYPERLIQUID:';
const SUFFIX = 'USDC.P';

const REST_URL = 'https://api.hyperliquid.xyz/info';
const WS_URL = 'wss://api.hyperliquid.xyz/ws';
const PAGE = 5000; // a Hyperliquid devolve no máximo 5000 velas por pedido
const PAGE_DELAY_MS = 200; // 1200 de peso por minuto; cada candleSnapshot pesa 20 ou mais
const MAX_REQUESTS = 10;
/** O servidor fecha uma ligação calada há um minuto: um ping a cada 15 s, como no OpenBar. */
const PING_MS = 15_000;
const SUBS_PER_SOCKET = 500; // a Hyperliquid aceita 1000 subscrições por endereço
const DAY = 86400;
const WEEK = 604800;

/** Duração da vela (segundos) → intervalo da Hyperliquid. As semanas fazem-se de dias. */
const INTERVAL: Record<number, string> = {
  60: '1m',
  180: '3m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1h',
  7200: '2h',
  14400: '4h',
  28800: '8h',
  43200: '12h',
  [DAY]: '1d',
};

/** O intervalo da Hyperliquid e a duração (s) de onde se faz uma vela nossa de `tf`. */
export function hyperliquidInterval(tf: number): { interval: string; step: number } {
  if (INTERVAL[tf]) return { interval: INTERVAL[tf], step: tf };
  if (tf === WEEK) return { interval: '1d', step: DAY };
  throw new Error(`Intervalo não suportado pela Hyperliquid: ${tf} s`);
}

/** O nosso nome para uma moeda da Hyperliquid: BTC → HYPERLIQUID:BTCUSDC.P, xyz:XYZ100 → HYPERLIQUID:xyz:XYZ100USDC.P. */
export const hyperliquidId = (coin: string) => HYPERLIQUID_PREFIX + coin + SUFFIX;

/** A moeda da Hyperliquid de um símbolo nosso (sem mexer nas maiúsculas). */
export function hyperliquidCoin(symbol: string): string {
  let c = symbol.startsWith(HYPERLIQUID_PREFIX) ? symbol.slice(HYPERLIQUID_PREFIX.length) : symbol;
  if (c.endsWith('.P')) c = c.slice(0, -2);
  if (c.endsWith('USDC')) c = c.slice(0, -4);
  return c;
}

/** Um ativo do `meta` de um dex. Os retirados continuam na resposta mas não se oferecem. */
export interface HyperliquidAsset {
  name: string;
  szDecimals: number;
  isDelisted?: boolean;
}

/** O contexto do dia de um ativo, pela mesma ordem do universo. Preços em texto, podem vir vazios. */
export interface HyperliquidAssetCtx {
  prevDayPx?: string;
  markPx?: string;
  midPx?: string | null;
  dayNtlVlm?: string;
  dayBaseVlm?: string;
  funding?: string;
}

/** O universo e os contextos de um dex ("" é o primeiro, o da Hyperliquid). */
export interface HyperliquidDex {
  dex: string;
  universe: HyperliquidAsset[];
  contexts: HyperliquidAssetCtx[];
}

const firstOf = (...values: (string | null | undefined)[]) => values.find((v) => v) ?? '';

/**
 * Casas decimais do preço pela regra da Hyperliquid: cinco algarismos significativos, no máximo
 * 6 - szDecimals casas, e um inteiro é sempre aceite.
 */
export function hyperliquidDecimals(px: number, szDecimals: number): number {
  const max = Math.max(0, 6 - szDecimals);
  if (!(px > 0) || !Number.isFinite(px)) return max;
  return Math.max(0, Math.min(max, 4 - Math.floor(Math.log10(px))));
}

/** O dex e o nome de uma moeda (xyz:XYZ100 → xyz, XYZ100; BTC → "", BTC). */
function splitCoin(coin: string): [string, string] {
  const i = coin.indexOf(':');
  return i >= 0 ? [coin.slice(0, i), coin.slice(i + 1)] : ['', coin];
}

/** Os perpétuos em negociação de todos os dex. */
export function hyperliquidSymbols(dexes: HyperliquidDex[]): MarketSymbol[] {
  const out: (MarketSymbol & { base: string })[] = [];
  for (const d of dexes) {
    d.universe.forEach((a, i) => {
      if (a.isDelisted || a.name.startsWith('@')) return;
      const coin = d.dex && !a.name.includes(':') ? `${d.dex}:${a.name}` : a.name;
      const [dex, base] = splitCoin(coin);
      const c = d.contexts[i];
      const px = Number(firstOf(c?.midPx, c?.markPx, c?.prevDayPx));
      const sym = pairSymbol('hyperliquid', 'HYPERLIQUID', hyperliquidId(coin), base, 'USDC', hyperliquidDecimals(px, a.szDecimals), true);
      // Os dos construtores levam o dex no nome: o mesmo ativo pode estar em vários.
      if (dex) sym.name = `${pairName(base, 'USDC', true)} (${dex})`;
      out.push(sym);
    });
  }
  return sortPairs(out);
}

/** A lista de recurso (sem rede). */
export const HYPERLIQUID_SYMBOLS: MarketSymbol[] = hyperliquidSymbols([
  {
    dex: '',
    universe: [
      { name: 'BTC', szDecimals: 5 },
      { name: 'ETH', szDecimals: 4 },
      { name: 'SOL', szDecimals: 2 },
      { name: 'HYPE', szDecimals: 2 },
      { name: 'XRP', szDecimals: 0 },
      { name: 'DOGE', szDecimals: 0 },
    ],
    contexts: [],
  },
]);

/** Uma vela de candleSnapshot ou do canal `candle`: `t` é o início em ms; preços em texto. */
interface Candle {
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  s?: string;
  i?: string;
}

const toBar = (k: Candle): Bar => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });

/** A cotação de um contexto (null se ainda não tem preço). */
export function hyperliquidQuote(symbol: string, c: HyperliquidAssetCtx): Quote | null {
  const last = Number(firstOf(c.midPx, c.markPx));
  if (!(last > 0)) return null;
  const open = Number(c.prevDayPx);
  return {
    symbol,
    last,
    change: open ? last - open : 0,
    changePct: open ? ((last - open) / open) * 100 : 0,
    open: open || undefined,
    volume: c.dayBaseVlm ? +c.dayBaseVlm : undefined,
  };
}

export interface HyperliquidOptions {
  /** Uma lista fixa: não se pede a lista à Hyperliquid. */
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

export class HyperliquidProvider implements MarketProvider {
  readonly id = 'hyperliquid' as const;
  readonly name = 'Hyperliquid';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  /** Funding, posições em aberto e liquidações dos perpétuos. */
  readonly derivatives: DerivativesSource;
  private now: () => number;
  private pageDelay: number;

  constructor(options: HyperliquidOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.derivatives = new HyperliquidDerivatives({ fetch: this.fetchFn, WebSocket: this.WS });
    this.now = options.now ?? Date.now;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      [fixed ? { load: async () => fixed, fallback: fixed } : { load: (signal) => this.loadSymbols(signal), fallback: HYPERLIQUID_SYMBOLS }],
      options.catalog,
    );
  }

  /** Todos os perpétuos em negociação, dos dex todos (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(HYPERLIQUID_PREFIX);
  }

  /** Um pedido a /info (POST com o JSON `body`). */
  private info<T>(body: Record<string, unknown>, signal?: AbortSignal, timeoutMs = PROBE_TIMEOUT_MS * 2): Promise<T> {
    return requestJson<T>(REST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: timeoutSignal(timeoutMs, signal),
      fetch: this.fetchFn,
    });
  }

  /** O universo e os contextos de um dex, de uma vez (os dois vêm pela mesma ordem). */
  private async dex(dex: string, signal?: AbortSignal): Promise<HyperliquidDex> {
    const pair = await this.info<[{ universe?: HyperliquidAsset[] }, HyperliquidAssetCtx[]]>(
      dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' },
      signal,
    );
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Hyperliquid: resposta inesperada do meta');
    return { dex, universe: pair[0]?.universe ?? [], contexts: Array.isArray(pair[1]) ? pair[1] : [] };
  }

  /**
   * Todos os dex ao mesmo tempo (um a seguir ao outro demora seis vezes mais). Um dex de um
   * construtor que falhe não esconde os outros: só o primeiro é obrigatório.
   */
  private async loadSymbols(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const rows = await this.info<({ name?: string } | null)[]>({ type: 'perpDexs' }, signal);
    const names = [''];
    for (const r of Array.isArray(rows) ? rows : []) if (r?.name && !names.includes(r.name)) names.push(r.name);
    const results = await Promise.allSettled(names.map((n) => this.dex(n, signal)));
    if (results[0].status === 'rejected') throw results[0].reason;
    return hyperliquidSymbols(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
  }

  /** As velas de `interval` com início em [startMs, endMs], das mais antigas para as mais novas. */
  private async candles(coin: string, interval: string, startMs: number, endMs: number, signal?: AbortSignal): Promise<Bar[]> {
    let rows: Candle[] | null;
    try {
      rows = await this.info<Candle[] | null>({ type: 'candleSnapshot', req: { coin, interval, startTime: startMs, endTime: endMs } }, signal);
    } catch (err) {
      // Uma moeda que não existe dá HTTP 500 com "null".
      if (err instanceof HttpError && err.status === 500) throw new Error(`Moeda desconhecida na Hyperliquid: ${coin}`);
      throw err;
    }
    return (Array.isArray(rows) ? rows : []).map(toBar).sort((a, b) => a.time - b.time);
  }

  /**
   * Histórico a recuar a partir de `to`: cada pedido cobre uma janela com as velas que faltam
   * (até 5000). Uma janela sem velas é o início do que a Hyperliquid guarda (noMore). As
   * semanas juntam-se dos dias.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const { interval, step } = hyperliquidInterval(query.tf);
    const coin = hyperliquidCoin(query.symbol);
    const derived = step !== query.tf;
    const need = derived ? (query.countBack + 1) * Math.ceil(query.tf / step) : query.countBack;
    const nowSec = Math.floor(this.now() / 1000);
    let end = Math.min(query.to, bucketStart(nowSec, step) + step); // exclusivo
    let base: Bar[] = [];
    let noMore = false;
    for (let requests = 0; base.length < need && requests < MAX_REQUESTS; requests++) {
      if (requests > 0) await delay(this.pageDelay, signal);
      const n = Math.min(PAGE, need - base.length);
      const start = end - n * step;
      const rows = (await this.candles(coin, interval, start * 1000, end * 1000 - 1, signal)).filter(
        (b) => b.time >= start && b.time < end,
      );
      if (!rows.length) {
        noMore = true;
        break;
      }
      // Uma página mais curta pode ser um buraco ou o início: a seguinte (vazia) decide.
      base = rows.concat(base);
      end = rows[0].time;
    }
    if (!derived) return { bars: base.slice(-query.countBack), noMore };
    let all = aggregate(base, query.tf);
    // A semana mais antiga pode estar cortada: sem o início do histórico, fica de fora.
    if (!noMore && all.length && base.length && all[0].time < base[0].time) all = all.slice(1);
    const block = sliceBefore(all, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  /** Um WebSocket público com as subscrições `subs` (e pings a cada 15 s). */
  private stream(subs: () => unknown[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_URL,
      onOpen: (send) => {
        for (const s of subs()) send(JSON.stringify({ method: 'subscribe', subscription: s }));
      },
      onMessage,
      onReconnect,
      ping: { everyMs: PING_MS, payload: JSON.stringify({ method: 'ping' }) },
    });
  }

  /**
   * O canal `candle` manda a vela em curso sempre que muda. Nas semanas segue-se a vela do dia
   * e junta-se com os dias anteriores da semana (pedidos por REST ao ligar).
   */
  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const { interval, step } = hyperliquidInterval(tf);
    const coin = hyperliquidCoin(symbol);
    const derived = step !== tf;
    const days = new Map<number, Bar>();
    let generation = 0;
    let stopped = false;
    /** O dia mais recente que chegou pelo WebSocket (é mais novo do que o da REST). */
    let liveDay = -Infinity;

    const emitWeek = (week: number) => {
      const list = [...days.values()].filter((d) => bucketStart(d.time, tf) === week).sort((a, b) => a.time - b.time);
      const [bar] = aggregate(list, tf);
      if (bar && !stopped) onBar(bar);
    };
    const seedWeek = async () => {
      if (!derived) return;
      const mine = ++generation;
      const week = bucketStart(Math.floor(this.now() / 1000), tf);
      try {
        const got = await this.candles(coin, interval, week * 1000, this.now(), undefined);
        if (stopped || mine !== generation) return;
        for (const d of got) if (d.time < liveDay || !days.has(d.time)) days.set(d.time, d);
        emitWeek(week);
      } catch {
        /* sem os dias anteriores: a semana começa no dia em curso */
      }
    };

    const off = this.stream(
      () => [{ type: 'candle', coin, interval }],
      (data) => {
        const m = data as { channel?: string; data?: Candle };
        if (m.channel !== 'candle' || !m.data || (m.data.s && m.data.s !== coin) || (m.data.i && m.data.i !== interval)) return;
        const bar = toBar(m.data);
        if (!Number.isFinite(bar.time) || !Number.isFinite(bar.close)) return;
        if (!derived) return onBar(bar);
        const week = bucketStart(bar.time, tf);
        for (const t of days.keys()) if (bucketStart(t, tf) < week) days.delete(t);
        days.set(bar.time, bar);
        liveDay = Math.max(liveDay, bar.time);
        emitWeek(week);
      },
      () => {
        onResync?.();
        void seedWeek();
      },
    );
    void seedWeek();
    return () => {
      stopped = true;
      off();
    };
  }

  /** O canal `activeAssetCtx` de cada moeda: o preço médio, o do dia anterior e o volume. */
  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    const offs: (() => void)[] = [];
    for (let i = 0; i < mine.length; i += SUBS_PER_SOCKET) {
      const ours = new Map(mine.slice(i, i + SUBS_PER_SOCKET).map((s) => [hyperliquidCoin(s), s]));
      offs.push(
        this.stream(
          () => [...ours.keys()].map((coin) => ({ type: 'activeAssetCtx', coin })),
          (data) => {
            const m = data as { channel?: string; data?: { coin?: string; ctx?: HyperliquidAssetCtx } };
            if (m.channel !== 'activeAssetCtx' || !m.data?.coin || !m.data.ctx) return;
            const symbol = ours.get(m.data.coin);
            const quote = symbol && hyperliquidQuote(symbol, m.data.ctx);
            if (quote) onQuote(quote);
          },
        ),
      );
    }
    return () => offs.forEach((off) => off());
  }

  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'hyperliquid.rest', provider: 'hyperliquid', label: 'Hyperliquid REST' }, async () => {
      try {
        const mids = await this.info<Record<string, string>>({ type: 'allMids' }, undefined, PROBE_TIMEOUT_MS);
        if (!mids || typeof mids.BTC !== 'string') return { status: 'degraded', httpStatus: 200, error: 'Resposta inesperada' };
        return { httpStatus: 200 };
      } catch (err) {
        if (err instanceof HttpError) return { status: err.throttled ? 'degraded' : 'offline', latencyMs: null, httpStatus: err.status, error: err.message };
        throw err;
      }
    });

    const ws = timedCheck({ id: 'hyperliquid.ws', provider: 'hyperliquid', label: 'Hyperliquid WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_URL,
        JSON.stringify({ method: 'subscribe', subscription: { type: 'activeAssetCtx', coin: 'BTC' } }),
        (d) => (d as { channel?: string }).channel === 'activeAssetCtx',
        PROBE_TIMEOUT_MS,
      ),
    );

    return Promise.all([rest, ws]);
  }
}
