import type { AlertFired } from './models';
import type { BarsBlock, BarsQuery, CheckResult, Credentials, CredentialInfo, MarketSymbol, ProviderId, ProviderInfo, StreamEvent } from '@candledesk/shared';

/** Os nomes dos canais IPC entre a janela e o processo principal. */
export const IPC = {
  symbols: 'market:symbols',
  bars: 'market:bars',
  subscribe: 'market:subscribe',
  quotes: 'market:quotes',
  unsubscribe: 'market:unsubscribe',
  event: 'market:event',
  storeAll: 'store:all',
  storeApply: 'store:apply',
  storeApplySync: 'store:apply-sync',
  connection: 'conn:get',
  connect: 'conn:connect',
  disconnect: 'conn:disconnect',
  connectionChanged: 'conn:changed',
  providers: 'providers:list',
  setEnabled: 'providers:enabled',
  setCredentials: 'providers:set-credentials',
  removeCredentials: 'providers:remove-credentials',
  health: 'health:get',
  openExternal: 'app:open-external',
  alertsSet: 'alerts:set',
  titleBar: 'app:title-bar',
  alertsFired: 'alerts:fired',
  updateGet: 'update:get',
  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateChanged: 'update:changed',
} as const;

export type ConnectionMode = 'local' | 'server';

export interface ConnectionInfo {
  mode: ConnectionMode;
  /** No modo servidor: o endereço e quem está ligado. */
  server: { url: string; username: string } | null;
  /** online: a falar com o servidor; offline: sem resposta (usa a cópia local); expired: a sessão acabou. */
  status: 'local' | 'online' | 'offline' | 'expired';
  appVersion: string;
  /** As chaves locais ficam cifradas com o Windows (DPAPI)? */
  encryptionAvailable: boolean;
}

/** O estado das atualizações automáticas (só na app instalada; em desenvolvimento é 'disabled'). */
export interface UpdateState {
  status: 'disabled' | 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'error';
  /** A versão nova (a descarregar ou pronta). */
  version: string | null;
  progress: number | null;
  error: string | null;
  checkedAt: number | null;
}

export interface ProviderState extends ProviderInfo {
  enabled: boolean;
  credential: CredentialInfo | null;
}

export interface StoreChanges {
  set: Record<string, unknown>;
  remove: string[];
}

/** O que a janela pode pedir ao processo principal (window.candledesk). */
export interface DesktopApi {
  market: {
    symbols(): Promise<MarketSymbol[]>;
    bars(query: BarsQuery): Promise<BarsBlock>;
    subscribe(subId: string, symbol: string, tf: number): Promise<void>;
    quotes(subId: string, symbols: string[]): Promise<void>;
    unsubscribe(subId: string): Promise<void>;
    onEvent(handler: (subId: string, event: StreamEvent) => void): () => void;
  };
  store: {
    all(): Promise<Record<string, unknown>>;
    apply(changes: StoreChanges): Promise<void>;
    /** Ao fechar a janela: espera que o processo principal receba as últimas alterações. */
    applySync(changes: StoreChanges): void;
  };
  connection: {
    get(): Promise<ConnectionInfo>;
    connect(url: string, username: string, password: string): Promise<ConnectionInfo>;
    disconnect(): Promise<ConnectionInfo>;
    onChanged(handler: (info: ConnectionInfo) => void): () => void;
  };
  providers: {
    list(): Promise<ProviderState[]>;
    setEnabled(id: ProviderId, enabled: boolean): Promise<void>;
    setCredentials(id: ProviderId, credentials: Credentials): Promise<void>;
    removeCredentials(id: ProviderId): Promise<void>;
  };
  alerts: {
    /** A lista atual (a janela manda-a sempre que muda). */
    set(list: unknown): void;
    onFired(handler: (fired: AlertFired) => void): () => void;
  };
  updates: {
    get(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    /** Reinicia e instala a versão descarregada. */
    install(): Promise<void>;
    onChanged(handler: (state: UpdateState) => void): () => void;
  };
  /** As cores da barra de título (botões do Windows) quando o tema muda. */
  setTitleBar(color: string, symbolColor: string): void;
  health(): Promise<CheckResult[]>;
  openExternal(url: string): Promise<void>;
}
