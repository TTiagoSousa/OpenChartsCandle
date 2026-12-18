import { bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider } from './provider';

/**
 * O Yahoo Finance pela API pública dos gráficos (/v8/finance/chart), sem chave: ações, índices,
 * forex e futuros. Não há WebSocket: o tempo real é por consulta periódica (uma por símbolo e
 * intervalo, partilhada por todos os gráficos que a pedem). Os intervalos que o Yahoo não tem
 * (3 min, 2 h, 4 h) juntam-se a partir dos que tem, a contar da abertura de cada sessão, como
 * no TradingView. O Yahoo só guarda 30 dias de velas de 1 min, 60 dias de 5/15/30 min e
 * 730 dias de 1 h; dias e semanas vão até ao início da cotação.
 */

const sym = (
  symbol: string,
  name: string,
  type: string,
  exchange: string,
  precision: number,
  timezone = 'America/New_York',
  currency = 'USD',
): MarketSymbol => ({ symbol, name, type, exchange, precision, currency, timezone, provider: 'yahoo' });

export const YAHOO_SYMBOLS: MarketSymbol[] = [
  sym('AAPL', 'Apple Inc.', 'stock', 'NASDAQ', 2),
  sym('MSFT', 'Microsoft Corporation', 'stock', 'NASDAQ', 2),
  sym('NVDA', 'NVIDIA Corporation', 'stock', 'NASDAQ', 2),
  sym('TSLA', 'Tesla, Inc.', 'stock', 'NASDAQ', 2),
  sym('SPY', 'SPDR S&P 500 ETF Trust', 'stock', 'NYSE Arca', 2),
  sym('QQQ', 'Invesco QQQ Trust', 'stock', 'NASDAQ', 2),
  sym('^GSPC', 'S&P 500', 'index', 'SP', 2),
  sym('^IXIC', 'NASDAQ Composite', 'index', 'NASDAQ', 2),
  sym('EURUSD=X', 'EUR / USD', 'forex', 'FX', 5, 'Europe/London'),
  sym('GC=F', 'Ouro (futuros)', 'commodity', 'COMEX', 2),
];

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
/** Um navegador de secretária comum: sem isto o Yahoo responde muitas vezes 429. */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DAY = 86400;
const WEEK = 604800;
const PAGE_DELAY_MS = 250; // entre janelas de histórico
const POLL_MS = 5000;
const IDLE_POLL_MS = 30_000; // mercado fechado (nada mudou há um minuto)
const MAX_WINDOWS = 12;

/** Como servir um intervalo nosso com o que o Yahoo tem. */
export interface YahooPlan {
  /** O intervalo do Yahoo que se pede. */
  interval: string;
  /** A duração das velas do Yahoo, em segundos. */
  base: number;
  /** Juntam-se velas do Yahoo para fazer as nossas? */
  derived: boolean;
  /** Quantos dias para trás o Yahoo guarda (null = tudo). */
  maxDays: number | null;
  /** O maior intervalo de tempo que se pode pedir de uma vez, em dias (null = sem limite). */
  maxSpanDays: number | null;
}

const plan = (interval: string, base: number, tf: number, maxDays: number | null, maxSpanDays: number | null): YahooPlan => ({
  interval,
  base,
  derived: base !== tf,
  maxDays,
  maxSpanDays,
});

const PLANS: Record<number, YahooPlan> = {
  60: plan('1m', 60, 60, 30, 7),
  180: plan('1m', 60, 180, 30, 7),
  300: plan('5m', 300, 300, 60, 60),
  900: plan('15m', 900, 900, 60, 60),
  1800: plan('30m', 1800, 1800, 60, 60),
  3600: plan('60m', 3600, 3600, 730, 730),
  7200: plan('60m', 3600, 7200, 730, 730),
  14400: plan('60m', 3600, 14400, 730, 730),
  86400: plan('1d', DAY, DAY, null, null),
  // As semanas fazem-se com os dias: o 1wk do Yahoo traz a semana em curso cortada ao pedido.
  604800: plan('1d', DAY, WEEK, null, null),
};

/** O plano do Yahoo para um intervalo nosso (em segundos). */
export function yahooPlan(tf: number): YahooPlan {
  const p = PLANS[tf];
  if (!p) throw new Error(`Intervalo não suportado pelo Yahoo: ${tf} s`);
  return p;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** O dia local (no fuso `timezone`) de `t`, como meia-noite UTC desse dia, em segundos. */
export function localDay(t: number, timezone: string): number {
  let format = dayFormats.get(timezone);
  if (!format) {
    const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
    try {
      format = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: timezone });
    } catch {
      format = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' });
    }
    dayFormats.set(timezone, format);
  }
  const parts = format.formatToParts(new Date(t * 1000));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day')) / 1000;
}

