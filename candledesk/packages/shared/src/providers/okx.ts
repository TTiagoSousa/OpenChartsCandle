import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import {
  decimalsOf,
  delay,
  PROBE_TIMEOUT_MS,
  signAs,
  stripPrefix,
  timedCheck,
  timeoutSignal,
  unconfiguredCheck,
  webCryptoSign,
  type MarketProvider,
  type Signer,
} from './provider';
import { firstMessage, reconnectingSocket } from './socket';

/**
 * A OKX spot pelos dados públicos da API v5 (sem chave). Os símbolos levam o prefixo OKX:
 * (OKX:BTC-USDT), que sai antes de se falar com a OKX. As velas recentes vêm de
 * /market/candles (300 por pedido, só os últimos ~1440 períodos); as mais antigas de
 * /market/history-candles (100 por pedido, anos de histórico). As velas chegam pelo canal
 * "business" do WebSocket e as cotações pelo canal público.
 */

export const OKX_PREFIX = 'OKX:';

const sym = (base: string, name: string, precision: number): MarketSymbol => ({
  symbol: `${OKX_PREFIX}${base}-USDT`,
  name: `${name} / TetherUS`,
  exchange: 'OKX',
  type: 'crypto',
  precision,
  currency: 'USDT',
  timezone: 'Etc/UTC',
  provider: 'okx',
});

export const OKX_SYMBOLS: MarketSymbol[] = [
  sym('BTC', 'Bitcoin', 1),
  sym('ETH', 'Ethereum', 2),
  sym('SOL', 'Solana', 2),
  sym('XRP', 'XRP', 4),
  sym('DOGE', 'Dogecoin', 5),
];

/** www.okx.com serve toda a gente nos dados públicos; my.okx.com é o domínio do EEE (chaves criadas lá). */
const REST_HOSTS = ['https://www.okx.com', 'https://my.okx.com'];
const WS_HOSTS = ['wss://ws.okx.com:8443', 'wss://wseea.okx.com:8443'];
const RECENT_PAGE = 300; // /market/candles
const HISTORY_PAGE = 100; // /market/history-candles
const PAGE_DELAY_MS = 110; // history-candles: 20 pedidos em 2 s
const PING_MS = 20_000; // a OKX fecha a ligação ao fim de 30 s sem nada

/** Duração da vela (segundos) → barra da OKX (dias e semanas em UTC, como as outras fontes). */
const BAR: Record<number, string> = {
  60: '1m',
  180: '3m',
  300: '5m',
  900: '15m',
  1800: '30m',
  3600: '1H',
  7200: '2H',
  14400: '4H',
  86400: '1Dutc',
  604800: '1Wutc',
};

/** [início em ms, abertura, máximo, mínimo, fecho, volume na moeda base, …, confirmada]. */
type Candle = string[];

const toBar = (k: Candle): Bar => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

interface Envelope<T> {
  code: string;
  msg: string;
  data?: T;
}

export interface OkxOptions {
  symbols?: MarketSymbol[];
  /** Para os testes: outro `fetch` e outro `WebSocket`. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Assina pedidos com HMAC-SHA256 (a OKX quer base64). Por omissão usa o WebCrypto. */
  sign?: Signer;
  /** Espera entre páginas de histórico, em ms. */
  pageDelayMs?: number;
}

export class OkxProvider implements MarketProvider {
  readonly id = 'okx' as const;
  readonly name = 'OKX';
  readonly needsKey = false;
  private list: MarketSymbol[];
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket;
  private sign: Signer;
  private pageDelay: number;
  private restIndex = 0;
  private wsIndex = 0;

  constructor(options: OkxOptions = {}) {
    this.list = options.symbols ?? OKX_SYMBOLS;
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
    this.sign = options.sign ?? webCryptoSign;
    this.pageDelay = options.pageDelayMs ?? PAGE_DELAY_MS;
  }

  async symbols(): Promise<MarketSymbol[]> {
    return this.list;
  }

  owns(symbol: string): boolean {
    return symbol.startsWith(OKX_PREFIX);
  }

  /** O instId como a OKX o conhece (BTC-USDT). */
  private native(symbol: string): string {
    return stripPrefix(symbol, OKX_PREFIX).toUpperCase();
  }

  private bar(tf: number): string {
    const bar = BAR[tf];
    if (!bar) throw new Error(`Intervalo não suportado pela OKX: ${tf} s`);
    return bar;
  }

