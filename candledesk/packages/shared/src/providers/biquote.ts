import { bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { SymbolCatalog, type CatalogOptions } from './catalog';
import { HttpError, requestJson, type FetchFn } from './http';
import { CME_DAY, isCurrency, isMetalPair, LONDON_1AM, mergeByTime, tradingDay, weekOfDay, type DayRule } from './oanda';
import { decimalsOf, delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { connectHub, hubHandshake } from './signalr';

/**
 * O Biquote (biquote.io) pela API REST e pelo hub SignalR, sem chave. Baseado no OpenBar (MIT):
 * os preços médios de um feed de corretora MT5, mas só os pares de forex, os índices e as
 * matérias-primas (as moedas digitais e as ações ficam para as fontes que as negoceiam), sem
 * as repetições dos feeds turcos (_HRM, _HKN) nem os contratos alavancados (USTEC_X100).
 * Nomes com o prefixo BIQUOTE: (BIQUOTE:XAUUSD); aceitam-se também os do OpenBar (Biquote:,
 * BQ:). O volume de uma vela é o número de ticks.
 *
 * O Biquote só guarda janelas curtas: ~5 h de 1 min, 1 dia de 5 min, 2 de 15 min, 4 de 30 min,
 * ~9 dias de 1 h, ~40 dias de 4 h e ~500 dias. 3 min, 2 h e semanas juntam-se a partir dos que
 * tem. Os dias dos metais, índices e petróleo fazem-se com as horas, a contar da abertura da
 * sessão (18:00 em Nova Iorque; Brent e metais da LME à 01:00 em Londres); os mais antigos
 * ficam os dias do Biquote (meia-noite UTC). O tempo real vem do hub; a REST só é consultada
 * (de 5 em 5 s) enquanto o hub está em baixo: o Biquote pede para não ser consultado.
 */

export const BIQUOTE_PREFIX = 'BIQUOTE:';
const PREFIXES = [BIQUOTE_PREFIX, 'Biquote:', 'BQ:'];

const BASE = 'https://biquote.io';
const HUB = `${BASE}/hubs/tick`;
const PAGE = 500; // velas por pedido (mais do que as janelas guardam)
const MAX_REQUESTS = 4;
const REST_MS = 5000; // a REST só enquanto o hub está em baixo
const FRESH_S = 120; // um preço mais velho do que isto é um mercado fechado a repetir o último
const LATEST_CHUNK = 50;
const DAY = 86400;
const WEEK = 604800;

const KINDS: Record<string, string> = { Forex: 'forex', Index: 'index', Commodity: 'commodity' };
/** Os feeds turcos que repetem os mesmos contratos com _HRM ou _HKN no nome. */
const REPEATS = new Set(['haremaltin', 'hakandoviz']);
/** Um múltiplo do contrato anterior (USTEC_X100, US30_X10). */
const isLevered = (name: string) => /_X\d+$/.test(name);

/** Os índices do feed (horário da CME, como os metais). */
const INDICES = ['AUS200', 'DE30', 'FR40', 'HK50', 'JP225', 'STOXX50', 'UK100', 'US30', 'US500', 'USTEC'];
const CME_ENERGY = new Set(['USOIL', 'XNGUSD']);
const LME = new Set(['XCUUSD', 'XALUSD', 'XZNUSD', 'XPBUSD', 'XNIUSD']);

/** As regras do dia de um mercado do Biquote; `null` = os dias do Biquote (meia-noite UTC). */
export function biquoteDayRule(code: string): DayRule | null {
  if (isMetalPair(code) || CME_ENERGY.has(code)) return CME_DAY;
  if (INDICES.some((i) => code === i || code.startsWith(`${i}_`))) return CME_DAY;
  if (code === 'UKOIL' || LME.has(code)) return LONDON_1AM;
  return null;
}

/** Um mercado de /api/symbols, só com o que se usa. */
export interface BiquoteInfo {
  name: string;
  description?: string;
  type?: string;
  source?: string;
  tickSize?: number;
  digits?: number;
  currency?: string;
}

/** Os mais procurados primeiro. */
const RANK = new Map(
  ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'XAGUSD', 'US500', 'USTEC', 'US30', 'DE30', 'UK100', 'USOIL', 'UKOIL', 'DXY', 'AUDUSD', 'USDCHF', 'USDCAD', 'NZDUSD', 'EURGBP', 'EURJPY', 'GBPJPY'].map(
    (k, i) => [k, i],
  ),
);

export function biquoteSymbol(s: BiquoteInfo): MarketSymbol | null {
  const type = KINDS[s.type ?? ''];
  if (!s.name || !type || REPEATS.has(s.source ?? '') || isLevered(s.name)) return null;
  const quote = s.name.length === 6 && isCurrency(s.name.slice(3)) ? s.name.slice(3) : (s.currency || 'USD').toUpperCase();
  const precision = typeof s.digits === 'number' && s.digits >= 0 ? s.digits : decimalsOf(s.tickSize ? String(s.tickSize) : undefined, 2);
  return {
    symbol: BIQUOTE_PREFIX + s.name,
    name: s.description || s.name,
    exchange: 'Biquote',
    type,
    precision,
    currency: quote,
    timezone: 'Etc/UTC',
    provider: 'biquote',
  };
}

/** A lista de /api/symbols como a nossa: só forex, índices e matérias-primas. */
export function biquoteSymbols(list: BiquoteInfo[]): MarketSymbol[] {
  const out = new Map<string, MarketSymbol>();
  for (const s of list) {
    const m = biquoteSymbol(s);
    if (m && !out.has(m.symbol)) out.set(m.symbol, m);
  }
  const code = (m: MarketSymbol) => m.symbol.slice(BIQUOTE_PREFIX.length);
  return [...out.values()].sort((a, b) => {
    const ra = RANK.get(code(a)) ?? 1000;
    const rb = RANK.get(code(b)) ?? 1000;
    return ra - rb || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);
  });
}

