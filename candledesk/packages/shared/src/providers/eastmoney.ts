// Baseado no OpenBar (MIT): eastmoney.go, eastfeed.go, listed.go, tencent.go.
import { sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import {
  CN_MAIN_INDICES,
  cnInstrument,
  cnSymbol,
  EASTMONEY_SYMBOLS,
  formatDay,
  groupBars,
  isTrading,
  parseDay,
  parseLocalMinute,
  periodTime,
  wholeDays,
  type CnInstrument,
} from './cn-markets';
import { BROWSER_UA, Failover, HttpError, requestJson, type FetchFn } from './http';
import { delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type ListCache, type MarketProvider } from './provider';
import { TencentSource } from './tencent';

/**
 * As ações A (Xangai e Shenzhen), os seus índices e fundos (ETF), e as ações e índices de Hong
 * Kong, pelo Eastmoney (东方财富), sem chave, com o Tencent (腾讯财经) de reserva automática.
 *
 * - push2his.eastmoney.com dá as velas: 1, 5, 15 e 30 min, dias e semanas, ajustadas para trás a
 *   partir da mais recente (前复权), como as apps chinesas as mostram. Só guarda o dia de hoje em
 *   1 min e cerca de mês e meio em 5/15/30 min; nas ações A as mais antigas vêm do Tencent, que
 *   guarda mais. 3 min faz-se de 1 min, as horas (1, 2, 4 h) de 5 min, a contar da abertura de
 *   cada parte do dia (a pausa do almoço parte as velas: em Hong Kong a hora das 11:30 acaba ao
 *   meio-dia), como no TradingView e no OpenBar.
 * - push2.eastmoney.com dá as cotações e a lista completa (clist). Fora da China responde com um
 *   redirecionamento para push2delay.eastmoney.com, que o `fetch` segue.
 * - O Eastmoney fecha a porta a quem pergunta demais (durante uma hora ou mais) e o push2 falha
 *   muito mais do que o push2his. Por isso cada servidor tem o seu portão: pedidos com pelo menos
 *   200 ms entre eles e, depois de uma falha, descanso de 1 min, a dobrar até 15 min; um pedido
 *   que passa acaba o descanso. Enquanto um servidor falha ou descansa, pergunta-se ao Tencent
 *   (velas, consultas, cotações e dados dos símbolos), e volta-se ao Eastmoney quando ele responde.
 * - Sem WebSocket: o tempo real é por consulta a cada 5 s enquanto o mercado negoceia e a cada
 *   minuto fora disso (noites, fins de semana, almoço).
 */

export const EASTMONEY_PUSH = 'https://push2.eastmoney.com';
export const EASTMONEY_HIS = 'https://push2his.eastmoney.com';
/** O Eastmoney recusa quem não vem das páginas dele. */
const REFERER = 'https://quote.eastmoney.com/';
const REQUEST_TIMEOUT_MS = PROBE_TIMEOUT_MS * 2;
const POLL_MS = 5000;
const IDLE_POLL_MS = 60_000;
const GAP_MS = 200;
const REST_MS = 60_000;
const REST_MAX_MS = 15 * 60_000;
const LIST_TTL_MS = 6 * 3600_000;
const LIST_RETRY_MS = 60_000;
const LIST_TIMEOUT_MS = 10 * 60_000;
/** A primeira lista tem ~120 páginas: espera-se no máximo isto antes de dar a de recurso. */
const FIRST_LIST_WAIT_MS = 20_000;
const LIST_PAGE_DELAY_MS = 1000;
const CLIST_PAGE = 100; // o máximo que o clist dá por página
const QUOTES_PER_REQUEST = 50;

/** Os conjuntos do clist (o "fs" das páginas de listas do Eastmoney). */
const LIST_PARTS = {
  /** Ações A: Shenzhen principal e ChiNext, Xangai principal e STAR. */
  ashares: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23',
  /** ETF de Xangai e Shenzhen. */
  funds: 'b:MK0021,b:MK0022,b:MK0023,b:MK0024',
  /** Hong Kong: principal e GEM. */
  hk: 'm:128+t:3,m:128+t:4,m:128+t:1,m:128+t:2',
} as const;
type ListPart = keyof typeof LIST_PARTS;

/** Como fazer as nossas velas com as do Eastmoney (klt: minutos; 101 dias, 102 semanas). */
interface EastPlan {
  klt: number;
  step?: number;
  n?: number;
}
const PLANS: Record<number, EastPlan> = {
  60: { klt: 1 },
  180: { klt: 1, step: 60, n: 3 },
  300: { klt: 5 },
  900: { klt: 15 },
  1800: { klt: 30 },
  3600: { klt: 5, step: 3600, n: 1 },
  7200: { klt: 5, step: 3600, n: 2 },
  14400: { klt: 5, step: 3600, n: 4 },
  86400: { klt: 101 },
  604800: { klt: 102 },
};

/**
 * Quantas velas de cada klt se pedem: todas as que há (o Eastmoney guarda um dia de 1 min e mês e
 * meio de 5/15/30). Pedir mais do que pode haver parece raspagem, e o Eastmoney fecha a porta.
 */
const EAST_MINUTES: Record<number, number> = { 1: 400, 5: 2500, 15: 900, 30: 500 };

export function eastmoneyPlan(tf: number): EastPlan {
  const p = PLANS[tf];
  if (!p) throw new HttpError(400, `Intervalo não suportado pelo Eastmoney: ${tf} s`);
  return p;
}

/** O que um pedido recebe enquanto um servidor do Eastmoney descansa. */
export class EastmoneyRestingError extends Error {
  constructor(
    readonly host: string,
    readonly restMs: number,
  ) {
    super(`O Eastmoney (${host}) recusou pedidos deste computador; em descanso mais ${Math.ceil(restMs / 1000)} s`);
    this.name = 'EastmoneyRestingError';
  }
}

/**
 * O portão de um servidor do Eastmoney: espaça os pedidos e descansa depois de uma falha (1 min,
 * a dobrar até 15 min); um pedido que passa acaba o descanso.
 */
export class EastGate {
  private until = 0;
  private wait = 0;
  private next = 0;

  constructor(
    readonly host: string,
    private readonly now: () => number,
    private readonly gapMs = GAP_MS,
    private readonly restMs = REST_MS,
    private readonly restMaxMs = REST_MAX_MS,
  ) {}

  /** Quanto tempo ainda falta de descanso (0 = pode-se perguntar). */
  resting(): number {
    return Math.max(0, this.until - this.now());
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const now = this.now();
    if (now < this.until) throw new EastmoneyRestingError(this.host, this.until - now);
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await delay(at - now, signal);
    try {
      const out = await fn();
      this.wait = 0;
      this.until = 0;
      return out;
    } catch (err) {
      // Um pedido cancelado por quem o fez não conta; um sem resposta a tempo conta.
      if (!signal?.aborted) {
        this.wait = Math.min(Math.max(this.wait * 2, this.restMs), this.restMaxMs);
        this.until = this.now() + this.wait;
      }
      throw err;
    }
  }
}

type Source = 'eastmoney' | 'tencent';

interface Listener<T> {
  onValue: (value: T) => void;
  onResync?: () => void;
}

/**
 * Uma consulta periódica partilhada, com a cadência que `every` disser (5 s a negociar, 1 min
 * fora), mais lenta quando falha; `onResync` quando volta depois de falhas seguidas.
 */
class Poller<T> {
  private listeners = new Set<Listener<T>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private stopped = false;

  constructor(
    private readonly tick: () => Promise<T[]>,
    private readonly every: () => number,
    private readonly onIdle: () => void,
  ) {}

  add(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1 && !this.timer) this.schedule(0);
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (!this.listeners.size) this.stop();
    };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
    this.onIdle();
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => void this.run(), ms);
  }

  private async run(): Promise<void> {
    try {
      const values = await this.tick();
      if (this.failures >= 2) for (const l of this.listeners) l.onResync?.();
      this.failures = 0;
      for (const v of values) for (const l of this.listeners) l.onValue(v);
    } catch {
      this.failures++;
    }
    if (this.stopped || !this.listeners.size) return;
    const base = this.every();
    this.schedule(this.failures ? Math.min(60_000, base * 2 ** this.failures) : base);
  }
}

