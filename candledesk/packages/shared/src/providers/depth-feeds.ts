import { DEPTH_EMIT_MS, OrderBook, throttle, type DepthBook, type RawLevel } from './depth';
import { requestJson, type FetchFn } from './http';
import { reconnectingSocket } from './socket';

/**
 * O livro de ordens de cada bolsa pelos WebSockets públicos, sincronizado da forma que cada uma
 * documenta (fotografia + diferenças, com verificação da sequência e nova fotografia quando falta
 * alguma):
 *
 * - Binance: o stream `@depth@100ms` guarda-se num tampão enquanto se pede a fotografia por REST
 *   (`/api/v3/depth`, `/fapi/v1/depth`); depois aplicam-se só as diferenças seguintes. No spot
 *   cada diferença começa onde a anterior acabou (U = u anterior + 1); nos futuros cada uma diz
 *   qual foi a anterior (pu). Um buraco pede outra fotografia.
 * - Bybit: `orderbook.200.<símbolo>` manda a fotografia e diferenças com o `u` a subir de 1 em 1;
 *   um buraco volta a subscrever (a Bybit manda outra fotografia).
 * - OKX: o canal `books` (400 níveis) manda a fotografia e atualizações com `prevSeqId` = `seqId`
 *   da anterior e um `checksum` (CRC32 dos 25 melhores níveis de cada lado, hoje a 0); um buraco
 *   ou um checksum errado volta a subscrever. Nos perpétuos a quantidade vem em contratos e
 *   converte-se para a moeda base com o `ctVal` do instrumento.
 * - Coinbase: o canal público `level2_batch` (o `level2` precisa de conta) manda a fotografia
 *   inteira e mudanças a cada 50 ms, sem número de sequência: uma ligação perdida volta a
 *   subscrever e chega outra fotografia.
 *
 * Nada disto precisa de chave: são só dados públicos.
 */

export interface DepthFeedOptions {
  /** O símbolo como a app o conhece (BYBIT:BTCUSDT.P), para o livro sair com ele. */
  symbol: string;
  /** Quantos níveis de cada lado mandar. */
  levels: number;
  onBook: (book: DepthBook) => void;
  WS: typeof WebSocket;
  fetch?: FetchFn;
  /** Ritmo máximo de saída, em ms (os testes usam 0). */
  emitMs?: number;
  /** Espera antes de voltar a pedir a fotografia depois de um erro, em ms. */
  retryMs?: number;
}

/** O livro local, o ritmo de saída e o "pare" comum a todas as bolsas. */
function bookState(o: DepthFeedOptions) {
  const book = new OrderBook();
  const out = throttle(o.emitMs ?? DEPTH_EMIT_MS, () => {
    if (book.empty) return;
    const { bids, asks } = book.top(o.levels);
    o.onBook({ symbol: o.symbol, bids, asks, time: Date.now() });
  });
  return { book, changed: () => out.mark(), stop: () => out.stop() };
}

// ---------------------------------------------------------------- Binance

const BINANCE_SPOT = {
  rest: ['https://api.binance.com', 'https://data-api.binance.vision'],
  ws: ['wss://stream.binance.com:9443', 'wss://data-stream.binance.vision'],
  path: '/api/v3/depth',
};
/** O livro dos futuros está no caminho /public (o antigo, sem caminho, fica de reserva). */
const BINANCE_FUTURES = {
  rest: ['https://fapi.binance.com'],
  ws: ['wss://fstream.binance.com/public', 'wss://fstream.binance.com'],
  path: '/fapi/v1/depth',
};
/** Diferenças guardadas à espera da fotografia, no máximo. */
const MAX_BUFFER = 2000;

interface BinanceDiff {
  e?: string;
  U: number;
  u: number;
  pu?: number;
  b: RawLevel[];
  a: RawLevel[];
}

