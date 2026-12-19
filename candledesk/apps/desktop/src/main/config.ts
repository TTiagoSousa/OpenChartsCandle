import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Credentials, CredentialInfo, ProviderId } from '@candledesk/shared';

/**
 * A configuração da instalação, num ficheiro JSON na pasta da app (%APPDATA%\CandleDesk).
 * Tudo o que é secreto (chaves de API, o token do servidor) vai cifrado com o safeStorage do
 * Electron, que no Windows usa a DPAPI: só esta conta do Windows o consegue ler.
 */

interface StoredCredential {
  keyEnc: string;
  secretEnc?: string;
  passphraseEnc?: string;
  keyHint: string;
  updatedAt: string;
}

export interface ServerLink {
  /** O endereço que a pessoa escreveu (para mostrar). */
  url: string;
  /** A base da API que respondeu (`…/api` atrás do nginx, ou o próprio endereço). */
  apiBase: string;
  username: string;
  deviceId: string;
  tokenEnc: string;
}

interface StoredConfig {
  version: 1;
  mode: 'local' | 'server';
  server: ServerLink | null;
  credentials: Partial<Record<ProviderId, StoredCredential>>;
  enabled: Partial<Record<ProviderId, boolean>>;
  /** As definições de cada fonte no modo local (sessão do Yahoo, noite da Shinnytech…). */
  providerSettings?: Partial<Record<ProviderId, Record<string, string>>>;
  window: { width: number; height: number; x?: number; y?: number; maximized: boolean } | null;
}

const DEFAULTS: StoredConfig = { version: 1, mode: 'local', server: null, credentials: {}, enabled: {}, window: null };

export const dataDir = (): string => {
  const dir = app.getPath('userData');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
};

/** Escreve primeiro num ficheiro temporário: um corte de energia nunca deixa o JSON a meio. */
export function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), 'utf8');
  renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export const encryptionAvailable = (): boolean => safeStorage.isEncryptionAvailable();

function encrypt(value: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('O Windows não deixou cifrar a chave. Não foi guardada.');
  return safeStorage.encryptString(value).toString('base64');
}

function decrypt(value: string): string {
  return safeStorage.decryptString(Buffer.from(value, 'base64'));
}

const hint = (key: string): string => `••••${key.slice(-4)}`;

class Config {
  private file = join(dataDir(), 'config.json');
  private data: StoredConfig = { ...DEFAULTS, ...readJson<Partial<StoredConfig>>(this.file, {}) };

  private save(): void {
    writeJsonAtomic(this.file, this.data);
  }

  get mode(): 'local' | 'server' {
    return this.data.mode === 'server' && this.data.server ? 'server' : 'local';
  }

  get server(): ServerLink | null {
    return this.data.server;
  }

  serverToken(): string | null {
    try {
      return this.data.server ? decrypt(this.data.server.tokenEnc) : null;
    } catch {
      return null;
    }
  }

  setServer(link: Omit<ServerLink, 'tokenEnc'> & { token: string }): void {
    const { token, ...rest } = link;
    this.data.server = { ...rest, tokenEnc: encrypt(token) };
    this.data.mode = 'server';
    this.save();
  }

  clearServer(): void {
    this.data.server = null;
    this.data.mode = 'local';
    this.save();
  }

  isEnabled(id: ProviderId): boolean {
    return this.data.enabled[id] !== false;
  }

  setEnabled(id: ProviderId, enabled: boolean): void {
    this.data.enabled[id] = enabled;
    this.save();
  }

  /** Os valores guardados das definições de uma fonte (os em falta ficam com o valor por omissão). */
  providerSettings(id: ProviderId): Record<string, string> {
    return { ...(this.data.providerSettings?.[id] ?? {}) };
  }

  setProviderSettings(id: ProviderId, values: Record<string, string>): void {
    this.data.providerSettings = { ...(this.data.providerSettings ?? {}), [id]: values };
    this.save();
  }

  credentialInfo(id: ProviderId): CredentialInfo | null {
    const c = this.data.credentials[id];
    if (!c) return null;
    return { provider: id, label: id, keyHint: c.keyHint, hasSecret: !!c.secretEnc, hasPassphrase: !!c.passphraseEnc, updatedAt: c.updatedAt };
  }

  credentials(id: ProviderId): Credentials | null {
    const c = this.data.credentials[id];
    if (!c) return null;
    try {
      return {
        key: decrypt(c.keyEnc),
        secret: c.secretEnc ? decrypt(c.secretEnc) : undefined,
        passphrase: c.passphraseEnc ? decrypt(c.passphraseEnc) : undefined,
      };
    } catch {
      return null;
    }
  }

  setCredentials(id: ProviderId, credentials: Credentials): void {
    const key = credentials.key.trim();
    if (key.length < 4 || key.length > 512) throw new Error('A chave tem de ter entre 4 e 512 caracteres.');
    this.data.credentials[id] = {
      keyEnc: encrypt(key),
      secretEnc: credentials.secret?.trim() ? encrypt(credentials.secret.trim()) : undefined,
      passphraseEnc: credentials.passphrase?.trim() ? encrypt(credentials.passphrase.trim()) : undefined,
      keyHint: hint(key),
      updatedAt: new Date().toISOString(),
    };
    this.save();
  }

  removeCredentials(id: ProviderId): void {
    delete this.data.credentials[id];
    this.save();
  }

  get window(): StoredConfig['window'] {
    return this.data.window;
  }

  setWindow(window: NonNullable<StoredConfig['window']>): void {
    this.data.window = window;
    this.save();
  }
}

let instance: Config | null = null;
/** Só se pode ler depois de `app.whenReady()` (o safeStorage e o userData precisam disso). */
export const config = (): Config => (instance ??= new Config());
