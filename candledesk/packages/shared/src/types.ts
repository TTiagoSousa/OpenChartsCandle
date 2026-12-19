/**
 * As formas de dados que andam entre o servidor, o admin e a app. As de mercado são as
 * mesmas da biblioteca (OpenChartsCandle): a app passa-as ao gráfico sem conversões.
 */

export interface Bar {
  /** Início da vela, segundos UTC. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Quote {
  symbol: string;
  last: number;
  change: number;
  changePct: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
}

/** Os ids das fontes de mercado. */
export type ProviderId =
  | 'simulator'
  | 'binance'
  | 'bybit'
  | 'okx'
  | 'coinbase'
  | 'yahoo'
  | 'mexc'
  | 'bitget'
  | 'bitstamp'
  | 'hyperliquid'
  | 'eastmoney'
  | 'tqsdk'
  | 'oanda'
  | 'biquote';

export interface MarketSymbol {
  symbol: string;
  precision: number;
  name?: string;
  exchange?: string;
  type?: string;
  currency?: string;
  /** O fuso horário da bolsa (IANA, por exemplo America/New_York). */
  timezone?: string;
  /** De que fonte vem. */
  provider: ProviderId;
}

/** Um bloco de histórico: as velas mais recentes antes de `to`, das mais antigas para as mais novas. */
export interface BarsBlock {
  bars: Bar[];
  /** Não há nada mais antigo: o gráfico deixa de pedir. */
  noMore: boolean;
}

export interface BarsQuery {
  symbol: string;
  /** Duração da vela, em segundos (60 = 1 minuto). */
  tf: number;
  /** Limite superior exclusivo, segundos UTC. */
  to: number;
  countBack: number;
}

/** O estado de uma verificação de uma API. */
export type CheckStatus = 'online' | 'degraded' | 'offline' | 'key_rejected' | 'unconfigured' | 'disabled';

export interface CheckResult {
  /** Identifica a verificação, por exemplo "binance.rest". */
  id: string;
  provider: ProviderId | 'database' | 'server';
  label: string;
  status: CheckStatus;
  latencyMs: number | null;
  httpStatus?: number | null;
  error?: string | null;
  /** Uma chave que não é precisa para os dados (só valida a conta): sem ela, a fonte funciona na mesma. */
  optional?: boolean;
  checkedAt: string;
}

/** As credenciais de uma fonte (as que a fonte pede: chave, segredo, frase…). */
export interface Credentials {
  key: string;
  secret?: string;
  passphrase?: string;
}

/** O que o servidor e a app mostram de uma credencial guardada: nunca o valor. */
export interface CredentialInfo {
  provider: ProviderId;
  label: string;
  /** Os últimos 4 caracteres da chave. */
  keyHint: string;
  hasSecret: boolean;
  hasPassphrase: boolean;
  updatedAt: string;
}

/** O que chega pelos fluxos em tempo real (SSE do servidor, ou IPC na app). */
export type StreamEvent = { type: 'bar'; bar: Bar } | { type: 'quote'; quote: Quote } | { type: 'resync' };
