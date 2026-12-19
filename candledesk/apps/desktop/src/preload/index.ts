import { contextBridge, ipcRenderer } from 'electron';
import type { DepthEvent, DerivativesEvent, ProviderId, StreamEvent } from '@candledesk/shared';
import { IPC, type ConnectionInfo, type DesktopApi, type UpdateState } from './api';
import type { AlertFired } from './models';

/** A única ponte entre a janela e o processo principal: só estas funções, sem acesso ao Node. */
const api: DesktopApi = {
  market: {
    symbols: () => ipcRenderer.invoke(IPC.symbols),
    bars: (query) => ipcRenderer.invoke(IPC.bars, query),
    subscribe: (subId, symbol, tf) => ipcRenderer.invoke(IPC.subscribe, subId, symbol, tf),
    quotes: (subId, symbols) => ipcRenderer.invoke(IPC.quotes, subId, symbols),
    unsubscribe: (subId) => ipcRenderer.invoke(IPC.unsubscribe, subId),
    onEvent: (handler) => {
      const listener = (_e: unknown, subId: string, event: StreamEvent) => handler(subId, event);
      ipcRenderer.on(IPC.event, listener);
      return () => ipcRenderer.removeListener(IPC.event, listener);
    },
  },
  derivatives: {
    snapshot: (symbol) => ipcRenderer.invoke(IPC.derivatives, symbol),
    fundingHistory: (symbol, limit) => ipcRenderer.invoke(IPC.fundingHistory, symbol, limit),
    openInterestHistory: (symbol, period, limit) => ipcRenderer.invoke(IPC.openInterestHistory, symbol, period, limit),
    liquidations: (subId, symbol) => ipcRenderer.invoke(IPC.liquidations, subId, symbol),
    // As liquidações passam pelo mesmo canal dos outros fluxos; cada um só ouve os seus subId.
    onEvent: (handler) => {
      const listener = (_e: unknown, subId: string, event: DerivativesEvent) => {
        if (event?.type === 'liquidation') handler(subId, event);
      };
      ipcRenderer.on(IPC.event, listener);
      return () => ipcRenderer.removeListener(IPC.event, listener);
    },
  },
  store: {
    all: () => ipcRenderer.invoke(IPC.storeAll),
    apply: (changes) => ipcRenderer.invoke(IPC.storeApply, changes),
    applySync: (changes) => void ipcRenderer.sendSync(IPC.storeApplySync, changes),
  },
  connection: {
    get: () => ipcRenderer.invoke(IPC.connection),
    connect: (url, username, password) => ipcRenderer.invoke(IPC.connect, url, username, password),
    disconnect: () => ipcRenderer.invoke(IPC.disconnect),
    onChanged: (handler) => {
      const listener = (_e: unknown, info: ConnectionInfo) => handler(info);
      ipcRenderer.on(IPC.connectionChanged, listener);
      return () => ipcRenderer.removeListener(IPC.connectionChanged, listener);
    },
  },
  providers: {
    list: () => ipcRenderer.invoke(IPC.providers),
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.setEnabled, id, enabled),
    setCredentials: (id, credentials) => ipcRenderer.invoke(IPC.setCredentials, id, credentials),
    removeCredentials: (id) => ipcRenderer.invoke(IPC.removeCredentials, id),
    setSettings: (id, values) => ipcRenderer.invoke(IPC.setSettings, id, values),
    onSettingsChanged: (handler) => {
      const listener = (_e: unknown, id: ProviderId) => handler(id);
      ipcRenderer.on(IPC.settingsChanged, listener);
      return () => ipcRenderer.removeListener(IPC.settingsChanged, listener);
    },
  },
  alerts: {
    set: (list, texts) => ipcRenderer.send(IPC.alertsSet, list, texts),
    onFired: (handler) => {
      const listener = (_e: unknown, fired: AlertFired) => handler(fired);
      ipcRenderer.on(IPC.alertsFired, listener);
      return () => ipcRenderer.removeListener(IPC.alertsFired, listener);
    },
    onOpen: (handler) => {
      const listener = (_e: unknown, symbol: string) => handler(symbol);
      ipcRenderer.on(IPC.alertsOpen, listener);
      return () => ipcRenderer.removeListener(IPC.alertsOpen, listener);
    },
  },
  updates: {
    get: () => ipcRenderer.invoke(IPC.updateGet),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    onChanged: (handler) => {
      const listener = (_e: unknown, state: UpdateState) => handler(state);
      ipcRenderer.on(IPC.updateChanged, listener);
      return () => ipcRenderer.removeListener(IPC.updateChanged, listener);
    },
  },
  depth: {
    subscribe: (subId, symbol, levels) => ipcRenderer.invoke(IPC.depthSubscribe, subId, symbol, levels),
    onEvent: (handler) => {
      const listener = (_e: unknown, subId: string, event: DepthEvent) => handler(subId, event);
      ipcRenderer.on(IPC.depthEvent, listener);
      return () => ipcRenderer.removeListener(IPC.depthEvent, listener);
    },
  },
  options: {
    chain: (currency) => ipcRenderer.invoke(IPC.options, currency),
  },
  setTitleBar: (color, symbolColor) => ipcRenderer.send(IPC.titleBar, { color, symbolColor }),
  health: () => ipcRenderer.invoke(IPC.health),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
};

contextBridge.exposeInMainWorld('candledesk', api);
