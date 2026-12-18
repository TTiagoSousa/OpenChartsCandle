import type { Chart } from '../core/chart';
import type { ChartOverlay, OverlayAxisLabel, OverlayPointer } from '../core/overlay';
import { font } from '../core/theme';
import { withAlpha } from '../core/utils';
import type { PaneView } from '../core/view';

/** Condição de um alerta de preço (quem avalia é a aplicação, não o terminal). */
export type AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'greater' | 'less';

/** Um alerta de preço mostrado no gráfico. */
export interface ChartAlert {
  id: string;
  symbol: string;
  price: number;
  condition: AlertCondition;
  message?: string;
  /** Cor da linha. Por omissão âmbar. */
  color?: string;
  /** Inativo: a linha fica esbatida. */
  active: boolean;
}

export const ALERT_CONDITIONS: { id: AlertCondition; label: string }[] = [
  { id: 'crossing', label: 'Cruzamento' },
  { id: 'crossing_up', label: 'Cruzamento para cima' },
  { id: 'crossing_down', label: 'Cruzamento para baixo' },
  { id: 'greater', label: 'Maior que' },
  { id: 'less', label: 'Menor que' },
];

export const ALERT_COLOR = '#ff9800';

export interface AlertLayerCallbacks {
  /** O alerta foi arrastado para outro preço. */
  onChange: (a: ChartAlert) => void;
  /** O "×" da etiqueta foi clicado. */
  onRemove: (a: ChartAlert) => void;
  /** Clique na etiqueta (editar). */
  onEdit: (a: ChartAlert) => void;
}

interface TagHit {
  alert: ChartAlert;
  x: number;
  y: number;
  w: number;
  h: number;
  closeX: number;
}

/** Linhas tracejadas dos alertas do símbolo atual, com sino no eixo de preços; arrastáveis. */
export class AlertLayer implements ChartOverlay {
  alerts: ChartAlert[] = [];
  /** Mostrar as linhas (a opção `alerts` do terminal). */
  enabled = true;
  private tags: TagHit[] = [];
  private drag: { alert: ChartAlert; dy: number; startPrice: number; moved: boolean; onTag: boolean } | null = null;

  constructor(private chart: Chart, private cb: AlertLayerCallbacks) {}

  /** Os alertas do símbolo do gráfico. */
  visible(): ChartAlert[] {
    if (!this.enabled) return [];
    const sym = this.chart.symbol.symbol;
    return this.alerts.filter((a) => a.symbol === sym && isFinite(a.price));
  }

  private colorOf(a: ChartAlert): string {
    const c = a.color ?? ALERT_COLOR;
    return a.active ? c : withAlpha(c, 0.45);
  }

  draw(v: PaneView): void {
    this.tags = [];
    const list = this.visible();
    if (!list.length) return;
    const ctx = v.ctx;
    ctx.save();
    ctx.font = font(11);
    for (const a of list) {
      const y = Math.round(v.priceToY(a.price)) + 0.5;
      if (y < -20 || y > v.height + 20) continue;
      const col = this.colorOf(a);
      ctx.strokeStyle = col;
      ctx.lineWidth = this.drag?.alert === a ? 2 : 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(v.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
      // etiqueta à direita: sino + texto + ×
      const label = (a.message?.trim() || `${ALERT_CONDITIONS.find((c) => c.id === a.condition)?.label ?? ''} ${v.fmt(a.price)}`).slice(0, 40);
      const tw = ctx.measureText(label).width;
      const w = tw + 46;
      const h = 18;
      const x = Math.max(4, v.width - w - 28);
      const top = Math.round(y - h / 2);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(x, top, w, h, 3);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      bell(ctx, x + 10, top + h / 2);
      ctx.fillText(label, x + 20, top + h / 2 + 0.5);
      const cx = x + w - 11;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx - 3.5, top + h / 2 - 3.5);
      ctx.lineTo(cx + 3.5, top + h / 2 + 3.5);
      ctx.moveTo(cx + 3.5, top + h / 2 - 3.5);
      ctx.lineTo(cx - 3.5, top + h / 2 + 3.5);
      ctx.stroke();
      this.tags.push({ alert: a, x, y: top, w, h, closeX: cx - 8 });
    }
    ctx.restore();
  }

  axisLabels(): OverlayAxisLabel[] {
    return this.visible().map((a) => ({ price: a.price, color: this.colorOf(a), icon: 'bell' as const, fg: '#ffffff' }));
  }

  private hit(v: PaneView, p: OverlayPointer): { alert: ChartAlert; part: 'line' | 'tag' | 'close' } | null {
    for (let i = this.tags.length - 1; i >= 0; i--) {
      const t = this.tags[i];
      if (!p.onAxis && p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) return { alert: t.alert, part: p.x >= t.closeX ? 'close' : 'tag' };
    }
    const list = this.visible();
    for (let i = list.length - 1; i >= 0; i--) {
      const dy = Math.abs(v.priceToY(list[i].price) - p.y);
      if (dy <= (p.onAxis ? 10 : 4)) return { alert: list[i], part: 'line' };
    }
    return null;
  }

  hover(v: PaneView, p: OverlayPointer): string | null {
    const h = this.hit(v, p);
    if (!h) return null;
    return h.part === 'close' ? 'pointer' : 'ns-resize';
  }

  pointerDown(v: PaneView, p: OverlayPointer): boolean {
    const h = this.hit(v, p);
    if (!h) return false;
    if (h.part === 'close') {
      this.cb.onRemove(h.alert);
      return true;
    }
    this.drag = { alert: h.alert, dy: p.y - v.priceToY(h.alert.price), startPrice: h.alert.price, moved: false, onTag: h.part === 'tag' };
    return true;
  }

  pointerMove(v: PaneView, p: OverlayPointer): void {
    const d = this.drag;
    if (!d) return;
    const price = roundTick(v.yToPrice(p.y - d.dy), v.tick);
    if (!d.moved && Math.abs(v.priceToY(price) - v.priceToY(d.startPrice)) < 2) return;
    d.moved = true;
    d.alert.price = price;
    this.chart.requestRender();
  }

  pointerUp(): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.moved && d.alert.price !== d.startPrice) this.cb.onChange(d.alert);
    else if (!d.moved && d.onTag) this.cb.onEdit(d.alert);
    this.chart.requestRender();
  }
}

function roundTick(p: number, tick: number): number {
  return Math.round(p / tick) * tick;
}

function bell(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.beginPath();
  ctx.moveTo(cx - 4, cy + 2.5);
  ctx.lineTo(cx - 3, cy + 1.2);
  ctx.lineTo(cx - 3, cy - 1.2);
  ctx.quadraticCurveTo(cx - 3, cy - 4.5, cx, cy - 4.5);
  ctx.quadraticCurveTo(cx + 3, cy - 4.5, cx + 3, cy - 1.2);
  ctx.lineTo(cx + 3, cy + 1.2);
  ctx.lineTo(cx + 4, cy + 2.5);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy + 3.8, 1.2, 0, Math.PI * 2);
  ctx.fill();
}