export function binanceDepth(o: DepthFeedOptions & { native: string; futures: boolean }): () => void {
  const hosts = o.futures ? BINANCE_FUTURES : BINANCE_SPOT;
  const { book, changed, stop: stopOut } = bookState(o);
  let stopped = false;
  let wsIndex = 0;
  let restIndex = 0;
  /** O último `u` aplicado; null enquanto não há fotografia. */
  let lastId: number | null = null;
  /** O `u` da última diferença aplicada nos futuros (null logo a seguir à fotografia). */
  let prevU: number | null = null;
  let buffer: BinanceDiff[] = [];
  let loading = false;
  let generation = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const resync = () => {
    generation++;
    lastId = null;
    prevU = null;
    buffer = [];
    loading = false;
  };

  const snapshot = async () => {
    loading = true;
    const mine = generation;
    try {
      let body: { lastUpdateId: number; bids: RawLevel[]; asks: RawLevel[] } | null = null;
      let lastError: unknown;
      for (let n = 0; n < hosts.rest.length && !body; n++) {
        const i = (restIndex + n) % hosts.rest.length;
        try {
          body = await requestJson(`${hosts.rest[i]}${hosts.path}?symbol=${encodeURIComponent(o.native)}&limit=1000`, { fetch: o.fetch });
          restIndex = i;
        } catch (err) {
          lastError = err;
        }
      }
      if (!body) throw lastError instanceof Error ? lastError : new Error(String(lastError));
      if (stopped || mine !== generation) return;
      // A fotografia é mais velha do que a primeira diferença guardada (fica um buraco): pede-se outra.
      if (!o.futures && buffer.length && body.lastUpdateId + 1 < buffer[0].U) throw new Error('fotografia atrasada');
      book.reset(body.bids, body.asks);
      lastId = body.lastUpdateId;
      prevU = null;
      const pending = buffer;
      buffer = [];
      loading = false;
      for (const diff of pending) if (lastId !== null) apply(diff);
      changed();
    } catch {
      if (stopped || mine !== generation) return;
      // Tenta outra vez daqui a pouco, com as diferenças que entretanto chegarem.
      retry = setTimeout(() => {
        retry = null;
        if (!stopped && mine === generation) {
          buffer = [];
          void snapshot();
        }
      }, o.retryMs ?? 2000);
    }
  };

  /** Aplica uma diferença com as regras de sequência; um buraco recomeça. */
  const apply = (diff: BinanceDiff) => {
    if (lastId === null) return;
    if (o.futures) {
      if (diff.u < lastId) return; // mais velha do que a fotografia
      if (prevU === null ? diff.U > lastId : diff.pu !== prevU) return gap();
      prevU = diff.u;
    } else {
      if (diff.u <= lastId) return;
      if (diff.U > lastId + 1) return gap();
    }
    book.apply(diff.b ?? [], diff.a ?? []);
    lastId = diff.u;
    changed();
  };

  const gap = () => {
    resync();
  };

  const onMessage = (data: unknown) => {
    const diff = data as BinanceDiff;
    if (typeof diff?.u !== 'number' || typeof diff.U !== 'number') return;
    if (lastId === null) {
      buffer.push(diff);
      if (buffer.length > MAX_BUFFER) buffer.shift();
      if (!loading) void snapshot();
      return;
    }
    apply(diff);
  };

  const closeSocket = reconnectingSocket({
    WS: o.WS,
    url: () => `${hosts.ws[wsIndex % hosts.ws.length]}/ws/${o.native.toLowerCase()}@depth@100ms`,
    onMessage,
    onReconnect: resync,
    onFailover: () => wsIndex++,
    idleMs: 30_000,
  });

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    stopOut();
    closeSocket();
  };
}

// ---------------------------------------------------------------- Bybit

const BYBIT_WS = {
  spot: ['wss://stream.bybit.com/v5/public/spot', 'wss://stream.bytick.com/v5/public/spot'],
  linear: ['wss://stream.bybit.com/v5/public/linear', 'wss://stream.bytick.com/v5/public/linear'],
};

