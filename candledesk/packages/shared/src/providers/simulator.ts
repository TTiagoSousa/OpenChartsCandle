import { aggregate, bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, MarketSymbol, Quote } from '../types';
import type { MarketProvider } from './provider';

/**
 * O simulador de mercado da demo da biblioteca (demo/candlestick/data/simulator.ts), aqui sem
 * dependências do browser: corre no servidor e na app. O histórico é gerado a partir de uma
 * época fixa, por isso as mesmas velas aparecem em todo o lado e os desenhos ficam no sítio.
 */

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const roundTo = (v: number, precision: number): number => Math.round(v * 10 ** precision) / 10 ** precision;

function randomNormal(): number {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

/** PRNG determinístico (mulberry32) com normal. */
class Rng {
  private s: number;
  private spare: number | null = null;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  normal(): number {
    if (this.spare !== null) {
      const v = this.spare;
      this.spare = null;
      return v;
    }
    let u = 0;
    while (u === 0) u = this.next();
    const v = this.next();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }
}

export interface SimSymbol extends MarketSymbol {
  basePrice: number;
  /** Volatilidade logarítmica por minuto. */
  vol: number;
  baseVolume: number;
  seed: number;
}

const sim = (s: Omit<SimSymbol, 'provider'>): SimSymbol => ({ ...s, provider: 'simulator' });

export const SIM_SYMBOLS: SimSymbol[] = [
  sim({ symbol: 'SIMBTC', name: 'Simulated Bitcoin / Dollar', exchange: 'SIMEX', type: 'crypto', currency: 'USD', basePrice: 64250, vol: 0.0011, precision: 2, baseVolume: 38, seed: 101 }),
  sim({ symbol: 'SIMETH', name: 'Simulated Ether / Dollar', exchange: 'SIMEX', type: 'crypto', currency: 'USD', basePrice: 3180, vol: 0.0013, precision: 2, baseVolume: 420, seed: 202 }),
  sim({ symbol: 'SIMSOL', name: 'Simulated Solana / Dollar', exchange: 'SIMEX', type: 'crypto', currency: 'USD', basePrice: 148.5, vol: 0.0016, precision: 3, baseVolume: 5200, seed: 303 }),
  sim({ symbol: 'EURSIM', name: 'Euro / Sim Dollar', exchange: 'SIMFX', type: 'forex', currency: 'USD', basePrice: 1.0842, vol: 0.00012, precision: 5, baseVolume: 1800, seed: 404 }),
  sim({ symbol: 'XAUSIM', name: 'Gold Spot / Sim Dollar', exchange: 'SIMFX', type: 'commodity', currency: 'USD', basePrice: 2395.4, vol: 0.00035, precision: 2, baseVolume: 950, seed: 505 }),
  sim({ symbol: 'SIMNDX', name: 'Simulated Tech 100 Index', exchange: 'SIMIDX', type: 'index', currency: 'USD', basePrice: 18520, vol: 0.0005, precision: 2, baseVolume: 2600, seed: 606 }),
  sim({ symbol: 'ACME', name: 'Acme Corporation', exchange: 'SIMNYSE', type: 'stock', currency: 'USD', basePrice: 182.3, vol: 0.0007, precision: 2, baseVolume: 14000, seed: 707 }),
  sim({ symbol: 'SIMDOGE', name: 'Simulated Doge / Dollar', exchange: 'SIMEX', type: 'crypto', currency: 'USD', basePrice: 0.1234, vol: 0.0019, precision: 5, baseVolume: 2.1e6, seed: 808 }),
];

const K = 4; // passos por minuto
const DAY = 86400;

interface MinuteGen {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  path: number[];
}

/** O mercado simulado de um símbolo: o histórico de 1 minuto e o minuto que está a decorrer. */
export class SymbolFeed {
  readonly info: SimSymbol;
  readonly bars: Bar[] = [];
  private rng: Rng;
  private price: number;
  private lv = 0;
  private drift = 0;
  private regimeLeft = 0;
  private cur!: MinuteGen;
  private runHigh = 0;
  private runLow = 0;
  private runVol = 0;
  private logBase: number;

  constructor(info: SimSymbol, historyDays = 120, nowMs = Date.now()) {
    this.info = info;
    this.rng = new Rng(info.seed * 7919 + 17);
    this.price = info.basePrice;
    this.logBase = Math.log(info.basePrice);
    const nowSec = Math.floor(nowMs / 1000);
    const BLOCK = 60 * DAY;
    const start = Math.floor((nowSec - historyDays * DAY) / BLOCK) * BLOCK;
    const curMin = Math.floor(nowSec / 60) * 60;
    for (let t = start; t < curMin; t += 60) {
      const m = this.genMinute(t);
      this.bars.push({ time: m.time, open: m.open, high: m.high, low: m.low, close: m.close, volume: m.volume });
    }
    this.startMinute(this.genMinute(curMin));
    this.update(nowMs);
  }

  get last(): Bar {
    return this.bars[this.bars.length - 1];
  }

  private round(p: number): number {
    return roundTo(p, this.info.precision);
  }

  private genMinute(t: number): MinuteGen {
    const rng = this.rng;
    const sigmaBase = this.info.vol;
    if (this.regimeLeft <= 0) {
      this.regimeLeft = 40 + Math.floor(rng.next() * 1800);
      this.drift = rng.normal() * sigmaBase * 0.025;
    }
    this.regimeLeft--;
    this.lv = clamp(0.9985 * this.lv + 0.028 * rng.normal(), -0.8, 0.9);
    const d = new Date(t * 1000);
    const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
    const season = 1 + 0.6 * Math.exp(-((hour - 14.5) ** 2) / 3) + 0.25 * Math.exp(-((hour - 8) ** 2) / 2.5);
    const sigma = sigmaBase * Math.exp(this.lv) * (0.7 + 0.3 * season);

    const open = this.round(this.price);
    let p = this.price;
    const path = [open];
    const subSigma = sigma / Math.sqrt(K);
    const meanRev = -5e-5 * (Math.log(p) - this.logBase);
    for (let k = 0; k < K; k++) {
      let r = this.drift / K + meanRev / K + subSigma * rng.normal();
      if (rng.next() < 0.0006) r += rng.normal() * sigma * 2.2;
      p *= Math.exp(r);
      path.push(this.round(p));
    }
    const close = path[K];
    let high = Math.max(...path);
    let low = Math.min(...path);
    high = this.round(high + Math.abs(rng.normal()) * sigma * p * 0.28);
    low = this.round(low - Math.abs(rng.normal()) * sigma * p * 0.28);
    const move = Math.abs(Math.log(close / open)) / Math.max(sigma, 1e-9);
    const volume = this.info.baseVolume * Math.exp(this.lv * 1.3) * season * (0.45 + rng.next()) * (1 + 0.9 * move);
    this.price = p;
    return { time: t, open, high, low, close, volume, path };
  }

  private startMinute(m: MinuteGen): void {
    this.cur = m;
    this.runHigh = m.open;
    this.runLow = m.open;
    this.runVol = 0;
    this.bars.push({ time: m.time, open: m.open, high: m.open, low: m.open, close: m.open, volume: 0 });
  }

  /** Avança a simulação até `nowMs`. Devolve true quando abriu pelo menos um minuto novo. */
  update(nowMs: number): boolean {
    const now = nowMs / 1000;
    let newBar = false;
    while (now >= this.cur.time + 60) {
      const c = this.cur;
      this.bars[this.bars.length - 1] = { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
      this.startMinute(this.genMinute(c.time + 60));
      newBar = true;
    }
    const c = this.cur;
    const frac = clamp((now - c.time) / 60, 0, 1);
    const pos = frac * K;
    const i = Math.min(K - 1, Math.floor(pos));
    const f = pos - i;
    const base = c.path[i] + (c.path[i + 1] - c.path[i]) * f;
    const jitter = randomNormal() * (c.high - c.low) * 0.1;
    const price = this.round(clamp(base + jitter, c.low, c.high));
    this.runHigh = Math.max(this.runHigh, price);
    this.runLow = Math.min(this.runLow, price);
    this.runVol = Math.max(this.runVol, c.volume * frac * (0.85 + Math.random() * 0.3));
    this.bars[this.bars.length - 1] = {
      time: c.time,
      open: c.open,
      high: this.runHigh,
      low: this.runLow,
      close: price,
      volume: Math.min(this.runVol, c.volume),
    };
    return newBar;
  }

  /** Estatísticas das últimas 24 h, para a watchlist. */
  dayStats(): Omit<Quote, 'symbol'> {
    const last = this.last;
    const from = last.time - DAY;
    let i = this.bars.length - 1;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    while (i >= 0 && this.bars[i].time > from) {
      const b = this.bars[i];
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
      volume += b.volume;
      i--;
    }
    const open = this.bars[Math.max(0, i + 1)].open;
    const change = last.close - open;
    return { last: last.close, change, changePct: (change / open) * 100, high, low, volume, open };
  }
}

export interface SimulatorOptions {
  symbols?: SimSymbol[];
  /** Dias de histórico de 1 minuto por símbolo. Cada símbolo gera-se só quando é pedido. */
  historyDays?: number;
  /** De quanto em quanto tempo as velas em tempo real são enviadas. */
  tickMs?: number;
}

export class SimulatorProvider implements MarketProvider {
  readonly id = 'simulator' as const;
  readonly name = 'Simulador';
  readonly needsKey = false;
  private feeds = new Map<string, SymbolFeed>();
  private list: SimSymbol[];
  private historyDays: number;
  private tickMs: number;

  constructor(options: SimulatorOptions = {}) {
    this.list = options.symbols ?? SIM_SYMBOLS;
    this.historyDays = options.historyDays ?? 120;
    this.tickMs = options.tickMs ?? 250;
  }

  private listeners = new Set<() => void>();
  private clock: ReturnType<typeof setInterval> | null = null;

  /**
   * Um só relógio para todos: avança cada símbolo uma vez por passo e depois avisa quem está a
   * ouvir. Assim dez gráficos no mesmo símbolo veem exatamente o mesmo preço.
   */
  private listen(fn: () => void): () => void {
    this.listeners.add(fn);
    this.clock ??= setInterval(() => {
      const now = Date.now();
      for (const f of this.feeds.values()) f.update(now);
      for (const l of [...this.listeners]) l();
    }, this.tickMs);
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size && this.clock) {
        clearInterval(this.clock);
        this.clock = null;
      }
    };
  }

  private feed(symbol: string): SymbolFeed {
    let f = this.feeds.get(symbol);
    if (!f) {
      const info = this.list.find((s) => s.symbol === symbol);
      if (!info) throw new Error(`Símbolo desconhecido: ${symbol}`);
      f = new SymbolFeed(info, this.historyDays);
      this.feeds.set(symbol, f);
    }
    return f;
  }

  /** A lista pública (sem os parâmetros da simulação), feita uma vez: o `Market` vê que não mudou. */
  private publicList: MarketSymbol[] | null = null;

  async symbols(): Promise<MarketSymbol[]> {
    return (this.publicList ??= this.list.map(({ symbol, precision, name, exchange, type, currency, provider }) => ({
      symbol,
      precision,
      name,
      exchange,
      type,
      currency,
      provider,
    })));
  }

  async bars(query: BarsQuery): Promise<BarsBlock> {
    const f = this.feed(query.symbol);
    f.update(Date.now());
    const all = query.tf === 60 ? f.bars : aggregate(f.bars, query.tf);
    const block = sliceBefore(all, query.to, query.countBack);
    return { bars: block.bars.map((b) => ({ ...b })), noMore: block.noMore };
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void): () => void {
    const f = this.feed(symbol);
    let bucket = bucketStart(f.last.time, tf);
    return this.listen(() => {
      let j = f.bars.length - 1;
      while (j > 0 && f.bars[j - 1].time >= bucket) j--;
      const bars = aggregate(f.bars, tf, j);
      for (const b of bars) onBar(b);
      if (bars.length) bucket = bars[bars.length - 1].time;
    });
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const known = symbols.filter((s) => this.list.some((x) => x.symbol === s));
    const ready: string[] = [];
    const pending = [...known];
    let stopped = false;
    const emit = (sym: string): void => {
      const f = this.feed(sym);
      onQuote({ symbol: sym, ...f.dayStats() });
    };
    // Gerar o histórico de um símbolo demora: um de cada vez.
    const createNext = (): void => {
      if (stopped) return;
      const sym = pending.shift();
      if (!sym) return;
      this.feed(sym);
      ready.push(sym);
      emit(sym);
      setTimeout(createNext, 30);
    };
    createNext();
    let last = 0;
    const unlisten = this.listen(() => {
      if (Date.now() - last < 1000) return;
      last = Date.now();
      ready.forEach(emit);
    });
    return () => {
      stopped = true;
      unlisten();
    };
  }

  async probe(): Promise<CheckResult[]> {
    return [
      {
        id: 'simulator',
        provider: 'simulator',
        label: 'Simulador',
        status: 'online',
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
      },
    ];
  }

  close(): void {
    if (this.clock) clearInterval(this.clock);
    this.clock = null;
    this.listeners.clear();
    this.feeds.clear();
  }
}
