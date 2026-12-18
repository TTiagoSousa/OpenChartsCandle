/**
 * Um WebSocket que volta a ligar sozinho, para as fontes que subscrevem por mensagem (Bybit,
 * OKX): ao abrir manda as subscrições, mantém a ligação com pings e, se deixar de receber
 * mensagens, fecha e volta a ligar. À segunda falha seguida experimenta o host seguinte.
 */

export interface SocketOptions {
  WS: typeof WebSocket;
  /** O endereço a usar nesta tentativa (a fonte decide o host). */
  url: () => string;
  /** Corre quando a ligação abre: é aqui que se mandam as subscrições. */
  onOpen?: (send: (message: string) => void) => void;
  onMessage: (data: unknown) => void;
  /** Depois de uma ligação perdida, quando volta a abrir. */
  onReconnect?: () => void;
  /** À segunda falha seguida: a fonte passa para o host seguinte. */
  onFailover?: () => void;
  /** Mantém a ligação viva: manda `payload` a cada `everyMs`. */
  ping?: { everyMs: number; payload: string };
  /** Sem pings (a Coinbase não os aceita): se não chegar nada em `idleMs`, fecha e volta a ligar. */
  idleMs?: number;
}

const OPEN = 1; // WebSocket.OPEN (os sockets falsos dos testes não têm a constante)

export function reconnectingSocket(options: SocketOptions): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let hadConnection = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let lastMessage = 0;

  const stopPing = () => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  const connect = () => {
    if (stopped) return;
    const socket = new options.WS(options.url());
    ws = socket;
    const send = (message: string) => {
      if (socket.readyState === OPEN) socket.send(message);
    };
    socket.onopen = () => {
      attempt = 0;
      lastMessage = Date.now();
      if (hadConnection) options.onReconnect?.();
      hadConnection = true;
      options.onOpen?.(send);
      const ping = options.ping;
      const idle = options.idleMs;
      if (!ping && idle) {
        stopPing();
        pingTimer = setInterval(() => {
          if (Date.now() - lastMessage > idle) socket.close();
        }, Math.min(idle, 5000));
      }
      if (ping) {
        stopPing();
        pingTimer = setInterval(() => {
          // Sem nada há três pings: a ligação morreu sem avisar.
          if (Date.now() - lastMessage > ping.everyMs * 3) return socket.close();
          send(ping.payload);
        }, ping.everyMs);
      }
    };
    socket.onmessage = (e: MessageEvent) => {
      lastMessage = Date.now();
      const raw = String(e.data);
      if (raw === 'pong') return; // a OKX responde ao "ping" em texto
      try {
        options.onMessage(JSON.parse(raw));
      } catch {
        /* mensagem estragada: ignora */
      }
    };
    socket.onclose = () => {
      stopPing();
      if (stopped || ws !== socket) return;
      attempt++;
      if (attempt % 2 === 0) options.onFailover?.();
      retryTimer = setTimeout(connect, Math.min(30_000, 500 * 2 ** attempt));
    };
    socket.onerror = () => socket.close();
  };

  connect();
  return () => {
    stopped = true;
    stopPing();
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
  };
}

/** Espera pela primeira mensagem que `accept` aceita (para as verificações da página de estado). */
export function firstMessage(
  WS: typeof WebSocket,
  url: string,
  subscribe: string | null,
  accept: (data: unknown) => boolean,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WS(url);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      ws.onmessage = null;
      ws.onerror = null;
      ws.close();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`Sem mensagens em ${timeoutMs / 1000} s`)), timeoutMs);
    ws.onopen = () => {
      if (subscribe) ws.send(subscribe);
    };
    ws.onmessage = (e: MessageEvent) => {
      try {
        if (accept(JSON.parse(String(e.data)))) finish();
      } catch {
        /* não é JSON: espera pela seguinte */
      }
    };
    ws.onerror = () => finish(new Error('A ligação foi recusada'));
  });
}
