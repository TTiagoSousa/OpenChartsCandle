import { useState } from 'react';
import { Check, ChevronDown, Copy, Pencil, Plus, Trash2, UserRound, X } from 'lucide-react';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { paneStorageKey, type ChartTab } from '@candledesk/shared';
import { formatPrice, formatSigned } from '../../Service/format';

import { useTranslation } from 'react-i18next';
import { useWorkspace } from '../../Contexts/Workspace_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import Popover from '../../Components/Popover/Popover';
import Symbol_Logo from '../../Components/Symbol_Logo/Symbol_Logo';
import './Top_Bar.scss';

const savedSymbol = (tab: ChartTab): string | null => {
  try {
    const state = JSON.parse(localStorage.getItem(`${paneStorageKey(tab.panes[0])}.state`) ?? 'null') as { symbol?: unknown } | null;
    return typeof state?.symbol === 'string' ? state.symbol : null;
  } catch {
    return null;
  }
};

const Profile_Menu = () => {
  const { t } = useTranslation();
  const ws = useWorkspace();
  const dialog = useDialog();

  const add = async () => {
    const name = await dialog.prompt(t('profiles.rename'), t('profiles.defaultName', { n: ws.workspace.profiles.length + 1 }));
    if (name) ws.addProfile(name);
  };
  const rename = async () => {
    const name = await dialog.prompt(t('profiles.rename'), ws.profile.name);
    if (name) ws.renameProfile(ws.profile.id, name);
  };
  const duplicate = async () => {
    const name = await dialog.prompt(t('profiles.rename'), t('profiles.copyName', { name: ws.profile.name }));
    if (name) ws.duplicateProfile(ws.profile.id, name);
  };
  const remove = async () => {
    if (await dialog.confirm(t('profiles.confirmDelete', { name: ws.profile.name }))) ws.deleteProfile(ws.profile.id);
  };

  return (
    <Popover
      button={(open, toggle) => (
        <button className={`profile-btn ${open ? 'on' : ''}`} onClick={toggle} title={t('profiles.title')}>
          <UserRound size={15} />
          <span>{ws.profile.name}</span>
          <ChevronDown size={14} />
        </button>
      )}
    >
      {(close) => (
        <div className="profile-menu">
          {ws.workspace.profiles.map((p) => (
            <button
              key={p.id}
              className={`menu-item ${p.id === ws.profile.id ? 'selected' : ''}`}
              onClick={() => {
                ws.selectProfile(p.id);
                close();
              }}
            >
              <span className="check">{p.id === ws.profile.id && <Check size={14} />}</span>
              {p.name}
            </button>
          ))}
          <div className="menu-sep" />
          <button className="menu-item" onClick={() => (close(), void add())}>
            <Plus size={14} />
            {t('profiles.new')}
          </button>
          <button className="menu-item" onClick={() => (close(), void rename())}>
            <Pencil size={14} />
            {t('actions.rename')}
          </button>
          <button className="menu-item" onClick={() => (close(), void duplicate())}>
            <Copy size={14} />
            {t('actions.duplicate')}
          </button>
          <button className="menu-item danger" disabled={ws.workspace.profiles.length < 2} onClick={() => (close(), void remove())}>
            <Trash2 size={14} />
            {t('actions.delete')}
          </button>
        </div>
      )}
    </Popover>
  );
};

const Tab_Strip = () => {
  const { t } = useTranslation();
  const ws = useWorkspace();
  const dialog = useDialog();
  const charts = useCharts();
  const [dragging, setDragging] = useState<string | null>(null);
  const tabSymbol = (tab: ChartTab) => (tab.id === ws.tab.id && charts.activeSymbol ? charts.activeSymbol : savedSymbol(tab));
  const symbols = ws.profile.tabs.map(tabSymbol).filter((x): x is string => !!x);
  const quotes = useQuotes(symbols);

  const rename = async (id: string, current: string) => {
    const name = await dialog.prompt(t('tabs.rename'), current);
    if (name) ws.renameTab(id, name);
  };
  const close = async (id: string, name: string) => {
    if (await dialog.confirm(t('tabs.confirmClose', { name }))) ws.closeTab(id);
  };
  const add = () => ws.addTab(t('tabs.defaultName', { n: ws.profile.tabs.length + 1 }));

  return (
    <div className="tab-strip" role="tablist">
      {ws.profile.tabs.map((tab, index) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === ws.tab.id}
          className={`chart-tab ${tab.id === ws.tab.id ? 'active' : ''} ${dragging === tab.id ? 'dragging' : ''}`}
          title={`${tab.name} · ${t('tabs.renameHint')}`}
          draggable
          onDragStart={() => setDragging(tab.id)}
          onDragEnd={() => setDragging(null)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => dragging && ws.moveTab(dragging, index)}
          onClick={() => ws.selectTab(tab.id)}
          onDoubleClick={() => void rename(tab.id, tab.name)}
          onAuxClick={(e) => e.button === 1 && ws.profile.tabs.length > 1 && void close(tab.id, tab.name)}
        >
          {(() => {
            const sym = tabSymbol(tab);
            const q = sym ? quotes[sym] : undefined;
            return (
              <>
                {sym ? <Symbol_Logo symbol={sym} size={16} /> : <span className="tab-badge">{tab.name.charAt(0)}</span>}
                <span className="chart-tab-name">{sym ? sym.replace(/^(?:[A-Z0-9_]+:)+/i, '') : tab.name}</span>
                {q && <span className="tab-price">{formatPrice(q.last, charts.symbolInfo(sym!)?.precision)}</span>}
                {q && <span className={`tab-change ${q.changePct >= 0 ? 'up' : 'down'}`}>{formatSigned(q.changePct, 2)}%</span>}
              </>
            );
          })()}
          {ws.profile.tabs.length > 1 && (
            <button
              className="chart-tab-close"
              aria-label={t('actions.close')}
              onClick={(e) => {
                e.stopPropagation();
                void close(tab.id, tab.name);
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      ))}
      <button className="icon-btn" onClick={add} title={t('tabs.new')} aria-label={t('tabs.new')}>
        <Plus size={16} />
      </button>
    </div>
  );
};

const Top_Bar = () => (
  <header className="top-bar">
    <Profile_Menu />
    <Tab_Strip />
  </header>
);

export default Top_Bar;
