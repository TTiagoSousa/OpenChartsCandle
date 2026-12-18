import type { Chart } from '../core/chart';
import { TimeZone, zonedTime } from '../core/timezone';
import type { DerivedChartType, DerivedSettings } from '../core/transforms';
import { formatNumber, pad2 } from '../core/utils';
import { ALERT_CONDITIONS, AlertCondition, ChartAlert } from '../overlays/alerts';
import { h, modal } from './dom';

function row(label: string, control: HTMLElement): HTMLElement {
  return h('div', { class: 'tc-form-row' }, h('label', { class: 'tc-form-row__label' }, label), h('div', { class: 'tc-form-row__control' }, control));
}

function numberField(value: number, step: number, min?: number): HTMLInputElement {
  return h('input', { type: 'number', class: 'tc-input tc-input--num', value, step, min }) as HTMLInputElement;
}

function select<T extends string>(options: { id: T; label: string }[], value: T): HTMLSelectElement {
  const s = h('select', { class: 'tc-input tc-select' }) as HTMLSelectElement;
  for (const o of options) s.append(h('option', { value: o.id, selected: o.id === value }, o.label));
  return s;
}

function footer(...buttons: (HTMLElement | null)[]): HTMLElement {
  return h('div', { class: 'tc-modal__actions' }, ...buttons);
}

// ======================= alerta =======================

/** Editar um alerta: preço, condição, mensagem, ativo. `onDelete` mostra o botão "Remover". */
export function alertDialog(alert: ChartAlert, precision: number, onSave: (a: ChartAlert) => void, onDelete?: () => void): void {
  const price = numberField(alert.price, Math.pow(10, -precision));
  const cond = select(ALERT_CONDITIONS, alert.condition);
  const msg = h('input', { type: 'text', class: 'tc-input tc-input--text', value: alert.message ?? '', placeholder: 'Mensagem (opcional)' }) as HTMLInputElement;
  const active = h('input', { type: 'checkbox', class: 'tc-checkbox' }) as HTMLInputElement;
  active.checked = alert.active;
  const body = h('div', { class: 'tc-form' }, row('Símbolo', h('span', {}, alert.symbol)), row('Condição', cond), row('Preço', price), row('Mensagem', msg), row('Ativo', active));
  const save = (): void => {
    const p = Number(price.value);
    onSave({ ...alert, price: isFinite(p) ? p : alert.price, condition: cond.value as AlertCondition, message: msg.value.trim() || undefined, active: active.checked });
    dlg.close();
  };
  const dlg = modal('Alerta de preço', body, {
    width: 400,
    footer: footer(
      onDelete ? h('button', { class: 'tc-btn', onclick: () => { onDelete(); dlg.close(); } }, 'Remover') : null,
      h('div', { class: 'tc-modal__spacer' }),
      h('button', { class: 'tc-btn', onclick: () => dlg.close() }, 'Cancelar'),
      h('button', { class: 'tc-btn tc-btn--primary', onclick: save }, 'Ok'),
    ),
  });
  dlg.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
  });
  setTimeout(() => price.focus(), 0);
}

// ======================= ir para data =======================

/** "Ir para data": dia (e hora, intradiário) no fuso do gráfico. */
export function goToDateDialog(chart: Chart, onGo: (time: number) => void): void {
  const tz: TimeZone = chart.timeZone;
  const intraday = chart.data.tf < 86400;
  const ref = chart.data.length ? chart.centerTime() : Date.now() / 1000;
  const d = tz.wall(ref);
  const date = h('input', { type: 'date', class: 'tc-input', value: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` }) as HTMLInputElement;
  const time = h('input', { type: 'time', class: 'tc-input tc-input--time', value: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` }) as HTMLInputElement;
  const body = h('div', { class: 'tc-form' }, row('Data', date), intraday ? row('Hora', time) : null);
  const go = (): void => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.value);
    if (!m) {
      date.classList.add('is-invalid');
      return;
    }
    const t = /^(\d{1,2}):(\d{2})/.exec(time.value);
    const at = zonedTime(tz, +m[1], +m[2] - 1, +m[3], intraday && t ? +t[1] : 0, intraday && t ? +t[2] : 0);
    dlg.close();
    onGo(at);
  };
  const dlg = modal('Ir para', body, {
    width: 360,
    footer: footer(h('div', { class: 'tc-modal__spacer' }), h('button', { class: 'tc-btn', onclick: () => dlg.close() }, 'Cancelar'), h('button', { class: 'tc-btn tc-btn--primary', onclick: go }, 'Ir para')),
  });
  dlg.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go();
  });
  setTimeout(() => date.focus(), 0);
}

// ======================= definições de Renko, Kagi… =======================

export const DERIVED_LABELS: Record<DerivedChartType, string> = { renko: 'Renko', linebreak: 'Line Break', kagi: 'Kagi', pnf: 'Ponto e Figura' };

