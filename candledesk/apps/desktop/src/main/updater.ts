import { app, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateState } from '../preload/api';
import { log } from './log';

/**
 * Atualizações automáticas (electron-updater, instalador NSIS). As versões ficam no release
 * "candledesk-latest" do GitHub (ver electron-builder.yml): a app lê lá o latest.yml, descarrega
 * o instalador novo em segundo plano e instala-o ao reiniciar.
 *
 * Só corre na app instalada. CANDLEDESK_UPDATE_URL troca o endereço (para testar com um
 * servidor local).
 */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export class Updater {
  private state: UpdateState = { status: app.isPackaged ? 'idle' : 'disabled', version: null, progress: null, error: null, checkedAt: null };
  private timer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(private readonly window: () => BrowserWindow | null, private readonly channel: string) {}

  get current(): UpdateState {
    return this.state;
  }

  start(): void {
    if (this.started || !app.isPackaged) return;
    this.started = true;
    const url = process.env.CANDLEDESK_UPDATE_URL;
    if (url && /^https?:\/\//.test(url)) autoUpdater.setFeedURL({ provider: 'generic', url });
    autoUpdater.autoDownload = true;
    // Se não reiniciares, instala quando fechares a app.
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = null;

    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking', error: null }));
    autoUpdater.on('update-not-available', () => this.set({ status: 'latest', checkedAt: Date.now(), progress: null }));
    autoUpdater.on('update-available', (info) => this.set({ status: 'downloading', version: info.version, progress: 0, checkedAt: Date.now() }));
    autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', progress: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (info) => {
      log(`atualização ${info.version} descarregada: instala ao fechar`);
      this.set({ status: 'ready', version: info.version, progress: 100 });
    });
    autoUpdater.on('error', (err) => {
      log('erro nas atualizações', friendly(err));
      this.set({ status: 'error', error: friendly(err), checkedAt: Date.now() });
    });

    // Espera um pouco: o arranque da app tem prioridade.
    setTimeout(() => void this.check(), 15_000);
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
  }

  async check(): Promise<UpdateState> {
    if (!app.isPackaged) return this.state;
    if (this.state.status === 'downloading' || this.state.status === 'ready') return this.state;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      this.set({ status: 'error', error: friendly(err), checkedAt: Date.now() });
    }
    return this.state;
  }

  /** Fecha a app, instala a versão descarregada e volta a abrir. */
  install(): void {
    if (this.state.status !== 'ready') return;
    log(`a instalar ${this.state.version} e a reiniciar`);
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  }

  /** Instala em silêncio a versão descarregada e volta a abrir a app (quando já está a fechar). */
  installAndRelaunch(): void {
    if (this.state.status === 'ready') autoUpdater.quitAndInstall(true, true);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    const w = this.window();
    if (w && !w.isDestroyed()) w.webContents.send(this.channel, this.state);
  }
}

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::/i.test(msg)) return 'Sem ligação ao servidor de atualizações.';
  if (/404/.test(msg)) return 'Ainda não há versões publicadas.';
  return msg.split('\n')[0].slice(0, 200);
}
