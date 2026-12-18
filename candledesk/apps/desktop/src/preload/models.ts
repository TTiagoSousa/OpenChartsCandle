/**
 * Os dados das ferramentas da app (watchlists, alertas, notas). Ficam em chaves `candledesk.*`
 * como o resto, por isso seguem para o servidor quando a app está ligada a um.
 */

export const WATCHLISTS_KEY = 'candledesk.watchlists';
export const ALERTS_KEY = 'candledesk.alerts';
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

export type AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'greater' | 'less';

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  condition: AlertCondition;
  message: string;
  active: boolean;
  /** Dispara uma vez e desliga-se, ou sempre que a condição volta a acontecer (com 60 s de pausa). */
  once: boolean;
  createdAt: string;
  triggeredAt?: string;
  triggeredPrice?: number;
}

export interface AlertFired {
  id: string;
  price: number;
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
  panel: 'watchlist' | 'alerts' | 'notes' | 'screener';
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

const CONDITIONS: AlertCondition[] = ['crossing', 'crossing_up', 'crossing_down', 'greater', 'less'];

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
      createdAt: text(a.createdAt, 40, new Date().toISOString()),
      triggeredAt: typeof a.triggeredAt === 'string' ? a.triggeredAt : undefined,
      triggeredPrice: typeof a.triggeredPrice === 'number' ? a.triggeredPrice : undefined,
    });
  }
  return out.slice(0, 500);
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
  const panels: SidebarState['panel'][] = ['watchlist', 'alerts', 'notes', 'screener'];
  return {
    open: r.open !== false,
    panel: panels.includes(r.panel as SidebarState['panel']) ? (r.panel as SidebarState['panel']) : 'watchlist',
    width: typeof r.width === 'number' ? Math.min(640, Math.max(260, r.width)) : 340,
  };
}

/**
 * A condição de um alerta entre dois preços seguidos. "crossing" é cruzar em qualquer sentido;
 * "greater"/"less" disparam enquanto o preço estiver do lado certo.
 */
export function alertHit(condition: AlertCondition, level: number, previous: number | undefined, current: number): boolean {
  switch (condition) {
    case 'greater':
      return current > level;
    case 'less':
      return current < level;
    case 'crossing_up':
      return previous !== undefined && previous < level && current >= level;
    case 'crossing_down':
      return previous !== undefined && previous > level && current <= level;
    default:
      return previous !== undefined && ((previous < level && current >= level) || (previous > level && current <= level));
  }
}
