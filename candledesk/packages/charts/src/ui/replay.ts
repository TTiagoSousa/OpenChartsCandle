import type { Chart } from '../core/chart';
import type { ChartOverlay, OverlayAxisLabel, OverlayPointer } from '../core/overlay';
import { font, theme } from '../core/theme';
import type { Bar } from '../core/types';
import { clamp, formatNumber, withAlpha } from '../core/utils';
import type { PaneView } from '../core/view';
import { ReplayReport, replayReportDialog } from './dialogs-extra';
import { h, tooltip } from './dom';
import { icon } from './icons';

/** O que o replay precisa do terminal. */
export interface ReplayHost {
  chart: Chart;
  /** Onde fica a barra de controlo (a `.tc-chart-wrap`). */
  wrap: HTMLElement;
  /** Barras com `time > after`, das mais antigas para as mais recentes (até `count`). */
  fetchAfter(after: number, count: number): Promise<Bar[]>;
  /** Sair: o terminal volta a carregar o símbolo em tempo real. */
  exit(): void;
  /** O estado mudou (para `replayChanged`). */
  changed(active: boolean, time: number | null): void;
}

export type ReplayState = 'off' | 'select' | 'on';

export const REPLAY_SPEEDS = [0.5, 1, 2, 3, 5, 10];

interface Fill {
  time: number;
  price: number;
  qty: number; // > 0 compra, < 0 venda
}

/**
 * Bar Replay ao estilo TradingView: escolher a barra de corte (à direita fica esbatido), depois avançar barra
 * a barra (play/pausa, velocidade, passo atrás) com negociação simulada (comprar, vender, fechar) e relatório.
 * Enquanto dura, as barras em tempo real ficam guardadas (a subscrição do datafeed continua viva).
 */
export class Replay implements ChartOverlay {
  state: ReplayState = 'off';
  speed = 1;
  private future: Bar[] = [];
  /** Barras em tempo real que chegaram durante o replay. */
  private live: Bar[] = [];
  private timer = 0;
  private fetching = false;
  private ended = false;
  private bar: HTMLElement | null = null;
  private els: Record<string, HTMLElement> = {};
  // negociação simulada
  private qty = 1;
  private pos = 0;
  private avg = 0;
  private realized = 0;
  private closed: number[] = [];
  private fills: Fill[] = [];
  private peak = 0;
  private maxDD = 0;

  constructor(private host: ReplayHost) {}

  private get chart(): Chart {
    return this.host.chart;
  }

  get active(): boolean {
    return this.state !== 'off';
  }

  /** Instante da última barra mostrada no replay, ou null. */
  get time(): number | null {
    if (this.state !== 'on') return null;
    const b = this.chart.bars;
    return b.length ? b[b.length - 1].time : null;
  }

  get playing(): boolean {
    return this.timer !== 0;
  }

  // ======================= fluxo =======================

  /** Botão "Replay": escolher a barra de corte no gráfico. */
  select(): void {
    if (this.state === 'on') this.restoreAll();
    this.pause();
    this.state = 'select';
    this.chart.addOverlay(this);
    this.renderBar();
    this.chart.requestRender();
    this.host.changed(true, null);
  }

  /** Corta no índice `i` das barras carregadas: as seguintes passam a ser o futuro do replay. */
  cut(i: number): void {
    const c = this.chart;
    const bars = c.bars;
    if (!bars.length) return;
    const k = clamp(Math.round(i), 0, bars.length - 1);
    this.future = bars.slice(k + 1).map((b) => ({ ...b }));
    this.ended = false;
    // as barras à direita não podem voltar a entrar pelo histórico
    c.history.liveGap = false;
    c.history.follow = false;
    c.replaceData(bars.slice(0, k + 1), c.data.tf, false);
    c.ts.rightOffset = 10;
    c.ts.constrain();
    c.viewChanged.emit();
    this.state = 'on';
    c.countdown = false;
    this.chart.addOverlay(this);
    this.renderBar();
    this.updateEquity();
    c.requestRender();
    this.host.changed(true, this.time);
  }