/** Junta a `into` uma vela seguinte do mesmo período (`b` é a mais recente). */
function merge(into: Bar, b: Bar): void {
  if (b.high > into.high) into.high = b.high;
  if (b.low < into.low) into.low = b.low;
  into.close = b.close;
  into.volume += b.volume;
}

/**
 * Acerta as horas das velas do Yahoo. Nas intradiárias, a última traz muitas vezes a hora da
 * última cotação (15:59:58) em vez do início do período: alinha-se pela grelha de `alignRef`
 * (uma hora de início de vela conhecida). Os dias passam a meia-noite UTC do dia local (o Yahoo
 * dá a hora de abertura da sessão). O ponto que o Yahoo acrescenta no fecho da sessão (16:00 em
 * Nova Iorque, `sessionEnds`) junta-se à última vela em vez de fazer uma vela sozinho.
 */
export function normalizeYahoo(raw: Bar[], plan: YahooPlan, timezone: string, alignRef?: number, sessionEnds?: Set<number>): Bar[] {
  const out: Bar[] = [];
  const ref = alignRef ?? raw[0]?.time ?? 0;
  for (const r of raw) {
    let time: number;
    const prev = out[out.length - 1];
    if (plan.base < DAY && sessionEnds?.has(r.time)) {
      if (!prev) continue;
      time = prev.time;
    } else if (plan.base < DAY) time = r.time - ((((r.time - ref) % plan.base) + plan.base) % plan.base);
    else time = localDay(r.time, timezone);
    if (prev && prev.time === time) {
      // É a mesma vela outra vez (o ponto final do Yahoo repete a vela em curso, ou o dia de
      // hoje dentro da semana): os volumes não se somam.
      if (r.high > prev.high) prev.high = r.high;
      if (r.low < prev.low) prev.low = r.low;
      prev.close = r.close;
      prev.volume = Math.max(prev.volume, r.volume);
    }
    else if (prev && prev.time > time) continue; // fora de ordem: ignora
    else out.push({ ...r, time });
  }
  return out;
}

/** Onde começa a sessão (o dia local) em curso, para juntar velas a partir da abertura. */
export interface SessionAnchor {
  day: number;
  start: number;
}

/**
 * Junta velas intradiárias em velas de `tf` segundos a contar da primeira vela de cada dia local
 * (a abertura da sessão: 9:30, 13:30, 17:30 em Nova Iorque para 4 h). `anchor` continua um dia
 * já começado (nas consultas em tempo real, que só pedem as velas mais recentes).
 */
export function sessionAggregate(bars: Bar[], tf: number, timezone: string, anchor?: SessionAnchor): { bars: Bar[]; anchor?: SessionAnchor } {
  const out: Bar[] = [];
  let a = anchor;
  const days = new Map<number, number>(); // cache: 15 min → dia local (há fusos com :30 e :45)
  for (const b of bars) {
    const slot = Math.floor(b.time / 900);
    let day = days.get(slot);
    if (day === undefined) {
      day = localDay(b.time, timezone);
      days.set(slot, day);
    }
    if (!a || a.day !== day) a = { day, start: b.time };
    const time = a.start + Math.floor((b.time - a.start) / tf) * tf;
    const cur = out[out.length - 1];
    if (cur && cur.time === time) merge(cur, b);
    else out.push({ ...b, time });
  }
  return { bars: out, anchor: a };
}

/** A segunda-feira da semana de um dia (um domingo, que no forex abre a semana, conta para a seguinte). */
export const weekOf = (day: number): number => bucketStart(day + DAY, WEEK);

/**
 * As nossas velas a partir das do Yahoo já normalizadas: semanas a partir dos dias, os
 * intervalos intradiários em falta a partir da abertura de cada sessão.
 */
export function deriveYahoo(bars: Bar[], tf: number, timezone: string, anchor?: SessionAnchor): { bars: Bar[]; anchor?: SessionAnchor } {
  if (tf !== WEEK) return sessionAggregate(bars, tf, timezone, anchor);
  const out: Bar[] = [];
  for (const b of bars) {
    const time = weekOf(b.time);
    const cur = out[out.length - 1];
    if (cur && cur.time === time) merge(cur, b);
    else out.push({ ...b, time });
  }
  return { bars: out };
}

