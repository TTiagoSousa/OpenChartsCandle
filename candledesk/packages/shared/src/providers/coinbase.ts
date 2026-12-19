import { aggregate, bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { pairSymbol, sortPairs, SymbolCatalog, type CatalogOptions } from './catalog';
import type { DepthBook } from './depth';
import { coinbaseDepth } from './depth-feeds';
import { decimalsOf, delay, PROBE_TIMEOUT_MS, stripPrefix, timedCheck, timeoutSignal, type MarketProvider } from './provider';
import { firstMessage, reconnectingSocket } from './socket';

/**
 * A Coinbase (Coinbase Exchange) pelos dados públicos, sem chave: todos os pares spot em
 * negociação, com o prefixo COINBASE: e o id da Coinbase (COINBASE:BTC-USD). As velas vêm de
 * /products/{id}/candles, que só tem 1 min, 5 min, 15 min, 1 h, 6 h e 1 dia e devolve no máximo
 * 300 de cada vez: os outros intervalos (3 min, 30 min, 2 h, 4 h, 1 semana) juntam-se a partir
 * dos que tem, em UTC. O tempo real vem do WebSocket público: as cotações do canal `ticker` e
 * as velas dos negócios do canal `matches`, a partir da vela em curso pedida por REST.
 */

export const COINBASE_PREFIX = 'COINBASE:';

const REST_HOST = 'https://api.exchange.coinbase.com';
const WS_URL = 'wss://ws-feed.exchange.coinbase.com';
/** A Coinbase recusa pedidos sem User-Agent. Um nome genérico, sem dados de quem usa. */
const USER_AGENT = 'CandleDesk/0.1 (market data)';
const PAGE = 300; // velas por pedido
const PAGE_DELAY_MS = 120; // os dados públicos aceitam 10 pedidos por segundo
const MAX_REQUESTS = 40; // por bloco de histórico
const PRODUCTS_PER_MESSAGE = 100;
const IDLE_MS = 30_000; // o canal heartbeat manda uma mensagem por segundo
const EMIT_MS = 250; // a vela em curso vai para o gráfico no máximo 4 vezes por segundo
const DAY = 86400;

/** Duração da nossa vela (segundos) → a granularidade da Coinbase de onde se faz. */
const BASE: Record<number, number> = {
  60: 60,
  180: 60,
  300: 300,
  900: 900,
  1800: 900,
  3600: 3600,
  7200: 3600,
  14400: 3600,
  86400: DAY,
  604800: DAY, // semanas a começar à segunda, como as outras fontes
};

/** A granularidade da Coinbase para um intervalo nosso. */
export function coinbaseGranularity(tf: number): number {
  const g = BASE[tf];
  if (!g) throw new Error(`Intervalo não suportado pela Coinbase: ${tf} s`);
  return g;
}

/** [início em s, mínimo, máximo, abertura, fecho, volume], das mais novas para as mais antigas. */
type Candle = number[];

const toBar = (k: Candle): Bar => ({ time: k[0], low: k[1], high: k[2], open: k[3], close: k[4], volume: k[5] });

/** Um produto de /products, só com o que se usa. */
export interface CoinbaseProduct {
  id: string;
  base_currency: string;
  quote_currency: string;
  quote_increment: string;
  status: string;
  trading_disabled?: boolean;
}

/** Os pares em negociação de uma resposta de /products. */
export function coinbaseSymbols(list: CoinbaseProduct[]): MarketSymbol[] {
  return sortPairs(
    list
      .filter((p) => p.status === 'online' && !p.trading_disabled)
      .map((p) => pairSymbol('coinbase', 'COINBASE', COINBASE_PREFIX + p.id, p.base_currency, p.quote_currency, decimalsOf(p.quote_increment))),
  );
}

/** A lista de recurso (sem rede). */
export const COINBASE_SYMBOLS: MarketSymbol[] = coinbaseSymbols(
  (
    [
      ['BTC', 'USD', '0.01'],
      ['ETH', 'USD', '0.01'],
      ['SOL', 'USD', '0.01'],
      ['XRP', 'USD', '0.0001'],
      ['DOGE', 'USD', '0.00001'],
      ['BTC', 'EUR', '0.01'],
      ['ETH', 'EUR', '0.01'],
      ['USDT', 'USD', '0.00001'],
    ] as const
  ).map(([base, quote, step]) => ({ id: `${base}-${quote}`, base_currency: base, quote_currency: quote, quote_increment: step, status: 'online' })),
);

/** O primeiro período de `tf` que começa em `t` ou depois. */
function firstBucketFrom(t: number, tf: number): number {
  const b = bucketStart(t, tf);
  return b === t ? b : b + tf;
}

/**
 * Junta um negócio à vela em curso. Devolve a vela que fechou (se o negócio abriu outro período)
 * e a vela em curso; um negócio de um período já fechado não muda nada.
 */
export function applyTrade(cur: Bar | null, tf: number, time: number, price: number, size: number): { closed: Bar | null; bar: Bar | null; changed: boolean } {
  const t = bucketStart(time, tf);
  if (!cur || t > cur.time) {
    return { closed: cur, bar: { time: t, open: price, high: price, low: price, close: price, volume: size }, changed: true };
  }
  if (t < cur.time) return { closed: null, bar: cur, changed: false };
  if (price > cur.high) cur.high = price;
  if (price < cur.low) cur.low = price;
  cur.close = price;
  cur.volume += size;
  return { closed: null, bar: cur, changed: true };
}

export interface CoinbaseOptions {
  /** Uma lista fixa: não se pede a lista à Coinbase. */
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch`, outro `WebSocket` e outro relógio (ms). */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  now?: () => number;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
  /** De quanto em quanto tempo a vela em curso vai para o gráfico, em ms. */
  emitMs?: number;
  /** Prazos do catálogo de símbolos. */
  catalog?: CatalogOptions;
}

export class CoinbaseProvider implements MarketProvider {
  readonly id = 'coinbase' as const;
  readonly name = 'Coinbase';
  readonly needsKey = false;
  private catalog: SymbolCatalog;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  private now: () => number;
  private pageDelay: number;
  private emitMs: number;

  constructor(options: CoinbaseOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.now = options.now ?? Date.now;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
    this.emitMs = options.emitMs ?? EMIT_MS;
    const fixed = options.symbols;
    this.catalog = new SymbolCatalog(
      [fixed ? { load: async () => fixed, fallback: fixed } : { load: (signal) => this.products(signal), fallback: COINBASE_SYMBOLS }],
      options.catalog,
    );
  }

  /** Todos os pares spot em negociação (carregados uma vez, guardados 6 h). */
  symbols(): Promise<MarketSymbol[]> {
    return this.catalog.list();
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(COINBASE_PREFIX);
  }

  /** O id da Coinbase (BTC-USD). */
  private native(symbol: string): string {
    return stripPrefix(symbol, COINBASE_PREFIX).toUpperCase();
  }

  private nowSec(): number {
    return Math.floor(this.now() / 1000);
  }

  /** GET à API pública, com uma ou duas novas tentativas se a Coinbase limitar os pedidos. */
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(REST_HOST + path, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
      });
      if (res.status === 429 && attempt < 2) {
        await delay(500 * (attempt + 1), signal);
        continue;
      }
      if (res.status === 404) throw new Error(`Produto desconhecido na Coinbase: ${path}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(`Coinbase respondeu HTTP ${res.status}${body.message ? `: ${body.message}` : ''}`);
      }
      return (await res.json()) as T;
    }
  }

  private async products(signal?: AbortSignal): Promise<MarketSymbol[]> {
    return coinbaseSymbols(await this.get<CoinbaseProduct[]>('/products', signal));
  }

  /** As velas de `granularity` com início em [start, end), das mais antigas para as mais novas. */
  private async candles(product: string, granularity: number, start: number, end: number, signal?: AbortSignal): Promise<Bar[]> {
    const iso = (t: number) => new Date(t * 1000).toISOString();
    const last = Math.min(end - 1, this.nowSec());
    if (last < start) return [];
    const rows = await this.get<Candle[]>(
      `/products/${encodeURIComponent(product)}/candles?granularity=${granularity}&start=${iso(start)}&end=${iso(last)}`,
      signal,
    );
    return (Array.isArray(rows) ? rows : [])
      .map(toBar)
      .filter((b) => b.time >= start && b.time < end)
      .sort((a, b) => a.time - b.time);
  }

  /**
   * Histórico em páginas de 300 velas da granularidade da Coinbase, a recuar a partir de `to`,
   * até haver `countBack` velas nossas completas. A Coinbase não devolve os períodos sem
   * negócios: uma página vazia pode ser um buraco ou o início da cotação. Nesse caso pedem-se
   * velas maiores para trás (300 h, depois 300 dias): sem nenhuma, acabou (noMore); com alguma,
   * salta-se para ela.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const g = coinbaseGranularity(query.tf);
    const product = this.native(query.symbol);
    const derived = g !== query.tf;
    let cursor = query.to; // exclusivo: já se tem tudo de `cursor` até `to`
    const chunks: Bar[][] = [];
    let noMore = false;
    let result: Bar[] = [];

    for (let requests = 0; requests < MAX_REQUESTS; ) {
      const start = cursor - PAGE * g;
      const page = await this.candles(product, g, start, cursor, signal);
      requests++;
      if (page.length) {
        chunks.unshift(page);
        cursor = start;
      } else {
        // Página vazia: procura-se o último negócio com velas maiores (horas, depois dias).
        noMore = true;
        for (const coarse of [3600, DAY].filter((c) => c > g)) {
          const rows = await this.candles(product, coarse, cursor - PAGE * coarse, cursor, signal);
          requests++;
          if (!rows.length) continue;
          cursor = Math.min(start, rows[rows.length - 1].time + coarse);
          noMore = false;
          break;
        }
      }

      const base = chunks.flat();
      const all = derived ? aggregate(base, query.tf) : base;
      // O período mais antigo pode estar cortado (começou antes de `cursor`): só conta quando acabou.
      const from = noMore ? -Infinity : firstBucketFrom(cursor, query.tf);
      result = all.filter((b) => b.time >= from);
      if (noMore || result.filter((b) => b.time < query.to).length >= query.countBack) break;
      await delay(this.pageDelay, signal);
    }

    const block = sliceBefore(result, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  /** Um WebSocket do feed público; `subscribe` dá as mensagens de subscrição a mandar ao abrir. */
  private stream(subscribe: () => unknown[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_URL,
      onOpen: (send) => {
        for (const m of subscribe()) send(JSON.stringify(m));
      },
      onMessage,
      onReconnect,
      idleMs: IDLE_MS,
    });
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    coinbaseGranularity(tf);
    const product = this.native(symbol);
    let cur: Bar | null = null;
    let dirty = false;
    let stopped = false;
    /** Os negócios que chegam enquanto se pede a vela em curso. */
    let buffer: { time: number; price: number; size: number }[] | null = null;
    let generation = 0;

    const emit = () => {
      if (!cur || !dirty || stopped) return;
      dirty = false;
      onBar({ ...cur });
    };
    const apply = (time: number, price: number, size: number) => {
      const r = applyTrade(cur, tf, time, price, size);
      if (!r.changed) return;
      if (r.closed && r.closed !== r.bar && dirty) onBar({ ...r.closed }); // a que fechou vai completa
      const opened = r.closed !== null || !cur;
      cur = r.bar;
      dirty = true;
      if (opened) emit(); // a nova vela vai logo
    };

    /** A vela em curso por REST; os negócios que chegaram entretanto juntam-se depois. */
    const seed = async () => {
      const mine = ++generation;
      buffer = [];
      const startedAt = this.now() / 1000;
      try {
        const nowBucket = bucketStart(this.nowSec(), tf);
        const block = await this.bars({ symbol, tf, to: nowBucket + tf, countBack: 1 });
        if (stopped || mine !== generation) return;
        const last = block.bars[block.bars.length - 1];
        if (last && last.time === nowBucket && (!cur || cur.time <= last.time)) {
          cur = { ...last };
          dirty = true;
        }
      } catch {
        /* sem a vela em curso: começa no primeiro negócio */
      }
      if (stopped || mine !== generation) return;
      const pending = buffer ?? [];
      buffer = null;
      // Os negócios de antes do pedido já vêm na vela da REST.
      for (const t of pending) if (t.time >= startedAt) apply(t.time, t.price, t.size);
      emit();
    };

    const timer = setInterval(emit, this.emitMs);
    const off = this.stream(
      () => [{ type: 'subscribe', channels: [{ name: 'matches', product_ids: [product] }, { name: 'heartbeat', product_ids: [product] }] }],
      (data) => {
        const m = data as { type?: string; product_id?: string; price?: string; size?: string; time?: string };
        if (m.type !== 'match' || m.product_id !== product || !m.time) return;
        const time = Date.parse(m.time) / 1000;
        const price = Number(m.price);
        const size = Number(m.size);
        if (!Number.isFinite(time) || !Number.isFinite(price)) return;
        if (buffer) buffer.push({ time, price, size: size || 0 });
        else apply(time, price, size || 0);
      },
      () => {
        onResync?.();
        void seed();
      },
    );
    void seed();
    return () => {
      stopped = true;
      clearInterval(timer);
      off();
    };
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.catalog.has(s) || this.owns(s));
    if (!mine.length) return () => {};
    const ours = new Map(mine.map((s) => [this.native(s), s]));
    const ids = [...ours.keys()];
    return this.stream(
      () => {
        const out: unknown[] = [];
        for (let i = 0; i < ids.length; i += PRODUCTS_PER_MESSAGE) {
          const channels: unknown[] = [{ name: 'ticker', product_ids: ids.slice(i, i + PRODUCTS_PER_MESSAGE) }];
          // Um só heartbeat por ligação: chega para saber que está viva.
          if (i === 0) channels.push({ name: 'heartbeat', product_ids: [ids[0]] });
          out.push({ type: 'subscribe', channels });
        }
        return out;
      },
      (data) => {
        const t = data as Record<string, string>;
        if (t.type !== 'ticker') return;
        const symbol = ours.get(t.product_id);
        if (!symbol) return;
        const last = +t.price;
        const open = +t.open_24h;
        onQuote({
          symbol,
          last,
          change: open ? last - open : 0,
          changePct: open ? ((last - open) / open) * 100 : 0,
          open: open || undefined,
          high: +t.high_24h,
          low: +t.low_24h,
          volume: +t.volume_24h,
        });
      },
    );
  }

  /** O livro de ordens (canal público level2_batch). */
  subscribeDepth(symbol: string, levels: number, onBook: (book: DepthBook) => void): () => void {
    return coinbaseDepth({ symbol, product: this.native(symbol), levels, onBook, WS: this.WS, fetch: this.fetchFn });
  }

  async probe(_credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'coinbase.rest', provider: 'coinbase', label: 'Coinbase REST' }, async () => {
      const res = await this.fetchFn(`${REST_HOST}/time`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: timeoutSignal(PROBE_TIMEOUT_MS),
      });
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => ({}))) as { epoch?: number };
      if (typeof body.epoch !== 'number') return { status: 'degraded', httpStatus: res.status, error: 'Resposta inesperada' };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'coinbase.ws', provider: 'coinbase', label: 'Coinbase WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_URL,
        JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker'] }),
        (d) => (d as { type?: string }).type === 'ticker',
        PROBE_TIMEOUT_MS,
      ),
    );

    return Promise.all([rest, ws]);
  }
}
