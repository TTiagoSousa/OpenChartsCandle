/**
 * O livro de ordens (profundidade de mercado, L2) das bolsas de cripto. Cada bolsa manda uma
 * fotografia do livro e depois só as diferenças; aqui fica o livro local (`OrderBook`), o ritmo
 * a que vai para quem o mostra (no máximo 4 vezes por segundo) e o agrupamento por múltiplos
 * do passo de preço, que a app faz do lado dela para mudar de agrupamento sem voltar a subscrever.
 */

/** Um nível do livro: o preço e a quantidade (na moeda base: BTC no BTCUSDT). */
export interface DepthLevel {
  price: number;
  size: number;
}

/** O livro de um símbolo num instante: compras do melhor preço para baixo, vendas do melhor para cima. */
export interface DepthBook {
  symbol: string;
  bids: DepthLevel[];
  asks: DepthLevel[];
  /** Quando foi feito, ms UTC. */
  time: number;
}

/** O que chega pelos fluxos do livro (SSE do servidor, ou IPC na app). */
export type DepthEvent = { type: 'depth'; depth: DepthBook } | { type: 'error'; message: string };

/** Quantos níveis de cada lado se podem pedir no máximo. */
export const DEPTH_MAX_LEVELS = 500;
/** De quanto em quanto tempo o livro sai, no máximo (4 vezes por segundo). */
export const DEPTH_EMIT_MS = 250;
/** As bolsas com livro de ordens (o `exchange` dos símbolos). */
export const DEPTH_EXCHANGES = ['BINANCE', 'BYBIT', 'OKX', 'COINBASE'] as const;

/** Este símbolo tem livro de ordens? (Pela bolsa: a app não sabe de que fonte vem cada símbolo.) */
export function supportsDepth(info: { exchange?: string } | null | undefined): boolean {
  return !!info?.exchange && (DEPTH_EXCHANGES as readonly string[]).includes(info.exchange.toUpperCase());
}

/** Um nível como as bolsas o mandam: [preço, quantidade, ...] em texto ou número. */
export type RawLevel = readonly (string | number)[];

/**
 * O livro local. Quantidade 0 apaga o nível (é assim em todas as bolsas). Os níveis muito longe
 * do preço são cortados quando passam de `keep` de cada lado: a Coinbase manda o livro inteiro,
 * dezenas de milhares de níveis, e só interessam os de perto.
 */
export class OrderBook {
  private readonly bids = new Map<number, number>();
  private readonly asks = new Map<number, number>();

  constructor(private readonly keep = 5000) {}

  get empty(): boolean {
    return this.bids.size === 0 && this.asks.size === 0;
  }

  clear(): void {
    this.bids.clear();
    this.asks.clear();
  }

  /** Substitui o livro pela fotografia. `scale` converte a quantidade (contratos → moeda base). */
  reset(bids: readonly RawLevel[], asks: readonly RawLevel[], scale = 1): void {
    this.clear();
    this.apply(bids, asks, scale);
  }

  /** Aplica uma diferença (níveis com a quantidade nova; 0 apaga). */
  apply(bids: readonly RawLevel[], asks: readonly RawLevel[], scale = 1): void {
    for (const l of bids) this.set(this.bids, l, scale);
    for (const l of asks) this.set(this.asks, l, scale);
    if (this.bids.size > this.keep * 2) this.prune(this.bids, true);
    if (this.asks.size > this.keep * 2) this.prune(this.asks, false);
  }

  /** Muda um só nível (a Coinbase manda as mudanças com o lado em cada uma). */
  update(side: 'bid' | 'ask', price: number | string, size: number | string, scale = 1): void {
    this.set(side === 'bid' ? this.bids : this.asks, [price, size], scale);
  }

  private set(map: Map<number, number>, level: RawLevel, scale: number): void {
    const price = Number(level[0]);
    const size = Number(level[1]) * scale;
    if (!Number.isFinite(price) || !Number.isFinite(size)) return;
    if (size <= 0) map.delete(price);
    else map.set(price, size);
  }

