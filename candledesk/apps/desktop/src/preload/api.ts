import type { AlertFired } from './models';
import type {
  BarsBlock,
  BarsQuery,
  CheckResult,
  Credentials,
  CredentialInfo,
  DepthEvent,
  MarketSymbol,
  OptionsChain,
  OptionsCurrency,
  ProviderId,
  ProviderInfo,
  ProviderSettingValues,
  StreamEvent,
} from '@candledesk/shared';
import type { DerivativesEvent, DerivativesSnapshot, FundingPoint, OpenInterestPeriod, OpenInterestPoint } from '@candledesk/shared';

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
  setSettings: 'providers:set-settings',
  settingsChanged: 'providers:settings-changed',
  health: 'health:get',
  openExternal: 'app:open-external',
  alertsSet: 'alerts:set',
  titleBar: 'app:title-bar',
  alertsFired: 'alerts:fired',
  alertsOpen: 'alerts:open',
  updateGet: 'update:get',
  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateChanged: 'update:changed',
  derivatives: 'derivs:snapshot',
  fundingHistory: 'derivs:funding-history',
  openInterestHistory: 'derivs:oi-history',
  liquidations: 'derivs:liquidations',
  depthSubscribe: 'depth:subscribe',
  depthEvent: 'depth:event',
  options: 'options:chain',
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
  /** Os valores das definições da fonte (`ProviderInfo.settings`), com os por omissão no que falta. */
  settingValues: ProviderSettingValues;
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
  /** Funding, posições em aberto e liquidações dos perpétuos (painel Derivados). */
  derivatives: {
    snapshot(symbol: string): Promise<DerivativesSnapshot>;
    fundingHistory(symbol: string, limit: number): Promise<FundingPoint[]>;
    openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number): Promise<OpenInterestPoint[]>;
    /** Liquidações em tempo real: chegam por `onEvent`; fecha-se com `market.unsubscribe(subId)`. */
    liquidations(subId: string, symbol: string): Promise<void>;
    onEvent(handler: (subId: string, event: DerivativesEvent) => void): () => void;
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
    /** Muda definições de uma fonte (só no modo local); os gráficos abertos voltam a carregar. */
    setSettings(id: ProviderId, values: ProviderSettingValues): Promise<void>;
    /** As definições de uma fonte mudaram: a janela recarrega os gráficos. */
    onSettingsChanged(handler: (id: ProviderId) => void): () => void;
  };
  alerts: {
    /** A lista atual (a janela manda-a sempre que muda), com o texto da notificação na língua da app. */
    set(list: unknown, texts?: { fallback: string }): void;
    onFired(handler: (fired: AlertFired) => void): () => void;
    /** Clicaram na notificação de um alerta: abrir o símbolo. */
    onOpen(handler: (symbol: string) => void): () => void;
  };
  updates: {
    get(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    /** Reinicia e instala a versão descarregada. */
    install(): Promise<void>;
    onChanged(handler: (state: UpdateState) => void): () => void;
  };
  /** O livro de ordens em tempo real (cancela-se com `market.unsubscribe`). */
  depth: {
    subscribe(subId: string, symbol: string, levels: number): Promise<void>;
    onEvent(handler: (subId: string, event: DepthEvent) => void): () => void;
  };
  /** As opções da Deribit (BTC, ETH). */
  options: {
    chain(currency: OptionsCurrency): Promise<OptionsChain>;
  };
  /** As cores da barra de título (botões do Windows) quando o tema muda. */
  setTitleBar(color: string, symbolColor: string): void;
  health(): Promise<CheckResult[]>;
  openExternal(url: string): Promise<void>;
}