interface ChartMeta {
  currency?: string;
  symbol?: string;
  exchangeName?: string;
  instrumentType?: string;
  firstTradeDate?: number | null;
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  exchangeTimezoneName?: string;
  /** As sessões de cada dia pedido: [[{ start, end }], …]. */
  tradingPeriods?: unknown;
}

/** Os instantes de fecho das sessões que vêm na resposta. */
function sessionEnds(meta: ChartMeta): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof (v as { end?: unknown }).end === 'number') out.add((v as { end: number }).end);
  };
  walk(meta.tradingPeriods);
  return out;
}

interface ChartResult {
  meta: ChartMeta;
  timestamp?: number[];
  indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] };
}

/** As velas de uma resposta do Yahoo, sem os buracos (o Yahoo põe null nos minutos sem negócio). */
function rawBars(r: ChartResult): Bar[] {
  const ts = r.timestamp ?? [];
  const q = r.indicators?.quote?.[0];
  if (!q) return [];
  const out: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const open = q.open?.[i];
    const high = q.high?.[i];
    const low = q.low?.[i];
    const close = q.close?.[i];
    if (open == null || high == null || low == null || close == null) continue;
    out.push({ time: ts[i], open, high, low, close, volume: q.volume?.[i] ?? 0 });
  }
  return out;
}

interface Listener<T> {
  onValue: (value: T) => void;
  onResync?: () => void;
}

/**
 * Uma consulta periódica partilhada: corre enquanto houver alguém à escuta, abranda quando
 * nada muda (mercado fechado) e quando falha, e avisa com `onResync` quando volta depois de
 * falhas seguidas (o gráfico pede o que faltou).
 */
class Poller<T> {
  private listeners = new Set<Listener<T>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unchanged = 0;
  private failures = 0;
  private latest: T | undefined;

  constructor(
    private readonly tick: () => Promise<T[]>,
    private readonly everyMs: number,
    private readonly idleMs: number,
    private readonly onIdle: () => void,
  ) {}

  add(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    if (this.latest !== undefined) listener.onValue(this.latest);
    if (this.listeners.size === 1) this.schedule(0);
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (!this.listeners.size) this.stop();
    };
  }

  stop(): void {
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
      if (values.length) {
        this.unchanged = 0;
        this.latest = values[values.length - 1];
        for (const v of values) for (const l of this.listeners) l.onValue(v);
      } else {
        this.unchanged++;
      }
    } catch {
      this.failures++;
    }
    if (!this.listeners.size) return;
    const wait = this.failures
      ? Math.min(60_000, this.everyMs * 2 ** this.failures)
      : this.unchanged >= Math.ceil(60_000 / this.everyMs)
        ? this.idleMs
        : this.everyMs;
    this.schedule(wait);
  }
}

const sameBar = (a: Bar, b: Bar) =>
  a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