export function bybitDepth(o: DepthFeedOptions & { native: string; category: 'spot' | 'linear' }): () => void {
  const { book, changed, stop: stopOut } = bookState(o);
  const topic = `orderbook.200.${o.native}`;
  let wsIndex = 0;
  let lastU: number | null = null;
  let send: ((m: string) => void) | null = null;

  const subscribe = () => send?.(JSON.stringify({ op: 'subscribe', args: [topic] }));
  const resync = () => {
    lastU = null;
    send?.(JSON.stringify({ op: 'unsubscribe', args: [topic] }));
    subscribe();
  };

  const closeSocket = reconnectingSocket({
    WS: o.WS,
    url: () => BYBIT_WS[o.category][wsIndex % BYBIT_WS[o.category].length],
    onOpen: (s) => {
      send = s;
      lastU = null;
      subscribe();
    },
    onMessage: (data) => {
      const m = data as { topic?: string; type?: string; data?: { b?: RawLevel[]; a?: RawLevel[]; u?: number } };
      if (m.topic !== topic || !m.data || typeof m.data.u !== 'number') return;
      const d = m.data;
      if (m.type === 'snapshot') {
        book.reset(d.b ?? [], d.a ?? []);
        lastU = d.u!;
        return changed();
      }
      if (m.type !== 'delta' || lastU === null) return;
      if (d.u !== lastU + 1) return resync();
      book.apply(d.b ?? [], d.a ?? []);
      lastU = d.u!;
      changed();
    },
    onFailover: () => wsIndex++,
    ping: { everyMs: 20_000, payload: JSON.stringify({ op: 'ping' }) },
  });

  return () => {
    stopOut();
    closeSocket();
  };
}

// ---------------------------------------------------------------- OKX

/** A porta 443 (a 8443 vai deixar de servir). */
const OKX_WS = ['wss://ws.okx.com/ws/v5/public', 'wss://wseea.okx.com/ws/v5/public'];
const OKX_REST = ['https://www.okx.com', 'https://my.okx.com'];

