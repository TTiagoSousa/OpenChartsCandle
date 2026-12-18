import { theme } from './theme';
import type { Bar, ChartType } from './types';
import { withAlpha } from './utils';
import type { PaneView } from './view';

/**
 * Tipos de gráfico que só olham para o preço (Renko, Line Break, Kagi, Ponto e Figura).
 * Os tijolos não correspondem 1:1 às barras: cada um guarda o índice da barra que o completou e é
 * desenhado no eixo de tempo normal, por isso os desenhos ancorados no tempo continuam no sítio.
 */
export type DerivedChartType = 'renko' | 'linebreak' | 'kagi' | 'pnf';

export const DERIVED_TYPES: readonly DerivedChartType[] = ['renko', 'linebreak', 'kagi', 'pnf'];

export function isDerivedType(t: ChartType): t is DerivedChartType {
  return (DERIVED_TYPES as readonly string[]).includes(t);
}

/** Definições dos tipos derivados (diálogo do menu de tipo de gráfico). */
export interface DerivedSettings {
  renko: { mode: 'atr' | 'fixed'; atrLength: number; boxSize: number };
  linebreak: { lines: number };
  kagi: { mode: 'percent' | 'atr' | 'fixed'; percent: number; atrLength: number; reversal: number };
  pnf: { mode: 'atr' | 'fixed'; atrLength: number; boxSize: number; reversal: number };
}

export const DEFAULT_DERIVED_SETTINGS: DerivedSettings = {
  renko: { mode: 'atr', atrLength: 14, boxSize: 10 },
  linebreak: { lines: 3 },
  kagi: { mode: 'percent', percent: 1, atrLength: 14, reversal: 10 },
  pnf: { mode: 'atr', atrLength: 14, boxSize: 10, reversal: 3 },
};

/** Um tijolo / linha / coluna. `left`..`right` em índices (fracionários) das barras do gráfico. */
export interface DerivedBar extends Bar {
  /** Índice da barra que o completou (a sua `time`). */
  index: number;
  left: number;
  right: number;
  up: boolean;
  /** Kagi: a linha começa grossa (yang). */
  thick?: boolean;
  /** Kagi: preço onde muda de espessura (NaN = não muda). */
  switchAt?: number;
  /** Ponto e Figura: tamanho da caixa. */
  box?: number;
}

/** ATR de Wilder sobre as barras (as completas: sem a última, que ainda se está a formar). */
export function atrOf(bars: Bar[], length: number): number {
  const n = bars.length - 1;
  if (n < 2) return bars.length ? Math.abs(bars[0].high - bars[0].low) || Math.abs(bars[0].close) * 0.01 : 1;
  const len = Math.max(1, Math.min(length, n - 1));
  let atr = 0;
  for (let i = 1; i <= len; i++) atr += trueRange(bars, i);
  atr /= len;
  for (let i = len + 1; i < n; i++) atr = (atr * (len - 1) + trueRange(bars, i)) / len;
  return atr;
}

function trueRange(bars: Bar[], i: number): number {
  const b = bars[i];
  const pc = bars[i - 1].close;
  return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
}

/** Arredonda para o tick do símbolo, nunca abaixo dele. */
function toTick(v: number, precision: number): number {
  const tick = Math.pow(10, -precision);
  return Math.max(tick, Math.round(v / tick) * tick);
}

/** Calcula os tijolos de um tipo derivado. `box` é o tamanho já resolvido (ATR ou fixo). */
export function computeDerived(type: DerivedChartType, bars: Bar[], s: DerivedSettings, box: number): DerivedBar[] {
  if (!bars.length || !(box > 0)) return [];
  switch (type) {
    case 'renko':
      return layoutGroups(renko(bars, box));
    case 'linebreak':
      return layoutGroups(lineBreak(bars, Math.max(1, Math.round(s.linebreak.lines))));
    case 'kagi':
      return kagi(bars, s.kagi.mode === 'percent' ? NaN : box, s.kagi.percent / 100);
    case 'pnf':
      return pointAndFigure(bars, box, Math.max(1, Math.round(s.pnf.reversal)));
  }
}

