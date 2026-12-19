import type { CheckResult, CheckStatus, CredentialInfo, ProviderInfo } from '@candledesk/shared';
import { http } from './http';

export type Role = 'ADMIN' | 'USER';

export interface Me {
  id: string;
  username: string;
  role: Role;
}

export interface UserRow {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
  updatedAt: string;
  _count: { devices: number; entries: number };
}

export interface DeviceRow {
  id: string;
  name: string;
  platform: string;
  appVersion: string;
  lastIp: string | null;
  createdAt: string;
  lastSeenAt: string;
  user: { username: string };
}

export interface ProviderRow extends ProviderInfo {
  enabled: boolean;
  credential: CredentialInfo | null;
  /** Os valores das definições da fonte (`ProviderInfo.settings`), com os por omissão no que falta. */
  settingValues: Record<string, string>;
}

export interface HealthNow {
  checks: CheckResult[];
  serverStartedAt: string;
}

export interface HistoryBucket {
  from: string;
  uptime: number | null;
  avgLatencyMs: number | null;
  worst: CheckStatus | null;
}

export interface HealthHistory {
  hours: number;
  from: string;
  checks: { id: string; label: string; uptime: number | null; buckets: HistoryBucket[] }[];
}

export interface SystemInfo {
  version: string;
  node: string;
  startedAt: string;
  uptimeSeconds: number;
  memoryMb: number;
  users: number;
  devices: number;
  entries: number;
  databaseBytes: number;
}

export interface UserSummary {
  user: { id: string; username: string };
  keys: number;
  bytes: number;
  updatedAt: string | null;
  drawingSymbols: number;
  watchlists: number;
  alerts: number;
  activeAlerts: number;
  notes: number;
  settings: { theme: string; language: string } | null;
  profiles: {
    id: string;
    name: string;
    active: boolean;
    tabs: { id: string; name: string; layout: string; charts: number }[];
  }[];
}

export interface ReleaseRow {
  tag: string;
  version: string;
  title: string;
  date: string;
  notes: string;
  url: string;
  installed: boolean;
  newer: boolean;
}

export interface ReleaseList {
  installed: string;
  updatesEnabled: boolean;
  offline: boolean;
  releases: ReleaseRow[];
}

export interface UpdateStatus {
  state: 'idle' | 'queued' | 'running' | 'success' | 'failed';
  target: string | null;
  from: string | null;
  step: string | null;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  log: string[];
}

export const api = {
  login: (username: string, password: string) => http.post<Me>('/auth/login', { username, password }),
  logout: () => http.post('/auth/logout'),
  me: () => http.get<Me>('/auth/me'),

  health: () => http.get<HealthNow>('/providers/health'),
  checkNow: () => http.post<HealthNow>('/providers/health/check'),
  history: (hours = 24) => http.get<HealthHistory>(`/providers/health/history?hours=${hours}`),
  system: () => http.get<SystemInfo>('/system/info'),
  releases: (refresh: boolean) => http.get<ReleaseList>(`/system/releases${refresh ? '?refresh=1' : ''}`),
  update: (tag: string) => http.post<UpdateStatus>('/system/update', { tag }),
  updateStatus: () => http.get<UpdateStatus>('/system/update/status'),

  providers: () => http.get<ProviderRow[]>('/providers'),
  setEnabled: (id: string, enabled: boolean) => http.patch(`/providers/${id}`, { enabled }),
  setSettings: (id: string, values: Record<string, string>) =>
    http.patch<{ id: string; settingValues: Record<string, string> }>(`/providers/${id}/settings`, { values }),
  setCredentials: (id: string, body: { key: string; secret?: string; passphrase?: string }) => http.put(`/providers/${id}/credentials`, body),
  removeCredentials: (id: string) => http.delete(`/providers/${id}/credentials`),

  users: () => http.get<UserRow[]>('/users'),
  createUser: (body: { username: string; password: string; role: Role }) => http.post('/users', body),
  updateUser: (id: string, body: { password?: string; role?: Role }) => http.patch(`/users/${id}`, body),
  deleteUser: (id: string) => http.delete(`/users/${id}`),
  userSummary: (id: string) => http.get<UserSummary>(`/store/users/${id}`),
  resetUser: (id: string) => http.delete(`/store/users/${id}`),

  devices: () => http.get<DeviceRow[]>('/devices'),
  revokeDevice: (id: string) => http.delete(`/devices/${id}`),
};
