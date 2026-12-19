import { ALERT_CONDITIONS, DEFAULT_REPEAT_MINUTES, MAX_REPEAT_MINUTES, type AlertCondition } from '@candledesk/shared';

export { alertHit, type AlertCondition } from '@candledesk/shared';

/**
 * Os dados das ferramentas da app (watchlists, alertas, notas). Ficam em chaves `candledesk.*`
 * como o resto, por isso seguem para o servidor quando a app está ligada a um.
 */

export const WATCHLISTS_KEY = 'candledesk.watchlists';
export const ALERTS_KEY = 'candledesk.alerts';
/** O registo dos alertas que dispararam (os mais recentes primeiro). */
export const ALERT_LOG_KEY = 'candledesk.alerts.log';
export const ALERT_LOG_MAX = 200;
export const NOTES_KEY = 'candledesk.notes';
export const SIDEBAR_KEY = 'candledesk.sidebar';

export const FLAGS = ['red', 'blue', 'green', 'orange', 'purple'] as const;
export type Flag = (typeof FLAGS)[number];

export type WatchItem = { kind: 'symbol'; symbol: string; flag?: Flag } | { kind: 'section'; id: string; title: string };

export interface Watchlist {
  id: string;
  name: string;
  items: WatchItem[];
}

export interface Watchlists {
  active: string;
  lists: Watchlist[];
}

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  condition: AlertCondition;
  message: string;
  active: boolean;
  /** Dispara uma vez e desliga-se, ou sempre que a condição volta a acontecer (com `repeatMinutes` de pausa). */
  once: boolean;
  /** "Sempre": a pausa mínima entre disparos, em minutos. */
  repeatMinutes: number;
  /** Depois desta data (ISO) deixa de disparar; sem ela, não expira. */
  expiresAt?: string;
  createdAt: string;
  triggeredAt?: string;
  triggeredPrice?: number;
}

export interface AlertFired {
  id: string;
  price: number;
  at: string;
}

/** Uma linha do registo de alertas: o que disparou, copiado (o alerta pode ser apagado depois). */
export interface AlertLogEntry {
  alertId: string;
  symbol: string;
  condition: AlertCondition;
  level: number;
  price: number;
  message: string;
  at: string;
}

export interface Note {
  id: string;
  symbol: string;
  createdAt: string;
  price: number | null;
  timeframe: string | null;
  text: string;
}

export interface SidebarState {
  open: boolean;
  panel: 'watchlist' | 'alerts' | 'notes' | 'screener' | 'derivatives' | 'orderBook' | 'options';
  width: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' ? v.slice(0, max) : fallback);
const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export { newId as newItemId };

export function defaultWatchlists(symbols: string[] = []): Watchlists {
  const list: Watchlist = { id: newId(), name: 'Watchlist', items: symbols.map((symbol) => ({ kind: 'symbol', symbol })) };
  return { active: list.id, lists: [list] };
}

export function normalizeWatchlists(raw: unknown, fallbackSymbols: string[]): Watchlists {
  if (!isRecord(raw) || !Array.isArray(raw.lists)) return defaultWatchlists(fallbackSymbols);
  const lists: Watchlist[] = [];
  for (const l of raw.lists) {
    if (!isRecord(l) || typeof l.id !== 'string') continue;
    const items: WatchItem[] = [];
    for (const it of Array.isArray(l.items) ? l.items : []) {
      if (!isRecord(it)) continue;
      if (it.kind === 'section' && typeof it.id === 'string') items.push({ kind: 'section', id: it.id, title: text(it.title, 60, 'Secção') });
      else if (it.kind === 'symbol' && typeof it.symbol === 'string') {
        const flag = FLAGS.includes(it.flag as Flag) ? (it.flag as Flag) : undefined;
        items.push({ kind: 'symbol', symbol: it.symbol.slice(0, 40), ...(flag ? { flag } : {}) });
      }
    }
    lists.push({ id: l.id, name: text(l.name, 60, 'Watchlist'), items: items.slice(0, 1000) });
  }
  if (!lists.length) return defaultWatchlists(fallbackSymbols);
  const active = typeof raw.active === 'string' && lists.some((l) => l.id === raw.active) ? raw.active : lists[0].id;
  return { active, lists };
}

const CONDITIONS = ALERT_CONDITIONS;
const isoDate = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v.slice(0, 40) : undefined);

export function normalizeAlerts(raw: unknown): PriceAlert[] {
  if (!Array.isArray(raw)) return [];
  const out: PriceAlert[] = [];
  for (const a of raw) {
    if (!isRecord(a) || typeof a.id !== 'string' || typeof a.symbol !== 'string' || typeof a.price !== 'number' || !Number.isFinite(a.price)) continue;
    out.push({
      id: a.id,
      symbol: a.symbol.slice(0, 40),
      price: a.price,
      condition: CONDITIONS.includes(a.condition as AlertCondition) ? (a.condition as AlertCondition) : 'crossing',
      message: text(a.message, 200),
      active: a.active !== false,
      once: a.once !== false,
      repeatMinutes:
        typeof a.repeatMinutes === 'number' && Number.isFinite(a.repeatMinutes)
          ? Math.min(MAX_REPEAT_MINUTES, Math.max(1, Math.round(a.repeatMinutes)))
          : DEFAULT_REPEAT_MINUTES,
      expiresAt: isoDate(a.expiresAt),
      createdAt: text(a.createdAt, 40, new Date().toISOString()),
      triggeredAt: typeof a.triggeredAt === 'string' ? a.triggeredAt : undefined,
      triggeredPrice: typeof a.triggeredPrice === 'number' ? a.triggeredPrice : undefined,
    });
  }
  return out.slice(0, 500);
}

export function normalizeAlertLog(raw: unknown): AlertLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AlertLogEntry[] = [];
  for (const e of raw) {
    if (!isRecord(e) || typeof e.symbol !== 'string' || typeof e.price !== 'number' || typeof e.level !== 'number' || !isoDate(e.at)) continue;
    out.push({
      alertId: text(e.alertId, 40),
      symbol: e.symbol.slice(0, 40),
      condition: CONDITIONS.includes(e.condition as AlertCondition) ? (e.condition as AlertCondition) : 'crossing',
      level: e.level,
      price: e.price,
      message: text(e.message, 200),
      at: isoDate(e.at)!,
    });
  }
  return out.slice(0, ALERT_LOG_MAX);
}

export function normalizeNotes(raw: unknown): Note[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is Record<string, unknown> => isRecord(n) && typeof n.id === 'string' && typeof n.symbol === 'string' && typeof n.text === 'string')
    .map((n) => ({
      id: n.id as string,
      symbol: (n.symbol as string).slice(0, 40),
      createdAt: text(n.createdAt, 40, new Date().toISOString()),
      price: typeof n.price === 'number' ? n.price : null,
      timeframe: typeof n.timeframe === 'string' ? n.timeframe.slice(0, 10) : null,
      text: (n.text as string).slice(0, 5000),
    }))
    .slice(0, 2000);
}

export function normalizeSidebar(raw: unknown): SidebarState {
  const r = isRecord(raw) ? raw : {};
  const panels: SidebarState['panel'][] = ['watchlist', 'alerts', 'notes', 'screener', 'derivatives', 'orderBook', 'options'];
  return {
    open: r.open !== false,
    panel: panels.includes(r.panel as SidebarState['panel']) ? (r.panel as SidebarState['panel']) : 'watchlist',
    width: typeof r.width === 'number' ? Math.min(640, Math.max(260, r.width)) : 340,
  };
}
