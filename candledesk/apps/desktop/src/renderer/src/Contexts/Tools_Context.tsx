import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ALERTS_KEY,
  NOTES_KEY,
  SIDEBAR_KEY,
  WATCHLISTS_KEY,
  newItemId,
  normalizeAlerts,
  normalizeNotes,
  normalizeSidebar,
  normalizeWatchlists,
  type AlertFired,
  type Flag,
  type Note,
  type PriceAlert,
  type SidebarState,
  type WatchItem,
  type Watchlist,
  type Watchlists,
} from '../../../preload/models';

const read = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

const DEFAULT_SYMBOLS = ['SIMBTC', 'SIMETH', 'SIMSOL', 'EURSIM', 'XAUSIM', 'SIMNDX', 'ACME', 'SIMDOGE', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

interface ToolsApi {
  watchlists: Watchlists;
  watchlist: Watchlist;
  selectWatchlist: (id: string) => void;
  addWatchlist: (name: string, copyFrom?: Watchlist) => void;
  renameWatchlist: (id: string, name: string) => void;
  deleteWatchlist: (id: string) => void;
  addSymbol: (symbol: string) => void;
  removeItem: (index: number) => void;
  setFlag: (symbol: string, flag: Flag | undefined) => void;
  addSection: (title: string, atIndex?: number) => void;
  renameSection: (id: string, title: string) => void;
  moveItem: (from: number, to: number) => void;

  alerts: PriceAlert[];
  saveAlert: (alert: Omit<PriceAlert, 'id' | 'createdAt'> & { id?: string }) => void;
  removeAlert: (id: string) => void;
  toggleAlert: (id: string) => void;
  lastFired: (AlertFired & { alert: PriceAlert }) | null;

  notes: Note[];
  addNote: (note: Omit<Note, 'id' | 'createdAt'>) => void;
  removeNote: (id: string) => void;

  sidebar: SidebarState;
  setSidebar: (patch: Partial<SidebarState>) => void;
}

const ToolsContext = createContext<ToolsApi | null>(null);

export function ToolsProvider({ children }: { children: ReactNode }) {
  const [watchlists, setWatchlists] = useState(() => normalizeWatchlists(read(WATCHLISTS_KEY), DEFAULT_SYMBOLS));
  const [alerts, setAlerts] = useState(() => normalizeAlerts(read(ALERTS_KEY)));
  const [notes, setNotes] = useState(() => normalizeNotes(read(NOTES_KEY)));
  const [sidebar, setSidebarState] = useState(() => normalizeSidebar(read(SIDEBAR_KEY)));
  const [lastFired, setLastFired] = useState<ToolsApi['lastFired']>(null);

  useEffect(() => localStorage.setItem(WATCHLISTS_KEY, JSON.stringify(watchlists)), [watchlists]);
  useEffect(() => localStorage.setItem(NOTES_KEY, JSON.stringify(notes)), [notes]);
  useEffect(() => localStorage.setItem(SIDEBAR_KEY, JSON.stringify(sidebar)), [sidebar]);
  useEffect(() => {
    localStorage.setItem(ALERTS_KEY, JSON.stringify(alerts));
    window.candledesk.alerts.set(alerts);
  }, [alerts]);

  useEffect(
    () =>
      window.candledesk.alerts.onFired((fired) => {
        setAlerts((list) =>
          list.map((a) => (a.id === fired.id ? { ...a, active: a.once ? false : a.active, triggeredAt: fired.at, triggeredPrice: fired.price } : a)),
        );
        setLastFired((prev) => {
          const alert = alerts.find((a) => a.id === fired.id);
          return alert ? { ...fired, alert } : prev;
        });
      }),
    [alerts],
  );

  const watchlist = watchlists.lists.find((l) => l.id === watchlists.active) ?? watchlists.lists[0];

  const updateList = useCallback((fn: (items: WatchItem[]) => WatchItem[]) => {
    setWatchlists((w) => ({ ...w, lists: w.lists.map((l) => (l.id === w.active ? { ...l, items: fn(l.items) } : l)) }));
  }, []);

  const api = useMemo<ToolsApi>(
    () => ({
      watchlists,
      watchlist,
      selectWatchlist: (id) => setWatchlists((w) => ({ ...w, active: id })),
      addWatchlist: (name, copyFrom) => {
        const list: Watchlist = { id: newItemId(), name, items: copyFrom ? structuredClone(copyFrom.items) : [] };
        setWatchlists((w) => ({ active: list.id, lists: [...w.lists, list] }));
      },
      renameWatchlist: (id, name) => setWatchlists((w) => ({ ...w, lists: w.lists.map((l) => (l.id === id ? { ...l, name } : l)) })),
      deleteWatchlist: (id) =>
        setWatchlists((w) => {
          if (w.lists.length < 2) return w;
          const lists = w.lists.filter((l) => l.id !== id);
          return { active: w.active === id ? lists[0].id : w.active, lists };
        }),
      addSymbol: (symbol) => updateList((items) => (items.some((i) => i.kind === 'symbol' && i.symbol === symbol) ? items : [...items, { kind: 'symbol', symbol }])),
      removeItem: (index) => updateList((items) => items.filter((_, i) => i !== index)),
      setFlag: (symbol, flag) =>
        updateList((items) => items.map((i) => (i.kind === 'symbol' && i.symbol === symbol ? { kind: 'symbol', symbol, ...(flag ? { flag } : {}) } : i))),
      addSection: (title, atIndex) =>
        updateList((items) => {
          const next = [...items];
          next.splice(atIndex ?? next.length, 0, { kind: 'section', id: newItemId(), title });
          return next;
        }),
      renameSection: (id, title) => updateList((items) => items.map((i) => (i.kind === 'section' && i.id === id ? { ...i, title } : i))),
      moveItem: (from, to) =>
        updateList((items) => {
          const next = [...items];
          const [moved] = next.splice(from, 1);
          next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
          return next;
        }),

      alerts,
      saveAlert: (input) =>
        setAlerts((list) => {
          if (input.id && list.some((a) => a.id === input.id)) {
            return list.map((a) => (a.id === input.id ? { ...a, ...input, id: a.id, triggeredAt: input.active ? undefined : a.triggeredAt } : a));
          }
          return [...list, { ...input, id: newItemId(), createdAt: new Date().toISOString() }];
        }),
      removeAlert: (id) => setAlerts((list) => list.filter((a) => a.id !== id)),
      toggleAlert: (id) => setAlerts((list) => list.map((a) => (a.id === id ? { ...a, active: !a.active, triggeredAt: a.active ? a.triggeredAt : undefined } : a))),
      lastFired,

      notes,
      addNote: (note) => setNotes((list) => [{ ...note, id: newItemId(), createdAt: new Date().toISOString() }, ...list]),
      removeNote: (id) => setNotes((list) => list.filter((n) => n.id !== id)),

      sidebar,
      setSidebar: (patch) => setSidebarState((s) => ({ ...s, ...patch })),
    }),
    [watchlists, watchlist, alerts, notes, sidebar, lastFired, updateList],
  );

  return <ToolsContext.Provider value={api}>{children}</ToolsContext.Provider>;
}

export function useTools(): ToolsApi {
  const ctx = useContext(ToolsContext);
  if (!ctx) throw new Error('useTools fora do ToolsProvider');
  return ctx;
}
