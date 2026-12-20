import { useEffect, useRef } from 'react';
import { createTerminal, darkTheme, lightTheme, type Terminal } from '@candledesk/charts';
import { paneStorageKey, type ThemeName } from '@candledesk/shared';
import { datafeed, TIMEFRAME_IDS } from '../../Service/datafeed';
import { useTools } from '../../Contexts/Tools_Context';
import './Chart_Pane.scss';

/** O gráfico pediu um alerta (botão + do eixo, menu ou Alt+A): a app abre o formulário. */
export const ALERT_REQUEST_EVENT = 'candledesk:alert-request';

/** O gráfico pediu a pesquisa de símbolo (escrever no gráfico, clicar no símbolo, Comparar). */
export const SYMBOL_SEARCH_EVENT = 'candledesk:symbol-search';
export interface SymbolSearchRequest {
  paneId: string;
  query: string;
  purpose: 'symbol' | 'compare';
  exclude: string[];
}

export interface PaneEvents {
  onReady: (paneId: string, terminal: Terminal) => void;
  onGone: (paneId: string) => void;
  onSymbol: (paneId: string, symbol: string) => void;
  onTimeframe: (paneId: string, timeframe: string) => void;
}

interface Props extends PaneEvents {
  paneId: string;
  area: string;
  hidden?: boolean;
  theme: ThemeName;
  compact: boolean;
  active: boolean;
  onFocus: (paneId: string) => void;
}

/** O tema do gráfico, com o fundo entre painéis igual ao da app (--gap). */
const themeOf = (name: ThemeName) => (name === 'light' ? { ...lightTheme, appBg: '#e0e3eb' } : { ...darkTheme, appBg: '#2a2e39' });

const Chart_Pane = ({ paneId, area, hidden = false, theme, compact, active, onFocus, onReady, onGone, onSymbol, onTimeframe }: Props) => {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const events = useRef({ onReady, onGone, onSymbol, onTimeframe });
  events.current = { onReady, onGone, onSymbol, onTimeframe };
  const initialTheme = useRef(theme);
  const tools = useTools();
  const alertsRef = useRef(tools.alerts);
  alertsRef.current = tools.alerts;
  const toolsRef = useRef(tools);
  toolsRef.current = tools;

  /** Mostra no gráfico só os alertas do símbolo dele. */
  const showAlerts = (t: Terminal) => {
    const sym = t.chart.symbol.symbol;
    t.setAlerts(alertsRef.current.filter((a) => a.symbol === sym).map((a) => ({ id: a.id, symbol: a.symbol, price: a.price, condition: a.condition, message: a.message, active: a.active })));
  };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const t = createTerminal(el, {
      datafeed,
      storageKey: paneStorageKey(paneId),
      // Os indicadores favoritos são os mesmos em todos os gráficos (e vão com a área de trabalho).
      sharedStorageKey: 'candledesk.charts',
      timeframes: TIMEFRAME_IDS,
      theme: themeOf(initialTheme.current),
      // As barras de cima e de desenho são as da app (uma para todos os gráficos, como no TradingView).
      watchlist: false,
      topbar: false,
      leftToolbar: false,
      timeframeSelector: false,
      onSymbolSearch: (req) =>
        window.dispatchEvent(new CustomEvent<SymbolSearchRequest>(SYMBOL_SEARCH_EVENT, { detail: { paneId, ...req } })),
      compact,
      brand: null,
    });
    terminal.current = t;
    let ready = false;
    const offSymbol = t.symbolChanged.on((info) => {
      showAlerts(t);
      if (ready) events.current.onSymbol(paneId, info.symbol);
    });
    const offAlertReq = t.alertRequested.on((req) => window.dispatchEvent(new CustomEvent(ALERT_REQUEST_EVENT, { detail: req })));
    const offAlertChanged = t.alertChanged.on((a) => {
      const known = alertsRef.current.find((x) => x.id === a.id);
      toolsRef.current.saveAlert({ ...(known ?? { once: true, message: '' }), id: known?.id, symbol: a.symbol, price: a.price, condition: a.condition, message: a.message ?? known?.message ?? '', active: a.active });
    });
    const offAlertRemoved = t.alertRemoved.on((a) => toolsRef.current.removeAlert(a.id));
    const offTf = t.timeframeChanged.on((tf) => ready && events.current.onTimeframe(paneId, tf.id));
    // As definições de uma fonte mudaram (sessão, ajuste…): as velas voltam a vir com as novas.
    const offSettings = window.candledesk.providers.onSettingsChanged(() => {
      if (ready) void t.reload().catch(() => undefined);
    });
    void t.ready.then(() => {
      if (terminal.current !== t) return;
      ready = true;
      showAlerts(t);
      events.current.onReady(paneId, t);
    });
    return () => {
      offSymbol();
      offAlertReq();
      offAlertChanged();
      offAlertRemoved();
      offTf();
      offSettings();
      events.current.onGone(paneId);
      terminal.current = null;
      t.destroy();
    };
  }, [paneId, compact]);

  useEffect(() => {
    if (terminal.current) showAlerts(terminal.current);
  }, [tools.alerts]);

  useEffect(() => {
    terminal.current?.applyTheme(themeOf(theme));
  }, [theme]);

  return (
    <div className={`chart-pane ${active ? 'active' : ''}`} style={{ gridArea: area || undefined, display: hidden ? 'none' : undefined }} onMouseDownCapture={() => onFocus(paneId)}>
      <div className="chart-pane-host" ref={host} />
    </div>
  );
};

export default Chart_Pane;