/** A lista de recurso (sem rede). */
export const BIQUOTE_SYMBOLS: MarketSymbol[] = biquoteSymbols(
  (
    [
      ['EURUSD', 'Euro / US Dollar', 'Forex', 5],
      ['GBPUSD', 'Great Britain Pound / US Dollar', 'Forex', 5],
      ['USDJPY', 'US Dollar / Japanese Yen', 'Forex', 3],
      ['AUDUSD', 'Australian Dollar / US Dollar', 'Forex', 5],
      ['USDCHF', 'US Dollar / Swiss Franc', 'Forex', 5],
      ['USDCAD', 'US Dollar / Canadian Dollar', 'Forex', 5],
      ['XAUUSD', 'Gold / US Dollar', 'Commodity', 2],
      ['XAGUSD', 'Silver / US Dollar', 'Commodity', 3],
      ['USOIL', 'Crude Oil', 'Commodity', 2],
      ['UKOIL', 'Crude Oil Brent', 'Commodity', 2],
      ['US500', 'US SPX 500 Index', 'Index', 2],
      ['USTEC', 'US Tech 100 Index', 'Index', 2],
      ['US30', 'US Wall Street 30 Index', 'Index', 2],
      ['DE30', 'Germany 30 Index', 'Index', 2],
      ['UK100', 'UK 100 Index', 'Index', 2],
      ['DXY', 'US Dollar Index', 'Index', 2],
    ] as const
  ).map(([name, description, type, digits]) => ({ name, description, type, digits, source: 'Broker 1' })),
);

/** O código do Biquote (XAUUSD) de um símbolo nosso. */
export function biquoteCode(symbol: string): string {
  for (const p of PREFIXES) if (symbol.startsWith(p)) return symbol.slice(p.length);
  return symbol;
}

interface OhlcBar {
  openTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  tickVolume?: number;
}