  /** GET num dos hosts REST, a começar pelo que respondeu da última vez. */
  private async rest(path: string, signal?: AbortSignal): Promise<Response> {
    let lastError: unknown;
    for (let n = 0; n < REST_HOSTS.length; n++) {
      const i = (this.restIndex + n) % REST_HOSTS.length;
      try {
        const res = await this.fetchFn(REST_HOSTS[i] + path, { signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal) });
        if (res.status === 403 || res.status === 451 || res.status >= 500) {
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

  /** GET que desembrulha a resposta da OKX ({ code, msg, data }). */
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const res = await this.rest(path, signal);
    if (res.status === 429) throw new Error('A OKX limitou os pedidos (HTTP 429)');
    if (!res.ok) throw new Error(`OKX respondeu HTTP ${res.status}`);
    const body = (await res.json()) as Envelope<T>;
    if (body.code !== '0' || !body.data) throw new Error(`OKX: ${body.msg || `código ${body.code}`}`);
    return body.data;
  }

  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const bar = this.bar(query.tf);
    const instId = encodeURIComponent(this.native(query.symbol));
    let after = query.to * 1000; // `after` = mais antigas do que este instante (exclusivo)
    let history = false;
    let out: Bar[] = [];
    while (out.length < query.countBack) {
      const page = history ? HISTORY_PAGE : RECENT_PAGE;
      const limit = Math.min(page, query.countBack - out.length);
      const endpoint = history ? 'history-candles' : 'candles';
      const data = await this.get<Candle[]>(`/api/v5/market/${endpoint}?instId=${instId}&bar=${bar}&after=${after}&limit=${limit}`, signal);
      // Das mais novas para as mais antigas.
      const rows = data.map(toBar).filter((b) => b.time < query.to).reverse();
      if (rows.length) {
        out = rows.concat(out);
        after = rows[0].time * 1000;
      }
      if (data.length < limit) {
        // /candles só tem as mais recentes: o resto vem do histórico. No histórico, acabou mesmo.
        if (history) return { bars: out, noMore: true };
        history = true;
      }
      if (out.length < query.countBack && history) await delay(this.pageDelay, signal);
    }
    return { bars: out, noMore: false };
  }

  /** Todos os pares spot da OKX (para uma pesquisa de símbolos), já com o prefixo. */
  async instruments(signal?: AbortSignal): Promise<MarketSymbol[]> {
    const data = await this.get<{ instId: string; baseCcy: string; quoteCcy: string; tickSz: string; state: string }[]>(
      '/api/v5/public/instruments?instType=SPOT',
      signal,
    );
    return data
      .filter((i) => i.state === 'live')
      .map((i) => ({
        symbol: OKX_PREFIX + i.instId,
        name: `${i.baseCcy} / ${i.quoteCcy}`,
        exchange: 'OKX',
        type: 'crypto',
        precision: decimalsOf(i.tickSz),
        currency: i.quoteCcy,
        timezone: 'Etc/UTC',
        provider: 'okx' as const,
      }));
  }

  /** Um WebSocket em `path` (/ws/v5/public ou /ws/v5/business) com as subscrições `args`. */
  private stream(path: string, args: Record<string, string>[], onMessage: (data: unknown) => void, onReconnect?: () => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => WS_HOSTS[this.wsIndex % WS_HOSTS.length] + path,
      onOpen: (send) => send(JSON.stringify({ op: 'subscribe', args })),
      onMessage,
      onReconnect,
      onFailover: () => this.wsIndex++,
      ping: { everyMs: PING_MS, payload: 'ping' },
    });
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const channel = `candle${this.bar(tf)}`;
    const instId = this.native(symbol);
    return this.stream(
      '/ws/v5/business',
      [{ channel, instId }],
      (data) => {
        const msg = data as { arg?: { channel?: string; instId?: string }; data?: Candle[] };
        if (msg.arg?.channel !== channel || msg.arg.instId !== instId || !Array.isArray(msg.data)) return;
        // Podem vir várias, das mais novas para as mais antigas.
        for (const k of [...msg.data].reverse()) onBar(toBar(k));
      },
      onResync,
    );
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = symbols.filter((s) => this.list.some((x) => x.symbol === s) || this.owns(s));
    if (!mine.length) return () => {};
    const ours = new Map(mine.map((s) => [this.native(s), s]));
    return this.stream(
      '/ws/v5/public',
      [...ours.keys()].map((instId) => ({ channel: 'tickers', instId })),
      (data) => {
        const msg = data as { arg?: { channel?: string }; data?: Record<string, string>[] };
        if (msg.arg?.channel !== 'tickers' || !Array.isArray(msg.data)) return;
        for (const t of msg.data) {
          const symbol = ours.get(t.instId);
          if (!symbol) continue;
          const last = +t.last;
          const open = +t.open24h;
          onQuote({
            symbol,
            last,
            change: open ? last - open : 0,
            changePct: open ? ((last - open) / open) * 100 : 0,
            open: open || undefined,
            high: +t.high24h,
            low: +t.low24h,
            volume: +t.vol24h,
          });
        }
      },
    );
  }

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const rest = timedCheck({ id: 'okx.rest', provider: 'okx', label: 'OKX REST' }, async () => {
      const res = await this.rest('/api/v5/public/time');
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
      if (body.code !== '0') return { status: 'degraded', httpStatus: res.status, error: body.msg || 'Resposta inesperada' };
      return { httpStatus: res.status };
    });

    const ws = timedCheck({ id: 'okx.ws', provider: 'okx', label: 'OKX WebSocket' }, () =>
      firstMessage(
        this.WS,
        WS_HOSTS[this.wsIndex % WS_HOSTS.length] + '/ws/v5/public',
        JSON.stringify({ op: 'subscribe', args: [{ channel: 'tickers', instId: 'BTC-USDT' }] }),
        (d) => Array.isArray((d as { data?: unknown }).data),
        PROBE_TIMEOUT_MS,
      ),
    );

    const key = credentials?.key
      ? timedCheck({ id: 'okx.key', provider: 'okx', label: 'OKX chave de API' }, () => this.probeKey(credentials))
      : Promise.resolve(unconfiguredCheck('okx.key', 'okx', 'OKX chave de API'));

    return Promise.all([rest, ws, key]);
  }

  /**
   * Confirma a chave com o saldo da conta. A assinatura é HMAC-SHA256 em base64 de
   * timestamp ISO + método + caminho, e a OKX pede também a frase-passe da chave. As chaves
   * criadas no domínio do EEE só existem lá: se www.okx.com disser que não a conhece, tenta-se
   * my.okx.com.
   */
  private async probeKey(credentials: Credentials): Promise<Partial<CheckResult>> {
    if (!credentials.secret || !credentials.passphrase) {
      return { status: 'degraded', error: 'Falta o segredo ou a frase-passe: a chave não foi confirmada.' };
    }
    const path = '/api/v5/account/balance';
    let result: Partial<CheckResult> = { status: 'offline', error: 'Sem resposta' };
    for (const host of REST_HOSTS) {
      const timestamp = new Date().toISOString();
      const signature = await signAs(this.sign, credentials.secret, `${timestamp}GET${path}`, 'base64');
      const res = await this.fetchFn(host + path, {
        headers: {
          'OK-ACCESS-KEY': credentials.key,
          'OK-ACCESS-SIGN': signature,
          'OK-ACCESS-TIMESTAMP': timestamp,
          'OK-ACCESS-PASSPHRASE': credentials.passphrase,
        },
        signal: timeoutSignal(PROBE_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<Envelope<unknown>>;
      if (res.ok && body.code === '0') return { httpStatus: res.status };
      // 50119 = a chave não existe (aqui): pode ser uma chave do EEE.
      if (body.code === '50119') {
        result = { status: 'key_rejected', httpStatus: res.status, error: body.msg || 'A OKX não conhece a chave.' };
        continue;
      }
      // 50100 congelada, 50105 frase-passe errada, 50110 IP não autorizado, 50111 chave inválida, 50113 assinatura errada.
      if (res.status === 401 || ['50100', '50105', '50110', '50111', '50113'].includes(body.code ?? '')) {
        return { status: 'key_rejected', httpStatus: res.status, error: body.msg || 'A OKX recusou a chave.' };
      }
      if (!res.ok) return { status: 'offline', httpStatus: res.status, error: body.msg || `HTTP ${res.status}` };
      return { status: 'degraded', httpStatus: res.status, error: body.msg || `código ${body.code}` };
    }
    return result;
  }
}
