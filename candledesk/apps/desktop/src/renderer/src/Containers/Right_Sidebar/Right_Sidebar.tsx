import { useRef } from 'react';
import { AlarmClock, Gauge, Layers, List, NotebookPen, ScanSearch, Sigma } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SidebarState } from '../../../../preload/models';
import { useTools } from '../../Contexts/Tools_Context';
import Watchlist_Panel from './Watchlist_Panel';
import Alerts_Panel, { type AlertRequest } from './Alerts_Panel';
import Notes_Panel from './Notes_Panel';
import Screener_Panel from './Screener_Panel';
import Derivatives_Panel from './Derivatives_Panel/Derivatives_Panel';
import Order_Book_Panel from './Order_Book_Panel/Order_Book_Panel';
import Options_Panel from './Options_Panel/Options_Panel';
import './Right_Sidebar.scss';

const PANELS: { id: SidebarState['panel']; icon: typeof List; key: string }[] = [
  { id: 'watchlist', icon: List, key: 'tools.panels.watchlist' },
  { id: 'alerts', icon: AlarmClock, key: 'tools.panels.alerts' },
  { id: 'notes', icon: NotebookPen, key: 'tools.panels.notes' },
  { id: 'screener', icon: ScanSearch, key: 'tools.panels.screener' },
  { id: 'derivatives', icon: Gauge, key: 'tools.panels.derivatives' },
  { id: 'orderBook', icon: Layers, key: 'tools.panels.orderBook' },
  { id: 'options', icon: Sigma, key: 'tools.panels.options' },
];

const Right_Sidebar = ({ alertRequest, onAddSymbol }: { alertRequest: AlertRequest | null; onAddSymbol: () => void }) => {
  const { t } = useTranslation();
  const { sidebar, setSidebar, alerts } = useTools();
  const dragging = useRef<{ x: number; width: number } | null>(null);
  const activeAlerts = alerts.filter((a) => a.active).length;

  const startResize = (e: React.PointerEvent) => {
    dragging.current = { x: e.clientX, width: sidebar.width };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const resize = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    setSidebar({ width: Math.min(640, Math.max(260, dragging.current.width + dragging.current.x - e.clientX)) });
  };

  const pick = (id: SidebarState['panel']) => setSidebar(sidebar.open && sidebar.panel === id ? { open: false } : { open: true, panel: id });

  return (
    <aside className="right-sidebar">
      {sidebar.open && (
        <div className="sidebar-body" style={{ width: sidebar.width }}>
          <div className="sidebar-resize" onPointerDown={startResize} onPointerMove={resize} onPointerUp={() => (dragging.current = null)} />
          {sidebar.panel === 'watchlist' && <Watchlist_Panel onAddSymbol={onAddSymbol} />}
          {sidebar.panel === 'alerts' && <Alerts_Panel request={alertRequest} />}
          {sidebar.panel === 'notes' && <Notes_Panel />}
          {sidebar.panel === 'screener' && <Screener_Panel />}
          {sidebar.panel === 'derivatives' && <Derivatives_Panel />}
          {sidebar.panel === 'orderBook' && <Order_Book_Panel />}
          {sidebar.panel === 'options' && <Options_Panel />}
        </div>
      )}
      <nav className="sidebar-rail" aria-label={t('tools.panels.title')}>
        {PANELS.map(({ id, icon: Icon, key }) => (
          <button
            key={id}
            className={`rail-btn ${sidebar.open && sidebar.panel === id ? 'on' : ''}`}
            onClick={() => pick(id)}
            title={t(key)}
            aria-label={t(key)}
            aria-pressed={sidebar.open && sidebar.panel === id}
          >
            <Icon size={18} />
            {id === 'alerts' && activeAlerts > 0 && <span className="rail-badge">{activeAlerts}</span>}
          </button>
        ))}
      </nav>
    </aside>
  );
};

export default Right_Sidebar;