  private prune(map: Map<number, number>, bids: boolean): void {
    const prices = [...map.keys()].sort((a, b) => (bids ? b - a : a - b));
    for (const p of prices.slice(this.keep)) map.delete(p);
  }

  /** Os `levels` melhores de cada lado. */
  top(levels: number): { bids: DepthLevel[]; asks: DepthLevel[] } {
    const side = (map: Map<number, number>, desc: boolean) =>
      [...map]
        .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
        .slice(0, levels)
        .map(([price, size]) => ({ price, size }));
    return { bids: side(this.bids, true), asks: side(this.asks, false) };
  }
}

/**
 * Manda o livro no máximo a cada `ms`: a primeira mudança sai logo, as seguintes juntam-se até
 * ao fim do intervalo. As bolsas mandam diferenças a cada 10–100 ms; o ecrã não precisa de mais.
 */
export function throttle(ms: number, flush: () => void): { mark(): void; stop(): void } {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const run = () => {
    timer = null;
    if (stopped) return;
    last = Date.now();
    flush();
  };
  return {
    mark() {
      if (stopped || timer) return;
      const wait = ms - (Date.now() - last);
      if (wait <= 0) run();
      else timer = setTimeout(run, wait);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** Casas decimais de um passo (0.05 → 2), para os preços agrupados não ficarem 0.30000000000000004. */
export function stepDecimals(step: number): number {
  if (!(step > 0)) return 0;
  for (let d = 0; d <= 12; d++) {
    if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-9 * 10 ** d) return d;
  }
  return 12;
}

/**
 * Junta os níveis em degraus de `step` (um múltiplo do passo de preço): as compras para baixo
 * (floor) e as vendas para cima (ceil), como no TradingView, para o agrupamento nunca cruzar o
 * livro. Devolve no máximo `rows` degraus de cada lado.
 */
export function groupDepth(book: DepthBook, step: number, rows = Infinity): DepthBook {
  if (!(step > 0)) return { ...book, bids: book.bids.slice(0, rows), asks: book.asks.slice(0, rows) };
  const d = stepDecimals(step);
  const round = (n: number) => Number(n.toFixed(d));
  const group = (levels: DepthLevel[], up: boolean): DepthLevel[] => {
    const out: DepthLevel[] = [];
    for (const l of levels) {
      // A folga de 1e-9 evita que 0.3 / 0.1 = 2.9999999999999996 caia no degrau de baixo.
      const k = up ? Math.ceil(l.price / step - 1e-9) : Math.floor(l.price / step + 1e-9);
      const price = round(k * step);
      const lastLevel = out[out.length - 1];
      if (lastLevel && lastLevel.price === price) lastLevel.size += l.size;
      else {
        if (out.length >= rows) break;
        out.push({ price, size: l.size });
      }
    }
    return out;
  };
  return { ...book, bids: group(book.bids, false), asks: group(book.asks, true) };
}

/** Os agrupamentos a oferecer: múltiplos do passo de preço. */
export function depthSteps(tick: number): number[] {
  if (!(tick > 0)) return [];
  const d = stepDecimals(tick);
  return [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000].map((m) => Number((m * tick).toFixed(Math.max(0, d))));
}

/** O melhor preço de cada lado, a diferença e o meio. */
export function depthStats(book: Pick<DepthBook, 'bids' | 'asks'>): { bestBid: number | null; bestAsk: number | null; spread: number | null; mid: number | null } {
  const bestBid = book.bids[0]?.price ?? null;
  const bestAsk = book.asks[0]?.price ?? null;
  const both = bestBid !== null && bestAsk !== null;
  return { bestBid, bestAsk, spread: both ? bestAsk - bestBid : null, mid: both ? (bestAsk + bestBid) / 2 : null };
}