/** Tamanho da caixa / reversão de um tipo, conforme as definições. */
export function resolveBox(type: DerivedChartType, bars: Bar[], s: DerivedSettings, precision: number): number {
  switch (type) {
    case 'renko':
      return s.renko.mode === 'fixed' ? Math.max(Math.pow(10, -precision), s.renko.boxSize) : toTick(atrOf(bars, s.renko.atrLength), precision);
    case 'pnf':
      return s.pnf.mode === 'fixed' ? Math.max(Math.pow(10, -precision), s.pnf.boxSize) : toTick(atrOf(bars, s.pnf.atrLength), precision);
    case 'kagi':
      if (s.kagi.mode === 'fixed') return Math.max(Math.pow(10, -precision), s.kagi.reversal);
      if (s.kagi.mode === 'atr') return toTick(atrOf(bars, s.kagi.atrLength), precision);
      return 1; // percentagem: não usa caixa
    case 'linebreak':
      return 1;
  }
}

function brick(bars: Bar[], i: number, open: number, close: number): DerivedBar {
  const up = close >= open;
  return { time: bars[i].time, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: bars[i].volume, index: i, left: i, right: i, up };
}

/** Renko clássico pelo fecho: um tijolo novo a cada `box`, reversão a 2 caixas. */
function renko(bars: Bar[], box: number): DerivedBar[] {
  const out: DerivedBar[] = [];
  let lo = Math.floor(bars[0].close / box) * box;
  let hi = lo + box;
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    let guard = 0;
    while (c >= hi + box && guard++ < 10000) {
      out.push(brick(bars, i, hi, hi + box));
      lo = hi;
      hi += box;
    }
    while (c <= lo - box && guard++ < 10000) {
      out.push(brick(bars, i, lo, lo - box));
      hi = lo;
      lo -= box;
    }
  }
  return out;
}

/** Line Break: linha nova quando o fecho passa a última; reversão quando passa as `n` últimas. */
function lineBreak(bars: Bar[], n: number): DerivedBar[] {
  const out: DerivedBar[] = [];
  let i = 1;
  // primeira linha: da abertura ao primeiro fecho diferente
  const first = bars[0].open;
  while (i < bars.length && bars[i - 1].close === first) i++;
  if (bars[i - 1].close === first) return out;
  out.push(brick(bars, i - 1, first, bars[i - 1].close));
  for (; i < bars.length; i++) {
    const c = bars[i].close;
    const last = out[out.length - 1];
    const recent = out.slice(-n);
    const hi = Math.max(...recent.map((b) => b.high));
    const lo = Math.min(...recent.map((b) => b.low));
    if (last.up) {
      if (c > last.close) out.push(brick(bars, i, last.close, c));
      else if (c < lo) out.push(brick(bars, i, last.open, c));
    } else {
      if (c < last.close) out.push(brick(bars, i, last.close, c));
      else if (c > hi) out.push(brick(bars, i, last.open, c));
    }
  }
  return out;
}

