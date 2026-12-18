import type { Bar } from '@candledesk/charts';

export type Rating = 'strong_buy' | 'buy' | 'neutral' | 'sell' | 'strong_sell';

export interface ScreenRow {
  symbol: string;
  last: number;
  changePct: number;
  rsi: number | null;
  macdHist: number | null;
  /** 1 = cruzou para cima nas últimas 3 velas, -1 = para baixo, 0 = não. */
  macdCross: -1 | 0 | 1;
  trend: -1 | 0 | 1;
  rvol: number | null;
  percentB: number | null;
  score: number;
  rating: Rating;
}

function ema(values: number[], length: number): number[] {
  const out: number[] = [];
  const k = 2 / (length + 1);
  let prev = NaN;
  values.forEach((v, i) => {
    if (i < length - 1) return out.push(NaN);
    if (i === length - 1) prev = values.slice(0, length).reduce((a, b) => a + b, 0) / length;
    else prev = v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

/** RSI de Wilder, como o do TradingView. */
function rsi(closes: number[], length = 14): number | null {
  if (closes.length <= length) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= length;
  loss /= length;
  for (let i = length + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (length - 1) + Math.max(d, 0)) / length;
    loss = (loss * (length - 1) + Math.max(-d, 0)) / length;
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}

export function screen(symbol: string, bars: Bar[]): ScreenRow | null {
  if (bars.length < 60) return null;
  const closes = bars.map((b) => b.close);
  const n = closes.length;
  const last = closes[n - 1];
  const changePct = ((last - closes[n - 2]) / closes[n - 2]) * 100;

  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const macd = closes.map((_, i) => fast[i] - slow[i]);
  const valid = macd.map((v) => (Number.isFinite(v) ? v : 0));
  const signal = ema(valid.slice(25), 9);
  const hist = valid.slice(25).map((v, i) => v - signal[i]);
  const h = hist[hist.length - 1];
  let macdCross: -1 | 0 | 1 = 0;
  for (let i = hist.length - 3; i < hist.length; i++) {
    if (i < 1) continue;
    if (hist[i - 1] <= 0 && hist[i] > 0) macdCross = 1;
    if (hist[i - 1] >= 0 && hist[i] < 0) macdCross = -1;
  }

  const e20 = ema(closes, 20)[n - 1];
  const e50 = ema(closes, 50)[n - 1];
  const trend: -1 | 0 | 1 = last > e20 && e20 > e50 ? 1 : last < e20 && e20 < e50 ? -1 : 0;

  const vols = bars.map((b) => b.volume);
  const avgVol = vols.slice(n - 21, n - 1).reduce((a, b) => a + b, 0) / 20;
  const rvol = avgVol > 0 ? vols[n - 1] / avgVol : null;

  const win = closes.slice(n - 20);
  const mean = win.reduce((a, b) => a + b, 0) / 20;
  const sd = Math.sqrt(win.reduce((a, b) => a + (b - mean) ** 2, 0) / 20);
  const percentB = sd > 0 ? (last - (mean - 2 * sd)) / (4 * sd) : null;

  const r = rsi(closes);
  let score = trend * 2 + macdCross + (Number.isFinite(h) ? Math.sign(h) : 0);
  if (r !== null) score += r < 30 ? 1 : r > 70 ? -1 : 0;
  if (percentB !== null) score += percentB < 0 ? 1 : percentB > 1 ? -1 : 0;
  const rating: Rating = score >= 4 ? 'strong_buy' : score >= 2 ? 'buy' : score <= -4 ? 'strong_sell' : score <= -2 ? 'sell' : 'neutral';

  return {
    symbol,
    last,
    changePct,
    rsi: r,
    macdHist: Number.isFinite(h) ? h : null,
    macdCross,
    trend,
    rvol,
    percentB,
    score,
    rating,
  };
}
