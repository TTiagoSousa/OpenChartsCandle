import { sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { SymbolCatalog } from './catalog';
import { BROWSER_UA, Failover, HttpError, requestText, type FetchFn } from './http';
import { loadNseDirectory } from './nse-directory';
import { delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { loadUsDirectory } from './us-directory';
import { YahooBackup } from './yahoo-backup';
import { deriveYahoo, groupOf, normalizeYahoo, plan, yahooPlan, type SessionAnchor, type SessionShape, type YahooPlan } from './yahoo-bars';
import { NSE_FALLBACK, US_FALLBACK, US_RANK, YAHOO_STATIC, yahooInstrument, type YahooInstrument } from './yahoo-catalog';
import { zoneOffset } from './yahoo-zone';

export { deriveYahoo, localDay, normalizeYahoo, sessionAggregate, weekOf, yahooPlan, type SessionAnchor, type YahooPlan } from './yahoo-bars';
export { YAHOO_LEGACY, YAHOO_STATIC, yahooCanonical, yahooInstrument, type YahooInstrument, type YahooKind } from './yahoo-catalog';
export { parseUsDirectory } from './us-directory';
export { parseNseDirectory } from './nse-directory';

/**
 * Baseado no OpenBar (MIT). O Yahoo Finance pela API pública dos gráficos (/v8/finance/chart),
 * sem chave: ações e ETFs dos EUA (a lista toda da Nasdaq, ~11 000), da Índia (a lista da NSE,
 * ~2600), da Coreia, do Japão e do Brasil, índices, forex e futuros da CME. Não há WebSocket: o
 * tempo real é por consulta periódica (uma por símbolo e intervalo, partilhada por todos os
 * gráficos que a pedem). Os intervalos que o Yahoo não tem (3 min, 2 h, 4 h) juntam-se a partir
 * dos que tem, a contar da abertura de cada sessão, como no TradingView. O Yahoo só guarda
 * 30 dias de velas de 1 min, 60 dias de 5/15/30 min e 730 dias de 1 h; dias e semanas vão até
 * ao início da cotação.
 *
 * Quando o Yahoo falha (os dois hosts, ou limita os pedidos), as velas e as cotações vêm das
 * reservas sem chave (Sina e Naver, ver `yahoo-backup.ts`) e o Yahoo fica de parte 15 min;
 * depois volta-se a ele. Os mercados sem reserva continuam só com o Yahoo.
 */

/** A lista que se usa enquanto as da Nasdaq e da NSE não chegam: índices, futuros, forex e os mais procurados. */
export const YAHOO_SYMBOLS: MarketSymbol[] = [...YAHOO_STATIC, ...US_FALLBACK, ...NSE_FALLBACK];

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const DAY = 86400;
const PAGE_DELAY_MS = 250; // entre janelas de histórico
const POLL_MS = 5000;
const IDLE_POLL_MS = 30_000; // mercado fechado (nada mudou há um minuto)
const BACKUP_POLL_MS = 10_000; // as reservas, como no OpenBar
const MAX_WINDOWS = 12;
/** Quanto tempo o Yahoo fica de parte depois de falhar (como no OpenBar). */
const COOLDOWN_MS = 15 * 60_000;
/** As listas da Nasdaq e da NSE saem todos os dias; guardam-se uma semana. */
const DIRECTORY_TTL_MS = 7 * 24 * 3600_000;
/** O horário normal (RTH) dos futuros da CME, em Nova Iorque: 9:30 às 16:15. */
const RTH_OPEN = 9 * 3600 + 30 * 60;
const RTH_CLOSE = 16 * 3600 + 15 * 60;
/** Os futuros abrem às 18:00 de Nova Iorque o dia seguinte: o dia deles é o de t + 6 h. */
const FUTURES_DAY_SHIFT = 6 * 3600;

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
  /** As sessões de cada dia pedido: [[{ start, end }], …], ou { pre, regular, post } com o pré e o pós-mercado. */
  tradingPeriods?: unknown;
}

/**
 * Os instantes de fecho das sessões que vêm na resposta. Com o pré e o pós-mercado só conta o
 * fim do pós-mercado: às 16:00 há velas a sério.
 */
function sessionEnds(meta: ChartMeta): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof (v as { end?: unknown }).end === 'number') out.add((v as { end: number }).end);
  };
  const tp = meta.tradingPeriods;
  if (tp && !Array.isArray(tp) && typeof tp === 'object' && 'post' in tp) walk((tp as { post: unknown }).post);
  else walk(tp);
  return out;
}