  /** Corta no instante `time` (depois de mudar de intervalo, por exemplo). */
  cutAtTime(time: number): void {
    const c = this.chart;
    if (!c.bars.length) return;
    this.cut(c.data.indexAt(time));
  }

  /** O terminal vai trocar as barras (outro intervalo): parar sem perder a negociação simulada. */
  suspend(): void {
    this.pause();
    this.future = [];
    this.live = [];
  }

  /** Barra em tempo real do datafeed durante o replay: guardada, não mostrada. */
  onRealtime(bar: Bar): void {
    const t = bar.time > 1e11 ? Math.floor(bar.time / 1000) : bar.time;
    const b = { ...bar, time: t };
    const last = this.live[this.live.length - 1];
    if (last && last.time === t) this.live[this.live.length - 1] = b;
    else if (!last || t > last.time) this.live.push(b);
  }

  /** Avança uma barra. */
  async next(): Promise<boolean> {
    if (this.state !== 'on' || this.fetching) return false;
    const c = this.chart;
    const lastTime = c.bars[c.bars.length - 1]?.time ?? -Infinity;
    if (!this.future.length) {
      this.fetching = true;
      try {
        const more = await this.host.fetchAfter(lastTime, 500);
        if (this.state !== 'on') return false;
        this.future = more.filter((b) => b.time > lastTime);
      } catch {
        this.future = [];
      } finally {
        this.fetching = false;
      }
      if (!this.future.length) this.future = this.live.filter((b) => b.time > lastTime);
      this.live = this.live.filter((b) => b.time > (this.future[this.future.length - 1]?.time ?? lastTime));
    }
    const b = this.future.shift();
    if (!b) {
      this.ended = true;
      this.pause();
      this.renderBar();
      return false;
    }
    c.update(b);
    this.updateEquity();
    this.renderStatus();
    this.host.changed(true, this.time);
    return true;
  }

  /** Recua uma barra (as operações simuladas feitas depois ficam como estão). */
  prev(): void {
    if (this.state !== 'on') return;
    const c = this.chart;
    const bars = c.bars;
    if (bars.length <= 1) return;
    this.future.unshift({ ...bars[bars.length - 1] });
    this.ended = false;
    c.replaceData(bars.slice(0, -1), c.data.tf, false);
    this.renderStatus();
    this.host.changed(true, this.time);
  }

  play(): void {
    if (this.state !== 'on' || this.timer) return;
    this.timer = window.setInterval(() => void this.next(), 1000 / this.speed);
    this.renderBar();
  }

