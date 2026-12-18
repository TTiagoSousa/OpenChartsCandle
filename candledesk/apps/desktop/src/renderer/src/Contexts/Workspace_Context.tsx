import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  newId,
  newProfile,
  newTab,
  normalizeSettings,
  normalizeWorkspace,
  paneStorageKey,
  profilePaneKeys,
  SETTINGS_KEY,
  withLayout,
  WORKSPACE_KEY,
  type AppSettings,
  type ChartTab,
  type Profile,
  type TabSync,
  type Workspace,
} from '@candledesk/shared';
import { removeKeysWithPrefix } from '../Service/storageSync';

const readJson = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

function copyPaneData(from: string, to: string): void {
  const source = paneStorageKey(from);
  const target = paneStorageKey(to);
  const copies: [string, string][] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(`${source}.`)) copies.push([target + key.slice(source.length), localStorage.getItem(key) ?? '']);
  }
  copies.forEach(([k, v]) => localStorage.setItem(k, v));
}

interface WorkspaceApi {
  workspace: Workspace;
  profile: Profile;
  tab: ChartTab;
  settings: AppSettings;
  setSettings: (patch: Partial<AppSettings>) => void;
  selectProfile: (id: string) => void;
  addProfile: (name: string) => void;
  renameProfile: (id: string, name: string) => void;
  duplicateProfile: (id: string, name: string) => void;
  deleteProfile: (id: string) => void;
  selectTab: (id: string) => void;
  addTab: (name: string) => void;
  renameTab: (id: string, name: string) => void;
  closeTab: (id: string) => void;
  moveTab: (id: string, toIndex: number) => void;
  setLayout: (layout: string) => void;
  setSync: (patch: Partial<TabSync>) => void;
}

const WorkspaceContext = createContext<WorkspaceApi | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [workspace, setWorkspace] = useState<Workspace>(() => normalizeWorkspace(readJson(WORKSPACE_KEY)));
  const [settings, setSettingsState] = useState<AppSettings>(() => normalizeSettings(readJson(SETTINGS_KEY)));

  useEffect(() => localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace)), [workspace]);
  useEffect(() => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)), [settings]);

  const profile = workspace.profiles.find((p) => p.id === workspace.activeProfile) ?? workspace.profiles[0];
  const tab = profile.tabs.find((t) => t.id === profile.activeTab) ?? profile.tabs[0];

  const updateProfile = useCallback((id: string, fn: (p: Profile) => Profile) => {
    setWorkspace((ws) => ({ ...ws, profiles: ws.profiles.map((p) => (p.id === id ? fn(p) : p)) }));
  }, []);

  const updateTab = useCallback(
    (fn: (t: ChartTab) => ChartTab) => {
      updateProfile(profile.id, (p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === tab.id ? fn(t) : t)) }));
    },
    [updateProfile, profile.id, tab.id],
  );

  const api = useMemo<WorkspaceApi>(
    () => ({
      workspace,
      profile,
      tab,
      settings,
      setSettings: (patch) => setSettingsState((s) => ({ ...s, ...patch })),
      selectProfile: (id) => setWorkspace((ws) => ({ ...ws, activeProfile: id })),
      addProfile: (name) => {
        const p = newProfile(name);
        setWorkspace((ws) => ({ ...ws, profiles: [...ws.profiles, p], activeProfile: p.id }));
      },
      renameProfile: (id, name) => updateProfile(id, (p) => ({ ...p, name: name.slice(0, 80) })),
      duplicateProfile: (id, name) => {
        const source = workspace.profiles.find((p) => p.id === id);
        if (!source) return;
        const tabs = source.tabs.map((t) => {
          const panes = t.panes.map((pane) => {
            const copy = newId();
            copyPaneData(pane, copy);
            return copy;
          });
          return { ...t, id: newId(), panes };
        });
        const activeIndex = Math.max(0, source.tabs.findIndex((t) => t.id === source.activeTab));
        const copy: Profile = { id: newId(), name: name.slice(0, 80), tabs, activeTab: tabs[activeIndex].id };
        setWorkspace((ws) => ({ ...ws, profiles: [...ws.profiles, copy], activeProfile: copy.id }));
      },
      deleteProfile: (id) => {
        const target = workspace.profiles.find((p) => p.id === id);
        if (!target || workspace.profiles.length < 2) return;
        removeKeysWithPrefix(profilePaneKeys(target));
        setWorkspace((ws) => {
          const profiles = ws.profiles.filter((p) => p.id !== id);
          return { ...ws, profiles, activeProfile: ws.activeProfile === id ? profiles[0].id : ws.activeProfile };
        });
      },
      selectTab: (id) => updateProfile(profile.id, (p) => ({ ...p, activeTab: id })),
      addTab: (name) => {
        const t = newTab(name);
        updateProfile(profile.id, (p) => ({ ...p, tabs: [...p.tabs, t], activeTab: t.id }));
      },
      renameTab: (id, name) => updateProfile(profile.id, (p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === id ? { ...t, name: name.slice(0, 80) } : t)) })),
      closeTab: (id) => {
        const target = profile.tabs.find((t) => t.id === id);
        if (!target || profile.tabs.length < 2) return;
        removeKeysWithPrefix(target.panes.map(paneStorageKey));
        updateProfile(profile.id, (p) => {
          const index = p.tabs.findIndex((t) => t.id === id);
          const tabs = p.tabs.filter((t) => t.id !== id);
          const activeTab = p.activeTab === id ? tabs[Math.max(0, index - 1)].id : p.activeTab;
          return { ...p, tabs, activeTab };
        });
      },
      moveTab: (id, toIndex) =>
        updateProfile(profile.id, (p) => {
          const tabs = [...p.tabs];
          const from = tabs.findIndex((t) => t.id === id);
          if (from < 0) return p;
          const [moved] = tabs.splice(from, 1);
          tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, moved);
          return { ...p, tabs };
        }),
      setLayout: (layout) => {
        const next = withLayout(tab, layout);
        const dropped = tab.panes.filter((p) => !next.panes.includes(p));
        removeKeysWithPrefix(dropped.map(paneStorageKey));
        updateTab(() => next);
      },
      setSync: (patch) => updateTab((t) => ({ ...t, sync: { ...t.sync, ...patch } })),
    }),
    [workspace, profile, tab, settings, updateProfile, updateTab],
  );

  return <WorkspaceContext.Provider value={api}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceApi {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace fora do WorkspaceProvider');
  return ctx;
}