interface ChartResult {
  meta: ChartMeta;
  timestamp?: number[];
  indicators?: {
    quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[];
    adjclose?: { adjclose?: (number | null)[] }[];
  };
}

/**
 * As velas de uma resposta do Yahoo, sem os buracos (o Yahoo põe null nos minutos sem negócio).
 * As últimas linhas da B3 trazem só o fecho (o resto a 0): é tudo o que se sabe delas. Com
 * `adjust`, toda a vela passa à base do adjclose (前复权: desdobramentos e dividendos).
 */
function rawBars(r: ChartResult, adjust = false): Bar[] {
  const ts = r.timestamp ?? [];
  const q = r.indicators?.quote?.[0];
  if (!q) return [];
  const adj = adjust ? r.indicators?.adjclose?.[0]?.adjclose : undefined;
  const out: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const open = q.open?.[i];
    const high = q.high?.[i];
    const low = q.low?.[i];
    const close = q.close?.[i];
    if (open == null || high == null || low == null || close == null) continue;
    let f = 1;
    const a = adj?.[i];
    if (a != null && close > 0 && a > 0 && Number.isFinite(a / close)) f = a / close;
    const known = (p: number) => (p === 0 ? close : p) * f;
    out.push({ time: ts[i], open: known(open), high: known(high), low: known(low), close: close * f, volume: q.volume?.[i] ?? 0 });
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
 * falhas seguidas (o gráfico pede o que faltou) ou quando muda de fonte.
 */
class Poller<T> {
  private listeners = new Set<Listener<T>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unchanged = 0;
  private failures = 0;
  private latest: T | undefined;
  private readonly tick: () => Promise<T[]>;

  constructor(
    make: (resync: () => void) => () => Promise<T[]>,
    private readonly everyMs: number,
    private readonly idleMs: number,
    private readonly onIdle: () => void,
  ) {
    this.tick = make(() => {
      for (const l of this.listeners) l.onResync?.();
    });
  }

  add(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    if (this.latest !== undefined) listener.onValue(this.latest);
    if (this.listeners.size === 1) this.schedule(0);
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (!this.listeners.size) this.stop();
    };
  }

  /** Avisa todos os que estão à escuta para voltarem a pedir o histórico. */
  resync(): void {
    for (const l of this.listeners) l.onResync?.();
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

/** Um erro de cancelamento (o `Failover` não o conta como falha da fonte). */
function abortError(): Error {
  const err = new Error('Pedido cancelado');
  err.name = 'AbortError';
  return err;
}

/** Erros que não são do Yahoo estar em baixo: o pedido estava errado (o símbolo não existe…). */
const isFinal = (err: unknown) => err instanceof HttpError && (err.status === 400 || err.status === 404);

export interface YahooOptions {
  /** Uma lista fixa em vez das listas da Nasdaq e da NSE (para os testes). */
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` e outro relógio (ms). */
  fetch?: typeof fetch;
  now?: () => number;
  /** De quanto em quanto tempo se consulta o Yahoo em tempo real, em ms. */
  pollMs?: number;
  idlePollMs?: number;
  /** Espera entre janelas de histórico, em ms. */
  pageDelayMs?: number;
  /** Carregar as listas da Nasdaq e da NSE (por omissão sim, se não houver `symbols`). */
  directories?: boolean;
  /** Quanto tempo se guardam as listas, em ms (7 dias). */
  directoryTtlMs?: number;
  /** Usar o Sina e o Naver quando o Yahoo falha (por omissão sim). */
  backup?: boolean;
  /** Quanto tempo o Yahoo fica de parte depois de falhar, em ms (15 min). */
  cooldownMs?: number;
  /**
   * As velas intradiárias dos futuros: `eth` a sessão eletrónica toda (por omissão), `rth` só o
   * horário normal, 9:30 às 16:15 de Nova Iorque, como o RTH do TradingView.
   */
  futuresSession?: 'eth' | 'rth';
  /**
   * As velas intradiárias das ações e ETFs dos EUA: `rth` só a sessão normal (por omissão),
   * `eth` também o pré-mercado (4:00) e o pós-mercado (até às 20:00), sem volume.
   */
  stockSession?: 'rth' | 'eth';
  /** Ajuste das ações: só desdobramentos (por omissão, como o TradingView) ou também dividendos (前复权). */
  adjustment?: 'splits' | 'all';
}

type Source = 'yahoo' | 'backup';

interface DirectoryState {
  count: number;
  error: string | null;
}

export class YahooProvider implements MarketProvider {
  readonly id = 'yahoo' as const;
  readonly name = 'Yahoo Finance';
  readonly needsKey = false;
  private custom: MarketSymbol[] | null;
  private customIndex: Map<string, MarketSymbol> | null;
  private catalog: SymbolCatalog | null = null;
  private directories: { us: DirectoryState; nse: DirectoryState } = {
    us: { count: 0, error: null },
    nse: { count: 0, error: null },
  };
  private fetchFn: FetchFn;
  private now: () => number;
  private pollMs: number;
  private idlePollMs: number;
  private pageDelay: number;
  private futuresRth: boolean;
  private stocksEth: boolean;
  private adjustAll: boolean;
  private hostIndex = 0;
  private backup: YahooBackup | null;
  private failover: Failover<Source>;
  /** O que se aprendeu de cada código do Yahoo nas respostas: fuso e início da cotação. */
  private meta = new Map<string, { timezone?: string; firstTrade?: number }>();
  private pollers = new Map<string, { stop(): void; resync(): void }>();
  /** Sobe quando as definições mudam: as consultas em curso refazem o plano na volta seguinte. */
  private settingsVersion = 0;
  private rthOffsets = new Map<number, number>();

  constructor(options: YahooOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.idlePollMs = options.idlePollMs ?? IDLE_POLL_MS;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
    this.futuresRth = options.futuresSession === 'rth';
    this.stocksEth = options.stockSession === 'eth';
    this.adjustAll = options.adjustment === 'all';
    this.custom = options.symbols ?? null;
    this.customIndex = this.custom ? new Map(this.custom.map((s) => [s.symbol, s])) : null;
    if (options.directories ?? !options.symbols) {
      const ttlMs = options.directoryTtlMs ?? DIRECTORY_TTL_MS;
      this.catalog = new SymbolCatalog(
        [
          // A parte fixa primeiro: os índices, os futuros e o forex à frente nas pesquisas.
          { load: async () => YAHOO_STATIC, fallback: YAHOO_STATIC },
          { load: (signal) => this.loadDirectory('us', signal), fallback: US_FALLBACK },
          { load: (signal) => this.loadDirectory('nse', signal), fallback: NSE_FALLBACK },
        ],
        { ttlMs, now: this.now },
      );
    }
    this.backup = options.backup === false ? null : new YahooBackup({ fetch: this.fetchFn, now: this.now, adjustment: options.adjustment });
    this.failover = new Failover<Source>(['yahoo', 'backup'], options.cooldownMs ?? COOLDOWN_MS);
  }

  /** Descarrega uma das listas e guarda como correu (para a página de estado). */
  private async loadDirectory(which: 'us' | 'nse', signal: AbortSignal): Promise<MarketSymbol[]> {
    const state = this.directories[which];
    try {
      let list = which === 'us' ? await loadUsDirectory(signal, this.fetchFn) : await loadNseDirectory(signal, this.fetchFn);
      if (which === 'us') {
        // Os mais procurados primeiro; o resto pela ordem da Nasdaq (alfabética).
        const rank = (s: MarketSymbol) => US_RANK.get(s.symbol.slice(s.symbol.indexOf(':') + 1)) ?? Infinity;
        list = list
          .map((s, i) => ({ s, i, r: rank(s) }))
          .sort((a, b) => a.r - b.r || a.i - b.i)
          .map(({ s }) => s);
      }
      state.count = list.length;
      state.error = null;
      return list;
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  async symbols(): Promise<MarketSymbol[]> {
    if (this.custom) return this.custom;
    return this.catalog ? this.catalog.list() : YAHOO_SYMBOLS;
  }

  /**
   * O mercado de um id: o da lista (com o nome e as casas de lá), ou pelos padrões de cada bolsa
   * (NYSE:XYZ, KRX:035720…). Os ids antigos (AAPL, ^GSPC, EURUSD=X, GC=F) dão o mercado novo:
   * eram os códigos do Yahoo.
   */
  private instrument(id: string): YahooInstrument | undefined {
    const pattern = yahooInstrument(id);
    const listed = this.customIndex?.get(id) ?? this.catalog?.get(id);
    if (listed) return { symbol: listed, ticker: pattern?.ticker ?? id, kind: pattern?.kind ?? 'index' };
    return pattern;
  }

  private instrumentOrThrow(id: string): YahooInstrument {
    const inst = this.instrument(id);
    if (!inst) throw new HttpError(404, `Símbolo desconhecido no Yahoo: ${id}`);
    return inst;
  }

  /** Este símbolo é do Yahoo, mesmo fora da lista (NYSE:XYZ, KRX:035720, ou um id antigo como AAPL)? */
  owns(symbol: string): boolean {
    return this.instrument(symbol) !== undefined;
  }

  private nowSec(): number {
    return Math.floor(this.now() / 1000);
  }

  private timezone(inst: YahooInstrument): string {
    return inst.symbol.timezone ?? this.meta.get(inst.ticker)?.timezone ?? 'UTC';
  }

  /** Está no horário normal dos futuros (9:30 às 16:15 de Nova Iorque)? */
  private inRth = (t: number): boolean => {
    // O desvio de Nova Iorque muda pouco: guarda-se por quarto de hora.
    const slot = Math.floor(t / 900);
    let offset = this.rthOffsets.get(slot);
    if (offset === undefined) {
      offset = zoneOffset(slot * 900, 'America/New_York');
      if (this.rthOffsets.size > 50_000) this.rthOffsets.clear();
      this.rthOffsets.set(slot, offset);
    }
    const s = ((((t + offset) % 86400) + 86400) % 86400);
    return s >= RTH_OPEN && s < RTH_CLOSE;
  };

  /** Como se contam as sessões deste mercado. */
  private shapeOf(inst: YahooInstrument): SessionShape {
    const future = inst.kind === 'future';
    return {
      timezone: this.timezone(inst),
      dayShift: future && !this.futuresRth ? FUTURES_DAY_SHIFT : 0,
      keep: future && this.futuresRth ? this.inRth : undefined,
    };
  }

  /**
   * O plano do Yahoo para este mercado. Com o RTH dos futuros (a partir das 9:30) e o ETH das
   * ações (as horas do Yahoo com o pré-mercado são irregulares), as horas fazem-se de meias horas.
   */
  private planOf(inst: YahooInstrument, tf: number): YahooPlan & { prepost: boolean } {
    const p = yahooPlan(tf);
    const eth = this.stocksEth && inst.kind === 'us' && p.base < DAY;
    const rth = this.futuresRth && inst.kind === 'future' && p.base < DAY;
    if ((eth || rth) && p.base >= 3600) return { ...plan('30m', 1800, tf, 60, 60), prepost: eth };
    return { ...p, prepost: eth };
  }

  /** Ajustam-se os dividendos (adjclose) destas velas? Só nas ações, nos dias e semanas. */
  private adjusts(inst: YahooInstrument, p: YahooPlan): boolean {
    return this.adjustAll && p.base >= DAY && inst.kind !== 'future' && inst.kind !== 'fx' && inst.kind !== 'index';
  }

  /** Um pedido ao gráfico do Yahoo, a começar pelo host que respondeu da última vez. */
  private async chart(inst: YahooInstrument, params: string, signal?: AbortSignal, host?: number): Promise<ChartResult> {
    const ticker = inst.ticker;
    const path = `/v8/finance/chart/${encodeURIComponent(ticker)}?${params}`;
    const hosts = host === undefined ? HOSTS.map((_, n) => (this.hostIndex + n) % HOSTS.length) : [host];
    let lastError: unknown;
    for (const i of hosts) {
      let text: string;
      try {
        text = await requestText(HOSTS[i] + path, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
          signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
          fetch: this.fetchFn,
        });
      } catch (error) {
        if (signal?.aborted) throw abortError();
        if (error instanceof HttpError) {
          if (error.status === 404) throw new HttpError(404, `Símbolo desconhecido no Yahoo: ${inst.symbol.symbol}`);
          // Antes da primeira cotação o Yahoo responde 400 "Data doesn't exist": não há velas.
          if (error.status === 400 && /doesn't exist/i.test(error.message)) return { meta: {} };
          // Um pedido fora dos limites (1 min com mais de 30 dias…): a reserva diria o mesmo.
          if (error.status === 400 || error.status === 422) throw new HttpError(400, `Yahoo: ${error.message}`);
        }
        lastError = error;
        continue;
      }
      this.hostIndex = i;
      let body: { chart?: { result?: ChartResult[] | null; error?: { code?: string; description?: string } | null } } | null = null;
      try {
        body = JSON.parse(text);
      } catch {
        lastError = new Error('Yahoo: resposta que não é JSON');
        continue;
      }
      const error = body?.chart?.error;
      if (error) {
        if (error.code === 'Not Found') throw new HttpError(404, `Símbolo desconhecido no Yahoo: ${inst.symbol.symbol}`);
        throw new Error(`Yahoo: ${error.description ?? error.code}`);
      }
      const result = body?.chart?.result?.[0];
      if (!result) throw new Error('Yahoo: resposta sem resultado');
      const m = result.meta ?? {};
      const known = this.meta.get(ticker) ?? {};
      if (m.exchangeTimezoneName) known.timezone = m.exchangeTimezoneName;
      if (typeof m.firstTradeDate === 'number') known.firstTrade = m.firstTradeDate;
      this.meta.set(ticker, known);
      return result;
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Pergunta ao Yahoo e, se o mercado tiver reserva, passa para ela quando o Yahoo falha (e o
   * Yahoo fica de parte até o descanso acabar). Sem reserva, só o Yahoo.
   */
  private async route<T>(hasBackup: boolean, signal: AbortSignal | undefined, yahoo: () => Promise<T>, backup: () => Promise<T>): Promise<T> {
    if (!hasBackup) {
      try {
        const out = await yahoo();
        this.failover.markUp('yahoo');
        return out;
      } catch (err) {
        if (!signal?.aborted && !isFinal(err) && !(err instanceof Error && err.name === 'AbortError')) this.failover.markDown('yahoo', err);
        throw err;
      }
    }
    return this.failover.run(async (source) => {
      try {
        return await (source === 'yahoo' ? yahoo() : backup());
      } catch (err) {
        if (signal?.aborted) throw abortError();
        throw err;
      }
    });
  }

  /**
   * Histórico. Pelo Yahoo, em janelas que vão recuando a partir de `to`, cada uma com o dobro da
   * anterior (até ao máximo do Yahoo por pedido), até ter `countBack` velas ou chegar ao limite
   * do que o Yahoo guarda: aí `noMore`. Pela reserva, o que ela tiver.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const inst = this.instrumentOrThrow(query.symbol);
    yahooPlan(query.tf); // um intervalo que não existe falha logo, sem passar para a reserva
    const backup = this.backup;
    return this.route(
      !!backup?.supports(inst, query.tf),
      signal,
      () => this.yahooBars(query, inst, signal),
      () => backup!.bars(query, inst, this.shapeOf(inst), signal),
    );
  }

  private async yahooBars(query: BarsQuery, inst: YahooInstrument, signal?: AbortSignal): Promise<BarsBlock> {
    const p = this.planOf(inst, query.tf);
    const shape = this.shapeOf(inst);
    const now = this.nowSec();
    // Uma hora de margem: o Yahoo recusa pedidos que toquem no limite dos 30/60/730 dias.
    const limit = () => (p.maxDays ? now - p.maxDays * DAY + 3600 : (this.meta.get(inst.ticker)?.firstTrade ?? 0));
    if (query.to <= limit()) return { bars: [], noMore: true };

    const adjust = this.adjusts(inst, p);
    const extra = `&includePrePost=${p.prepost}${adjust ? '&includeAdjustedClose=true&events=div%2Csplit' : ''}`;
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
      const r = await this.chart(inst, `interval=${p.interval}&period1=${Math.floor(period1)}&period2=${Math.ceil(period2)}${extra}`, signal);
      let raw = rawBars(r, adjust);
      if (shape.keep && p.base < DAY) raw = raw.filter((b) => shape.keep!(b.time));
      const ends = sessionEnds(r.meta ?? {});
      alignRef ??= raw.find((b) => !ends.has(b.time))?.time;
      const tz = this.timezone(inst);
      shape.timezone = tz;
      // As janelas dos dias sobrepõem-se num dia: fica a versão da janela mais recente.
      for (const b of normalizeYahoo(raw, p, tz, alignRef, ends, shape.dayShift)) if (b.time < query.to && !collected.has(b.time)) collected.set(b.time, b);
      cursor = period1;
      if (cursor <= limit()) noMore = true;

      const sorted = [...collected.values()].sort((a, b) => a.time - b.time);
      if (p.derived) {
        // O dia (ou a semana) mais antigo pode estar cortado a meio: fica para a janela seguinte.
        let base = sorted;
        if (!noMore && sorted.length) {
          const oldest = groupOf(sorted[0].time, query.tf, shape);
          base = sorted.filter((b) => groupOf(b.time, query.tf, shape) !== oldest);
        }
        result = deriveYahoo(base, query.tf, tz, undefined, shape.dayShift).bars;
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
  private poller<T>(key: string, make: (resync: () => void) => () => Promise<T[]>): Poller<T> {
    let poller = this.pollers.get(key) as Poller<T> | undefined; // a chave diz o tipo
    if (!poller) {
      poller = new Poller<T>(make, this.pollMs, this.idlePollMs, () => this.pollers.delete(key));
      this.pollers.set(key, poller);
    }
    return poller;
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const inst = this.instrumentOrThrow(symbol);
    let p = this.planOf(inst, tf);
    let version = this.settingsVersion;
    const backup = this.backup;
    const hasBackup = !!backup?.supports(inst, tf);
    const poller = this.poller<Bar>(`bars|${symbol}|${tf}`, (resync) => {
      let last: Bar | undefined;
      let alignRef: number | undefined;
      let anchor: SessionAnchor | undefined;
      let source: Source | undefined;
      let backupAt = -Infinity;

      /** A primeira vez só a vela em curso (o histórico já está no gráfico); depois, as que mudaram. */
      const changedOf = (bars: Bar[]): Bar[] => {
        if (!bars.length) return [];
        const prev = last;
        const changed = prev ? bars.filter((b) => b.time > prev.time || (b.time === prev.time && !sameBar(b, prev))) : [bars[bars.length - 1]];
        if (changed.length) last = { ...changed[changed.length - 1] };
        return changed.map((b) => ({ ...b }));
      };

      const fromYahoo = async (): Promise<Bar[]> => {
        const now = this.nowSec();
        const shape = this.shapeOf(inst);
        // A primeira consulta vai mais atrás (fixa a grelha e a abertura da sessão); as seguintes
        // só pedem a vela em curso e a anterior.
        let period1: number;
        if (p.base === DAY) period1 = now - 10 * DAY;
        else if (!last) period1 = now - 4 * DAY;
        else if (p.derived) period1 = last.time;
        else period1 = now - 3 * p.base;
        const adjust = this.adjusts(inst, p);
        const extra = `&includePrePost=${p.prepost}${adjust ? '&includeAdjustedClose=true&events=div%2Csplit' : ''}`;
        const r = await this.chart(inst, `interval=${p.interval}&period1=${period1}&period2=${now + 60}${extra}`);
        let raw = rawBars(r, adjust);
        if (shape.keep && p.base < DAY) raw = raw.filter((b) => shape.keep!(b.time));
        if (!raw.length) return [];
        const ends = sessionEnds(r.meta ?? {});
        alignRef ??= raw.find((b) => !ends.has(b.time))?.time;
        const tz = this.timezone(inst);
        let bars = normalizeYahoo(raw, p, tz, alignRef, ends, shape.dayShift);
        if (p.derived) {
          const from = last?.time ?? -Infinity;
          const agg = deriveYahoo(
            bars.filter((b) => b.time >= from),
            tf,
            tz,
            last ? anchor : undefined,
            shape.dayShift,
          );
          bars = agg.bars;
          anchor = agg.anchor;
        }
        return changedOf(bars);
      };

      const fromBackup = async (): Promise<Bar[]> => {
        // As reservas respondem com tudo o que têm: pergunta-se menos vezes.
        if (this.now() - backupAt < BACKUP_POLL_MS && source === 'backup') return [];
        backupAt = this.now();
        const now = this.nowSec();
        const block = await backup!.bars({ symbol, tf, to: now + tf, countBack: 3 }, inst, this.shapeOf(inst));
        return changedOf(block.bars);
      };

      return async () => {
        if (version !== this.settingsVersion) {
          // As definições mudaram: o plano (sessão, ajuste) refaz-se e as velas começam de novo.
          version = this.settingsVersion;
          p = this.planOf(inst, tf);
          last = undefined;
          alignRef = undefined;
          anchor = undefined;
        }
        let used: Source = 'yahoo';
        const out = await this.route(
          hasBackup,
          undefined,
          () => {
            used = 'yahoo';
            return fromYahoo();
          },
          () => {
            used = 'backup';
            return fromBackup();
          },
        );
        if (source && source !== used) {
          // Mudou de fonte: o gráfico volta a pedir o histórico (à fonte que está a servir agora).
          last = out.length ? { ...out[out.length - 1] } : undefined;
          alignRef = undefined;
          anchor = undefined;
          resync();
        }
        source = used;
        return out;
      };
    });
    return poller.add({ onValue: onBar, onResync });
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.owns(s));
    const backup = this.backup;
    const offs = mine.map((symbol) => {
      const inst = this.instrumentOrThrow(symbol);
      const hasBackup = !!backup?.source(inst);
      return this.poller<Quote>(`quote|${symbol}`, () => {
        let last: Quote | undefined;
        return async () => {
          const q = await this.route(
            hasBackup,
            undefined,
            async () => this.quoteFrom(symbol, await this.chart(inst, 'interval=1d&range=1d')),
            () => backup!.quote(inst, symbol),
          );
          if (!q || (last && JSON.stringify(last) === JSON.stringify(q))) return [];
          last = q;
          return [q];
        };
      }).add({ onValue: onQuote });
    });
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

  /**
   * Uma verificação por host (o query2 é o recurso quando o query1 falha), uma por reserva
   * (Sina e Naver) e a das listas da Nasdaq e da NSE.
   */
  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const probeInst = this.instrumentOrThrow('NASDAQ:AAPL');
    const checks: Promise<CheckResult>[] = HOSTS.map((url, i) =>
      timedCheck({ id: `yahoo.query${i + 1}`, provider: 'yahoo', label: `Yahoo Finance (${new URL(url).host})` }, async () => {
        const r = await this.chart(probeInst, 'interval=1d&range=1d', timeoutSignal(PROBE_TIMEOUT_MS), i);
        if (typeof r.meta?.regularMarketPrice !== 'number') return { status: 'degraded', error: 'Resposta sem preço' };
        return {};
      }),
    );
    const backup = this.backup;
    if (backup) {
      checks.push(
        timedCheck({ id: 'yahoo.backup.sina', provider: 'yahoo', label: 'Reserva do Yahoo: Sina (ações dos EUA, futuros, forex)' }, async () => {
          await backup.sina.quote({ kind: 'us', code: 'AAPL', quote: 'gb_aapl' }, 'NASDAQ:AAPL', timeoutSignal(PROBE_TIMEOUT_MS));
        }),
        timedCheck({ id: 'yahoo.backup.naver', provider: 'yahoo', label: 'Reserva do Yahoo: Naver (Coreia, Japão, índices)' }, async () => {
          await backup.naver.quote({ scope: 'domestic', what: 'item', code: '005930', timezone: 'Asia/Seoul' }, 'KRX:005930', timeoutSignal(PROBE_TIMEOUT_MS));
        }),
      );
    }
    const catalog = this.catalog;
    if (catalog) {
      checks.push(
        timedCheck({ id: 'yahoo.directory', provider: 'yahoo', label: 'Listas de ações (Nasdaq e NSE)' }, async () => {
          const loaded = await Promise.race([catalog.list().then(() => true), delay(PROBE_TIMEOUT_MS).then(() => false)]);
          const { us, nse } = this.directories;
          if (!loaded) return { status: 'degraded', error: 'As listas ainda estão a carregar' };
          const errors = [us.error && `Nasdaq: ${us.error}`, nse.error && `NSE: ${nse.error}`].filter(Boolean);
          if (!us.count && !nse.count) throw new Error(errors.join(' · ') || 'Sem listas');
          if (errors.length || !us.count || !nse.count) return { status: 'degraded', error: errors.join(' · ') || 'Uma das listas não carregou' };
          return {};
        }),
      );
    }
    return Promise.all(checks);
  }

  /**
   * As definições mudaram (sessão das ações, ajuste, sessão dos futuros): os pedidos seguintes
   * usam-nas, as consultas em tempo real refazem o plano e os gráficos abertos voltam a pedir.
   */
  settingsChanged(values: Record<string, string>): void {
    const stocksEth = values.stockSession === 'eth';
    const futuresRth = values.futuresSession === 'rth';
    const adjustAll = values.adjustment === 'all';
    if (stocksEth === this.stocksEth && futuresRth === this.futuresRth && adjustAll === this.adjustAll) return;
    this.stocksEth = stocksEth;
    this.futuresRth = futuresRth;
    this.adjustAll = adjustAll;
    this.backup?.setAdjustment(adjustAll ? 'all' : 'splits');
    this.settingsVersion++;
    for (const [key, poller] of this.pollers) if (key.startsWith('bars|')) poller.resync();
  }

  close(): void {
    for (const poller of [...this.pollers.values()]) poller.stop();
    this.pollers.clear();
  }
}