  pause(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
    if (this.bar) this.renderBar();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  setSpeed(s: number): void {
    this.speed = s;
    if (this.playing) {
      this.pause();
      this.play();
    }
  }

  /** Volta a pôr o futuro nas barras (para escolher outro corte). */
  private restoreAll(): void {
    const c = this.chart;
    if (this.future.length) {
      const lastTime = c.bars[c.bars.length - 1]?.time ?? -Infinity;
      c.replaceData(c.bars.concat(this.future.filter((b) => b.time > lastTime)), c.data.tf, false);
    }
    this.future = [];
  }

  /** Sair do replay: relatório (se houve operações) e volta ao tempo real. */
  exit(report = true): void {
    if (this.state === 'off') return;
    const was = this.state;
    this.pause();
    if (was === 'on' && this.pos !== 0) this.close();
    const hadTrades = this.closed.length > 0;
    const r: ReplayReport = { trades: this.closed.length, wins: this.closed.filter((x) => x > 0).length, netPnl: this.realized, maxDrawdown: this.maxDD, open: 0 };
    this.state = 'off';
    this.chart.countdown = true;
    this.chart.removeOverlay(this);
    this.bar?.remove();
    this.bar = null;
    this.future = [];
    this.live = [];
    this.resetPaper();
    this.host.changed(false, null);
    if (was === 'on') this.host.exit();
    if (report && hadTrades) replayReportDialog(r, this.chart.symbol.precision);
  }

  // ======================= negociação simulada =======================

  private resetPaper(): void {
    this.pos = 0;
    this.avg = 0;
    this.realized = 0;
    this.closed = [];
    this.fills = [];
    this.peak = 0;
    this.maxDD = 0;
  }

  private lastBar(): Bar | null {
    const b = this.chart.bars;
    return b.length ? b[b.length - 1] : null;
  }

  /** Executa `dq` (> 0 compra, < 0 venda) ao fecho da última barra. */
  private fill(dq: number): void {
    const b = this.lastBar();
    if (this.state !== 'on' || !b || !dq) return;
    const price = b.close;
    this.fills.push({ time: b.time, price, qty: dq });
    if (this.pos === 0 || Math.sign(this.pos) === Math.sign(dq)) {
      this.avg = (this.avg * Math.abs(this.pos) + price * Math.abs(dq)) / (Math.abs(this.pos) + Math.abs(dq));
      this.pos += dq;
    } else {
      const c = Math.min(Math.abs(dq), Math.abs(this.pos));
      const pnl = c * (price - this.avg) * Math.sign(this.pos);
      this.realized += pnl;
      this.closed.push(pnl);
      const rest = Math.abs(dq) - c;
      this.pos += Math.sign(dq) * c;
      if (this.pos === 0) this.avg = 0;
      if (rest > 0) {
        this.pos = Math.sign(dq) * rest;
        this.avg = price;
      }
    }
    this.updateEquity();
    this.renderStatus();
    this.chart.requestRender();
  }

  buy(): void {
    this.fill(this.qty);
  }

  sell(): void {
    this.fill(-this.qty);
  }

  close(): void {
    if (this.pos) this.fill(-this.pos);
  }

  private unrealized(): number {
    const b = this.lastBar();
    return b && this.pos ? this.pos * (b.close - this.avg) : 0;
  }

  private updateEquity(): void {
    const eq = this.realized + this.unrealized();
    this.peak = Math.max(this.peak, eq);
    this.maxDD = Math.max(this.maxDD, this.peak - eq);
  }

  // ======================= camada no gráfico =======================

  draw(v: PaneView): void {
    const ctx = v.ctx;
    if (this.state === 'select') {
      const c = this.chart.crosshair;
      if (!c.visible) return;
      const x = v.ts.indexToX(c.index);
      ctx.save();
      ctx.fillStyle = withAlpha(theme.bg, 0.7);
      ctx.fillRect(x, 0, v.width - x, v.height);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, v.height);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (this.state !== 'on') return;
    ctx.save();
    // execuções
    for (const f of this.fills) {
      const x = v.timeToX(f.time);
      if (x < -10 || x > v.width + 10) continue;
      const y = v.priceToY(f.price);
      const buy = f.qty > 0;
      ctx.fillStyle = buy ? '#2962ff' : '#f23645';
      ctx.beginPath();
      if (buy) {
        ctx.moveTo(x, y + 2);
        ctx.lineTo(x - 5, y + 10);
        ctx.lineTo(x + 5, y + 10);
      } else {
        ctx.moveTo(x, y - 2);
        ctx.lineTo(x - 5, y - 10);
        ctx.lineTo(x + 5, y - 10);
      }
      ctx.closePath();
      ctx.fill();
    }
    // linha da posição
    if (this.pos !== 0) {
      const y = Math.round(v.priceToY(this.avg)) + 0.5;
      const col = this.pos > 0 ? '#2962ff' : '#ff6d00';
      ctx.strokeStyle = col;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(v.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const u = this.unrealized();
      const text = `${this.pos > 0 ? 'Compra' : 'Venda'} ${Math.abs(this.pos)}   ${u >= 0 ? '+' : '−'}${formatNumber(Math.abs(u), v.precision)}`;
      ctx.font = font(11);
      const w = ctx.measureText(text).width + 14;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(8, y - 9, w, 18, 3);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 15, y + 0.5);
    }
    ctx.restore();
  }

  axisLabels(): OverlayAxisLabel[] {
    if (this.state !== 'on' || this.pos === 0) return [];
    return [{ price: this.avg, color: this.pos > 0 ? '#2962ff' : '#ff6d00', fg: '#ffffff' }];
  }

  hover(_v: PaneView, p: OverlayPointer): string | null {
    return this.state === 'select' && !p.onAxis ? 'crosshair' : null;
  }

  pointerDown(v: PaneView, p: OverlayPointer): boolean {
    if (this.state !== 'select' || p.onAxis) return false;
    this.cut(v.ts.xToIndex(p.x));
    return true;
  }

  // ======================= barra de controlo =======================

  private renderBar(): void {
    if (this.state === 'off') return;
    if (!this.bar) {
      this.bar = h('div', { class: 'tc-replay-bar' });
      this.bar.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.host.wrap.append(this.bar);
    }
    const el = this.bar;
    el.innerHTML = '';
    this.els = {};
    const btn = (name: string, tip: string, fn: () => void, hotkey?: string, cls = ''): HTMLElement => {
      const b = h('button', { class: `tc-replay-bar__btn ${cls}`, html: icon(name), onclick: fn });
      tooltip(b, tip, hotkey);
      return b;
    };
    el.append(h('span', { class: 'tc-replay-bar__title', html: icon('replay') }));
    if (this.state === 'select') {
      el.append(h('span', { class: 'tc-replay-bar__hint' }, 'Clique no gráfico para escolher o início do replay'));
      el.append(btn('close', 'Sair do replay', () => this.exit(false), 'Esc'));
      return;
    }
    el.append(
      btn('scissors', 'Escolher outro início', () => this.select()),
      btn(this.playing ? 'pause' : 'play', this.playing ? 'Pausa' : 'Reproduzir', () => this.toggle(), 'Shift + ↓'),
      btn('stepForward', 'Avançar uma barra', () => void this.next(), 'Shift + →'),
      btn('stepBack', 'Recuar uma barra', () => this.prev(), 'Shift + ←'),
    );
    const speed = h('select', { class: 'tc-replay-bar__speed', title: 'Velocidade' }) as HTMLSelectElement;
    for (const s of REPLAY_SPEEDS) speed.append(h('option', { value: s, selected: s === this.speed }, `${s}×`));
    speed.addEventListener('change', () => this.setSpeed(Number(speed.value)));
    el.append(speed, h('span', { class: 'tc-replay-bar__sep' }));
    const qty = h('input', { class: 'tc-replay-bar__qty', type: 'number', min: 0, step: 1, value: this.qty, title: 'Quantidade' }) as HTMLInputElement;
    qty.addEventListener('change', () => {
      const q = Number(qty.value);
      if (isFinite(q) && q > 0) this.qty = q;
      qty.value = String(this.qty);
    });
    el.append(
      qty,
      h('button', { class: 'tc-replay-bar__trade is-buy', onclick: () => this.buy() }, 'Comprar'),
      h('button', { class: 'tc-replay-bar__trade is-sell', onclick: () => this.sell() }, 'Vender'),
      h('button', { class: 'tc-replay-bar__trade', onclick: () => this.close() }, 'Fechar'),
      h('span', { class: 'tc-replay-bar__sep' }),
    );
    this.els.status = h('span', { class: 'tc-replay-bar__status' });
    el.append(this.els.status, btn('close', 'Sair do replay', () => this.exit(), 'Esc'));
    this.renderStatus();
  }

  private renderStatus(): void {
    const el = this.els.status;
    if (!el) return;
    const p = this.chart.symbol.precision;
    const f = (x: number): string => `${x >= 0 ? '+' : '−'}${formatNumber(Math.abs(x), p)}`;
    const u = this.unrealized();
    el.innerHTML = '';
    if (this.ended) el.append(h('span', { class: 'tc-replay-bar__end' }, 'Fim dos dados'));
    el.append(
      h('span', {}, this.pos ? `${this.pos > 0 ? 'Compra' : 'Venda'} ${Math.abs(this.pos)} @ ${formatNumber(this.avg, p)}` : 'Sem posição'),
      h('span', { class: u > 0 ? 'is-up' : u < 0 ? 'is-down' : '' }, `Aberto ${f(u)}`),
      h('span', { class: this.realized > 0 ? 'is-up' : this.realized < 0 ? 'is-down' : '' }, `Realizado ${f(this.realized)}`),
    );
  }
}
