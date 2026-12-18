/**
 * A área de trabalho da app: perfis, cada um com separadores, cada separador com uma
 * disposição de gráficos. Tudo vai para o armazenamento (servidor ou ficheiro local) como
 * pares chave → JSON, tal como o estado de cada gráfico, que a biblioteca guarda no
 * localStorage com o prefixo do painel (`candledesk.pane.<id>.state`, `.drawings.<símbolo>`).
 */

/** Todas as chaves que a app sincroniza começam por isto. */
export const STORE_PREFIX = 'candledesk.';
export const WORKSPACE_KEY = 'candledesk.workspace';
export const SETTINGS_KEY = 'candledesk.settings';

/** O `storageKey` da biblioteca para um painel. */
export const paneStorageKey = (paneId: string): string => `candledesk.pane.${paneId}`;

/** As chaves que vão para o armazenamento (as outras do localStorage ficam só na máquina). */
export const isSyncedKey = (key: string): boolean => key.startsWith(STORE_PREFIX) && key.length <= MAX_KEY_LENGTH;

export const MAX_KEY_LENGTH = 200;
/** O maior valor aceite numa chave (os desenhos de um símbolo cabem com muita folga). */
export const MAX_VALUE_BYTES = 2 * 1024 * 1024;

export interface LayoutDef {
  id: string;
  label: string;
  /** `grid-template-areas`, uma linha por fila; os painéis chamam-se a, b, c… */
  areas: string[];
}

const AREA_NAMES = 'abcdefgh';

/** As disposições de gráficos, como no TradingView (até 8 gráficos por separador). */
export const LAYOUTS: LayoutDef[] = [
  { id: '1', label: '1 gráfico', areas: ['a'] },
  { id: '2h', label: '2 lado a lado', areas: ['a b'] },
  { id: '2v', label: '2 empilhados', areas: ['a', 'b'] },
  { id: '3h', label: '3 lado a lado', areas: ['a b c'] },
  { id: '3v', label: '3 empilhados', areas: ['a', 'b', 'c'] },
  { id: '1-2', label: '1 grande à esquerda, 2 à direita', areas: ['a b', 'a c'] },
  { id: '2-1', label: '2 à esquerda, 1 grande à direita', areas: ['a c', 'b c'] },
  { id: '1/2', label: '1 grande em cima, 2 em baixo', areas: ['a a', 'b c'] },
  { id: '2/1', label: '2 em cima, 1 grande em baixo', areas: ['a b', 'c c'] },
  { id: '4', label: '4 em grelha', areas: ['a b', 'c d'] },
  { id: '4h', label: '4 lado a lado', areas: ['a b c d'] },
  { id: '4v', label: '4 empilhados', areas: ['a', 'b', 'c', 'd'] },
  { id: '1-3', label: '1 grande à esquerda, 3 à direita', areas: ['a b', 'a c', 'a d'] },
  { id: '1/3', label: '1 grande em cima, 3 em baixo', areas: ['a a a', 'b c d'] },
  { id: '6', label: '6 em grelha', areas: ['a b c', 'd e f'] },
  { id: '8', label: '8 em grelha', areas: ['a b c d', 'e f g h'] },
];

export const layoutById = (id: string): LayoutDef => LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0];

/** Quantos gráficos tem uma disposição. */
export function layoutCount(layout: LayoutDef): number {
  const names = new Set(layout.areas.join(' ').split(/\s+/).filter(Boolean));
  return names.size;
}

export const areaName = (index: number): string => AREA_NAMES[index];

export interface TabSync {
  /** Mudar o símbolo num gráfico muda-o nos outros do separador. */
  symbol: boolean;
  /** O mesmo para o intervalo. */
  timeframe: boolean;
}

export interface ChartTab {
  id: string;
  name: string;
  layout: string;
  /** Os ids dos painéis, pela ordem das áreas (a, b, c…). */
  panes: string[];
  sync: TabSync;
}