const sameBar = (a: Bar, b: Bar) =>
  a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

const sameQuote = (a: Quote, b: Quote) => a.last === b.last && a.change === b.change && a.high === b.high && a.low === b.low && a.volume === b.volume;

/** Um número do Eastmoney, ou undefined para o "-" (suspensa, ou ainda sem negócio). */
function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** O `diff` do Eastmoney vem como lista, ou como objeto {"0": …} com np=2. */
const diffOf = <T>(d: unknown): T[] => (Array.isArray(d) ? d : d && typeof d === 'object' ? Object.values(d) : []) as T[];

export interface EastmoneyOptions {
  /** Uma lista fixa: não se pede a lista completa ao Eastmoney. */
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` (Eastmoney e Tencent) e outro relógio (ms). */
  fetch?: FetchFn;
  now?: () => number;
  /** Outros servidores (por exemplo, push2delay). */
  pushBase?: string;
  hisBase?: string;
  /** Cadência das consultas em tempo real, a negociar e fora disso, em ms. */
  pollMs?: number;
  idlePollMs?: number;
  /** Espaço mínimo entre pedidos ao mesmo servidor, e descanso depois de uma falha, em ms. */
  gapMs?: number;
  restMs?: number;
  restMaxMs?: number;
  /** Quanto tempo a primeira chamada a `symbols()` espera pela lista completa, em ms. */
  firstListWaitMs?: number;
  listTtlMs?: number;
  /** Espera entre páginas da lista, em ms. */
  listPageDelayMs?: number;
  /** Onde guardar a lista entre arranques (sem isto, cada arranque volta a pedi-la toda). */
  listCache?: ListCache;
}

interface PartState {
  list: MarketSymbol[] | null;
  loadedAt: number;
}

export class EastmoneyProvider implements MarketProvider {
  readonly id = 'eastmoney' as const;
  readonly name = 'Eastmoney';
  readonly needsKey = false;

  private fetchFn: FetchFn;
  private now: () => number;
  private push: string;
  private his: string;
  private pollMs: number;
  private idlePollMs: number;
  private firstListWait: number;
  private listTtl: number;
  private listPageDelay: number;
  readonly tencent: TencentSource;
  /** Um portão por servidor: o push2 e o push2his descansam cada um por si. */
  readonly gates: { push: EastGate; his: EastGate };
  /** A fonte que serve as cotações (push2) e as velas (push2his) agora. */
  readonly failover: { quotes: Failover<Source>; bars: Failover<Source> };

  private fixedList: MarketSymbol[] | null;
  private list: MarketSymbol[];
  private parts: Record<ListPart, PartState> = {
    ashares: { list: null, loadedAt: -Infinity },
    funds: { list: null, loadedAt: -Infinity },
    hk: { list: null, loadedAt: -Infinity },
  };
  private listFailedAt = -Infinity;
  private listCache: ListCache | null;
  private cacheRead: Promise<void> | null = null;
  private listPending: Promise<void> | null = null;
  private listAbort: AbortController | null = null;
  private lookups = new Map<string, MarketSymbol>();
  /** A vela mais antiga que o Eastmoney tinha de cada secid|klt (para pedir as mais antigas logo ao Tencent). */
  private earliest = new Map<string, { time: number; at: number }>();
  private pollers = new Map<string, Poller<unknown>>();
  private watched = new Map<string, number>();
  private lastQuotes = new Map<string, Quote>();

  constructor(options: EastmoneyOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.push = options.pushBase ?? EASTMONEY_PUSH;
    this.his = options.hisBase ?? EASTMONEY_HIS;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.idlePollMs = options.idlePollMs ?? IDLE_POLL_MS;
    this.firstListWait = options.firstListWaitMs ?? FIRST_LIST_WAIT_MS;
    this.listTtl = options.listTtlMs ?? LIST_TTL_MS;
    this.listPageDelay = options.listPageDelayMs ?? LIST_PAGE_DELAY_MS;
    this.tencent = new TencentSource({ fetch: this.fetchFn });
    const gate = (base: string) => new EastGate(new URL(base).host, this.now, options.gapMs, options.restMs, options.restMaxMs);
    this.gates = { push: gate(this.push), his: gate(this.his) };
    const cooldown = options.restMs ?? REST_MS;
    this.failover = { quotes: new Failover<Source>(['eastmoney', 'tencent'], cooldown), bars: new Failover<Source>(['eastmoney', 'tencent'], cooldown) };
    this.fixedList = options.symbols ?? null;
    this.list = this.fixedList ?? EASTMONEY_SYMBOLS;
    this.listCache = options.listCache ?? null;
  }

  /** As partes guardadas no último arranque (só as que têm a forma certa). */
  private readCache(): Promise<void> {
    const cache = this.listCache;
    if (!cache) return Promise.resolve();
    this.cacheRead ??= (async () => {
      for (const part of Object.keys(this.parts) as ListPart[]) {
        try {
          const hit = await cache.read(`eastmoney-${part}`);
          if (!hit || !Array.isArray(hit.data) || !hit.data.length || !Number.isFinite(hit.at)) continue;
          const list = (hit.data as MarketSymbol[]).filter((s) => s && typeof s.symbol === 'string' && cnInstrument(s.symbol));
          if (list.length && this.parts[part].loadedAt === -Infinity) this.parts[part] = { list, loadedAt: Math.min(hit.at, this.now()) };
        } catch {
          // cache estragada: pede-se a lista outra vez
        }
      }
      this.rebuildList();
    })();
    return this.cacheRead;
  }

  owns(symbol: string): boolean {
    return cnInstrument(symbol) !== null;
  }

  private instrument(symbol: string): CnInstrument {
    const inst = cnInstrument(symbol);
    if (!inst) throw new HttpError(404, `Símbolo desconhecido no Eastmoney: ${symbol}`);
    return inst;
  }

  /** Um pedido ao Eastmoney, pelo portão do servidor. */
  private east<T>(gate: EastGate, url: string, signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    return gate.run(
      () =>
        requestJson<T>(url, {
          headers: { 'User-Agent': BROWSER_UA, Referer: REFERER, Accept: 'application/json' },
          signal: timeoutSignal(timeoutMs, signal),
          fetch: this.fetchFn,
        }),
      signal,
    );
  }

  // ------------------------------------------------------------------ lista de símbolos

  /**
   * A lista: os índices principais, todas as ações A, os ETF e as ações de Hong Kong (o clist do
   * Eastmoney), guardada 6 h. Na primeira vez espera no máximo 20 s; depois dá a que tem e
   * atualiza em fundo. Sem rede fica a de recurso. A mesma lista enquanto não mudar.
   */
  async symbols(): Promise<MarketSymbol[]> {
    if (this.fixedList) return this.fixedList;
    await this.readCache();
    const first = this.parts.ashares.loadedAt === -Infinity && this.listFailedAt === -Infinity && !this.listPending;
    const pending = this.refreshList();
    if (first && pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([pending, new Promise<void>((r) => (timer = setTimeout(r, this.firstListWait)))]);
      clearTimeout(timer);
    }
    return this.list;
  }

  private refreshList(): Promise<void> | null {
    if (this.listPending) return this.listPending;
    const now = this.now();
    const due = (Object.keys(this.parts) as ListPart[]).filter((k) => now - this.parts[k].loadedAt >= this.listTtl);
    if (!due.length || now - this.listFailedAt < LIST_RETRY_MS) return null;
    const abort = new AbortController();
    this.listAbort = abort;
    const timer = setTimeout(() => abort.abort(new Error('A lista do Eastmoney demorou demasiado')), LIST_TIMEOUT_MS);
    this.listPending = (async () => {
      // Uma parte de cada vez, devagar (~120 páginas ao todo: pedir depressa parece raspagem e o
      // Eastmoney fecha a porta). Cada parte entra na lista quando acaba; uma que falhe fica com
      // a última boa e tenta-se outra vez mais tarde.
      for (const part of due) {
        try {
          const list = await this.loadPart(part, abort.signal);
          if (!list.length) throw new Error('Lista vazia');
          this.parts[part] = { list, loadedAt: this.now() };
          this.rebuildList();
          void this.listCache?.write(`eastmoney-${part}`, list, this.parts[part].loadedAt).catch(() => {});
        } catch {
          if (abort.signal.aborted) break;
          this.listFailedAt = this.now();
        }
      }
    })().finally(() => {
      clearTimeout(timer);
      this.listPending = null;
      this.listAbort = null;
    });
    return this.listPending;
  }

  /** Todas as páginas de uma parte do clist. */
  private async loadPart(part: ListPart, signal: AbortSignal): Promise<MarketSymbol[]> {
    const out: MarketSymbol[] = [];
    let total = Infinity;
    for (let pn = 1; (pn - 1) * CLIST_PAGE < total; pn++) {
      const url =
        `${this.push}/api/qt/clist/get?pn=${pn}&pz=${CLIST_PAGE}&po=0&np=1&fltt=2&invt=2&fid=f12` +
        `&fs=${encodeURIComponent(LIST_PARTS[part])}&fields=f1,f2,f12,f13,f14`;
      const r = await this.east<{ data?: { total?: number; diff?: unknown } | null }>(this.gates.push, url, signal);
      const rows = diffOf<{ f1?: unknown; f2?: unknown; f12?: unknown; f13?: unknown; f14?: unknown }>(r.data?.diff);
      total = r.data?.total ?? 0;
      if (!rows.length) break;
      if (this.listPageDelay) await delay(this.listPageDelay, signal);
      for (const row of rows) {
        const sym = listRow(row, part);
        if (sym) out.push(sym);
      }
    }
    return out;
  }

  private rebuildList(): void {
    const seen = new Set<string>();
    const out: MarketSymbol[] = [];
    const add = (s: MarketSymbol) => {
      if (seen.has(s.symbol)) return;
      seen.add(s.symbol);
      out.push(s);
    };
    for (const s of EASTMONEY_SYMBOLS) if (CN_MAIN_INDICES.includes(s.symbol)) add(s);
    for (const k of Object.keys(this.parts) as ListPart[]) for (const s of this.parts[k].list ?? []) add(s);
    for (const s of EASTMONEY_SYMBOLS) add(s);
    this.list = out;
  }

  /**
   * Os dados de um símbolo (nome e casas decimais), mesmo fora da lista: pelo push2 do Eastmoney
   * ou, se não responder, pelo Tencent.
   */
  async lookup(symbol: string, signal?: AbortSignal): Promise<MarketSymbol> {
    const inst = this.instrument(symbol);
    const cached = this.lookups.get(inst.symbol) ?? this.list.find((s) => s.symbol === inst.symbol);
    if (cached) return cached;
    const sym = await this.failover.quotes.run(async (src) => {
      if (src === 'tencent') {
        const t = await this.tencent.symbol(inst, signal);
        const s = cnSymbol(inst, t.name, t.precision);
        return t.englishName && s.name === t.name ? { ...s, name: t.englishName } : s;
      }
      const r = await this.east<{ data?: { f58?: string; f59?: number } | null }>(
        this.gates.push,
        `${this.push}/api/qt/stock/get?secid=${inst.secid}&fltt=2&fields=f57,f58,f59`,
        signal,
      );
      if (!r.data?.f58) throw new HttpError(404, `eastmoney: sem o mercado ${inst.symbol}`);
      const decimals = num(r.data.f59);
      return cnSymbol(inst, r.data.f58, inst.kind === 'index' || decimals === undefined ? inst.precision : decimals);
    });
    this.lookups.set(inst.symbol, sym);
    return sym;
  }

  // ------------------------------------------------------------------ velas

  /** Velas do Eastmoney de `klt` datadas até `endDay` (YYYYMMDD), das mais antigas para as mais novas. */
  private async klines(inst: CnInstrument, klt: number, endDay: string, lmt: number, signal?: AbortSignal, timeoutMs?: number): Promise<Bar[]> {
    const url =
      `${this.his}/api/qt/stock/kline/get?secid=${inst.secid}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56` +
      `&klt=${klt}&fqt=1&end=${endDay}&lmt=${lmt}`;
    const r = await this.east<{ data?: { klines?: string[] } | null }>(this.gates.his, url, signal, timeoutMs);
    if (!r.data) throw new HttpError(404, `eastmoney: sem o mercado ${inst.symbol} (${inst.secid})`);
    return eastBars(inst, r.data.klines ?? [], klt);
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const inst = this.instrument(query.symbol);
    const p = eastmoneyPlan(query.tf);
    const { to, countBack, tf } = query;
    if (p.klt >= 101) {
      return this.failover.bars.run((src) => {
        if (src === 'tencent') return this.tencent.bars(inst, tf, to, countBack, signal);
        return this.eastDays(inst, p.klt, to, countBack, signal);
      });
    }

    // Minutos: o Eastmoney só tem os mais recentes. Se o pedido já é mais antigo do que o que ele
    // tinha, vai-se logo ao Tencent (só nas ações A; em Hong Kong não há mais).
    const known = this.earliest.get(`${inst.secid}|${p.klt}`);
    if (known && this.now() - known.at < 15 * 60_000 && to <= known.time) {
      if (!inst.mainland && p.klt !== 1) return { bars: [], noMore: true };
      return this.tencent.bars(inst, tf, to, countBack, signal);
    }

    const { source, block } = await this.failover.bars.run(async (src) => ({
      source: src,
      block: src === 'tencent' ? await this.tencent.bars(inst, tf, to, countBack, signal) : await this.eastIntraday(inst, p, to, countBack, signal),
    }));
    if (source === 'tencent' || block.bars.length >= countBack) return block;
    // Em Hong Kong o Tencent só tem os minutos dos últimos 5 dias: servem para o 1 e o 3 min (o
    // Eastmoney só tem o dia de hoje); nos outros o Eastmoney já tem mais.
    if (!inst.mainland && p.klt !== 1) return { bars: block.bars, noMore: true };
    // As mais antigas do que as do Eastmoney vêm do Tencent.
    try {
      const before = block.bars[0]?.time ?? to;
      const older = await this.tencent.bars(inst, tf, before, countBack - block.bars.length, signal);
      return { bars: [...older.bars, ...block.bars], noMore: older.noMore };
    } catch (err) {
      if (signal?.aborted) throw err;
      return { bars: block.bars, noMore: false };
    }
  }

  private async eastDays(inst: CnInstrument, klt: number, to: number, countBack: number, signal?: AbortSignal): Promise<BarsBlock> {
    const weekly = klt === 102;
    // As semanas vêm datadas pelo último dia de negociação: pede-se até ao fim da semana de `to`.
    const end = formatDay(to - 1 + (weekly ? 6 * 86400 : 0));
    const lmt = countBack + 1;
    const bars = await this.klines(inst, klt, end, lmt, signal);
    const block = sliceBefore(bars, to, countBack);
    return { bars: block.bars, noMore: bars.length < lmt && block.noMore };
  }

  private async eastIntraday(inst: CnInstrument, p: EastPlan, to: number, countBack: number, signal?: AbortSignal): Promise<BarsBlock> {
    const cap = EAST_MINUTES[p.klt];
    let bars = await this.klines(inst, p.klt, '20500101', cap, signal);
    if (bars.length) this.earliest.set(`${inst.secid}|${p.klt}`, { time: bars[0].time, at: this.now() });
    if (p.n) bars = groupBars(inst, bars.length >= cap ? wholeDays(bars) : bars, p.step!, p.n);
    const block = sliceBefore(bars, to, countBack);
    return { bars: block.bars, noMore: block.noMore };
  }

  /** As velas mais recentes (a em curso e as anteriores), pela fonte que estiver a servir. */
  private latest(inst: CnInstrument, tf: number): Promise<Bar[]> {
    const p = eastmoneyPlan(tf);
    return this.failover.bars.run(async (src) => {
      if (src === 'tencent') return this.tencent.latest(inst, tf);
      // Agrupadas: 200 velas de 5 min (dois dias e mais), para ter os grupos inteiros.
      let bars = await this.klines(inst, p.klt, '20500101', p.n ? 200 : 2);
      if (p.n) bars = groupBars(inst, bars, p.step!, p.n);
      return bars.slice(-3);
    });
  }

  // ------------------------------------------------------------------ tempo real

  private poller<T>(key: string, make: () => () => Promise<T[]>, every: () => number): Poller<T> {
    let poller = this.pollers.get(key) as Poller<T> | undefined; // a chave diz o tipo
    if (!poller) {
      poller = new Poller<T>(make(), every, () => this.pollers.delete(key));
      this.pollers.set(key, poller as Poller<unknown>);
    }
    return poller;
  }

  private pace(insts: CnInstrument[]): number {
    const now = Math.floor(this.now() / 1000);
    return insts.some((i) => isTrading(i, now)) ? this.pollMs : this.idlePollMs;
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const inst = this.instrument(symbol);
    eastmoneyPlan(tf);
    const poller = this.poller<Bar>(
      `bars|${inst.symbol}|${tf}`,
      () => {
        let last: Bar | undefined;
        return async () => {
          const bars = await this.latest(inst, tf);
          if (!bars.length) return [];
          // A primeira vez só a vela em curso (o histórico já está no gráfico); depois, as que mudaram.
          const prev = last;
          const changed = prev ? bars.filter((b) => b.time > prev.time || (b.time === prev.time && !sameBar(b, prev))) : [bars[bars.length - 1]];
          if (changed.length) last = { ...changed[changed.length - 1] };
          return changed.map((b) => ({ ...b }));
        };
      },
      () => this.pace([inst]),
    );
    return poller.add({ onValue: onBar, onResync });
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols.map((s) => cnInstrument(s)?.symbol).filter((s): s is string => !!s))];
    if (!mine.length) return () => undefined;
    const set = new Set(mine);
    for (const s of mine) {
      this.watched.set(s, (this.watched.get(s) ?? 0) + 1);
      const q = this.lastQuotes.get(s);
      if (q) onQuote({ ...q });
    }
    // Uma só consulta para todos os símbolos vistos, 50 por pedido.
    const poller = this.poller<Quote>(
      'quotes',
      () => async () => {
        const insts = [...this.watched.keys()].map((s) => cnInstrument(s)!);
        if (!insts.length) return [];
        const got = await this.quotes(insts);
        const changed: Quote[] = [];
        for (const q of got) {
          const prev = this.lastQuotes.get(q.symbol);
          if (prev && sameQuote(prev, q)) continue;
          this.lastQuotes.set(q.symbol, q);
          changed.push(q);
        }
        return changed;
      },
      () => this.pace([...this.watched.keys()].map((s) => cnInstrument(s)!)),
    );
    const off = poller.add({ onValue: (q) => set.has(q.symbol) && onQuote({ ...q }) });
    return () => {
      off();
      for (const s of mine) {
        const n = (this.watched.get(s) ?? 1) - 1;
        if (n > 0) this.watched.set(s, n);
        else {
          this.watched.delete(s);
          this.lastQuotes.delete(s);
        }
      }
    };
  }

  /** As cotações, pelo push2 ou, se não responder, pelo Tencent. */
  quotes(insts: CnInstrument[], signal?: AbortSignal): Promise<Quote[]> {
    return this.failover.quotes.run((src) => (src === 'tencent' ? this.tencent.quotes(insts, signal) : this.eastQuotes(insts, signal)));
  }

  /** As cotações do Eastmoney, 50 por pedido: preço, fecho anterior, abertura, máximo, mínimo, volume. */
  private async eastQuotes(insts: CnInstrument[], signal?: AbortSignal, timeoutMs?: number): Promise<Quote[]> {
    const bySecid = new Map(insts.map((i) => [i.secid, i]));
    const secids = [...bySecid.keys()];
    const out: Quote[] = [];
    for (let i = 0; i < secids.length; i += QUOTES_PER_REQUEST) {
      const url =
        `${this.push}/api/qt/ulist.np/get?fltt=2&secids=${secids.slice(i, i + QUOTES_PER_REQUEST).join(',')}` +
        `&fields=f2,f5,f12,f13,f15,f16,f17,f18`;
      const r = await this.east<{ data?: { diff?: unknown } | null }>(this.gates.push, url, signal, timeoutMs);
      for (const d of diffOf<Record<string, unknown>>(r.data?.diff)) {
        const inst = bySecid.get(`${d.f13}.${d.f12}`);
        const last = num(d.f2);
        if (!inst || !last || last <= 0) continue;
        const prev = num(d.f18);
        const change = prev ? last - prev : 0;
        const vol = num(d.f5);
        out.push({
          symbol: inst.symbol,
          last,
          change,
          changePct: prev ? (change / prev) * 100 : 0,
          open: num(d.f17),
          high: num(d.f15),
          low: num(d.f16),
          volume: vol === undefined ? undefined : vol * (inst.mainland ? 100 : 1),
        });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ estado

  /**
   * Três verificações: as cotações (push2), as velas (push2his) e a reserva (Tencent). Um servidor
   * do Eastmoney que falhe (ou esteja a descansar) com o Tencent a responder fica "degraded": a
   * app continua a ter dados, pela reserva.
   */
  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const index = cnInstrument('SSE:000001')!;
    const check = (id: string, label: string, fo: Failover<Source>, run: () => Promise<unknown>) =>
      timedCheck({ id, provider: 'eastmoney', label }, async () => {
        try {
          await run();
          fo.markUp('eastmoney');
        } catch (err) {
          if (!(err instanceof EastmoneyRestingError)) fo.markDown('eastmoney', err);
          throw err;
        }
      });
    const [quotes, bars, backup] = await Promise.all([
      check('eastmoney.quotes', 'Eastmoney cotações (push2)', this.failover.quotes, () => this.eastQuotes([index], undefined, PROBE_TIMEOUT_MS)),
      check('eastmoney.bars', 'Eastmoney velas (push2his)', this.failover.bars, () => this.klines(index, 101, '20500101', 1, undefined, PROBE_TIMEOUT_MS)),
      timedCheck({ id: 'tencent.backup', provider: 'eastmoney', label: 'Tencent (reserva do Eastmoney)' }, async () => {
        const got = await this.tencent.quotes([index], timeoutSignal(PROBE_TIMEOUT_MS));
        if (!got.length) return { status: 'degraded', error: 'Resposta sem preço' };
        return {};
      }),
    ]);
    const backupUp = backup.status === 'online';
    for (const c of [quotes, bars, backup]) {
      // As páginas de erro do nginx não interessam na página de estado.
      if (c.error) c.error = c.error.replace(/\s*<[\s\S]*$/, '');
      if (c !== backup && c.status === 'offline' && backupUp) {
        c.status = 'degraded';
        c.error = `${c.error || 'Sem resposta'} — a servir pelo Tencent`;
      }
    }
    return [quotes, bars, backup];
  }

  close(): void {
    for (const poller of [...this.pollers.values()]) poller.stop();
    this.pollers.clear();
    this.watched.clear();
    this.lastQuotes.clear();
    this.listAbort?.abort(new Error('Fonte fechada'));
  }
}

/** Lê as velas do Eastmoney: "2026-10-29 09:35,abertura,fecho,máximo,mínimo,volume". */
export function eastBars(inst: CnInstrument, lines: string[], klt: number): Bar[] {
  // As ações A (e os índices de Xangai e Shenzhen) vêm em lotes de 100.
  const lot = inst.mainland ? 100 : 1;
  const out: Bar[] = [];
  for (const line of lines) {
    const f = line.split(',');
    if (f.length < 6) continue;
    const [o, c, h, l, v] = f.slice(1, 6).map(Number);
    if (![o, c, h, l].every(Number.isFinite)) continue;
    // Os minutos vêm datados pelo fim, em hora de Pequim; os dias pela data; as semanas pelo
    // último dia de negociação (fica a segunda-feira, como nas outras fontes).
    const time = klt >= 101 ? periodTime(parseDay(f[0]), klt === 102) : parseLocalMinute(f[0]) - klt * 60;
    if (!Number.isFinite(time)) continue;
    const bar = { time, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v * lot : 0 };
    const last = out[out.length - 1];
    if (last && last.time >= time) {
      if (last.time === time) out[out.length - 1] = bar;
      continue;
    }
    out.push(bar);
  }
  return out;
}

/** Um símbolo de uma linha do clist. */
function listRow(row: { f1?: unknown; f2?: unknown; f12?: unknown; f13?: unknown; f14?: unknown }, part: ListPart): MarketSymbol | null {
  const code = typeof row.f12 === 'string' ? row.f12 : null;
  if (!code) return null;
  // Sem preço ("-"): retirada da bolsa ou ainda por cotar.
  if (num(row.f2) === undefined) return null;
  const ex = part === 'hk' ? 'HKEX' : row.f13 === 1 ? 'SSE' : row.f13 === 0 ? 'SZSE' : null;
  if (!ex) return null;
  const inst = cnInstrument(`${ex}:${code}`);
  if (!inst) return null;
  if (part === 'funds') inst.kind = 'fund';
  else if (inst.kind === 'index') return null;
  const decimals = num(row.f1);
  const precision = decimals !== undefined && decimals >= 0 && decimals <= 6 ? decimals : inst.precision;
  return cnSymbol(inst, typeof row.f14 === 'string' ? row.f14 : undefined, precision);
}
