import type { Bar } from './types';

const MONDAY = 345600; // 1970-01-05 00:00 UTC
const WEEK = 604800;

/** O início do período de `tf` segundos que contém `t` (as semanas começam à segunda). */
export function bucketStart(t: number, tf: number): number {
  if (tf === WEEK) return Math.floor((t - MONDAY) / tf) * tf + MONDAY;
  return Math.floor(t / tf) * tf;
}

/** Junta velas (normalmente de 1 minuto) em velas de `tf` segundos, a partir de `fromIdx`. */
export function aggregate(base: Bar[], tf: number, fromIdx = 0, out: Bar[] = []): Bar[] {
  let cur: Bar | null = null;
  for (let i = fromIdx; i < base.length; i++) {
    const b = base[i];
    const bs = bucketStart(b.time, tf);
    if (!cur || cur.time !== bs) {
      cur = { time: bs, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      out.push(cur);
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return out;
}

/** As velas mais recentes antes de `to` (exclusivo), no máximo `countBack`. */
export function sliceBefore(bars: Bar[], to: number, countBack: number): { bars: Bar[]; noMore: boolean } {
  let end = bars.length;
  while (end > 0 && bars[end - 1].time >= to) end--;
  const start = Math.max(0, end - countBack);
  return { bars: bars.slice(start, end), noMore: start === 0 };
}

/** Os ids de intervalo da biblioteca e a duração de cada um. */
export const TIMEFRAME_SECONDS: Record<string, number> = {
  '1': 60,
  '3': 180,
  '5': 300,
  '15': 900,
  '30': 1800,
  '60': 3600,
  '120': 7200,
  '240': 14400,
  '1D': 86400,
  '1W': 604800,
};
