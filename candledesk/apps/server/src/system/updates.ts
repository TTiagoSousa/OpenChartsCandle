import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { fileListCache } from '../provider/list-cache';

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
const HEADERS = { 'User-Agent': 'CandleDesk server' };
let cache: { at: number; releases: Release[] } | null = null;
let diskLoaded = false;

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** A última lista boa fica em disco: um reinício (cada atualização reinicia) não a perde. */
const listCache = () => fileListCache(process.env.CANDLEDESK_CACHE_DIR || join(homedir(), '.cache', 'candledesk'));
const CACHE_KEY = 'releases';

const byVersion = (list: Release[]) => list.sort((a, b) => compareVersions(b.version, a.version));

/** Pela API do GitHub: tudo, mas só 60 pedidos por hora por IP (partilhados com a casa toda). */
async function fromApi(fetchFn: typeof fetch): Promise<Release[]> {
  const res = await fetchFn(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { ...HEADERS, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  const list = (await res.json()) as { tag_name: string; name: string | null; body: string | null; published_at: string | null; html_url: string; draft: boolean; prerelease: boolean }[];
  return byVersion(
    list
      .filter((r) => !r.draft && !r.prerelease && TAG.test(r.tag_name))
      .map((r) => ({
        tag: r.tag_name,
        version: TAG.exec(r.tag_name)![1],
        title: r.name ?? r.tag_name,
        date: r.published_at ?? '',
        notes: (r.body ?? '').slice(0, 20_000),
        url: r.html_url,
      })),
  );
}

const unescapeXml = (t: string) =>
  t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** As releases do feed `releases.atom` (as 10 mais recentes, sem notas em texto). */
export function parseReleasesAtom(xml: string): Omit<Release, 'notes'>[] {
  const out: Omit<Release, 'notes'>[] = [];
  for (const entry of xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []) {
    const tag = /<id>[^<]*\/([^/<]+)<\/id>/.exec(entry)?.[1] ?? '';
    const m = TAG.exec(tag);
    if (!m) continue;
    out.push({
      tag,
      version: m[1],
      title: unescapeXml(/<title>([^<]*)<\/title>/.exec(entry)?.[1] ?? tag),
      date: /<updated>([^<]*)<\/updated>/.exec(entry)?.[1] ?? '',
      url: unescapeXml(/<link[^>]*href="([^"]+)"/.exec(entry)?.[1] ?? `https://github.com/${REPO}/releases/tag/${tag}`),
    });
  }
  return out;
}

/** As secções `## X.Y.Z` do CHANGELOG (o texto que o release do GitHub também usa como notas). */
export function changelogSections(md: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = md.split(/^## /m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const version = (nl < 0 ? part : part.slice(0, nl)).trim();
    if (/^\d+\.\d+\.\d+$/.test(version)) out.set(version, (nl < 0 ? '' : part.slice(nl + 1)).trim());
  }
  return out;
}

/**
 * Sem a API (limite esgotado): o feed das releases e o CHANGELOG da main, que não contam para o
 * limite. O feed só traz as 10 últimas releases do repositório, o que chega para as novas.
 */
async function fromFeed(fetchFn: typeof fetch): Promise<Release[]> {
  const get = async (url: string) => {
    const res = await fetchFn(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    return res.text();
  };
  const [xml, md] = await Promise.all([
    get(`https://github.com/${REPO}/releases.atom`),
    get(`https://raw.githubusercontent.com/${REPO}/main/candledesk/CHANGELOG.md`).catch(() => ''),
  ]);
  const notes = changelogSections(md);
  // O feed também traz tags sem release (ex.: uma versão cujo build falhou): com o CHANGELOG
  // à mão, ficam só as versões que lá estão.
  const list = parseReleasesAtom(xml)
    .filter((r) => !notes.size || notes.has(r.version))
    .map((r) => ({ ...r, notes: (notes.get(r.version) ?? '').slice(0, 20_000) }));
  if (!list.length) throw new Error('GitHub: feed sem releases');
  return byVersion(list);
}

/**
 * As releases publicadas no GitHub, em cache 10 minutos. Primeiro a API; se ela recusar (limite de
 * pedidos), o feed e o CHANGELOG; sem rede, a última lista guardada (`offline`).
 */
export async function getReleases(refresh = false, fetchFn: typeof fetch = fetch): Promise<{ releases: Release[]; offline: boolean }> {
  if (!refresh && cache && Date.now() - cache.at < TTL_MS) return { releases: cache.releases, offline: false };
  if (!cache && !diskLoaded) {
    diskLoaded = true;
    const saved = await listCache().read(CACHE_KEY).catch(() => null);
    if (saved && Array.isArray(saved.data)) cache = { at: 0, releases: saved.data as Release[] };
  }
  for (const source of [fromApi, fromFeed]) {
    try {
      const releases = await source(fetchFn);
      cache = { at: Date.now(), releases };
      void listCache().write(CACHE_KEY, releases, cache.at).catch(() => undefined);
      return { releases, offline: false };
    } catch {
      // a seguinte
    }
  }
  return { releases: cache?.releases ?? [], offline: true };
}

/** Para os testes: esquece a lista em memória. */
export function resetReleasesCache(): void {
  cache = null;
  diskLoaded = false;
}
