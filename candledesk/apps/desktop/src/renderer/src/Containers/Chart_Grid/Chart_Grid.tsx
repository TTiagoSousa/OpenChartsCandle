import { useCallback, useRef } from 'react';
import type { Terminal } from '@candledesk/charts';
import { areaName, layoutById, type ChartTab, type ThemeName } from '@candledesk/shared';
import Chart_Pane from '../../Components/Chart_Pane/Chart_Pane';
import { useCharts } from '../../Contexts/Charts_Context';
import './Chart_Grid.scss';

interface Props {
  tab: ChartTab;
  theme: ThemeName;
}

const Chart_Grid = ({ tab, theme }: Props) => {
  const charts = useCharts();
  const layout = layoutById(tab.layout);
  const terminals = useRef(new Map<string, Terminal>());
  const sync = useRef(tab.sync);
  sync.current = tab.sync;
  const ctx = useRef(charts);
  ctx.current = charts;

  const onReady = useCallback((paneId: string, t: Terminal) => {
    terminals.current.set(paneId, t);
    ctx.current.register(paneId, t);
  }, []);
  const onGone = useCallback((paneId: string) => {
    terminals.current.delete(paneId);
    ctx.current.unregister(paneId);
  }, []);

  const onSymbol = useCallback((paneId: string, symbol: string) => {
    ctx.current.notifySymbol(paneId, symbol);
    if (!sync.current.symbol) return;
    for (const [id, t] of terminals.current) {
      if (id !== paneId && t.chart.symbol.symbol !== symbol) void t.setSymbol(symbol).catch(() => undefined);
    }
  }, []);

  const onTimeframe = useCallback((paneId: string, timeframe: string) => {
    ctx.current.notifyTimeframe(paneId, timeframe);
    if (!sync.current.timeframe) return;
    for (const [id, t] of terminals.current) {
      if (id !== paneId && t.timeframe.id !== timeframe) void t.setTimeframe(timeframe).catch(() => undefined);
    }
  }, []);

  const maximized = charts.maximized && tab.panes.includes(charts.maximized) ? charts.maximized : null;
  const compact = tab.panes.length > 2 && !maximized;

  return (
    <div
      className="chart-grid"
      style={
        maximized
          ? { gridTemplateAreas: '"m"', gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: 'minmax(0, 1fr)' }
          : {
              gridTemplateAreas: layout.areas.map((row) => `"${row}"`).join(' '),
              gridTemplateColumns: `repeat(${layout.areas[0].split(' ').length}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${layout.areas.length}, minmax(0, 1fr))`,
            }
      }
    >
      {tab.panes.map((paneId, i) => (
        <Chart_Pane
          key={paneId}
          paneId={paneId}
          area={maximized ? (paneId === maximized ? 'm' : '') : areaName(i)}
          hidden={!!maximized && paneId !== maximized}
          theme={theme}
          compact={compact}
          active={tab.panes.length > 1 && paneId === charts.activePane}
          onFocus={charts.focusPane}
          onReady={onReady}
          onGone={onGone}
          onSymbol={onSymbol}
          onTimeframe={onTimeframe}
        />
      ))}
    </div>
  );
};

export default Chart_Grid;
