import { app, BrowserWindow, ipcMain, Menu, screen, shell, type WebContents } from 'electron';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { join } from 'node:path';
import {
  checkProviderSettings,
  isProviderId,
  OPEN_INTEREST_PERIODS,
  OPTIONS_CURRENCIES,
  providerInfo,
  providerSettings,
  PROVIDERS,
  type BarsQuery,
  type Credentials,
  type DepthEvent,
  type DerivativesEvent,
  type OpenInterestPeriod,
  type OptionsCurrency,
  type ProviderId,
  type StreamEvent,
} from '@candledesk/shared';
import { IPC, type ConnectionInfo, type ProviderState, type StoreChanges } from '../preload/api';
import { AlertMonitor } from './alerts';
import type { Backend } from './backend';
import { config, encryptionAvailable } from './config';
import { LocalBackend } from './local-backend';
import { apiRequest, findApiBase, ServerBackend, type ServerStatus } from './server-backend';
import { Updater } from './updater';
import { log } from './log';
import { checkChanges } from './store';

// Alguns servidores de mercado (Eastmoney na China) demoram mais de 250 ms a aceitar a ligação, o
// tempo que o Node dá a cada endereço por omissão: sem isto metade dos pedidos falhava.
setDefaultAutoSelectFamilyAttemptTimeout(1000);

let win: BrowserWindow | null = null;
const updater = new Updater(() => win, IPC.updateChanged);
let backend: Backend;
let serverStatus: ServerStatus = 'online';
const alerts = new AlertMonitor(
  () => backend,
  (fired) => win?.webContents.send(IPC.alertsFired, fired),
  (symbol) => {
    if (win?.isMinimized()) win.restore();
    win?.show();
    win?.focus();
    win?.webContents.send(IPC.alertsOpen, symbol);
  },
);

function createBackend(): Backend {
  const link = config().server;
  if (config().mode === 'server' && link) {
    serverStatus = 'online';
    return new ServerBackend(
      link.apiBase,
      () => config().serverToken(),
      (status) => {
        serverStatus = status;
        win?.webContents.send(IPC.connectionChanged, connectionInfo());
      },
      // A cópia local é por servidor e utilizador (não por dispositivo, que muda a cada login).
      createHash('sha256').update(`${link.apiBase}|${link.username}`).digest('hex').slice(0, 16),
    );
  }
  return new LocalBackend();
}

function connectionInfo(): ConnectionInfo {
  const link = config().server;
  const server = config().mode === 'server' && link ? { url: link.url, username: link.username } : null;
  return {
    mode: server ? 'server' : 'local',
    server,
    status: server ? serverStatus : 'local',
    appVersion: app.getVersion(),
    encryptionAvailable: encryptionAvailable(),
  };
}

// ---------------------------------------------------------------- subscrições

/** As subscrições de tempo real de cada janela; fecham quando a página recarrega ou fecha. */
const subscriptions = new Map<string, () => void>();

function unsubscribeAll(): void {
  for (const unsub of subscriptions.values()) unsub();
  subscriptions.clear();
}

function subscribe<E = StreamEvent>(sender: WebContents, subId: string, open: (emit: (e: E) => void) => () => void, channel: string = IPC.event): void {
  subscriptions.get(subId)?.();
  const unsub = open((event) => {
    if (!sender.isDestroyed()) sender.send(channel, subId, event);
  });
  subscriptions.set(subId, unsub);
}

/** Troca de modo (local ↔ servidor): fecha tudo, cria a nova fonte de dados e recarrega a janela. */
async function switchBackend(): Promise<void> {
  unsubscribeAll();
  await backend.close();
  backend = createBackend();
  alerts.restart();
  win?.webContents.reload();
}

// ---------------------------------------------------------------- IPC

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

