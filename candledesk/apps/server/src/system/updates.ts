import { promises as fs } from 'fs';
import { join } from 'path';

/**
 * As atualizações pedidas no admin. O servidor corre sem privilégios e não atualiza nada:
 * escreve o pedido em `request/update` e a unit candledesk-updater.path (root) corre o
 * candledesk-update (deploy/proxmox/update.sh). O progresso volta em `state/status.json`
 * e o output em `state/update.log`.
 *
 * Sem CANDLEDESK_UPDATES_DIR (desenvolvimento, ou uma instalação antiga sem a unit) as
 * atualizações pelo admin ficam desligadas.
 */
export function updatesDir(): string | null {
  return process.env.CANDLEDESK_UPDATES_DIR || null;
}

export type UpdateState = 'idle' | 'queued' | 'running' | 'success' | 'failed';

export interface UpdateStatus {
  state: UpdateState;
  target: string | null;
  from: string | null;
  step: string | null;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  log: string[];
}

const IDLE: UpdateStatus = { state: 'idle', target: null, from: null, step: null, message: null, startedAt: null, finishedAt: null, log: [] };

// As cores de terminal que o update.sh escreve no log.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export async function readUpdateStatus(logLines = 60): Promise<UpdateStatus> {
  const dir = updatesDir();
  if (!dir) return { ...IDLE };
  const [pending, raw, log] = await Promise.all([
    fs.readFile(join(dir, 'request', 'update'), 'utf8').catch(() => null),
    fs.readFile(join(dir, 'state', 'status.json'), 'utf8').catch(() => null),
    fs.readFile(join(dir, 'state', 'update.log'), 'utf8').catch(() => ''),
  ]);
  let status: UpdateStatus = { ...IDLE };
  if (raw) {
    try {
      status = { ...IDLE, ...(JSON.parse(raw) as Partial<UpdateStatus>), log: [] };
    } catch {
      // ficheiro a meio de ser escrito: fica o estado de antes até à próxima leitura
    }
  }
  // Pedido escrito mas ainda não apanhado pelo candledesk-update.
  if (pending && status.state !== 'running') status = { ...IDLE, state: 'queued', target: pending.trim() };
  const lines = log
    .replace(ANSI, '')
    .split('\n')
    .filter((line) => line.trim());
  // Em espera, o update.log ainda é o da atualização anterior: não se mostra.
  status.log = logLines > 0 && status.state !== 'queued' ? lines.slice(-logLines) : [];
  return status;
}

/** Escreve o pedido de forma atómica (o candledesk-update nunca lê meio ficheiro). */
export async function writeUpdateRequest(tag: string): Promise<void> {
  const dir = updatesDir();
  if (!dir) throw new Error('Updates are disabled');
  const tmp = join(dir, 'request', `.update-${process.pid}`);
  await fs.writeFile(tmp, `${tag}\n`, { mode: 0o640 });
  await fs.rename(tmp, join(dir, 'request', 'update'));
}

export interface Release {
  tag: string;
  version: string;
  title: string;
  date: string;
  notes: string;
  url: string;
}

/** As releases do CandleDesk são tags candledesk-vX.Y.Z; as vX.Y.Z são da biblioteca. */
const REPO = process.env.CANDLEDESK_RELEASES_REPO || 'TTiagoSousa/OpenChartsCandle';
const TAG = /^candledesk-v(\d+\.\d+\.\d+)$/;
const TTL_MS = 10 * 60 * 1000;
let cache: { at: number; releases: Release[] } | null = null;

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** As releases publicadas no GitHub (API pública, sem token), em cache 10 minutos. */
export async function getReleases(refresh = false): Promise<{ releases: Release[]; offline: boolean }> {
  if (!refresh && cache && Date.now() - cache.at < TTL_MS) return { releases: cache.releases, offline: false };
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CandleDesk server' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const list = (await res.json()) as { tag_name: string; name: string | null; body: string | null; published_at: string | null; html_url: string; draft: boolean; prerelease: boolean }[];
    const releases = list
      .filter((r) => !r.draft && !r.prerelease && TAG.test(r.tag_name))
      .map((r) => ({
        tag: r.tag_name,
        version: TAG.exec(r.tag_name)![1],
        title: r.name ?? r.tag_name,
        date: r.published_at ?? '',
        notes: (r.body ?? '').slice(0, 20_000),
        url: r.html_url,
      }))
      .sort((a, b) => compareVersions(b.version, a.version));
    cache = { at: Date.now(), releases };
    return { releases, offline: false };
  } catch {
    return { releases: cache?.releases ?? [], offline: true };
  }
}
