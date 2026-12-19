// Baseado no OpenBar (MIT): github.com/margbug01/OpenBar, work/market/bitstamp.go
import { aggregate, bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import { HttpError, requestJson, restingFor } from './http';
import { delay, PROBE_TIMEOUT_MS, stripPrefix, timedCheck, timeoutSignal, type MarketProvider } from './provider';

/**
 * A Bitstamp pelos dados públicos, sem chave: todos os pares spot (BITSTAMP:BTCUSD) e os
 * perpétuos (BITSTAMP:BTCUSD.P). Negoceia bitcoin desde 2011 e as velas vão até ao primeiro
 * dia (agosto de 2011). A REST devolve as velas a recuar pelo fim (`end`), 1000 de cada vez.
 * Não há fluxo de velas: como no OpenBar, as mais recentes pedem-se a cada 2 s e as cotações
 * (o ticker de todos os mercados, um só pedido) a cada 5 s. As semanas fazem-se dos dias.
 */

export const BITSTAMP_PREFIX = 'BITSTAMP:';
const PERP = '.P';

const REST_HOST = 'https://www.bitstamp.net';
const PAGE = 1000; // velas por pedido
const PAGE_DELAY_MS = 100; // o limite público é largo (400 pedidos por segundo)
const MAX_REQUESTS = 40; // por bloco de histórico
const BAR_POLL_MS = 2000;
const QUOTE_POLL_MS = 5000;
const MAX_BACKOFF_MS = 30_000;
const DAY = 86400;
const WEEK = 604800;

/** Os passos que a Bitstamp tem (segundos). As semanas não: fazem-se de dias. */
const STEPS = new Set([60, 180, 300, 900, 1800, 3600, 7200, 14400, 21600, 43200, DAY]);

/** O passo da Bitstamp de onde se faz uma vela nossa de `tf` segundos. */
export function bitstampStep(tf: number): number {
  if (STEPS.has(tf)) return tf;
  if (tf === WEEK) return DAY;
  throw new Error(`Intervalo não suportado pela Bitstamp: ${tf} s`);
}

/** Um mercado de /api/v2/markets/, só com o que se usa. */
export interface BitstampMarket {
  market_symbol: string;
  base_currency: string;
  counter_currency: string;
  counter_decimals: number;
  market_type: string;
  trading?: string;
}

/** O nosso nome para um mercado da Bitstamp: btcusd → BITSTAMP:BTCUSD, btcusd-perp → BITSTAMP:BTCUSD.P. */
export function bitstampId(marketSymbol: string): string {
  const lower = marketSymbol.toLowerCase();
  const perp = lower.endsWith('-perp');
  return BITSTAMP_PREFIX + (perp ? lower.slice(0, -5) : lower).toUpperCase() + (perp ? PERP : '');
}

/** O nome da Bitstamp para um símbolo nosso: BITSTAMP:BTCUSD.P → btcusd-perp. */
export function bitstampCode(symbol: string): string {
  const s = stripPrefix(symbol.toUpperCase(), BITSTAMP_PREFIX);
  return s.endsWith(PERP) ? `${s.slice(0, -PERP.length).toLowerCase()}-perp` : s.toLowerCase();
}

/** Os mercados em negociação (spot e perpétuos) de uma resposta de /api/v2/markets/. */
export function bitstampSymbols(list: BitstampMarket[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((m) => (m.market_type === 'SPOT' || m.market_type === 'PERPETUAL') && m.trading !== 'Disabled')
      .map((m) =>
        pairSymbol(
          'bitstamp',
          'BITSTAMP',
          bitstampId(m.market_symbol),
          m.base_currency,
          m.counter_currency,
          Number.isFinite(m.counter_decimals) ? m.counter_decimals : 2,
          m.market_type === 'PERPETUAL',
        ),
      ),
  );
}

/** A lista de recurso (sem rede). */
export const BITSTAMP_SYMBOLS: MarketSymbol[] = bitstampSymbols(
  (
    [
      ['btcusd', 'BTC', 'USD', 0],
      ['btceur', 'BTC', 'EUR', 0],
      ['ethusd', 'ETH', 'USD', 1],
      ['etheur', 'ETH', 'EUR', 1],
      ['xrpusd', 'XRP', 'USD', 5],
      ['solusd', 'SOL', 'USD', 2],
      ['ltcusd', 'LTC', 'USD', 2],
      ['btcusd-perp', 'BTC', 'USD', 0],
      ['ethusd-perp', 'ETH', 'USD', 1],
    ] as const
  ).map(([s, base, quote, decimals]) => ({
    market_symbol: s,
    base_currency: base,
    counter_currency: quote,
    counter_decimals: decimals,
    market_type: s.endsWith('-perp') ? 'PERPETUAL' : 'SPOT',
  })),
);

interface OhlcRow {
  timestamp: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

/** Uma linha de /api/v2/ticker/. */
interface TickerRow {
  pair?: string;
  market?: string;
  last: string;
  open_24?: string;
  high?: string;
  low?: string;
  volume?: string;
  percent_change_24?: string;
  market_type?: string;
}

const toBar = (r: OhlcRow): Bar => ({ time: Number(r.timestamp), open: +r.open, high: +r.high, low: +r.low, close: +r.close, volume: +r.volume });

/** A cotação de uma linha do ticker (null se o mercado ainda não negociou). */
export function bitstampQuote(symbol: string, t: TickerRow): Quote | null {
  const last = Number(t.last);
  if (!Number.isFinite(last) || !t.open_24) return null;
  const open = Number(t.open_24);
  const pct = Number(t.percent_change_24);
  return {
    symbol,
    last,
    change: open ? last - open : 0,
    changePct: Number.isFinite(pct) ? pct : open ? ((last - open) / open) * 100 : 0,
    open: open || undefined,
    high: t.high ? +t.high : undefined,
    low: t.low ? +t.low : undefined,
    volume: t.volume ? +t.volume : undefined,
  };
}

export interface BitstampOptions {
  /** Uma lista fixa: não se pede a lista à Bitstamp. */
  symbols?: MarketSymbol[];
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
  /** Para os testes: outro `fetch` e outro relógio (ms). */
  fetch?: typeof fetch;
  now?: () => number;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
  /** De quanto em quanto tempo se pedem as velas mais recentes (2 s) e as cotações (5 s). */
  barPollMs?: number;
  quotePollMs?: number;
}

/**
 * Repete `run` a cada `everyMs` depois de cada resposta (um pedido lento não encurta a espera).
 * Quando falha espera cada vez mais (até 30 s, ou o descanso que o servidor pediu) e, quando
 * volta a responder, chama `onRecover`.
 */
function poll(run: (signal: AbortSignal) => Promise<void>, everyMs: number, onRecover?: () => void): () => void {
  const controller = new AbortController();
  let failures = 0;
  void (async () => {
    while (!controller.signal.aborted) {
      let wait = everyMs;
      try {
        await run(controller.signal);
        if (failures > 0) onRecover?.();
        failures = 0;
      } catch {
        if (controller.signal.aborted) return;
        failures++;
        wait = Math.max(Math.min(MAX_BACKOFF_MS, everyMs * 2 ** failures), restingFor(new URL(REST_HOST).host));
      }
      try {
        await delay(wait, controller.signal);
      } catch {
        return;
      }
    }
  })();
  return () => controller.abort(new Error('parado'));
}

export class BitstampProvider implements MarketProvider {
  readonly id = 'bitstamp' as const;
  readonly name = 'Bitstamp';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private now: () => number;
  private pageDelay: number;
  private barPoll: number;
  private quotePoll: number;

  constructor(options: BitstampOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
    this.barPoll = options.barPollMs ?? BAR_POLL_MS;
    this.quotePoll = options.quotePollMs ?? QUOTE_POLL_MS;
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      [fixed ? { load: async () => fixed, fallback: fixed } : { load: (signal) => this.markets(signal), fallback: BITSTAMP_SYMBOLS }],
      options.catalog,
    );
  }

  /** Todos os pares spot e perpétuos em negociação (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(BITSTAMP_PREFIX);
  }

  private get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return requestJson<T>(REST_HOST + path, {
      headers: { Accept: 'application/json' },
      signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
      fetch: this.fetchFn,
    });
  }

  private async markets(signal?: AbortSignal): Promise<MarketSymbol[]> {
    return bitstampSymbols(await this.get<BitstampMarket[]>('/api/v2/markets/', signal));
  }

  /** Uma página: até `limit` velas de `step` com início em `end` ou antes, das mais antigas para as mais novas. */
  private async page(code: string, step: number, end: number, limit: number, signal?: AbortSignal): Promise<Bar[]> {
    try {
      const body = await this.get<{ data?: { ohlc?: OhlcRow[] } }>(
        `/api/v2/ohlc/${encodeURIComponent(code)}/?step=${step}&limit=${limit}&end=${end}`,
        signal,
      );
      return (body.data?.ohlc ?? []).map(toBar).sort((a, b) => a.time - b.time);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) throw new Error(`Mercado desconhecido na Bitstamp: ${code}`);
      throw err;
    }
  }

  /**
   * Histórico a recuar a partir de `to`, 1000 velas de cada vez, até haver `countBack`. Uma
   * página mais curta do que o pedido é o início do mercado (noMore). As semanas juntam-se dos
   * dias, em UTC, a começar à segunda; a mais antiga só conta se estiver completa.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const step = bitstampStep(query.tf);
    const code = bitstampCode(query.symbol);
    const ratio = Math.ceil(query.tf / step);
    const need = step === query.tf ? query.countBack : (query.countBack + 1) * ratio;
    // O `end` da Bitstamp é inclusivo e conta os períodos que ainda não começaram: nunca depois de agora.
    let end = Math.min(query.to - 1, Math.floor(this.now() / 1000));
    let base: Bar[] = [];
    let noMore = false;
    for (let requests = 0; base.length < need && requests < MAX_REQUESTS; requests++) {
      if (requests > 0) await delay(this.pageDelay, signal);
      const limit = Math.min(PAGE, need - base.length);
      const rows = (await this.page(code, step, end, limit, signal)).filter((b) => b.time < query.to && (!base.length || b.time < base[0].time));
      if (!rows.length) {
        noMore = true;
        break;
      }
      base = rows.concat(base);
      end = rows[0].time - 1;
      // Mais curta do que o pedido: o início do mercado (com folga de uma vela no limite de agora).
      if (rows.length < limit - 1) {
        noMore = true;
        break;
      }
    }
    if (step === query.tf) return { bars: base.slice(-query.countBack), noMore };
    let all = aggregate(base, query.tf);
    // A semana mais antiga pode estar cortada: sem o início do mercado, fica de fora.
    if (!noMore && all.length && base.length && all[0].time < base[0].time) all = all.slice(1);
    const block = sliceBefore(all, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  /** Pede as duas velas mais recentes a cada 2 s (a Bitstamp não tem fluxo de velas). */
  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    bitstampStep(tf);
    let last: Bar | null = null;
    const same = (a: Bar, b: Bar) =>
      a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;
    return poll(
      async (signal) => {
        const nowSec = Math.floor(this.now() / 1000);
        const { bars } = await this.bars({ symbol, tf, to: bucketStart(nowSec, tf) + tf, countBack: 2 }, signal);
        for (const bar of bars) {
          if (last && (bar.time < last.time || same(bar, last))) continue;
          last = bar;
          onBar({ ...bar });
        }
      },
      this.barPoll,
      onResync,
    );
  }

  /** O ticker de todos os mercados a cada 5 s (um só pedido), com os pedidos. */
  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    if (!mine.length) return () => {};
    const ours = new Map(mine.map((s) => [bitstampCode(s), s]));
    return poll(async (signal) => {
      const rows = await this.get<TickerRow[]>('/api/v2/ticker/', signal);
      for (const t of Array.isArray(rows) ? rows : []) {
        const name = t.pair ?? t.market;
        if (!name) continue;
        const symbol = ours.get(name.replace('/', '').toLowerCase());
        if (!symbol) continue;
        const quote = bitstampQuote(symbol, t);
        if (quote) onQuote(quote);
      }
    }, this.quotePoll);
  }

  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'bitstamp.rest', provider: 'bitstamp', label: 'Bitstamp REST' }, async () => {
      try {
        const body = await requestJson<{ last?: string }>(`${REST_HOST}/api/v2/ticker/btcusd/`, {
          signal: timeoutSignal(PROBE_TIMEOUT_MS),
          fetch: this.fetchFn,
        });
        if (!body.last) return { status: 'degraded', httpStatus: 200, error: 'Resposta inesperada' };
        return { httpStatus: 200 };
      } catch (err) {
        if (err instanceof HttpError) return { status: err.throttled ? 'degraded' : 'offline', latencyMs: null, httpStatus: err.status, error: err.message };
        throw err;
      }
    });
    return Promise.all([rest]);
  }
}
