import type { Chart } from '../core/chart';
import { toolById } from '../drawings/registry';
import type { Indicator } from '../indicators/indicators';
import type { ChartAlert } from '../overlays/alerts';
import { h, modal } from './dom';
import { icon } from './icons';

/** O que a árvore de objetos precisa do terminal. */
export interface ObjectTreeHost {
  chart: Chart;
  alerts(): ChartAlert[];
  toggleIndicator(ind: Indicator): void;
  removeIndicator(ind: Indicator): void;
  indicatorSettings(ind: Indicator): void;
  setAlertActive(a: ChartAlert, active: boolean): void;
  removeAlert(a: ChartAlert): void;
  editAlert(a: ChartAlert): void;
}

/**
 * Árvore de objetos (Alt+O): indicadores, desenhos e alertas do gráfico, com mostrar/ocultar, bloquear,
 * remover e selecionar. A lista acompanha as mudanças enquanto está aberta.
 */
export function objectTree(host: ObjectTreeHost): void {
  const chart = host.chart;
  const dm = chart.drawings;
  const list = h('div', { class: 'tc-object-tree' });
  const btn = (name: string, title: string, fn: () => void, active = false): HTMLElement =>
    h('button', {
      class: `tc-object-tree__btn${active ? ' is-active' : ''}`,
      title,
      html: icon(name),
      onclick: (e: Event) => {
        e.stopPropagation();
        fn();
        render();
      },
    });
  const group = (title: string, n: number): HTMLElement => h('div', { class: 'tc-object-tree__group' }, `${title} (${n})`);
  const render = (): void => {
    list.innerHTML = '';
    // indicadores
    const inds = chart.indicators;
    list.append(group('Indicadores', inds.length));
    if (!inds.length) list.append(h('div', { class: 'tc-object-tree__empty' }, 'Nenhum'));
    for (const ind of inds) {
      const row = h(
        'div',
        { class: `tc-object-tree__row${ind.visible ? '' : ' is-hidden'}`, onclick: () => host.indicatorSettings(ind) },
        h('span', { class: 'tc-object-tree__icon', html: icon('indicators') }),
        h('span', { class: 'tc-object-tree__name' }, ind.title()),
        btn(ind.visible ? 'eye' : 'eyeOff', ind.visible ? 'Ocultar' : 'Mostrar', () => host.toggleIndicator(ind)),
        btn('settings', 'Definições', () => host.indicatorSettings(ind)),
        btn('trash', 'Remover', () => host.removeIndicator(ind)),
      );
      list.append(row);
    }
    // desenhos (os de cima primeiro, como no TradingView)
    const drawings = [...dm.drawings].reverse();
    list.append(group('Desenhos', drawings.length));
    if (!drawings.length) list.append(h('div', { class: 'tc-object-tree__empty' }, 'Nenhum'));
    for (const d of drawings) {
      const tool = toolById(d.type);
      const text = d.opts.text?.trim();
      const row = h(
        'div',
        {
          class: `tc-object-tree__row${d.hidden ? ' is-hidden' : ''}${dm.selected === d ? ' is-selected' : ''}`,
          onclick: () => {
            if (d.hidden) return;
            dm.select(d);
            render();
          },
        },
        h('span', { class: 'tc-object-tree__icon', html: icon(tool?.icon ?? d.type) }),
        h('span', { class: 'tc-object-tree__name' }, text ? `${d.title}: ${text}` : d.title),
        btn(d.hidden ? 'eyeOff' : 'eye', d.hidden ? 'Mostrar' : 'Ocultar', () => {
          dm.checkpoint();
          d.hidden = !d.hidden;
          if (d.hidden && dm.selected === d) dm.select(null);
          dm.commit();
        }),
        btn(d.locked ? 'lock' : 'unlock', d.locked ? 'Desbloquear' : 'Bloquear', () => {
          dm.checkpoint();
          d.locked = !d.locked;
          dm.commit();
        }, d.locked),
        btn('trash', 'Remover', () => dm.remove(d)),
      );
      list.append(row);
    }
    // alertas do símbolo
    const alerts = host.alerts().filter((a) => a.symbol === chart.symbol.symbol);
    list.append(group('Alertas', alerts.length));
    if (!alerts.length) list.append(h('div', { class: 'tc-object-tree__empty' }, 'Nenhum'));
    for (const a of alerts) {
      const row = h(
        'div',
        { class: `tc-object-tree__row${a.active ? '' : ' is-hidden'}`, onclick: () => host.editAlert(a) },
        h('span', { class: 'tc-object-tree__icon', html: icon('alert') }),
        h('span', { class: 'tc-object-tree__name' }, `${chart.fmt(a.price)}${a.message ? ` · ${a.message}` : ''}`),
        btn(a.active ? 'eye' : 'eyeOff', a.active ? 'Desativar' : 'Ativar', () => host.setAlertActive(a, !a.active)),
        btn('trash', 'Remover', () => host.removeAlert(a)),
      );
      list.append(row);
    }
  };
  const offs = [chart.indicatorsChanged.on(render), dm.changed.on(render), dm.selection.on(render)];
  modal('Árvore de objetos', list, { width: 420, onClose: () => offs.forEach((off) => off()) });
  render();
}