export interface Profile {
  id: string;
  name: string;
  tabs: ChartTab[];
  activeTab: string;
}

export interface Workspace {
  version: 1;
  activeProfile: string;
  profiles: Profile[];
}

export type ThemeName = 'dark' | 'light';
export type Language = 'pt-PT' | 'en';

export interface AppSettings {
  theme: ThemeName;
  language: Language;
}

export const DEFAULT_SETTINGS: AppSettings = { theme: 'dark', language: 'pt-PT' };

let counter = 0;
/** Um id curto e único o suficiente para painéis, separadores e perfis. */
export function newId(): string {
  counter = (counter + 1) % 1296;
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + counter.toString(36);
}

export function newTab(name = 'Gráfico', layout = '1'): ChartTab {
  const def = layoutById(layout);
  return {
    id: newId(),
    name,
    layout: def.id,
    panes: Array.from({ length: layoutCount(def) }, newId),
    sync: { symbol: false, timeframe: false },
  };
}

export function newProfile(name = 'Principal'): Profile {
  const tab = newTab();
  return { id: newId(), name, tabs: [tab], activeTab: tab.id };
}

export function defaultWorkspace(): Workspace {
  const profile = newProfile();
  return { version: 1, activeProfile: profile.id, profiles: [profile] };
}

/** Muda a disposição, guardando os painéis que já existiam (e os seus gráficos). */
export function withLayout(tab: ChartTab, layoutId: string): ChartTab {
  const def = layoutById(layoutId);
  const count = layoutCount(def);
  const panes = tab.panes.slice(0, count);
  while (panes.length < count) panes.push(newId());
  return { ...tab, layout: def.id, panes };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string, max = 80): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);

function normalizeTab(raw: unknown): ChartTab | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const def = layoutById(typeof raw.layout === 'string' ? raw.layout : '1');
  const panes = Array.isArray(raw.panes) ? raw.panes.filter((p): p is string => typeof p === 'string' && p.length <= 40) : [];
  const sync = isRecord(raw.sync) ? raw.sync : {};
  return withLayout(
    {
      id: raw.id,
      name: str(raw.name, 'Gráfico'),
      layout: def.id,
      panes,
      sync: { symbol: sync.symbol === true, timeframe: sync.timeframe === true },
    },
    def.id,
  );
}

function normalizeProfile(raw: unknown): Profile | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const tabs = (Array.isArray(raw.tabs) ? raw.tabs : []).map(normalizeTab).filter((t): t is ChartTab => !!t);
  if (!tabs.length) tabs.push(newTab());
  const activeTab = typeof raw.activeTab === 'string' && tabs.some((t) => t.id === raw.activeTab) ? raw.activeTab : tabs[0].id;
  return { id: raw.id, name: str(raw.name, 'Perfil'), tabs, activeTab };
}

/** Lê uma área de trabalho guardada, corrigindo o que vier estragado ou de versões antigas. */
export function normalizeWorkspace(raw: unknown): Workspace {
  if (!isRecord(raw)) return defaultWorkspace();
  const profiles = (Array.isArray(raw.profiles) ? raw.profiles : []).map(normalizeProfile).filter((p): p is Profile => !!p);
  if (!profiles.length) return defaultWorkspace();
  const activeProfile =
    typeof raw.activeProfile === 'string' && profiles.some((p) => p.id === raw.activeProfile) ? raw.activeProfile : profiles[0].id;
  return { version: 1, activeProfile, profiles };
}

export function normalizeSettings(raw: unknown): AppSettings {
  const r = isRecord(raw) ? raw : {};
  return {
    theme: r.theme === 'light' ? 'light' : 'dark',
    language: r.language === 'en' ? 'en' : 'pt-PT',
  };
}

/** Os prefixos de armazenamento de todos os painéis de um perfil (para apagar um perfil). */
export function profilePaneKeys(profile: Profile): string[] {
  return profile.tabs.flatMap((t) => t.panes.map(paneStorageKey));
}
