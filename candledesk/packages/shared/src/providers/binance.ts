import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, type MarketProvider, type Signer } from './provider';

/**
 * A Binance spot pelos dados públicos (sem chave), como no exemplo da documentação da
 * biblioteca. Tenta primeiro api.binance.com e, se falhar, o espelho só de dados de mercado
 * data-api.binance.vision, que responde em mais países (o OpenBar usa-o pelo mesmo motivo).
 */

export const BINANCE_SYMBOLS: MarketSymbol[] = [
  { symbol: 'BTCUSDT', name: 'Bitcoin / TetherUS', exchange: 'BINANCE', type: 'crypto', precision: 2, currency: 'USDT', provider: 'binance' },
  { symbol: 'ETHUSDT', name: 'Ethereum / TetherUS', exchange: 'BINANCE', type: 'crypto', precision: 2, currency: 'USDT', provider: 'binance' },
  { symbol: 'SOLUSDT', name: 'Solana / TetherUS', exchange: 'BINANCE', type: 'crypto', precision: 2, currency: 'USDT', provider: 'binance' },
];

const REST_HOSTS = ['https://api.binance.com', 'https://data-api.binance.vision'];
const WS_HOSTS = ['wss://stream.binance.com:9443', 'wss://data-stream.binance.vision'];
const PAGE = 1000; // a Binance devolve no máximo 1000 velas por pedido

/** Duração da vela (segundos) → intervalo da Binance. */
const INTERVAL: Record<number, string> = {
  60: '1m',
  180: '3m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1h',
  7200: '2h',
  14400: '4h',
  86400: '1d',
  604800: '1w',
};

type Kline = (string | number)[];

const toBar = (k: Kline): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

