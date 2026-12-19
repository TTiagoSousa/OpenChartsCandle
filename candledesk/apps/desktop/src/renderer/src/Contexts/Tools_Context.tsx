import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { alertExpired, DEFAULT_REPEAT_MINUTES } from '@candledesk/shared';
import {
  ALERT_LOG_KEY,
  ALERT_LOG_MAX,
  ALERTS_KEY,
  NOTES_KEY,
  SIDEBAR_KEY,
  WATCHLISTS_KEY,
  newItemId,
  normalizeAlertLog,
  normalizeAlerts,
  normalizeNotes,
  normalizeSidebar,
  normalizeWatchlists,
  type AlertFired,
  type AlertLogEntry,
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
  saveAlert: (alert: Omit<PriceAlert, 'id' | 'createdAt' | 'repeatMinutes'> & { id?: string; repeatMinutes?: number }) => void;
  removeAlert: (id: string) => void;
  toggleAlert: (id: string) => void;
  lastFired: (AlertFired & { alert: PriceAlert }) | null;
  /** O registo dos alertas que dispararam, os mais recentes primeiro. */
  alertLog: AlertLogEntry[];
  clearAlertLog: () => void;

  notes: Note[];
  addNote: (note: Omit<Note, 'id' | 'createdAt'>) => void;
  removeNote: (id: string) => void;

  sidebar: SidebarState;
  setSidebar: (patch: Partial<SidebarState>) => void;
}

const ToolsContext = createContext<ToolsApi | null>(null);

/** De quanto em quanto tempo se desligam os alertas que passaram da data de expiração. */
const EXPIRY_CHECK_MS = 30_000;

export function ToolsProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [watchlists, setWatchlists] = useState(() => normalizeWatchlists(read(WATCHLISTS_KEY), DEFAULT_SYMBOLS));
  const [alerts, setAlerts] = useState(() => normalizeAlerts(read(ALERTS_KEY)));
  const [notes, setNotes] = useState(() => normalizeNotes(read(NOTES_KEY)));
  const [sidebar, setSidebarState] = useState(() => normalizeSidebar(read(SIDEBAR_KEY)));
  const [lastFired, setLastFired] = useState<ToolsApi['lastFired']>(null);
  const [alertLog, setAlertLog] = useState(() => normalizeAlertLog(read(ALERT_LOG_KEY)));

  useEffect(() => localStorage.setItem(WATCHLISTS_KEY, JSON.stringify(watchlists)), [watchlists]);
  useEffect(() => localStorage.setItem(NOTES_KEY, JSON.stringify(notes)), [notes]);
  useEffect(() => localStorage.setItem(SIDEBAR_KEY, JSON.stringify(sidebar)), [sidebar]);
  useEffect(() => localStorage.setItem(ALERT_LOG_KEY, JSON.stringify(alertLog)), [alertLog]);
  useEffect(() => {
    localStorage.setItem(ALERTS_KEY, JSON.stringify(alerts));
    // O texto da notificação sem mensagem, na língua da app ({{price}} fica para o processo principal).
    window.candledesk.alerts.set(alerts, { fallback: t('tools.alerts.notifyFallback', { price: '{{price}}', interpolation: { escapeValue: false } }) });
  }, [alerts, i18n.language]);

  // Os alertas que expiram ficam desligados (o processo principal já não os avalia).
  useEffect(() => {
    const expire = () =>
      setAlerts((list) => {
        const now = Date.now();
        if (!list.some((a) => a.active && alertExpired(a, now))) return list;
        return list.map((a) => (a.active && alertExpired(a, now) ? { ...a, active: false } : a));
      });
    expire();
    const id = window.setInterval(expire, EXPIRY_CHECK_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(
    () =>
      window.candledesk.alerts.onFired((fired) => {
        setAlerts((list) =>
          list.map((a) => (a.id === fired.id ? { ...a, active: a.once ? false : a.active, triggeredAt: fired.at, triggeredPrice: fired.price } : a)),
        );
        const alert = alerts.find((a) => a.id === fired.id);
        if (!alert) return;
        setLastFired({ ...fired, alert });
        const entry: AlertLogEntry = {
          alertId: alert.id,
          symbol: alert.symbol,
          condition: alert.condition,
          level: alert.price,
          price: fired.price,
          message: alert.message,
          at: fired.at,
        };
        setAlertLog((log) => [entry, ...log].slice(0, ALERT_LOG_MAX));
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
            return list.map((a) => (a.id === input.id ? { ...a, ...input, repeatMinutes: input.repeatMinutes ?? a.repeatMinutes, id: a.id, triggeredAt: input.active ? undefined : a.triggeredAt } : a));
          }
          return [...list, { ...input, repeatMinutes: input.repeatMinutes ?? DEFAULT_REPEAT_MINUTES, id: newItemId(), createdAt: new Date().toISOString() }];
        }),
      removeAlert: (id) => setAlerts((list) => list.filter((a) => a.id !== id)),
      toggleAlert: (id) =>
        setAlerts((list) =>
          list.map((a) => {
            if (a.id !== id) return a;
            if (a.active) return { ...a, active: false };
            // Reativar um alerta expirado tira-lhe a data (senão desligava-se logo outra vez).
            return { ...a, active: true, triggeredAt: undefined, expiresAt: alertExpired(a, Date.now()) ? undefined : a.expiresAt };
          }),
        ),
      lastFired,
      alertLog,
      clearAlertLog: () => setAlertLog([]),

      notes,
      addNote: (note) => setNotes((list) => [{ ...note, id: newItemId(), createdAt: new Date().toISOString() }, ...list]),
      removeNote: (id) => setNotes((list) => list.filter((n) => n.id !== id)),

      sidebar,
      setSidebar: (patch) => setSidebarState((s) => ({ ...s, ...patch })),
    }),
    [watchlists, watchlist, alerts, notes, sidebar, lastFired, alertLog, updateList],
  );

  return <ToolsContext.Provider value={api}>{children}</ToolsContext.Provider>;
}

export function useTools(): ToolsApi {
  const ctx = useContext(ToolsContext);
  if (!ctx) throw new Error('useTools fora do ToolsProvider');
  return ctx;
}
