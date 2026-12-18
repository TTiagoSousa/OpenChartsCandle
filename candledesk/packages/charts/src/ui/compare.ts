import type { Chart } from '../core/chart';
import { bucketStart, normalizeBars } from '../core/data';
import type { ChartOverlay } from '../core/overlay';
import type { Bar, Timeframe } from '../core/types';
import { clamp } from '../core/utils';
import type { PaneView } from '../core/view';
import type { Datafeed } from '../datafeed';

export const COMPARE_COLORS = ['#f7a21b', '#ab47bc', '#26c6da', '#ec407a', '#9ccc65', '#ffee58', '#8d6e63', '#5c6bc0'];

/** Um símbolo comparado, com as suas barras no intervalo do gráfico. */
export interface CompareSeries {
  symbol: string;
  color: string;
  bars: Bar[];
  noMore: boolean;
  loading: boolean;
  ctrl: AbortController;
  unsub: (() => void) | null;
}

export interface CompareHost {
  chart: Chart;
  datafeed: Datafeed;
  timeframe(): Timeframe;
  countBack(): number;
  /** A lista mudou ou chegaram barras (legenda, estado guardado). */
  changed(listChanged: boolean): void;
  error(err: unknown): void;
}

/**
 * Comparar símbolos: cada um é uma linha no painel principal, normalizada em % desde a primeira barra
 * visível (a escala passa a percentagem enquanto houver comparações). As barras vêm do mesmo datafeed
 * (`getBars` + `subscribeBars`) e completam-se para trás quando o gráfico carrega histórico mais antigo.
 */
export class Compare implements ChartOverlay {
  series: CompareSeries[] = [];
  private gen = 0;

  constructor(private host: CompareHost) {
    host.chart.historyLoaded.on(() => this.backfillAll());
  }

  private get chart(): Chart {
    return this.host.chart;
  }

  get symbols(): string[] {
    return this.series.map((s) => s.symbol);
  }

  add(symbol: string, color?: string): void {
    if (this.series.some((s) => s.symbol === symbol)) return;
    const used = new Set(this.series.map((s) => s.color));
    const c = color ?? COMPARE_COLORS.find((x) => !used.has(x)) ?? COMPARE_COLORS[this.series.length % COMPARE_COLORS.length];
    const s: CompareSeries = { symbol, color: c, bars: [], noMore: false, loading: false, ctrl: new AbortController(), unsub: null };
    this.series.push(s);
    this.host.changed(true);
    void this.loadSeries(s, this.gen);
  }

  remove(symbol: string): void {
    const s = this.series.find((x) => x.symbol === symbol);
    if (!s) return;
    this.stop(s);
    this.series = this.series.filter((x) => x !== s);
    this.host.changed(true);
    this.chart.requestRender();
  }

  clear(): void {
    for (const s of this.series) this.stop(s);
    this.series = [];
    this.host.changed(true);
    this.chart.requestRender();
  }

  /** Outro intervalo ou outro símbolo principal: voltar a carregar todas as séries. */
  reload(): void {
    this.gen++;
    for (const s of this.series) {
      this.stop(s);
      s.bars = [];
      s.noMore = false;
      s.ctrl = new AbortController();
      void this.loadSeries(s, this.gen);
    }
  }

  destroy(): void {
    this.gen++;
    for (const s of this.series) this.stop(s);
  }

  private stop(s: CompareSeries): void {
    s.ctrl.abort();
    s.unsub?.();
    s.unsub = null;
  }

  private alive(s: CompareSeries, gen: number): boolean {
    return gen === this.gen && this.series.includes(s) && !s.ctrl.signal.aborted;
  }

  private async fetch(s: CompareSeries, to: number, countBack: number, first: boolean): Promise<{ bars: Bar[]; noMore: boolean }> {
    const r = await this.host.datafeed.getBars(s.symbol, this.host.timeframe(), { to, countBack, signal: s.ctrl.signal, firstRequest: first });
    if (Array.isArray(r)) return { bars: normalizeBars(r), noMore: true };
    return { bars: normalizeBars(r?.bars ?? []), noMore: !!r?.noMore };
  }

  private async loadSeries(s: CompareSeries, gen: number): Promise<void> {
    const tf = this.host.timeframe();
    const main = this.chart.bars;
    const lastMain = main[main.length - 1]?.time;
    const to = lastMain !== undefined ? lastMain + tf.seconds : bucketStart(Date.now() / 1000, tf.seconds) + tf.seconds;
    const count = Math.max(this.host.countBack(), main.length + 10);
    s.loading = true;
    try {
      const r = await this.fetch(s, to, count, true);
      if (!this.alive(s, gen)) return;
      s.bars = r.bars;
      s.noMore = r.noMore || r.bars.length === 0;
      s.unsub = this.host.datafeed.subscribeBars(s.symbol, tf, (bar) => {
        if (!this.alive(s, gen)) return;
        this.merge(s, bar);
        this.chart.requestRender();
        this.host.changed(false);
      });
    } catch (err) {
      if (this.alive(s, gen)) this.host.error(err);
    } finally {
      s.loading = false;
    }
    this.host.changed(false);
    this.chart.requestRender();
    void this.backfill(s, gen);
  }