export interface BinanceOptions {
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` e outro `WebSocket`. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Assina pedidos com HMAC-SHA256 (o Node e o Electron passam o `crypto` deles). A Binance usa hex. */
  sign?: Signer;
}

export class BinanceProvider implements MarketProvider {
  readonly id = 'binance' as const;
  readonly name = 'Binance';
  readonly needsKey = false;
  private list: MarketSymbol[];
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  private sign?: BinanceOptions['sign'];
  /** O host que respondeu da última vez: os pedidos seguintes começam por ele. */
  private restIndex = 0;
  private wsIndex = 0;

  constructor(options: BinanceOptions = {}) {
    this.list = options.symbols ?? BINANCE_SYMBOLS;
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.sign = options.sign;
  }

  async symbols(): Promise<MarketSymbol[]> {
    return this.list;
  }

  private interval(tf: number): string {
    const iv = INTERVAL[tf];
    if (!iv) throw new Error(`Intervalo não suportado pela Binance: ${tf} s`);
    return iv;
  }

  /** GET num dos hosts REST, a começar pelo que respondeu da última vez. */
  private async rest(path: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
    let lastError: unknown;
    for (let n = 0; n < REST_HOSTS.length; n++) {
      const i = (this.restIndex + n) % REST_HOSTS.length;
      try {
        const res = await this.fetchFn(REST_HOSTS[i] + path, { signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal), headers });
        // 451 = bloqueado na região: o espelho pode responder.
        if (res.status === 451 || res.status >= 500) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        this.restIndex = i;
        return res;
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const interval = this.interval(query.tf);
    let endTime = query.to * 1000 - 1;
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const limit = Math.min(PAGE, query.countBack - out.length);
      const res = await this.rest(
        `/api/v3/klines?symbol=${encodeURIComponent(query.symbol)}&interval=${interval}&limit=${limit}&endTime=${endTime}`,
        signal,
      );
      if (!res.ok) throw new Error(`Binance respondeu HTTP ${res.status}`);
      const rows = (await res.json()) as Kline[];
      if (!rows.length) return { bars: out, noMore: true };
      out = rows.map(toBar).concat(out);
      endTime = Number(rows[0][0]) - 1;
      if (rows.length < limit) return { bars: out, noMore: true };
    }
    return { bars: out, noMore: false };
  }

  /**
   * Um WebSocket que volta a ligar sozinho (com espera crescente) e alterna entre os hosts.
   * `onReconnect` corre depois de uma ligação perdida, para o gráfico pedir o que faltou.
   */
  private stream(path: string, onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let hadConnection = false;

    const connect = () => {
      if (stopped) return;
      const host = WS_HOSTS[this.wsIndex % WS_HOSTS.length];
      ws = new this.WS(host + path);
      ws.onopen = () => {
        attempt = 0;
        if (hadConnection) onReconnect?.();
        hadConnection = true;
      };
      ws.onmessage = (e: MessageEvent) => {
        try {
          onMessage(JSON.parse(String(e.data)));
        } catch {
          /* mensagem estragada: ignora */
        }
      };
      ws.onclose = () => {
        if (stopped) return;
        attempt++;
        if (attempt % 2 === 0) this.wsIndex++; // à segunda falha seguida, experimenta o outro host
        const wait = Math.min(30_000, 500 * 2 ** attempt);
        timer = setTimeout(connect, wait);
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const interval = this.interval(tf);
    return this.stream(
      `/ws/${symbol.toLowerCase()}@kline_${interval}`,
      (data) => {
        const k = (data as { k?: Record<string, string | number> }).k;
        if (!k) return;
        onBar({ time: Number(k.t) / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = symbols.filter((s) => this.list.some((x) => x.symbol === s));
    if (!mine.length) return () => {};
    const streams = mine.map((s) => `${s.toLowerCase()}@ticker`).join('/');
    return this.stream(`/stream?streams=${streams}`, (data) => {
      const t = (data as { data?: Record<string, string> }).data;
      if (!t) return;
      onQuote({ symbol: t.s, last: +t.c, change: +t.p, changePct: +t.P, open: +t.o, high: +t.h, low: +t.l, volume: +t.v });
    });
  }

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'binance.rest', provider: 'binance', label: 'Binance REST' }, async () => {
      const res = await this.rest('/api/v3/ping');
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'binance.ws', provider: 'binance', label: 'Binance WebSocket' }, () => this.probeSocket());

    const key = credentials?.key
      ? timedCheck({ id: 'binance.key', provider: 'binance', label: 'Binance chave de API' }, () => this.probeKey(credentials))
      : Promise.resolve<CheckResult>({
          id: 'binance.key',
          provider: 'binance',
          label: 'Binance chave de API',
          status: 'unconfigured',
          latencyMs: null,
          checkedAt: new Date().toISOString(),
        });

    return Promise.all([rest, ws, key]);
  }

  /** Abre o stream do BTCUSDT e espera pela primeira mensagem. */
  private probeSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const host = WS_HOSTS[this.wsIndex % WS_HOSTS.length];
      const ws = new this.WS(`${host}/ws/btcusdt@trade`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Sem mensagens em ${PROBE_TIMEOUT_MS / 1000} s`));
      }, PROBE_TIMEOUT_MS);
      ws.onmessage = () => {
        clearTimeout(timer);
        ws.close();
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        ws.close();
        reject(new Error('A ligação foi recusada'));
      };
    });
  }

  /**
   * Confirma a chave com o pedido assinado mais pequeno (estado da conta). Só a chave sem
   * segredo não se consegue confirmar: fica "configurada" mas sem garantia.
   */
  private async probeKey(credentials: Credentials): Promise<Partial<CheckResult>> {
    if (!credentials.secret || !this.sign) {
      return { status: 'degraded', error: 'Falta o segredo: a chave não foi confirmada.' };
    }
    const query = `timestamp=${Date.now()}&recvWindow=10000`;
    const signature = await this.sign(credentials.secret, query);
    const res = await this.fetchFn(`${REST_HOSTS[0]}/api/v3/account?${query}&signature=${signature}&omitZeroBalances=true`, {
      headers: { 'X-MBX-APIKEY': credentials.key },
      signal: timeoutSignal(PROBE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { status: 'key_rejected', httpStatus: res.status, error: 'A Binance recusou a chave.' };
    if (res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { code?: number; msg?: string };
      // -2014/-2015: chave inválida, IP não autorizado ou sem permissão; -1022: assinatura errada.
      if (body.code === -2014 || body.code === -2015 || body.code === -1022) {
        return { status: 'key_rejected', httpStatus: res.status, error: body.msg ?? 'A Binance recusou a chave.' };
      }
      return { status: 'degraded', httpStatus: res.status, error: body.msg ?? `HTTP ${res.status}` };
    }
    if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
    return { httpStatus: res.status };
  }
}
