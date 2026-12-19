import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, ProviderId, Quote } from '../types';
import type { DerivativesSource } from './derivatives';
import type { DepthBook } from './depth';

/**
 * Uma fonte de mercado. O servidor e a app (no modo local) usam as mesmas: o servidor serve-as
 * pela API, a app chama-as diretamente no processo principal do Electron. Nenhuma corre no
 * browser, por isso não há problemas de CORS.
 */
export interface MarketProvider {
  readonly id: ProviderId;
  readonly name: string;
  /** Precisa de credenciais para os dados de mercado? (Para ordens, todas precisam.) */
  readonly needsKey: boolean;

  symbols(): Promise<MarketSymbol[]>;
  bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock>;
  /**
   * Velas em tempo real: `onBar` com a vela atual sempre que muda, e com a nova quando começa
   * outro período. `onResync` depois de uma ligação perdida (o gráfico volta a pedir as que faltam).
   */
  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void;
  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void;
  /**
   * O livro de ordens (L2) em tempo real: os `levels` melhores níveis de cada lado, no máximo 4
   * vezes por segundo. Só as bolsas que o têm (Binance, Bybit, OKX, Coinbase).
   */
  subscribeDepth?(symbol: string, levels: number, onBook: (book: DepthBook) => void): () => void;
  /** As verificações desta fonte para a página de estado (pedidos pequenos, com tempo limite). */
  probe(credentials?: Credentials | null): Promise<CheckResult[]>;
  /**
   * Este símbolo é desta fonte, mesmo que não esteja na lista? (Os que têm o prefixo da bolsa,
   * por exemplo BYBIT:ADAUSDT.) O `Market` usa-o para os símbolos que não conhece.
   */
  owns?(symbol: string): boolean;
  /** As credenciais guardadas mudaram (as fontes com conta voltam a entrar). */
  credentialsChanged?(): void;
  /**
   * As definições da fonte mudaram (valores completos, já validados): passa a usá-las, esquece
   * as velas que tinha feito com as antigas e avisa os gráficos abertos com `onResync`.
   */
  settingsChanged?(values: Record<string, string>): void;
  /** Funding, posições em aberto e liquidações dos perpétuos (só nas bolsas que os têm). */
  readonly derivatives?: DerivativesSource;
  /** Liberta ligações e temporizadores. */
  close?(): void;
}

/**
 * Uma cache persistente para listas que demoram a carregar (a do Eastmoney leva minutos): o
 * servidor e a app guardam-nas em disco e a fonte começa com a última boa ao arrancar.
 */
export interface ListCache {
  read(key: string): Promise<{ at: number; data: unknown } | null>;
  write(key: string, data: unknown, at: number): Promise<void>;
}

export const PROBE_TIMEOUT_MS = 8000;

/** Mede o tempo de uma verificação e transforma erros em `offline`. */
export async function timedCheck(
  base: Omit<CheckResult, 'status' | 'latencyMs' | 'checkedAt'>,
  run: () => Promise<Partial<CheckResult> | void>,
): Promise<CheckResult> {
  const started = Date.now();
  try {
    const extra = (await run()) ?? {};
    return {
      ...base,
      status: 'online',
      latencyMs: Date.now() - started,
      checkedAt: new Date().toISOString(),
      ...extra,
    };
  } catch (error) {
    return {
      ...base,
      status: 'offline',
      latencyMs: null,
      error: error instanceof Error ? error.message : String(error),
      checkedAt: new Date().toISOString(),
    };
  }
}

/** Um `AbortSignal` que dispara ao fim de `ms` ou quando `parent` dispara. */
export function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Sem resposta em ${ms / 1000} s`)), ms);
  const onAbort = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', onAbort, { once: true });
  controller.signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
    { once: true },
  );
  return controller.signal;
}

/** Espera `ms` (entre páginas de histórico, para respeitar os limites das APIs). */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Tira o prefixo da bolsa (BYBIT:BTCUSDT → BTCUSDT); sem prefixo, devolve o símbolo como está. */
export function stripPrefix(symbol: string, prefix: string): string {
  return symbol.startsWith(prefix) ? symbol.slice(prefix.length) : symbol;
}

/** Em que codificação vem a assinatura: a Binance e a Bybit querem hex, a OKX base64. */
export type SignEncoding = 'hex' | 'base64';

/**
 * Assina pedidos com HMAC-SHA256. O Node e o Electron passam o `crypto` deles; um `sign` antigo,
 * com só dois argumentos e sempre em hex, continua a servir (ver `signAs`).
 */
export type Signer = (secret: string, payload: string, encoding?: SignEncoding) => Promise<string>;

const utf8 = (s: string) => new TextEncoder().encode(s);
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** HMAC-SHA256 pelo WebCrypto (existe no Node 22 e no Electron): o `sign` por omissão. */
export const webCryptoSign: Signer = async (secret, payload, encoding = 'hex') => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Não há WebCrypto para assinar o pedido.');
  const key = await subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await subtle.sign('HMAC', key, utf8(payload)));
  return encoding === 'base64' ? toBase64(signature) : toHex(signature);
};

/**
 * Assina na codificação pedida. Se o `sign` injetado for dos antigos e devolver hex quando se
 * pediu base64, converte-se aqui (64 caracteres hex = os 32 bytes do HMAC-SHA256).
 */
export async function signAs(sign: Signer, secret: string, payload: string, encoding: SignEncoding): Promise<string> {
  const out = await sign(secret, payload, encoding);
  if (encoding === 'base64' && /^[0-9a-f]{64}$/i.test(out)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) bytes[i] = parseInt(out.slice(i * 2, i * 2 + 2), 16);
    return toBase64(bytes);
  }
  return out;
}

/** Uma verificação que não se fez por faltar a chave. */
export function unconfiguredCheck(id: string, provider: CheckResult['provider'], label: string, optional = false): CheckResult {
  return { id, provider, label, status: 'unconfigured', latencyMs: null, ...(optional && { optional }), checkedAt: new Date().toISOString() };
}

/** Quantas casas decimais tem um passo de preço ("0.00001" → 5). */
export function decimalsOf(step: string | undefined, fallback = 2): number {
  if (!step) return fallback;
  const n = Number(step);
  if (!(n > 0)) return fallback;
  const dot = step.indexOf('.');
  if (dot < 0) return 0;
  return step.slice(dot + 1).replace(/0+$/, '').length;
}