function registerIpc(): void {
  ipcMain.handle(IPC.symbols, () => backend.symbols());
  ipcMain.handle(IPC.bars, (_e, q: BarsQuery) =>
    backend.bars({ symbol: str(q?.symbol, 40), tf: Number(q?.tf), to: Number(q?.to), countBack: Math.min(5000, Math.max(1, Number(q?.countBack) || 1000)) }),
  );
  ipcMain.handle(IPC.subscribe, (e, subId: string, symbol: string, tf: number) =>
    subscribe(e.sender, str(subId, 80), (emit) => backend.subscribeBars(str(symbol, 40), Number(tf), emit)),
  );
  ipcMain.handle(IPC.quotes, (e, subId: string, symbols: string[]) =>
    subscribe(e.sender, str(subId, 80), (emit) => backend.subscribeQuotes((Array.isArray(symbols) ? symbols : []).map((s) => str(s, 40)).slice(0, 200), emit)),
  );
  ipcMain.handle(IPC.derivatives, (_e, symbol: string) => backend.derivatives(str(symbol, 40)));
  ipcMain.handle(IPC.fundingHistory, (_e, symbol: string, limit: number) =>
    backend.fundingHistory(str(symbol, 40), Math.min(500, Math.max(1, Number(limit) || 90))),
  );
  ipcMain.handle(IPC.openInterestHistory, (_e, symbol: string, period: string, limit: number) => {
    if (!OPEN_INTEREST_PERIODS.includes(period as OpenInterestPeriod)) throw new Error('Período desconhecido');
    return backend.openInterestHistory(str(symbol, 40), period as OpenInterestPeriod, Math.min(500, Math.max(1, Number(limit) || 200)));
  });
  ipcMain.handle(IPC.liquidations, (e, subId: string, symbol: string) =>
    subscribe<DerivativesEvent>(e.sender, str(subId, 80), (emit) => backend.subscribeLiquidations(str(symbol, 40), emit)),
  );
  ipcMain.handle(IPC.depthSubscribe, (e, subId: string, symbol: string, levels: number) =>
    subscribe<DepthEvent>(e.sender, str(subId, 80), (emit) => backend.subscribeDepth(str(symbol, 40), Math.min(500, Math.max(1, Number(levels) || 100)), emit), IPC.depthEvent),
  );
  ipcMain.handle(IPC.options, (_e, currency: unknown) => {
    if (!OPTIONS_CURRENCIES.includes(currency as OptionsCurrency)) throw new Error('Moeda sem opções');
    return backend.options(currency as OptionsCurrency);
  });
  ipcMain.handle(IPC.unsubscribe, (_e, subId: string) => {
    subscriptions.get(subId)?.();
    subscriptions.delete(subId);
  });

  ipcMain.handle(IPC.storeAll, () => backend.storeAll());
  ipcMain.handle(IPC.storeApply, (_e, changes: StoreChanges) => backend.storeApply(checkChanges(changes)));
  ipcMain.on(IPC.storeApplySync, (e, changes: StoreChanges) => {
    backend.storeApply(checkChanges(changes));
    e.returnValue = true;
  });

  ipcMain.handle(IPC.connection, () => connectionInfo());
  ipcMain.handle(IPC.connect, async (_e, url: string, username: string, password: string) => {
    const apiBase = await findApiBase(str(url));
    const res = await apiRequest<{ token: string; deviceId: string; user: { username: string } }>(apiBase, '/auth/token', {
      method: 'POST',
      body: JSON.stringify({
        username: str(username, 100),
        password: str(password, 200),
        deviceName: hostname().slice(0, 80) || 'Windows',
        platform: `${process.platform} ${process.arch}`.slice(0, 40),
        appVersion: app.getVersion(),
      }),
    });
    config().setServer({ url: str(url).trim().replace(/\/+$/, ''), apiBase, username: res.user.username, deviceId: res.deviceId, token: res.token });
    await switchBackend();
    return connectionInfo();
  });
  ipcMain.handle(IPC.disconnect, async () => {
    const link = config().server;
    const token = config().serverToken();
    if (link && token) {
      // Apaga o dispositivo no servidor; sem rede, o admin pode desligá-lo depois.
      await apiRequest(link.apiBase, '/auth/token', { method: 'DELETE', token, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    }
    config().clearServer();
    await switchBackend();
    return connectionInfo();
  });

  ipcMain.handle(IPC.providers, (): ProviderState[] =>
    PROVIDERS.map((p) => ({
      ...p,
      enabled: config().isEnabled(p.id),
      credential: config().credentialInfo(p.id),
      settingValues: providerSettings(p.id, config().providerSettings(p.id)),
    })),
  );
  const providerId = (id: unknown): ProviderId => {
    if (!isProviderId(id)) throw new Error('Fonte desconhecida');
    return id;
  };
  ipcMain.handle(IPC.setEnabled, (_e, id: unknown, enabled: boolean) => config().setEnabled(providerId(id), enabled === true));
  ipcMain.handle(IPC.setCredentials, (_e, id: unknown, c: Credentials) => {
    const pid = providerId(id);
    config().setCredentials(pid, { key: str(c?.key, 512), secret: str(c?.secret, 512) || undefined, passphrase: str(c?.passphrase, 512) || undefined });
    if (backend instanceof LocalBackend) backend.credentialsChanged(pid);
  });
  ipcMain.handle(IPC.removeCredentials, (_e, id: unknown) => {
    const pid = providerId(id);
    config().removeCredentials(pid);
    if (backend instanceof LocalBackend) backend.credentialsChanged(pid);
  });
  ipcMain.handle(IPC.setSettings, (e, id: unknown, values: unknown) => {
    const pid = providerId(id);
    // No modo servidor as definições são as do servidor (o admin muda-as na página das fontes).
    if (!(backend instanceof LocalBackend)) throw new Error('As definições das fontes são do servidor.');
    const patch = checkProviderSettings(providerInfo(pid)?.settings, values);
    const next = { ...config().providerSettings(pid), ...patch };
    config().setProviderSettings(pid, next);
    backend.settingsChanged(pid, next);
    e.sender.send(IPC.settingsChanged, pid);
  });
  ipcMain.on(IPC.titleBar, (_e, colors: { color?: unknown; symbolColor?: unknown }) => {
    const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
    const color = hex(colors?.color);
    const symbolColor = hex(colors?.symbolColor);
    if (win && color && symbolColor && process.platform !== 'darwin') win.setTitleBarOverlay({ color, symbolColor, height: 38 });
    if (win && color) win.setBackgroundColor(color);
  });
  ipcMain.on(IPC.alertsSet, (_e, list: unknown, texts: unknown) =>
    alerts.set(list, typeof texts === 'object' && texts !== null ? (texts as { fallback?: string }) : undefined),
  );
  ipcMain.handle(IPC.health, () => backend.health());
  ipcMain.handle(IPC.updateGet, () => updater.current);
  ipcMain.handle(IPC.updateCheck, () => updater.check());
  ipcMain.handle(IPC.updateInstall, () => updater.install());
  ipcMain.handle(IPC.openExternal, (_e, url: string) => {
    if (/^https?:\/\//i.test(str(url))) return shell.openExternal(str(url));
  });
}

// ---------------------------------------------------------------- janela

function createWindow(): void {
  const saved = config().window;
  const visible = saved?.x !== undefined && saved.y !== undefined && screen.getAllDisplays().some((d) => {
    const b = d.workArea;
    return saved.x! >= b.x - 50 && saved.y! >= b.y - 50 && saved.x! < b.x + b.width && saved.y! < b.y + b.height;
  });

  win = new BrowserWindow({
    width: saved?.width ?? 1440,
    height: saved?.height ?? 900,
    x: visible ? saved?.x : undefined,
    y: visible ? saved?.y : undefined,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: '#131722',
    title: 'CandleDesk',
    autoHideMenuBar: true,
    // Como no TradingView Desktop: a barra de título é da app (separadores), com os botões do Windows por cima.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#131722', symbolColor: '#d1d4dc', height: 38 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (saved?.maximized) win.maximize();
  win.once('ready-to-show', () => win?.show());

  // Links para fora abrem no browser; a janela nunca navega para outro sítio.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault();
  });
  win.webContents.on('did-start-loading', unsubscribeAll);
  win.webContents.on('render-process-gone', unsubscribeAll);

  win.on('close', () => {
    if (!win) return;
    const b = win.getNormalBounds();
    config().setWindow({ width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() });
  });
  win.on('closed', () => (win = null));

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

process.on('uncaughtException', (err) => log('erro não apanhado', err));
process.on('unhandledRejection', (err) => log('promessa rejeitada', err));

if (!app.requestSingleInstanceLock()) {
  // Já há uma CandleDesk aberta (ou a fechar): ela recebe o pedido em 'second-instance'.
  log(`outra instância já está aberta; esta fecha (v${app.getVersion()})`);
  app.quit();
} else {
  log(`arranque v${app.getVersion()}${app.isPackaged ? '' : ' (desenvolvimento)'}`);
  let quitting = false;
  /** Abriram a app enquanto fechava: no fim, volta a abrir (e instala a atualização, se houver). */
  let reopen: 'plain' | 'update' | null = null;

  app.on('second-instance', () => {
    if (quitting) {
      // Abriram a app enquanto esta ainda estava a fechar (a guardar no servidor ou a instalar
      // uma atualização). Sem isto, a nova fechava logo e a app parecia "abrir e fechar sozinha":
      // assim volta a abrir assim que esta acabar de fechar.
      // Com uma atualização pronta, instala-a e abre a versão nova; senão só volta a abrir.
      // Faz-se no fim do fecho (depois de guardar o que falta no servidor).
      reopen = updater.current.status === 'ready' ? 'update' : 'plain';
      log(`aberta outra vez enquanto fechava: ${reopen === 'update' ? 'instala a atualização e ' : ''}volta a abrir no fim`);
      return;
    }
    if (!win || win.isDestroyed()) return createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.setAppUserModelId('io.github.ttiagosousa.candledesk');
  Menu.setApplicationMenu(null);

  void app.whenReady().then(() => {
    backend = createBackend();
    registerIpc();
    createWindow();
    updater.start();
  });

  app.on('render-process-gone', (_e, contents, details) => {
    log('a janela foi abaixo', details);
    // Recarrega em vez de deixar a janela em branco (menos se foi a própria app a fechar).
    if (!quitting && details.reason !== 'clean-exit' && !contents.isDestroyed()) setTimeout(() => contents.isDestroyed() || contents.reload(), 1000);
  });
  app.on('child-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') log('um processo auxiliar foi abaixo', details);
  });

  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    log('a fechar');
    unsubscribeAll();
    alerts.stop();
    updater.stop();
    void backend.close().finally(() => {
      log('fechada');
      if (reopen === 'update') return updater.installAndRelaunch();
      if (reopen === 'plain') app.relaunch();
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    log('janela fechada');
    app.quit();
  });
}