/** Kagi: a linha segue o preço e só muda de sentido com uma reversão de `amount` (ou `pct`). */
function kagi(bars: Bar[], amount: number, pct: number): DerivedBar[] {
  const out: DerivedBar[] = [];
  const rev = (p: number): number => (isNaN(amount) ? Math.abs(p) * pct : amount);
  let start = bars[0].close;
  let startIdx = 0;
  let ext = start;
  let dir = 0; // 0 = ainda sem sentido
  let thick = true;
  let shoulder = NaN; // último topo
  let waist = NaN; // último fundo
  const push = (endIdx: number): void => {
    const up = ext >= start;
    // muda de espessura ao passar o último topo (sobe → grossa) ou o último fundo (desce → fina)
    let switchAt = NaN;
    let next = thick;
    if (up && !thick && isFinite(shoulder) && ext > shoulder) {
      switchAt = shoulder;
      next = true;
    } else if (!up && thick && isFinite(waist) && ext < waist) {
      switchAt = waist;
      next = false;
    }
    out.push({ time: bars[endIdx].time, open: start, close: ext, high: Math.max(start, ext), low: Math.min(start, ext), volume: bars[endIdx].volume, index: endIdx, left: startIdx, right: endIdx, up, thick, switchAt });
    thick = next;
    if (up) shoulder = ext;
    else waist = ext;
  };
  for (let i = 1; i < bars.length; i++) {
    const c = bars[i].close;
    if (dir === 0) {
      if (Math.abs(c - start) >= rev(start)) {
        dir = c > start ? 1 : -1;
        ext = c;
        thick = dir > 0;
      }
      continue;
    }
    if (dir > 0) {
      if (c > ext) ext = c;
      else if (ext - c >= rev(ext)) {
        push(i);
        start = ext;
        startIdx = i;
        ext = c;
        dir = -1;
      }
    } else {
      if (c < ext) ext = c;
      else if (c - ext >= rev(ext)) {
        push(i);
        start = ext;
        startIdx = i;
        ext = c;
        dir = 1;
      }
    }
  }
  if (dir !== 0) push(bars.length - 1); // a linha em curso
  return out;
}

/** Ponto e Figura pelas máximas/mínimas: colunas de X (sobe) e O (desce), reversão de `reversal` caixas. */
function pointAndFigure(bars: Bar[], box: number, reversal: number): DerivedBar[] {
  const out: DerivedBar[] = [];
  const fl = (p: number): number => Math.floor(p / box + 1e-9) * box;
  const ce = (p: number): number => Math.ceil(p / box - 1e-9) * box;
  let up = true;
  let top = ce(bars[0].high);
  let bottom = fl(bars[0].low);
  if (top - bottom < box) top = bottom + box;
  let startIdx = 0;
  let lastIdx = 0;
  const close = (endIdx: number): void => {
    out.push({ time: bars[endIdx].time, open: up ? bottom : top, close: up ? top : bottom, high: top, low: bottom, volume: bars[endIdx].volume, index: endIdx, left: startIdx, right: endIdx, up, box });
  };
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (up) {
      if (ce(b.high) > top) {
        top = ce(b.high);
        lastIdx = i;
      } else if (top - fl(b.low) >= (reversal + 1) * box) {
        close(lastIdx);
        up = false;
        top -= box;
        bottom = fl(b.low);
        startIdx = lastIdx = i;
      }
    } else {
      if (fl(b.low) < bottom) {
        bottom = fl(b.low);
        lastIdx = i;
      } else if (ce(b.high) - bottom >= (reversal + 1) * box) {
        close(lastIdx);
        up = true;
        bottom += box;
        top = ce(b.high);
        startIdx = lastIdx = i;
      }
    }
  }
  close(bars.length - 1);
  return out;
}

/**
 * Renko / Line Break: os tijolos completos na mesma barra repartem o espaço dessa barra; cada um começa onde
 * acaba o anterior (degraus contínuos no tempo).
 */
function layoutGroups(items: DerivedBar[]): DerivedBar[] {
  let k = 0;
  let prevRight = NaN;
  while (k < items.length) {
    let e = k;
    while (e + 1 < items.length && items[e + 1].index === items[k].index) e++;
    const m = e - k + 1;
    const idx = items[k].index;
    for (let j = k; j <= e; j++) {
      const right = idx - 0.5 + (j - k + 1) / m;
      const own = idx - 0.5 + (j - k) / m;
      items[j].left = isFinite(prevRight) && j === k ? Math.min(prevRight, own) : own;
      items[j].right = right;
      prevRight = right;
    }
    k = e + 1;
  }
  return items;
}

/** Os itens que tocam as barras `from`..`to` (pesquisa binária pelo lado direito). */
export function visibleDerived(items: DerivedBar[], from: number, to: number): [number, number] {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].right < from - 1) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < items.length && items[end].left <= to + 1) end++;
  return [lo, end - 1];
}