export interface YahooOptions {
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` e outro relógio (ms). */
  fetch?: typeof fetch;
  now?: () => number;
  /** De quanto em quanto tempo se consulta o Yahoo em tempo real, em ms. */
  pollMs?: number;
  idlePollMs?: number;
  /** Espera entre janelas de histórico, em ms. */
  pageDelayMs?: number;
}

export class YahooProvider implements MarketProvider {
  readonly id = 'yahoo' as const;
  readonly name = 'Yahoo Finance';
  readonly needsKey = false;
  private list: MarketSymbol[];
  private fetchFn: typeof fetch;
  private now: () => number;
  private pollMs: number;
  private idlePollMs: number;
  private pageDelay: number;
  private hostIndex = 0;
  /** O que se aprendeu de cada símbolo nas respostas: fuso e início da cotação. */
  private meta = new Map<string, { timezone?: string; firstTrade?: number }>();
  private pollers = new Map<string, { stop(): void }>();

  constructor(options: YahooOptions = {}) {
    this.list = options.symbols ?? YAHOO_SYMBOLS;
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.idlePollMs = options.idlePollMs ?? IDLE_POLL_MS;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  async symbols(): Promise<MarketSymbol[]> {
    return this.list;
  }

  private nowSec(): number {
    return Math.floor(this.now() / 1000);
  }

  private timezone(symbol: string): string {
    return this.list.find((s) => s.symbol === symbol)?.timezone ?? this.meta.get(symbol)?.timezone ?? 'UTC';
  }

  /** Um pedido ao gráfico do Yahoo, a começar pelo host que respondeu da última vez. */
  private async chart(symbol: string, params: string, signal?: AbortSignal, host?: number): Promise<ChartResult> {
    const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?${params}&includePrePost=false`;
    const hosts = host === undefined ? HOSTS.map((_, n) => (this.hostIndex + n) % HOSTS.length) : [host];
    let lastError: unknown;
    for (const i of hosts) {
      let res: Response;
      try {
        res = await this.fetchFn(HOSTS[i] + path, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(res.status === 429 ? 'O Yahoo limitou os pedidos (HTTP 429)' : `HTTP ${res.status}`);
        continue;
      }
      this.hostIndex = i;
      const body = (await res.json().catch(() => null)) as {
        chart?: { result?: ChartResult[] | null; error?: { code?: string; description?: string } | null };
      } | null;
      const error = body?.chart?.error;
      if (error) {
        if (res.status === 404 || error.code === 'Not Found') throw new Error(`Símbolo desconhecido no Yahoo: ${symbol}`);
        throw new Error(`Yahoo: ${error.description ?? error.code ?? `HTTP ${res.status}`}`);
      }
      const result = body?.chart?.result?.[0];
      if (!res.ok || !result) throw new Error(`Yahoo respondeu HTTP ${res.status}`);
      const m = result.meta ?? {};
      const known = this.meta.get(symbol) ?? {};
      if (m.exchangeTimezoneName) known.timezone = m.exchangeTimezoneName;
      if (typeof m.firstTradeDate === 'number') known.firstTrade = m.firstTradeDate;
      this.meta.set(symbol, known);
      return result;
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Histórico em janelas que vão recuando a partir de `to`, cada uma com o dobro da anterior
   * (até ao máximo do Yahoo por pedido), até ter `countBack` velas ou chegar ao limite do que o
   * Yahoo guarda: aí `noMore`.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const p = yahooPlan(query.tf);
    const symbol = query.symbol;
    const now = this.nowSec();
    // Uma hora de margem: o Yahoo recusa pedidos que toquem no limite dos 30/60/730 dias.
    const limit = () => (p.maxDays ? now - p.maxDays * DAY + 3600 : (this.meta.get(symbol)?.firstTrade ?? 0));
    if (query.to <= limit()) return { bars: [], noMore: true };

    const maxSpan = p.maxSpanDays ? p.maxSpanDays * DAY : Infinity;
    let span = Math.min(maxSpan, query.countBack * query.tf * 1.5 + 4 * DAY);
    let cursor = query.to;
    let alignRef: number | undefined;
    let noMore = false;
    const collected = new Map<number, Bar>();
    let result: Bar[] = [];

    for (let n = 0; n < MAX_WINDOWS; n++) {
      const period1 = Math.max(limit(), cursor - span);
      // Os dias e as semanas mudam de hora ao normalizar: pede-se um dia a mais e filtra-se depois.
      const period2 = p.base >= DAY ? cursor + DAY : cursor;
      const r = await this.chart(symbol, `interval=${p.interval}&period1=${Math.floor(period1)}&period2=${Math.ceil(period2)}`, signal);
      const raw = rawBars(r);
      const ends = sessionEnds(r.meta ?? {});
      alignRef ??= raw.find((b) => !ends.has(b.time))?.time;
      const tz = this.timezone(symbol);
      // As janelas dos dias sobrepõem-se num dia: fica a versão da janela mais recente.
      for (const b of normalizeYahoo(raw, p, tz, alignRef, ends)) if (b.time < query.to && !collected.has(b.time)) collected.set(b.time, b);
      cursor = period1;
      if (cursor <= limit()) noMore = true;

      const sorted = [...collected.values()].sort((a, b) => a.time - b.time);
      if (p.derived) {
        // O dia (ou a semana) mais antigo pode estar cortado a meio: fica para a janela seguinte.
        let base = sorted;
        if (!noMore && sorted.length) {
          const group = (t: number) => (query.tf === WEEK ? weekOf(t) : localDay(t, tz));
          const oldest = group(sorted[0].time);
          base = sorted.filter((b) => group(b.time) !== oldest);
        }
        result = deriveYahoo(base, query.tf, tz).bars;
      } else {
        result = sorted;
      }
      if (noMore || result.length >= query.countBack) break;
      span = Math.min(span * 2, maxSpan);
      await delay(this.pageDelay, signal);
    }

    const block = sliceBefore(result, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  /** A consulta partilhada de `key`, criada por `make` se ainda não existir. */
  private poller<T>(key: string, make: () => () => Promise<T[]>): Poller<T> {
    let poller = this.pollers.get(key) as Poller<T> | undefined; // a chave diz o tipo
    if (!poller) {
      poller = new Poller<T>(make(), this.pollMs, this.idlePollMs, () => this.pollers.delete(key));
      this.pollers.set(key, poller);
    }
    return poller;
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const p = yahooPlan(tf);
    const poller = this.poller<Bar>(`bars|${symbol}|${tf}`, () => {
      let last: Bar | undefined;
      let alignRef: number | undefined;
      let anchor: SessionAnchor | undefined;
      return async () => {
        const now = this.nowSec();
        // A primeira consulta vai mais atrás (fixa a grelha e a abertura da sessão); as seguintes
        // só pedem a vela em curso e a anterior.
        let period1: number;
        if (p.base === DAY) period1 = now - 10 * DAY;
        else if (!last) period1 = now - 4 * DAY;
        else if (p.derived) period1 = last.time;
        else period1 = now - 3 * p.base;
        const r = await this.chart(symbol, `interval=${p.interval}&period1=${period1}&period2=${now + 60}`);
        const raw = rawBars(r);
        if (!raw.length) return [];
        const ends = sessionEnds(r.meta ?? {});
        alignRef ??= raw.find((b) => !ends.has(b.time))?.time;
        const tz = this.timezone(symbol);
        let bars = normalizeYahoo(raw, p, tz, alignRef, ends);
        if (p.derived) {
          const from = last?.time ?? -Infinity;
          const agg = deriveYahoo(
            bars.filter((b) => b.time >= from),
            tf,
            tz,
            last ? anchor : undefined,
          );
          bars = agg.bars;
          anchor = agg.anchor;
        }
        if (!bars.length) return [];
        // A primeira vez só a vela em curso (o histórico já está no gráfico); depois, as que mudaram.
        const prev = last;
        const changed = prev
          ? bars.filter((b) => b.time > prev.time || (b.time === prev.time && !sameBar(b, prev)))
          : [bars[bars.length - 1]];
        if (changed.length) last = { ...changed[changed.length - 1] };
        return changed.map((b) => ({ ...b }));
      };
    });
    return poller.add({ onValue: onBar, onResync });
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = symbols.filter((s) => this.list.some((x) => x.symbol === s));
    const offs = mine.map((symbol) =>
      this.poller<Quote>(`quote|${symbol}`, () => {
        let last: Quote | undefined;
        return async () => {
          const r = await this.chart(symbol, 'interval=1d&range=1d');
          const q = this.quoteFrom(symbol, r);
          if (!q || (last && JSON.stringify(last) === JSON.stringify(q))) return [];
          last = q;
          return [q];
        };
      }).add({ onValue: onQuote }),
    );
    return () => offs.forEach((off) => off());
  }

  /** A cotação a partir do resumo que vem em cada resposta do gráfico. */
  private quoteFrom(symbol: string, r: ChartResult): Quote | null {
    const m = r.meta;
    const last = m.regularMarketPrice;
    if (typeof last !== 'number') return null;
    const prev = m.chartPreviousClose ?? m.previousClose;
    const change = prev ? last - prev : 0;
    const bars = rawBars(r);
    return {
      symbol,
      last,
      change,
      changePct: prev ? (change / prev) * 100 : 0,
      open: bars[bars.length - 1]?.open,
      high: m.regularMarketDayHigh,
      low: m.regularMarketDayLow,
      volume: m.regularMarketVolume,
    };
  }

  /** Uma verificação por host (o query2 é o recurso quando o query1 falha). */
  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    return Promise.all(
      HOSTS.map((url, i) =>
        timedCheck({ id: `yahoo.query${i + 1}`, provider: 'yahoo', label: `Yahoo Finance (${new URL(url).host})` }, async () => {
          const r = await this.chart('AAPL', 'interval=1d&range=1d', timeoutSignal(PROBE_TIMEOUT_MS), i);
          if (typeof r.meta?.regularMarketPrice !== 'number') return { status: 'degraded', error: 'Resposta sem preço' };
          return {};
        }),
      ),
    );
  }

  close(): void {
    for (const poller of [...this.pollers.values()]) poller.stop();
    this.pollers.clear();
  }
}