  private merge(s: CompareSeries, bar: Bar): void {
    const t = bar.time > 1e11 ? Math.floor(bar.time / 1000) : bar.time;
    const b = { time: t, open: +bar.open, high: +bar.high, low: +bar.low, close: +bar.close, volume: +(bar.volume ?? 0) };
    const last = s.bars[s.bars.length - 1];
    if (!last || t > last.time) s.bars.push(b);
    else if (t === last.time) s.bars[s.bars.length - 1] = b;
  }

  private backfillAll(): void {
    for (const s of this.series) void this.backfill(s, this.gen);
  }

  /** Mais barras antigas enquanto o gráfico tiver barras antes da primeira da série. */
  private async backfill(s: CompareSeries, gen: number): Promise<void> {
    if (s.loading || s.noMore || !s.bars.length) return;
    const main = this.chart.bars;
    if (!main.length || main[0].time >= s.bars[0].time) return;
    const tf = this.host.timeframe().seconds;
    const need = Math.ceil((s.bars[0].time - main[0].time) / tf) + 10;
    s.loading = true;
    try {
      const r = await this.fetch(s, s.bars[0].time, Math.max(this.host.countBack(), need), false);
      if (!this.alive(s, gen)) return;
      const first = s.bars[0].time;
      const older = r.bars.filter((b) => b.time < first);
      s.bars = older.concat(s.bars);
      if (r.noMore || !older.length) s.noMore = true;
    } catch (err) {
      if (this.alive(s, gen)) this.host.error(err);
      return;
    } finally {
      s.loading = false;
    }
    this.chart.requestRender();
    void this.backfill(s, gen);
  }

  // ======================= normalização =======================

  /** Índice da última barra com `time <= t` (ou -1). */
  private static at(bars: Bar[], t: number): number {
    let lo = 0;
    let hi = bars.length - 1;
    if (hi < 0 || bars[0].time > t) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Fator que leva o preço do comparado à escala do principal (mesma % desde a primeira barra visível). */
  private factor(v: PaneView, s: CompareSeries): number | null {
    const main = this.chart.bars;
    if (!main.length || !s.bars.length) return null;
    const i0 = clamp(Math.round(v.from), 0, main.length - 1);
    const t0 = main[i0].time;
    let k = Compare.at(s.bars, t0);
    if (k < 0) k = 0;
    const base = s.bars[k].close;
    return base ? main[i0].close / base : null;
  }

  /** Variação em % do comparado na barra do gráfico `index` (legenda), desde a primeira visível. */
  percentAt(s: CompareSeries, index: number): number | null {
    const v = this.chart.mainView();
    const main = this.chart.bars;
    const f = this.factor(v, s);
    if (f === null || !main.length) return null;
    const i = clamp(index, 0, main.length - 1);
    const k = Compare.at(s.bars, main[i].time);
    if (k < 0) return null;
    const i0 = clamp(Math.round(v.from), 0, main.length - 1);
    const base = main[i0].close;
    return base ? ((s.bars[k].close * f - base) / base) * 100 : null;
  }

  /** Barras visíveis de uma série (até à última barra do gráfico: no replay não se vê o futuro). */
  private visible(v: PaneView, s: CompareSeries): [number, number] {
    const main = this.chart.bars;
    const tFrom = v.data.indexToTime(v.from - 1);
    const tTo = Math.min(v.data.indexToTime(v.to + 1), main[main.length - 1]?.time ?? Infinity);
    const a = Math.max(0, Compare.at(s.bars, tFrom));
    const b = Compare.at(s.bars, tTo);
    return [a, b];
  }

  range(v: PaneView): [number, number] | null {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of this.series) {
      const f = this.factor(v, s);
      if (f === null) continue;
      const [a, b] = this.visible(v, s);
      for (let i = a; i <= b; i++) {
        const c = s.bars[i].close * f;
        if (c < lo) lo = c;
        if (c > hi) hi = c;
      }
    }
    return lo <= hi ? [lo, hi] : null;
  }

  draw(v: PaneView): void {
    const ctx = v.ctx;
    for (const s of this.series) {
      const f = this.factor(v, s);
      if (f === null) continue;
      const [a, b] = this.visible(v, s);
      if (b < a) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = a; i <= b; i++) {
        const x = v.timeToX(s.bars[i].time);
        const y = v.priceToY(s.bars[i].close * f);
        if (i === a) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  axisLabels(v: PaneView): { price: number; color: string; fg: string }[] {
    const out: { price: number; color: string; fg: string }[] = [];
    for (const s of this.series) {
      const f = this.factor(v, s);
      if (f === null) continue;
      const [, b] = this.visible(v, s);
      if (b >= 0) out.push({ price: s.bars[b].close * f, color: s.color, fg: '#131722' });
    }
    return out;
  }
}