/** As velas de uma resposta de /ohlc, das mais antigas para as mais novas (a mais nova, em aberto, vem primeiro). */
export function parseBiquoteOhlc(body: { bars?: OhlcBar[]; message?: string }): Bar[] {
  if (body.message) throw new Error(`Biquote: ${body.message}`);
  const out: Bar[] = [];
  for (const b of body.bars ?? []) {
    const time = Date.parse(b.openTime) / 1000;
    if (!Number.isFinite(time) || !Number.isFinite(b.close)) continue;
    // O forex e os CFD não têm volume negociado, só ticks.
    out.push({ time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || b.tickVolume || 0 });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Um tick de /api/latest ou do hub. */
export interface BiquoteTick {
  symbol: string;
  bid?: number;
  ask?: number;
  mid?: number;
  high?: number;
  low?: number;
  dayDiffPercent?: number;
  timestamp?: string;
}

export const tickPrice = (t: BiquoteTick): number => (t.mid && t.mid > 0 ? t.mid : ((t.bid ?? 0) + (t.ask ?? 0)) / 2);

/** A cotação de um tick: o preço médio e, pela variação do dia, onde o dia abriu. */
export function tickQuote(symbol: string, t: BiquoteTick): Quote | null {
  const last = tickPrice(t);
  if (!(last > 0)) return null;
  const pct = t.dayDiffPercent ?? 0;
  const open = pct ? last / (1 + pct / 100) : undefined;
  return {
    symbol,
    last,
    change: open ? last - open : 0,
    changePct: pct,
    open,
    high: t.high || undefined,
    low: t.low || undefined,
  };
}

/** Intervalo nosso → o do Biquote de onde se faz. */
const NATIVE: Record<number, [string, number]> = {
  60: ['1m', 60],
  180: ['1m', 60],
  300: ['5m', 300],
  900: ['15m', 900],
  1800: ['30m', 1800],
  3600: ['1h', 3600],
  7200: ['1h', 3600],
  14400: ['4h', 14400],
  86400: ['1d', DAY],
  604800: ['1d', DAY],
};

export function biquoteInterval(tf: number): [string, number] {
  const n = NATIVE[tf];
  if (!n) throw new Error(`Intervalo não suportado pelo Biquote: ${tf} s`);
  return n;
}

export interface BiquoteOptions {
  /** Uma lista fixa: não se pede a lista ao Biquote. */
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch`, outro `WebSocket` e outro relógio (ms). */
  fetch?: FetchFn;
  WebSocket?: typeof WebSocket;
  now?: () => number;
  /** De quanto em quanto tempo se consulta a REST com o hub em baixo, em ms. */
  restMs?: number;
  /** Outro endereço da API (para os testes). */
  base?: string;
  catalog?: CatalogOptions;
}

export class BiquoteProvider implements MarketProvider {
  readonly id = 'biquote' as const;
  readonly name = 'Biquote';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: FetchFn;
  private WS: typeof WebSocket;
  private now: () => number;
  private restMs: number;
  private base: string;
  private stops = new Set<() => void>();

  constructor(options: BiquoteOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.now = options.now ?? Date.now;
    this.restMs = options.restMs ?? REST_MS;
    this.base = options.base ?? BASE;
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      [fixed ? { load: async () => fixed, fallback: fixed } : { load: (signal) => this.list(signal), fallback: BIQUOTE_SYMBOLS }],
      options.catalog,
    );
  }

  /** Os pares de forex, índices e matérias-primas cotados na última semana (guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return PREFIXES.some((p) => symbol.startsWith(p));
  }

  private get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return requestJson<T>(this.base + path, { fetch: this.fetchFn, headers: { Accept: 'application/json' }, signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal) });
  }

  private async list(signal?: AbortSignal): Promise<MarketSymbol[]> {
    return biquoteSymbols(await this.get<BiquoteInfo[]>('/api/symbols?quotedWithinDays=7', signal));
  }

  /** Até `limit` velas de `interval` que abrem antes de `to` (exclusivo, s). */
  private async ohlc(code: string, interval: string, limit: number, to: number, signal?: AbortSignal): Promise<Bar[]> {
    const q = new URLSearchParams({ interval, limit: String(limit), to: new Date((to - 1) * 1000).toISOString().replace('.000Z', 'Z') });
    const body = await this.get<{ bars?: OhlcBar[]; message?: string }>(`/api/${encodeURIComponent(code)}/ohlc?${q}`, signal);
    return parseBiquoteOhlc(body).filter((b) => b.time < to);
  }

  /**
   * Velas de `interval` (duração `base`) até haver `need` períodos de `timeOf`, a recuar de `to`.
   * Uma página incompleta é o fim da janela que o Biquote guarda.
   */
  private async collect(
    code: string,
    interval: string,
    to: number,
    need: (bars: Bar[]) => boolean,
    signal?: AbortSignal,
  ): Promise<{ base: Bar[]; noMore: boolean }> {
    let base: Bar[] = [];
    let cursor = to;
    let noMore = false;
    for (let i = 0; i < MAX_REQUESTS; i++) {
      const page = await this.ohlc(code, interval, PAGE, cursor, signal);
      if (page.length < PAGE) noMore = true;
      if (page.length) {
        base = [...page, ...base];
        cursor = page[0].time;
      }
      if (noMore || need(base)) break;
    }
    return { base, noMore };
  }

  /** Os dias: os do Biquote, ou os de uma sessão feitos com as horas e, antes delas, os do Biquote. */
  private async days(code: string, to: number, count: number, signal?: AbortSignal): Promise<{ bars: Bar[]; noMore: boolean }> {
    const rule = biquoteDayRule(code);
    // Os dias do Biquote têm um domingo com só a primeira hora da semana: junta-se à segunda.
    const native = async (before: number, enough: (n: number) => boolean) => {
      const r = await this.collect(code, '1d', before, (b) => enough(b.length - 1), signal);
      return { bars: mergeByTime(r.base, (t) => (new Date(t * 1000).getUTCDay() === 0 ? t + DAY : t)).filter((b) => b.time < before), noMore: r.noMore };
    };
    if (rule) {
      const hours = await this.collect(code, '1h', to + DAY, () => false, signal);
      let recent = mergeByTime(hours.base, (t) => tradingDay(t, rule)).filter((b) => b.time < to);
      // O primeiro dia das horas pode estar cortado pelo início da janela.
      recent = recent.slice(1);
      if (recent.length >= count) return { bars: recent, noMore: false };
      const before = recent.length ? recent[0].time : to;
      const old = await native(before, (n) => n + recent.length >= count);
      return { bars: [...old.bars, ...recent], noMore: old.noMore };
    }
    return native(to, (n) => n >= count);
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const [interval, base] = biquoteInterval(query.tf);
    const code = biquoteCode(query.symbol);
    let bars: Bar[];
    let noMore: boolean;
    if (query.tf === WEEK) {
      const r = await this.days(code, query.to, query.countBack * 5 + 5, signal);
      bars = mergeByTime(r.bars, weekOfDay);
      noMore = r.noMore;
      if (!noMore && bars.length) bars = bars.slice(1);
    } else if (query.tf === DAY) {
      ({ bars, noMore } = await this.days(code, query.to, query.countBack, signal));
    } else {
      const ratio = query.tf / base;
      const derived = ratio > 1;
      const group = (b: Bar[]) => (derived ? mergeByTime(b, (t) => bucketStart(t, query.tf)) : b);
      const r = await this.collect(code, interval, query.to, (b) => group(b).length > query.countBack, signal);
      bars = group(r.base);
      noMore = r.noMore;
      // O período mais antigo pode estar cortado.
      if (derived && bars.length && r.base[0].time !== bars[0].time) bars = bars.slice(1);
    }
    const block = sliceBefore(bars, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  /** A vela de `tf` que contém `t`. */
  private barTime(code: string, t: number, tf: number): number {
    if (tf < DAY) return bucketStart(t, tf);
    const rule = biquoteDayRule(code);
    const day = rule ? tradingDay(t, rule) : bucketStart(t, DAY);
    return tf === WEEK ? weekOfDay(day) : day;
  }

  private track(stop: () => void): () => void {
    this.stops.add(stop);
    return () => {
      this.stops.delete(stop);
      stop();
    };
  }

  /** Os últimos ticks pela REST (o recurso do hub). */
  private async latest(codes: string[], signal?: AbortSignal): Promise<BiquoteTick[]> {
    const out: BiquoteTick[] = [];
    for (let i = 0; i < codes.length; i += LATEST_CHUNK) {
      const q = new URLSearchParams();
      for (const c of codes.slice(i, i + LATEST_CHUNK)) q.append('symbols', c);
      const r = await this.get<Record<string, BiquoteTick>>(`/api/latest?${q}`, signal);
      for (const t of Object.values(r ?? {})) if (t && t.symbol) out.push(t);
    }
    return out;
  }

  /**
   * A vela em curso pelos ticks do hub: cada tick é o fecho, mexe no máximo e no mínimo e conta
   * um no volume; o primeiro tick de outro período abre a vela seguinte. Ticks com mais de 2 min
   * (um mercado fechado a repetir o último preço) não contam. Com o hub em baixo, a vela do
   * Biquote pela REST de 5 em 5 s.
   */
  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    biquoteInterval(tf);
    const code = biquoteCode(symbol);
    const stop = new AbortController();
    let cur: Bar | null = null;
    const emit = () => {
      if (cur && !stop.signal.aborted) onBar({ ...cur });
    };
    /** As velas mais recentes pela REST. */
    const seed = async () => {
      try {
        const nowSec = this.now() / 1000;
        const block = await this.bars({ symbol, tf, to: this.barTime(code, nowSec, tf) + tf, countBack: 2 }, stop.signal);
        for (const b of block.bars) {
          if (cur && b.time < cur.time) continue;
          // A vela do Biquote tem todos os ticks; a nossa só os que vimos: fica a dele.
          cur = { ...b, volume: cur && cur.time === b.time ? Math.max(cur.volume, b.volume) : b.volume };
          emit();
        }
      } catch {
        /* sem a vela em curso: começa no primeiro tick */
      }
    };

    const hub = connectHub({
      WS: this.WS,
      fetch: this.fetchFn,
      url: this.base === BASE ? HUB : `${this.base}/hubs/tick`,
      subscribe: () => [['Subscribe', [code]]],
      onInvoke: (target, args) => {
        if (target !== 'ReceiveTick') return;
        const t = args[0] as BiquoteTick | undefined;
        if (!t || t.symbol !== code) return;
        const p = tickPrice(t);
        if (!(p > 0)) return;
        const nowSec = this.now() / 1000;
        const at = t.timestamp ? Date.parse(t.timestamp) / 1000 : nowSec;
        if (!Number.isFinite(at) || nowSec - at > FRESH_S) return; // um preço morto repetido
        const k = this.barTime(code, at, tf);
        if (cur && k < cur.time) return;
        if (!cur || k > cur.time) cur = { time: k, open: p, high: p, low: p, close: p, volume: 0 };
        if (p > cur.high) cur.high = p;
        if (p < cur.low) cur.low = p;
        cur.close = p;
        cur.volume++;
        emit();
      },
      onReconnect: () => {
        onResync?.();
        void seed();
      },
    });

    const floor = async () => {
      await seed();
      while (!stop.signal.aborted) {
        await delay(this.restMs, stop.signal).catch(() => undefined);
        if (!stop.signal.aborted && !hub.up()) await seed();
      }
    };
    void floor();

    return this.track(() => {
      stop.abort();
      hub.stop();
    });
  }

  /** As cotações pelos ticks do hub; a REST logo ao início e, com o hub em baixo, de 5 em 5 s. */
  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    if (!mine.length) return () => {};
    const ours = new Map(mine.map((s) => [biquoteCode(s), s]));
    const codes = [...ours.keys()];
    const stop = new AbortController();
    const deliver = (t: BiquoteTick) => {
      const symbol = ours.get(t.symbol);
      const q = symbol ? tickQuote(symbol, t) : null;
      if (q && !stop.signal.aborted) onQuote(q);
    };
    const hub = connectHub({
      WS: this.WS,
      fetch: this.fetchFn,
      url: this.base === BASE ? HUB : `${this.base}/hubs/tick`,
      subscribe: () => [['Subscribe', codes]],
      onInvoke: (target, args) => {
        if (target === 'ReceiveTick' && args[0]) deliver(args[0] as BiquoteTick);
      },
    });
    const poll = async () => {
      for (let first = true; !stop.signal.aborted; first = false) {
        if (first || !hub.up()) {
          try {
            for (const t of await this.latest(codes, stop.signal)) deliver(t);
          } catch {
            /* tenta-se na próxima ronda */
          }
        }
        await delay(this.restMs, stop.signal).catch(() => undefined);
      }
    };
    void poll();
    return this.track(() => {
      stop.abort();
      hub.stop();
    });
  }

  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'biquote.rest', provider: 'biquote', label: 'Biquote REST' }, async () => {
      try {
        const r = await requestJson<Record<string, BiquoteTick>>(`${this.base}/api/latest?symbols=EURUSD`, {
          fetch: this.fetchFn,
          signal: timeoutSignal(PROBE_TIMEOUT_MS),
        });
        if (!r?.EURUSD || !(tickPrice(r.EURUSD) > 0)) return { status: 'degraded', httpStatus: 200, error: 'Resposta inesperada' };
        return { httpStatus: 200 };
      } catch (err) {
        if (err instanceof HttpError) return { status: 'offline', latencyMs: null, httpStatus: err.status, error: err.message };
        throw err;
      }
    });
    const ws = timedCheck({ id: 'biquote.ws', provider: 'biquote', label: 'Biquote WebSocket' }, () =>
      hubHandshake(this.WS, this.fetchFn, this.base === BASE ? HUB : `${this.base}/hubs/tick`, PROBE_TIMEOUT_MS),
    );
    return Promise.all([rest, ws]);
  }

  close(): void {
    for (const stop of [...this.stops]) stop();
    this.stops.clear();
  }
}
