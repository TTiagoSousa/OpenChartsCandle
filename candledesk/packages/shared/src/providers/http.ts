/**
 * Pedidos HTTP comuns às fontes, com as mesmas regras do OpenBar (MIT) para quando uma API se
 * queixa:
 *
 * - Um servidor que responde "demasiados pedidos" (429, 418 da Binance depois de banir o
 *   endereço, 403 "access too frequent" da Bybit) fica em descanso: durante esse tempo nenhum
 *   pedido lhe chega, todos falham logo com `HttpError` 429. Voltar a perguntar antes de tempo é
 *   o que transforma um limite num banimento. O descanso é o que o servidor pedir (Retry-After),
 *   no mínimo 1 minuto, e 10 minutos depois do 403 da Bybit.
 * - `Failover` passa de uma fonte para a de reserva quando a primeira falha, deixa a primeira em
 *   descanso e volta a ela quando o descanso acaba (como o OpenBar faz entre o Eastmoney e o
 *   Tencent, ou entre o Yahoo e o Sina).
 */

export type FetchFn = typeof fetch;

/** Uma resposta diferente de 2xx: o código, o que disse e quanto tempo pediu para esperar. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Quanto tempo o servidor pediu para não lhe perguntarem nada, em ms (0 = não disse). */
    readonly retryAfterMs = 0,
  ) {
    super(message);
    this.name = 'HttpError';
  }

  /** O servidor está a recusar pedidos por serem demasiados? */
  get throttled(): boolean {
    return this.status === 429 || this.status === 418 || (this.status === 403 && /access too frequent/i.test(this.message));
  }

  /** Quanto tempo o servidor fica em descanso depois deste erro. */
  get restMs(): number {
    if (this.status === 403) return Math.max(this.retryAfterMs, 10 * 60_000);
    return Math.max(this.retryAfterMs, 60_000);
  }
}

const rests = new Map<string, number>();

/** Quanto tempo ainda falta de descanso para este servidor (0 = pode-se perguntar). */
export function restingFor(host: string, now = Date.now()): number {
  const until = rests.get(host) ?? 0;
  if (until <= now) {
    rests.delete(host);
    return 0;
  }
  return until - now;
}

/** Põe o servidor em descanso depois de `err`, se for um limite de pedidos. */
export function noteThrottle(host: string, err: unknown, now = Date.now()): void {
  if (!(err instanceof HttpError) || !err.throttled) return;
  const until = now + err.restMs;
  if (until > (rests.get(host) ?? 0)) rests.set(host, until);
}

/** Para os testes: esquece todos os descansos. */
export function resetRests(): void {
  rests.clear();
}

/** Lê o Retry-After (segundos ou data HTTP), em ms. */
export function retryAfterMs(value: string | null, now = Date.now()): number {
  if (!value) return 0;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/** Um navegador de secretária comum: o Yahoo e outros respondem 429 aos agentes por omissão. */
export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface RequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Corpo já em texto (por exemplo JSON.stringify). */
  body?: string;
  signal?: AbortSignal;
  fetch?: FetchFn;
}

/**
 * Faz o pedido respeitando os descansos. Devolve o texto da resposta; uma resposta não 2xx
 * dá `HttpError` (e, se for um limite, põe o servidor em descanso).
 */
export async function requestText(url: string, options: RequestOptions = {}): Promise<string> {
  const host = new URL(url).host;
  const rest = restingFor(host);
  if (rest > 0) throw new HttpError(429, `${host}: em descanso mais ${Math.ceil(rest / 1000)} s depois de um limite de pedidos`, rest);
  const fetchFn = options.fetch ?? ((...args: Parameters<FetchFn>) => fetch(...args));
  const res = await fetchFn(url, {
    method: options.method ?? 'GET',
    headers: options.headers,
    body: options.body,
    signal: options.signal,
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new HttpError(res.status, `${host}: HTTP ${res.status} ${text.slice(0, 200)}`.trim(), retryAfterMs(res.headers.get('retry-after')));
    noteThrottle(host, err);
    throw err;
  }
  return text;
}

export async function requestJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const text = await requestText(url, options);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${new URL(url).host}: resposta que não é JSON`);
  }
}

/** Erros que não valem a pena passar para a reserva (o pedido em si estava errado ou cancelado). */
function isFinal(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) return false;
  return err instanceof HttpError && (err.status === 400 || err.status === 404);
}

/**
 * Uma fonte principal com reservas. Cada fonte que falha fica de parte durante `cooldownMs`
 * (ou o descanso que o servidor pediu, se for maior); enquanto isso pergunta-se à seguinte.
 * Quando o tempo acaba volta-se à principal. Erros de pedido errado (400, 404) não passam
 * para a reserva: a reserva diria o mesmo.
 */
export class Failover<K extends string> {
  private readonly downUntil = new Map<K, number>();
  private readonly lastError = new Map<K, string>();

  constructor(
    private readonly order: readonly K[],
    private readonly cooldownMs = 60_000,
  ) {}

  /** As fontes pela ordem em que se vão tentar agora (as em descanso no fim). */
  current(now = Date.now()): K[] {
    const up = this.order.filter((k) => (this.downUntil.get(k) ?? 0) <= now);
    const down = this.order.filter((k) => (this.downUntil.get(k) ?? 0) > now);
    return [...up, ...down];
  }

  /** A fonte que está a servir agora. */
  active(now = Date.now()): K {
    return this.current(now)[0];
  }

  /** O último erro de cada fonte, para a página de estado. */
  errors(): Partial<Record<K, string>> {
    return Object.fromEntries(this.lastError) as Partial<Record<K, string>>;
  }

  markDown(key: K, err: unknown, now = Date.now()): void {
    const rest = err instanceof HttpError && err.throttled ? err.restMs : 0;
    this.downUntil.set(key, now + Math.max(this.cooldownMs, rest));
    this.lastError.set(key, err instanceof Error ? err.message : String(err));
  }

  markUp(key: K): void {
    this.downUntil.delete(key);
    this.lastError.delete(key);
  }

  /** Tenta cada fonte pela ordem; a primeira que responder ganha. */
  async run<T>(fn: (key: K) => Promise<T>): Promise<T> {
    let firstError: unknown;
    for (const key of this.current()) {
      try {
        const out = await fn(key);
        this.markUp(key);
        return out;
      } catch (err) {
        if (isFinal(err)) throw err;
        if (err instanceof Error && err.name === 'AbortError') throw err;
        this.markDown(key, err);
        firstError ??= err;
      }
    }
    throw firstError instanceof Error ? firstError : new Error(String(firstError));
  }
}