/** Máxima e mínima dos itens visíveis (escala automática). */
export function derivedRange(items: DerivedBar[], from: number, to: number): [number, number] | null {
  const [a, b] = visibleDerived(items, from, to);
  if (b < a) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = a; i <= b; i++) {
    if (items[i].low < lo) lo = items[i].low;
    if (items[i].high > hi) hi = items[i].high;
  }
  return lo <= hi ? [lo, hi] : null;
}

/** Desenha os itens de um tipo derivado no painel principal. */
export function drawDerived(v: PaneView, type: DerivedChartType, items: DerivedBar[]): void {
  const [a, b] = visibleDerived(items, v.from, v.to);
  if (b < a) return;
  const ctx = v.ctx;
  const X = (i: number): number => v.ts.indexToX(i);
  const Y = (p: number): number => v.ps.priceToY(p);
  ctx.save();
  if (type === 'renko' || type === 'linebreak') {
    for (let i = a; i <= b; i++) {
      const it = items[i];
      const x1 = Math.round(X(it.left)) + 1;
      const x2 = Math.round(X(it.right));
      const y1 = Math.round(Y(it.high));
      const y2 = Math.round(Y(it.low));
      const col = it.up ? theme.up : theme.down;
      ctx.fillStyle = withAlpha(col, 0.85);
      ctx.fillRect(x1, y1, Math.max(1, x2 - x1), Math.max(1, y2 - y1));
      if (x2 - x1 > 3) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.strokeRect(x1 + 0.5, y1 + 0.5, Math.max(1, x2 - x1) - 1, Math.max(1, y2 - y1) - 1);
      }
    }
  } else if (type === 'kagi') {
    ctx.lineJoin = 'miter';
    for (let i = a; i <= b; i++) {
      const it = items[i];
      const x = Math.round(X(it.left)) + 0.5;
      const seg = (p1: number, p2: number, thick: boolean): void => {
        ctx.strokeStyle = thick ? theme.up : theme.down;
        ctx.lineWidth = thick ? 3 : 1;
        ctx.beginPath();
        ctx.moveTo(x, Y(p1));
        ctx.lineTo(x, Y(p2));
        ctx.stroke();
      };
      const thick = it.thick !== false;
      if (it.switchAt !== undefined && isFinite(it.switchAt)) {
        seg(it.open, it.switchAt, thick);
        seg(it.switchAt, it.close, !thick);
      } else seg(it.open, it.close, thick);
      // ligação horizontal até à linha seguinte (ou até à última barra)
      const next = items[i + 1];
      const endThick = it.switchAt !== undefined && isFinite(it.switchAt) ? !thick : thick;
      const xr = next ? Math.round(X(next.left)) + 0.5 : Math.round(X(it.right)) + 0.5;
      ctx.strokeStyle = endThick ? theme.up : theme.down;
      ctx.lineWidth = endThick ? 3 : 1;
      ctx.beginPath();
      ctx.moveTo(x, Y(it.close));
      ctx.lineTo(xr, Y(it.close));
      ctx.stroke();
    }
  } else {
    // Ponto e Figura
    ctx.lineWidth = 1.5;
    for (let i = a; i <= b; i++) {
      const it = items[i];
      const box = it.box ?? 1;
      const x1 = X(it.left - 0.45);
      const x2 = X(it.right + 0.45);
      const cx = (x1 + x2) / 2;
      const n = Math.round((it.high - it.low) / box);
      const bh = Math.abs(Y(it.low) - Y(it.low + box));
      const s = Math.max(2, Math.min(bh, x2 - x1, 40) / 2 - 1);
      ctx.strokeStyle = it.up ? theme.up : theme.down;
      ctx.beginPath();
      for (let k = 0; k < n; k++) {
        const cy = Y(it.low + (k + 0.5) * box);
        if (it.up) {
          ctx.moveTo(cx - s, cy - s);
          ctx.lineTo(cx + s, cy + s);
          ctx.moveTo(cx + s, cy - s);
          ctx.lineTo(cx - s, cy + s);
        } else {
          ctx.moveTo(cx + s, cy);
          ctx.arc(cx, cy, s, 0, Math.PI * 2);
        }
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}
