import { useEffect, useState } from 'react';
import type { ChartType, Terminal, TerminalToolState } from '@candledesk/charts';
import { useCharts } from '../Contexts/Charts_Context';

export interface ActiveChartState {
  terminal: Terminal | null;
  symbol: string | null;
  timeframe: string | null;
  chartType: ChartType | null;
  tools: TerminalToolState | null;
  canUndo: boolean;
  canRedo: boolean;
  favoriteTimeframes: string[];
  favoriteTools: string[];
  /** Indicadores favoritos (com nome), para o menu ao lado de "Indicadores". */
  favoriteIndicators: { id: string; name: string }[];
  replay: boolean;
}

const EMPTY: ActiveChartState = {
  terminal: null,
  symbol: null,
  timeframe: null,
  chartType: null,
  tools: null,
  canUndo: false,
  canRedo: false,
  favoriteTimeframes: [],
  favoriteTools: [],
  favoriteIndicators: [],
  replay: false,
};

const snapshot = (t: Terminal): ActiveChartState => ({
  terminal: t,
  symbol: t.chart.symbol.symbol,
  timeframe: t.timeframe.id,
  chartType: t.chartType,
  tools: t.toolState,
  canUndo: t.canUndo,
  canRedo: t.canRedo,
  favoriteTimeframes: t.favoriteTimeframes,
  favoriteTools: t.favoriteTools,
  favoriteIndicators: t.favoriteIndicatorChoices(),
  replay: t.replayActive,
});

/**
 * O estado do gráfico ativo para as barras globais (como no TradingView: uma barra de cima e uma
 * de desenho para todos os gráficos). Atualiza-se com os eventos do terminal, num frame de cada vez.
 */
export function useActiveChart(): ActiveChartState {
  const charts = useCharts();
  const [state, setState] = useState<ActiveChartState>(EMPTY);
  const terminal = charts.activePane ? charts.activeTerminal() : null;

  useEffect(() => {
    if (!terminal) {
      setState(EMPTY);
      return;
    }
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setState(snapshot(terminal));
      });
    };
    setState(snapshot(terminal));
    const offs = [
      terminal.symbolChanged.on(refresh),
      terminal.timeframeChanged.on(refresh),
      terminal.chartTypeChanged.on(refresh),
      terminal.toolChanged.on(refresh),
      terminal.undoChanged.on(refresh),
      terminal.stateChanged.on(refresh),
      terminal.favoritesChanged.on(refresh),
      terminal.replayChanged.on(refresh),
    ];
    return () => {
      offs.forEach((off) => off());
      cancelAnimationFrame(frame);
    };
  }, [terminal]);

  return state;
}
