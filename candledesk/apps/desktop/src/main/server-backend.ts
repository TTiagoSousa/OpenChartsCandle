import type {
  BarsBlock,
  BarsQuery,
  CheckResult,
  DepthEvent,
  DerivativesEvent,
  DerivativesSnapshot,
  FundingPoint,
  MarketSymbol,
  OpenInterestPeriod,
  OpenInterestPoint,
  OptionsChain,
  OptionsCurrency,
  StreamEvent,
} from '@candledesk/shared';
import type { StoreChanges } from '../preload/api';
import type { Backend } from './backend';
import { FileStore, storeFile } from './store';

export type ServerStatus = 'online' | 'offline' | 'expired';

export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** O servidor aceita até 500 alterações por pedido. */
const BATCH = 400;

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string | string[] };
    return Array.isArray(body.message) ? body.message.join(' ') : (body.message ?? `HTTP ${res.status}`);
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** Pedidos à API do servidor CandleDesk, com o token da app. */
export async function apiRequest<T>(apiBase: string, path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...rest } = init;
  const headers: Record<string, string> = { accept: 'application/json', ...(rest.headers as Record<string, string>) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (rest.body) headers['content-type'] = 'application/json';
  const res = await fetch(apiBase + path, { ...rest, headers, signal: rest.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new ServerError(res.status, await readError(res));
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Endereços da rede local, onde http:// é aceitável (o tráfego não sai de casa). */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  if (!h.includes('.') && !h.includes(':')) return true; // nome da rede local (ex.: candledesk)
  if (h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Descobre a base da API: atrás do nginx do container é `<endereço>/api`; a correr à mão
 * (desenvolvimento) é o próprio endereço. Responde quem tiver o /healthz do CandleDesk.
 */
export async function findApiBase(url: string): Promise<string> {
  const base = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('O endereço tem de começar por http:// ou https://');
  if (/^http:/i.test(base) && !isLocalHost(new URL(base).hostname)) {
    throw new Error('Fora da rede local usa https://: com http:// a password passaria sem cifra.');
  }
  const candidates = base.endsWith('/api') ? [base] : [`${base}/api`, base];
  for (const candidate of candidates) {
    try {
      const health = await apiRequest<{ app?: string }>(candidate, '/healthz', { signal: AbortSignal.timeout(6000) });
      if (health?.app === 'candledesk') return candidate;
    } catch {
      /* tenta o seguinte */
    }
  }
  throw new Error('Não encontrei um servidor CandleDesk nesse endereço.');
}

/**
 * Um fluxo de Server-Sent Events lido com o fetch (o EventSource não deixa mandar o token).
 * Volta a ligar sozinho, cada vez mais devagar, e avisa com `resync` para o gráfico
 * recuperar as velas que perdeu.
 */
function openStream<E extends { type: string } = StreamEvent>(
  url: string,
  token: () => string | null,
  emit: (event: E) => void,
  onStatus: (s: ServerStatus) => void,
  /** Que eventos passam (por omissão os das velas e cotações) e se avisa com `resync` ao voltar a ligar. */
  accept: (event: { type: string }) => boolean = (e) => e.type === 'bar' || e.type === 'quote' || e.type === 'resync',
  resync = true,
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let attempt = 0;
  let timer: NodeJS.Timeout | null = null;

  const connect = async () => {
    if (closed) return;
    controller = new AbortController();
    const t = token();
    if (!t) return onStatus('expired');
    try {
      const res = await fetch(url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${t}` }, signal: controller.signal });
      if (res.status === 401) return onStatus('expired');
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      if (attempt > 0 && resync) emit({ type: 'resync' } as unknown as E);
      attempt = 0;
      onStatus('online');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          try {
            const event = JSON.parse(data) as { type: string };
            if (accept(event)) emit(event as E);
          } catch {
            /* bloco estragado */
          }
        }
      }
      throw new Error('fluxo terminou');
    } catch {
      if (closed) return;
      if (attempt > 0) onStatus('offline');
      attempt++;
      timer = setTimeout(() => void connect(), Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
    }
  };

  void connect();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    controller?.abort();
  };
}

/**
 * O modo servidor. A área de trabalho e o estado dos gráficos vivem no servidor; aqui fica uma
 * cópia (para abrir sem rede) e a fila do que ainda não chegou lá, mandada assim que der.
 */
export class ServerBackend implements Backend {
  readonly kind = 'server' as const;
  private cache: FileStore;
  private pending: FileStore;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private status: ServerStatus = 'online';

  constructor(
    private readonly apiBase: string,
    private readonly token: () => string | null,
    private readonly onStatus: (status: ServerStatus) => void,
    userKey: string,
  ) {
    this.cache = new FileStore(storeFile(`server-cache.${userKey}.json`));
    this.pending = new FileStore(storeFile(`server-pending.${userKey}.json`));
  }

  private setStatus(status: ServerStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.onStatus(status);
    if (status === 'online') this.scheduleFlush(200);
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = this.token();
    if (!token) {
      this.setStatus('expired');
      throw new ServerError(401, 'Sessão terminada');
    }
    try {
      const result = await apiRequest<T>(this.apiBase, path, { ...init, token });
      this.setStatus('online');
      return result;
    } catch (error) {
      if (error instanceof ServerError) {
        if (error.status === 401) this.setStatus('expired');
      } else {
        this.setStatus('offline');
      }
      throw error;
    }
  }

  symbols() {
    return this.request<MarketSymbol[]>('/market/symbols');
  }

  bars(q: BarsQuery) {
    const params = new URLSearchParams({ symbol: q.symbol, tf: String(q.tf), to: String(Math.floor(q.to)), countBack: String(q.countBack) });
    return this.request<BarsBlock>(`/market/bars?${params}`);
  }

  subscribeBars(symbol: string, tf: number, emit: (event: StreamEvent) => void): () => void {
    const params = new URLSearchParams({ symbol, tf: String(tf) });
    return openStream(`${this.apiBase}/market/stream?${params}`, this.token, emit, (s) => this.setStatus(s));
  }

  subscribeQuotes(symbols: string[], emit: (event: StreamEvent) => void): () => void {
    if (!symbols.length) return () => {};
    const params = new URLSearchParams({ symbols: symbols.join(',') });
    return openStream(`${this.apiBase}/market/quotes?${params}`, this.token, emit, (s) => this.setStatus(s));
  }

  derivatives(symbol: string) {
    return this.request<DerivativesSnapshot>(`/market/derivatives?${new URLSearchParams({ symbol })}`);
  }

  fundingHistory(symbol: string, limit: number) {
    return this.request<FundingPoint[]>(`/market/derivatives/funding-history?${new URLSearchParams({ symbol, limit: String(limit) })}`);
  }

  openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number) {
    const params = new URLSearchParams({ symbol, period, limit: String(limit) });
    return this.request<OpenInterestPoint[]>(`/market/derivatives/open-interest-history?${params}`);
  }

  subscribeLiquidations(symbol: string, emit: (event: DerivativesEvent) => void): () => void {
    const params = new URLSearchParams({ symbol });
    return openStream<DerivativesEvent>(`${this.apiBase}/market/derivatives/liquidations?${params}`, this.token, emit, (s) => this.setStatus(s), (e) => e.type === 'liquidation', false);
  }

  subscribeDepth(symbol: string, levels: number, emit: (event: DepthEvent) => void): () => void {
    const params = new URLSearchParams({ symbol, levels: String(levels) });
    return openStream<DepthEvent>(
      `${this.apiBase}/market/depth?${params}`,
      this.token,
      emit,
      (s) => this.setStatus(s),
      (e) => e.type === 'depth' || e.type === 'error',
      false,
    );
  }

  options(currency: OptionsCurrency) {
    return this.request<OptionsChain>(`/market/options?currency=${encodeURIComponent(currency)}`);
  }

  /** Do servidor, com o que ainda está na fila por cima; sem rede, a última cópia. */
  async storeAll(): Promise<Record<string, unknown>> {
    const queued = this.pending.all();
    try {
      const remote = await this.request<Record<string, unknown>>('/store');
      const merged = { ...remote };
      for (const [key, value] of Object.entries(queued)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      this.cache.replace(merged);
      if (Object.keys(queued).length) this.scheduleFlush(500);
      return merged;
    } catch (error) {
      if (error instanceof ServerError && error.status === 401) throw error;
      return this.cache.all();
    }
  }

  storeApply({ set, remove }: StoreChanges): void {
    this.cache.apply({ set, remove });
    // Na fila, null quer dizer "apagar".
    this.pending.apply({ set: { ...set, ...Object.fromEntries(remove.map((k) => [k, null])) }, remove: [] });
    this.scheduleFlush(800);
  }

  private scheduleFlush(ms: number): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => void this.flush(), ms);
  }

  private async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      try {
        for (;;) {
          const entries = Object.entries(this.pending.all()).slice(0, BATCH);
          if (!entries.length) break;
          const set: Record<string, unknown> = {};
          const remove: string[] = [];
          for (const [key, value] of entries) {
            if (value === null) remove.push(key);
            else set[key] = value;
          }
          await this.request('/store', { method: 'PUT', body: JSON.stringify({ set, remove }) });
          // Só sai da fila o que não mudou entretanto.
          const now = this.pending.all();
          const sent = entries.filter(([k, v]) => now[k] === v).map(([k]) => k);
          this.pending.apply({ set: {}, remove: sent });
        }
      } catch {
        if (this.status !== 'expired') this.scheduleFlush(10_000);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  async health(): Promise<CheckResult[]> {
    const res = await this.request<{ checks: CheckResult[] }>('/providers/health');
    return res.checks;
  }

  async close(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    await Promise.race([this.flush(), new Promise((r) => setTimeout(r, 3000))]);
    this.cache.flush();
    this.pending.flush();
  }
}
