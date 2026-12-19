/**
 * Um cliente mínimo de SignalR (protocolo JSON sobre WebSocket), para o hub de cotações do
 * Biquote. Baseado no OpenBar (MIT): o negotiate dá um token, o handshake abre o fluxo de
 * registos e cada registo é um objeto JSON terminado em 0x1e. Volta a ligar sozinho (1 s a
 * 10 s entre tentativas), manda um ping a cada 15 s e, sem nada ouvido em 45 s, dá a ligação
 * por morta. Cada ligação nova pede as subscrições outra vez.
 */

import { requestJson, type FetchFn } from './http';

export const RECORD = '\x1e';
const PING_MS = 15_000;
const SILENT_MS = 45_000;
const HANDSHAKE_MS = 10_000;

export interface HubOptions {
  WS: typeof WebSocket;
  fetch: FetchFn;
  /** O endereço do hub, em http(s) (por exemplo https://biquote.io/hubs/tick). */
  url: string;
  /** As invocações a mandar em cada ligação nova: [método, ...argumentos]. */
  subscribe: () => [string, ...unknown[]][];
  /** Uma invocação do servidor (type 1): o método e os argumentos. */
  onInvoke: (target: string, args: unknown[]) => void;
  /** Quando as subscrições entram (true) ou a ligação cai (false). */
  onState?: (up: boolean) => void;
  /** Depois de uma ligação perdida, quando as subscrições voltam a entrar. */
  onReconnect?: () => void;
  pingMs?: number;
  silentMs?: number;
}

export interface Hub {
  /** As subscrições estão feitas e a ligação está viva? */
  up(): boolean;
  stop(): void;
}

/** O token de uma ligação: o do negotiateVersion 1, ou o id simples de um hub antigo. */
export async function negotiate(fetchFn: FetchFn, url: string, signal?: AbortSignal): Promise<string> {
  const r = await requestJson<{ connectionId?: string; connectionToken?: string }>(`${url}/negotiate?negotiateVersion=1`, {
    method: 'POST',
    fetch: fetchFn,
    signal,
  });
  const token = r.connectionToken || r.connectionId;
  if (!token) throw new Error('O hub não deu nenhuma ligação');
  return token;
}

/** O endereço do WebSocket para um token. */
export function socketUrl(url: string, token: string): string {
  const u = new URL(url);
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';
  u.searchParams.set('id', token);
  return u.toString();
}

/** Os registos de uma mensagem (pode trazer vários). */
export function records(data: string): unknown[] {
  const out: unknown[] = [];
  for (const rec of data.split(RECORD)) {
    if (!rec.trim()) continue;
    try {
      out.push(JSON.parse(rec));
    } catch {
      /* registo estragado: ignora */
    }
  }
  return out;
}

export const encode = (value: unknown): string => JSON.stringify(value) + RECORD;

export function connectHub(options: HubOptions): Hub {
  const pingMs = options.pingMs ?? PING_MS;
  const silentMs = options.silentMs ?? SILENT_MS;
  let stopped = false;
  let isUp = false;
  let hadSession = false;
  let backoff = 1000;
  let ws: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  let handshake: ReturnType<typeof setTimeout> | null = null;
  let invocation = 0;
  const aborter = new AbortController();

  const setUp = (v: boolean) => {
    if (isUp === v) return;
    isUp = v;
    options.onState?.(v);
  };

  const clearTimers = () => {
    if (ping) clearInterval(ping);
    if (handshake) clearTimeout(handshake);
    ping = handshake = null;
  };

  const schedule = (connected: boolean) => {
    if (stopped) return;
    let wait = backoff;
    if (connected) wait = backoff = 1000;
    else backoff = Math.min(10_000, backoff * 2);
    retry = setTimeout(() => void connect(), wait);
  };

  const connect = async () => {
    retry = null;
    if (stopped) return;
    let token: string;
    try {
      token = await negotiate(options.fetch, options.url, aborter.signal);
    } catch {
      return schedule(false);
    }
    if (stopped) return;
    let socket: WebSocket;
    try {
      socket = new options.WS(socketUrl(options.url, token));
    } catch {
      return schedule(false);
    }
    ws = socket;
    let shook = false;
    let heard = Date.now();
    let ended = false;
    const send = (v: unknown) => {
      if (socket.readyState === 1) socket.send(encode(v));
    };
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimers();
      setUp(false);
      try {
        socket.close();
      } catch {
        /* já fechado */
      }
      if (ws === socket) ws = null;
      schedule(shook);
    };

    socket.onopen = () => {
      send({ protocol: 'json', version: 1 });
      handshake = setTimeout(end, HANDSHAKE_MS);
    };
    socket.onmessage = (e: MessageEvent) => {
      heard = Date.now();
      for (const rec of records(String(e.data))) {
        const m = rec as { type?: number; target?: string; arguments?: unknown[]; error?: string };
        if (!shook) {
          // O hub responde ao handshake com {} (ou com um erro) e não aceita nada antes.
          if (m.error) return end();
          shook = true;
          if (handshake) clearTimeout(handshake);
          handshake = null;
          for (const [target, ...args] of options.subscribe()) send({ type: 1, invocationId: String(++invocation), target, arguments: args });
          setUp(true);
          if (hadSession) options.onReconnect?.();
          hadSession = true;
          ping = setInterval(() => {
            if (Date.now() - heard > silentMs) return end();
            send({ type: 6 });
          }, pingMs);
          continue;
        }
        if (m.type === 7) return end(); // o servidor fechou a ligação
        if (m.type === 1 && typeof m.target === 'string') options.onInvoke(m.target, Array.isArray(m.arguments) ? m.arguments : []);
      }
    };
    socket.onclose = end;
    socket.onerror = end;
  };

  void connect();
  return {
    up: () => isUp,
    stop: () => {
      stopped = true;
      aborter.abort();
      clearTimers();
      if (retry) clearTimeout(retry);
      isUp = false;
      try {
        ws?.close();
      } catch {
        /* já fechado */
      }
      ws = null;
    },
  };
}

/** Para a página de estado: negocia, abre o WebSocket e espera pela resposta ao handshake. */
export async function hubHandshake(WS: typeof WebSocket, fetchFn: FetchFn, url: string, timeoutMs: number): Promise<void> {
  const token = await negotiate(fetchFn, url, AbortSignal.timeout(timeoutMs));
  await new Promise<void>((resolve, reject) => {
    const ws = new WS(socketUrl(url, token));
    const finish = (error?: Error) => {
      clearTimeout(timer);
      ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* já fechado */
      }
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`Sem resposta do hub em ${timeoutMs / 1000} s`)), timeoutMs);
    ws.onopen = () => ws.send(encode({ protocol: 'json', version: 1 }));
    ws.onmessage = (e: MessageEvent) => {
      const first = records(String(e.data))[0] as { error?: string } | undefined;
      if (first?.error) finish(new Error(first.error));
      else finish();
    };
    ws.onerror = () => finish(new Error('A ligação ao hub foi recusada'));
    ws.onclose = () => finish(new Error('O hub fechou a ligação'));
  });
}