/** Definições de um tipo derivado. `onChange` recebe só o tipo mudado. */
export function derivedSettingsDialog(type: DerivedChartType, s: DerivedSettings, onChange: (patch: Partial<DerivedSettings>) => void): void {
  const body = h('div', { class: 'tc-form' });
  let read: () => Partial<DerivedSettings>;
  if (type === 'renko' || type === 'pnf') {
    const cur = s[type];
    const mode = select([{ id: 'atr', label: 'ATR' }, { id: 'fixed', label: 'Tradicional (fixo)' }], cur.mode);
    const atr = numberField(cur.atrLength, 1, 1);
    const box = numberField(cur.boxSize, 0.00001, 0);
    const rev = type === 'pnf' ? numberField(s.pnf.reversal, 1, 1) : null;
    const rows = [row('Tamanho da caixa', mode), row('Comprimento do ATR', atr), row('Caixa fixa', box)];
    if (rev) rows.push(row('Reversão (caixas)', rev));
    const sync = (): void => {
      rows[1].classList.toggle('tc-form-row--disabled', mode.value !== 'atr');
      rows[2].classList.toggle('tc-form-row--disabled', mode.value !== 'fixed');
    };
    mode.addEventListener('change', sync);
    sync();
    body.append(...rows);
    read = () => {
      const v = { mode: mode.value as 'atr' | 'fixed', atrLength: Math.max(1, Math.round(+atr.value || 14)), boxSize: Math.max(0, +box.value || cur.boxSize) };
      return type === 'renko' ? { renko: v } : { pnf: { ...v, reversal: Math.max(1, Math.round(+(rev?.value ?? 3) || 3)) } };
    };
  } else if (type === 'kagi') {
    const cur = s.kagi;
    const mode = select([{ id: 'percent', label: 'Percentagem' }, { id: 'atr', label: 'ATR' }, { id: 'fixed', label: 'Tradicional (fixo)' }], cur.mode);
    const pct = numberField(cur.percent, 0.1, 0);
    const atr = numberField(cur.atrLength, 1, 1);
    const fixed = numberField(cur.reversal, 0.00001, 0);
    const rows = [row('Reversão', mode), row('Percentagem', pct), row('Comprimento do ATR', atr), row('Reversão fixa', fixed)];
    const sync = (): void => {
      rows[1].classList.toggle('tc-form-row--disabled', mode.value !== 'percent');
      rows[2].classList.toggle('tc-form-row--disabled', mode.value !== 'atr');
      rows[3].classList.toggle('tc-form-row--disabled', mode.value !== 'fixed');
    };
    mode.addEventListener('change', sync);
    sync();
    body.append(...rows);
    read = () => ({
      kagi: { mode: mode.value as 'percent' | 'atr' | 'fixed', percent: Math.max(0.01, +pct.value || 1), atrLength: Math.max(1, Math.round(+atr.value || 14)), reversal: Math.max(0, +fixed.value || cur.reversal) },
    });
  } else {
    const lines = numberField(s.linebreak.lines, 1, 1);
    body.append(row('Número de linhas', lines));
    read = () => ({ linebreak: { lines: Math.max(1, Math.min(10, Math.round(+lines.value || 3))) } });
  }
  const ok = (): void => {
    onChange(read());
    dlg.close();
  };
  const dlg = modal(`Definições: ${DERIVED_LABELS[type]}`, body, {
    width: 400,
    footer: footer(h('div', { class: 'tc-modal__spacer' }), h('button', { class: 'tc-btn', onclick: () => dlg.close() }, 'Cancelar'), h('button', { class: 'tc-btn tc-btn--primary', onclick: ok }, 'Ok')),
  });
}

// ======================= relatório do replay =======================

export interface ReplayReport {
  trades: number;
  wins: number;
  netPnl: number;
  maxDrawdown: number;
  open: number;
}

export function replayReportDialog(r: ReplayReport, precision: number): void {
  const f = (x: number): string => `${x >= 0 ? '' : '−'}${formatNumber(Math.abs(x), precision)}`;
  const winRate = r.trades ? (r.wins / r.trades) * 100 : 0;
  const stat = (label: string, value: string, cls = ''): HTMLElement =>
    h('div', { class: 'tc-replay-report__stat' }, h('span', { class: 'tc-replay-report__label' }, label), h('span', { class: `tc-replay-report__value ${cls}` }, value));
  const body = h(
    'div',
    { class: 'tc-replay-report' },
    stat('Negociações fechadas', String(r.trades)),
    stat('Taxa de acerto', `${winRate.toFixed(1)}%`),
    stat('Resultado líquido', f(r.netPnl), r.netPnl > 0 ? 'is-up' : r.netPnl < 0 ? 'is-down' : ''),
    stat('Rebaixamento máximo', f(-r.maxDrawdown), r.maxDrawdown > 0 ? 'is-down' : ''),
    r.open ? h('div', { class: 'tc-form-note' }, 'A posição aberta foi fechada ao preço da última barra do replay.') : null,
  );
  const dlg = modal('Relatório do replay', body, { width: 380, footer: footer(h('div', { class: 'tc-modal__spacer' }), h('button', { class: 'tc-btn tc-btn--primary', onclick: () => dlg.close() }, 'Ok')) });
}
