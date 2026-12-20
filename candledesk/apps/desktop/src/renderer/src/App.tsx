import { useEffect, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ConnectionInfo } from '../../preload/api';
import { useWorkspace } from './Contexts/Workspace_Context';
import { useCharts } from './Contexts/Charts_Context';
import { useTools } from './Contexts/Tools_Context';
import { applyLanguage } from './i18n';
import Top_Bar from './Containers/Top_Bar/Top_Bar';
import Header_Toolbar from './Containers/Header_Toolbar/Header_Toolbar';
import Drawing_Toolbar from './Containers/Drawing_Toolbar/Drawing_Toolbar';
import Chart_Grid from './Containers/Chart_Grid/Chart_Grid';
import Right_Sidebar from './Containers/Right_Sidebar/Right_Sidebar';
import type { AlertRequest } from './Containers/Right_Sidebar/Alerts_Panel';
import Settings_Dialog from './Containers/Settings_Dialog/Settings_Dialog';
import Symbol_Search, { type SearchMode } from './Components/Symbol_Search/Symbol_Search';
import { ALERT_REQUEST_EVENT, SYMBOL_SEARCH_EVENT, type SymbolSearchRequest } from './Components/Chart_Pane/Chart_Pane';
import { formatPrice } from './Service/format';
import './App.scss';

const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

const App = ({ initialConnection }: { initialConnection: ConnectionInfo }) => {
  const { t } = useTranslation();
  const { tab, settings } = useWorkspace();
  const charts = useCharts();
  const tools = useTools();
  const [connection, setConnection] = useState(initialConnection);
  const [settingsOpen, setSettingsOpen] = useState(initialConnection.status === 'expired');
  const [search, setSearch] = useState<{ mode: SearchMode; initial?: string; exclude?: string[]; paneId?: string } | null>(null);
  const [alertRequest, setAlertRequest] = useState<AlertRequest | null>(null);
  const [toast, setToast] = useState<typeof tools.lastFired>(null);

  useEffect(() => window.candledesk.connection.onChanged(setConnection), []);
  // Clicaram na notificação de um alerta: o símbolo abre no gráfico ativo.
  useEffect(() => window.candledesk.alerts.onOpen((symbol) => charts.openSymbol(symbol)), [charts]);

  useEffect(() => {
    const onRequest = (e: Event) => {
      const { symbol, price } = (e as CustomEvent<{ symbol: string; price: number }>).detail;
      tools.setSidebar({ open: true, panel: 'alerts' });
      setAlertRequest({ symbol, price, nonce: Date.now() });
    };
    window.addEventListener(ALERT_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(ALERT_REQUEST_EVENT, onRequest);
  }, [tools]);

  useEffect(() => {
    const onSearch = (e: Event) => {
      const req = (e as CustomEvent<SymbolSearchRequest>).detail;
      setSearch({ mode: req.purpose === 'compare' ? 'compare' : 'open', initial: req.query, exclude: req.exclude, paneId: req.paneId });
    };
    window.addEventListener(SYMBOL_SEARCH_EVENT, onSearch);
    return () => window.removeEventListener(SYMBOL_SEARCH_EVENT, onSearch);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    applyLanguage(settings.language);
    if (settings.theme === 'light') window.candledesk.setTitleBar('#ffffff', '#131722');
    else window.candledesk.setTitleBar('#131722', '#d1d4dc');
  }, [settings.theme, settings.language]);

  useEffect(() => {
    if (!tools.lastFired) return;
    setToast(tools.lastFired);
    const id = window.setTimeout(() => setToast(null), 10_000);
    return () => window.clearTimeout(id);
  }, [tools.lastFired]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'k') {
        e.preventDefault();
        setSearch({ mode: 'open' });
        return;
      }
      if (!e.altKey || e.ctrlKey || typing(e)) return;
      if (key === 'enter') {
        e.preventDefault();
        charts.toggleMaximize();
      // Alt+A é do próprio gráfico (pede o alerta com o preço atual).
      } else if (key === 'n') {
        e.preventDefault();
        tools.setSidebar({ open: true, panel: 'notes' });
      } else if (key === 's') {
        e.preventDefault();
        tools.setSidebar({ open: true, panel: 'screener' });
      } else if (key === 'w') {
        e.preventDefault();
        tools.setSidebar({ open: !tools.sidebar.open, panel: 'watchlist' });
      // Alt+O é do gráfico (árvore de objetos): as opções ficam no Alt+P.
      } else if (key === 'd' || key === 'b' || key === 'p') {
        e.preventDefault();
        const panel = key === 'd' ? 'derivatives' : key === 'b' ? 'orderBook' : 'options';
        tools.setSidebar(tools.sidebar.open && tools.sidebar.panel === panel ? { open: false } : { open: true, panel });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [charts, tools]);

  return (
    <div className="app">
      <Top_Bar />
      <Header_Toolbar
        connection={connection}
        onSearch={() => setSearch({ mode: 'open' })}
        onAlert={() => {
          if (!charts.activeSymbol) return;
          tools.setSidebar({ open: true, panel: 'alerts' });
          setAlertRequest({ symbol: charts.activeSymbol, nonce: Date.now() });
        }}
        onSettings={() => setSettingsOpen(true)}
      />
      <div className="app-body">
        <Drawing_Toolbar />
        <Chart_Grid key={tab.id} tab={tab} theme={settings.theme} />
        <Right_Sidebar alertRequest={alertRequest} onAddSymbol={() => setSearch({ mode: 'add' })} />
      </div>
      {search && (
        <Symbol_Search
          mode={search.mode}
          initial={search.initial}
          exclude={search.exclude}
          onClose={() => setSearch(null)}
          onPick={(symbol, alsoAdd) => {
            const target = search.paneId ? charts.terminalOf(search.paneId) : charts.activeTerminal();
            if (search.mode === 'add' || alsoAdd) tools.addSymbol(symbol);
            if (search.mode === 'open') {
              if (target) void target.setSymbol(symbol).catch(() => undefined);
              else charts.openSymbol(symbol);
            }
            if (search.mode === 'compare') target?.addCompare(symbol);
            setSearch(null);
          }}
        />
      )}
      {toast && (
        <div className="toast" role="alert">
          <BellRing size={18} />
          <button
            className="toast-body"
            onClick={() => {
              charts.openSymbol(toast.alert.symbol);
              setToast(null);
            }}
          >
            <strong>
              {toast.alert.symbol} · {formatPrice(toast.price, charts.symbolInfo(toast.alert.symbol)?.precision)}
            </strong>
            <span>{toast.alert.message || t(`tools.alerts.conditions.${toast.alert.condition}`) + ' ' + toast.alert.price}</span>
          </button>
          <button className="icon-btn" onClick={() => setToast(null)} aria-label={t('actions.close')}>
            <X size={14} />
          </button>
        </div>
      )}
      {settingsOpen && <Settings_Dialog connection={connection} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
};

export default App;