/** Quanto vale um contrato do perpétuo, na moeda base (BTC-USDT-SWAP: 0.01 BTC). */
async function okxContractValue(instId: string, fetchFn?: FetchFn): Promise<number> {
  let lastError: unknown;
  for (const host of OKX_REST) {
    try {
      const body = await requestJson<{ code: string; data?: { ctVal?: string }[] }>(
        `${host}/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(instId)}`,
        { fetch: fetchFn },
      );
      const ctVal = Number(body.data?.[0]?.ctVal);
      if (body.code === '0' && ctVal > 0) return ctVal;
      lastError = new Error(`OKX: sem ctVal para ${instId}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** CRC32 (o do zlib), sem dependências: corre no Node e no browser. */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(text: string): number {
  const bytes = new TextEncoder().encode(text);
  let c = -1;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) | 0;
}

/** Os níveis da OKX tal como chegam (o checksum usa o texto, não o número). */
type RawSide = Map<number, [string, string]>;

function setRaw(side: RawSide, levels: readonly RawLevel[]): void {
  for (const l of levels) {
    const price = Number(l[0]);
    if (!Number.isFinite(price)) continue;
    if (Number(l[1]) > 0) side.set(price, [String(l[0]), String(l[1])]);
    else side.delete(price);
  }
}

/**
 * O checksum da OKX: os 25 melhores de cada lado, alternados (compra:quantidade:venda:quantidade…),
 * com o texto que a OKX mandou, em CRC32 com sinal.
 */
export function okxChecksum(bids: RawSide, asks: RawSide): number {
  const best = (side: RawSide, desc: boolean) =>
    [...side]
      .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
      .slice(0, 25)
      .map(([, l]) => l);
  const b = best(bids, true);
  const a = best(asks, false);
  const parts: string[] = [];
  for (let i = 0; i < 25; i++) {
    if (b[i]) parts.push(b[i][0], b[i][1]);
    if (a[i]) parts.push(a[i][0], a[i][1]);
  }
  return crc32(parts.join(':'));
}

export function okxDepth(o: DepthFeedOptions & { instId: string }): () => void {
  const { book, changed, stop: stopOut } = bookState(o);
  const swap = o.instId.endsWith('-SWAP');
  const arg = { channel: 'books', instId: o.instId };
  let stopped = false;
  let wsIndex = 0;
  let lastSeq: number | null = null;
  const raw = { bids: new Map() as RawSide, asks: new Map() as RawSide };
  let send: ((m: string) => void) | null = null;
  let scale = swap ? 0 : 1; // 0 = ainda sem o valor do contrato
  let closeSocket: (() => void) | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const resync = () => {
    lastSeq = null;
    send?.(JSON.stringify({ op: 'unsubscribe', args: [arg] }));
    send?.(JSON.stringify({ op: 'subscribe', args: [arg] }));
  };

  const open = () => {
    closeSocket = reconnectingSocket({
      WS: o.WS,
      url: () => OKX_WS[wsIndex % OKX_WS.length],
      onOpen: (s) => {
        send = s;
        lastSeq = null;
        s(JSON.stringify({ op: 'subscribe', args: [arg] }));
      },
      onMessage: (data) => {
        const m = data as {
          arg?: { channel?: string; instId?: string };
          action?: string;
          data?: { bids?: RawLevel[]; asks?: RawLevel[]; seqId?: number; prevSeqId?: number; checksum?: number }[];
        };
        if (m.arg?.channel !== 'books' || m.arg.instId !== o.instId || !Array.isArray(m.data)) return;
        for (const d of m.data) {
          if (typeof d.seqId !== 'number') continue;
          if (m.action === 'snapshot') {
            raw.bids.clear();
            raw.asks.clear();
          } else {
            if (lastSeq === null) return;
            if (d.prevSeqId !== lastSeq) return resync();
          }
          setRaw(raw.bids, d.bids ?? []);
          setRaw(raw.asks, d.asks ?? []);
          // Um livro que não bate com o da OKX (mensagem perdida ou mal aplicada): outra fotografia.
          // Hoje a OKX manda 0 (sem checksum); só se verifica quando vem um valor.
          if (typeof d.checksum === 'number' && d.checksum !== 0 && okxChecksum(raw.bids, raw.asks) !== d.checksum) return resync();
          if (m.action === 'snapshot') book.reset(d.bids ?? [], d.asks ?? [], scale);
          else book.apply(d.bids ?? [], d.asks ?? [], scale);
          lastSeq = d.seqId;
          changed();
        }
      },
      onFailover: () => wsIndex++,
      ping: { everyMs: 25_000, payload: 'ping' },
    });
  };

  const start = async () => {
    if (swap) {
      try {
        scale = await okxContractValue(o.instId, o.fetch);
      } catch {
        if (!stopped) retry = setTimeout(() => void start(), o.retryMs ?? 5000);
        return;
      }
    }
    if (!stopped) open();
  };
  void start();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    stopOut();
    closeSocket?.();
  };
}

// ---------------------------------------------------------------- Coinbase

const COINBASE_WS = 'wss://ws-feed.exchange.coinbase.com';

export function coinbaseDepth(o: DepthFeedOptions & { product: string }): () => void {
  const { book, changed, stop: stopOut } = bookState(o);
  let ready = false;

  const closeSocket = reconnectingSocket({
    WS: o.WS,
    url: () => COINBASE_WS,
    onOpen: (send) => {
      ready = false;
      send(JSON.stringify({ type: 'subscribe', product_ids: [o.product], channels: ['level2_batch', 'heartbeat'] }));
    },
    onMessage: (data) => {
      const m = data as { type?: string; product_id?: string; bids?: RawLevel[]; asks?: RawLevel[]; changes?: string[][] };
      if (m.product_id !== o.product) return;
      if (m.type === 'snapshot') {
        book.reset(m.bids ?? [], m.asks ?? []);
        ready = true;
        return changed();
      }
      if (m.type !== 'l2update' || !ready || !Array.isArray(m.changes)) return;
      for (const [side, price, size] of m.changes) book.update(side === 'buy' ? 'bid' : 'ask', price, size);
      changed();
    },
    idleMs: 30_000,
  });

  return () => {
    stopOut();
    closeSocket();
  };
}
