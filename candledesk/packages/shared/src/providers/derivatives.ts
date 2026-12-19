// Baseado no OpenBar (MIT): github.com/margbug01/OpenBar, work/market/derivs.go, perp.go (Funding),
// bybit.go, bitget.go, hyperliquid.go e mexcperp.go
import type { ProviderId } from '../types';
import { HttpError, requestJson, type FetchFn } from './http';
import { PROBE_TIMEOUT_MS, stripPrefix, timeoutSignal } from './provider';
import { reconnectingSocket } from './socket';

/**
 * Os dados dos perpétuos que não são velas: a taxa de financiamento (funding), as posições em
 * aberto (open interest) e as liquidações em tempo real. Cada bolsa com perpétuos tem a sua
 * fonte (`DerivativesSource`), pendurada no `MarketProvider` em `derivatives`; o `Market`
 * encontra-a pelo símbolo (`derivativesFor`) e o `DerivativesHub` junta tudo com caches curtas,
 * para dez janelas a olhar para o mesmo perpétuo não fazerem dez pedidos à bolsa.
 *
 * Só dados públicos: nenhum pedido aqui leva chave.
 */

/** Os períodos do histórico das posições em aberto (os da Binance; as outras bolsas usam um subconjunto). */
export type OpenInterestPeriod = '5m' | '15m' | '30m' | '1h' | '4h' | '1d';
export const OPEN_INTEREST_PERIODS: OpenInterestPeriod[] = ['5m', '15m', '30m', '1h', '4h', '1d'];

/** O funding de um perpétuo agora. */
export interface FundingInfo {
  symbol: string;
  /** A taxa do período atual (0.0001 = 0,01 %). */
  rate: number;
  /** Quando se liquida (ms desde 1970); null se a bolsa não disser. */
  nextFundingTime: number | null;
  /** De quantas em quantas horas se liquida. */
  intervalHours: number;
  markPrice: number | null;
  indexPrice: number | null;
  /** Quando se leu (ms). */
  time: number;
}

/** Uma taxa de funding já liquidada. */
export interface FundingPoint {
  time: number;
  rate: number;
}

/** As posições em aberto num instante: na moeda base e, quando se sabe, em valor (na cotação). */
export interface OpenInterestPoint {
  time: number;
  openInterest: number;
  value: number | null;
}

/** Uma liquidação. `side` é o lado da posição liquidada: 'long' quando a bolsa vendeu uma compra. */
export interface Liquidation {
  symbol: string;
  time: number;
  side: 'long' | 'short';
  price: number;
  /** Na moeda base. */
  quantity: number;
  /** price × quantity. */
  value: number;
}

/** O que uma fonte sabe fazer além do funding e das posições em aberto atuais. */
export interface DerivativesFeatures {
  fundingHistory: boolean;
  /** Os períodos do histórico das posições em aberto (vazio = não há histórico). */
  openInterestHistory: OpenInterestPeriod[];
  liquidations: boolean;
}

/** Os dados de derivados de uma bolsa. */
export interface DerivativesSource {
  readonly features: DerivativesFeatures;
  funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo>;
  /** As últimas `limit` taxas liquidadas, da mais antiga para a mais recente. */
  fundingHistory?(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]>;
  openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint>;
  /** Até `limit` amostras, um período de distância, da mais antiga para a mais recente. */
  openInterestHistory?(symbol: string, period: OpenInterestPeriod, limit: number, signal?: AbortSignal): Promise<OpenInterestPoint[]>;
  subscribeLiquidations?(symbol: string, onLiquidation: (l: Liquidation) => void): () => void;
}

/** Tudo o que o painel precisa de uma vez. Um erro numa parte não tira a outra. */
export interface DerivativesSnapshot {
  symbol: string;
  /** false: não é um perpétuo, ou a bolsa não tem estes dados (ex.: Bitstamp). */
  supported: boolean;
  provider: ProviderId | null;
  funding: FundingInfo | null;
  openInterest: OpenInterestPoint | null;
  errors: { funding?: string; openInterest?: string };
  features: DerivativesFeatures;
}

/** O que passa nos fluxos de liquidações (IPC e SSE). */
export type DerivativesEvent = { type: 'liquidation'; liquidation: Liquidation };

export const NO_DERIVATIVES: DerivativesFeatures = { fundingHistory: false, openInterestHistory: [], liquidations: false };

/** É um perpétuo? (BTCUSDT.P, BYBIT:BTCUSDT.P, OKX:BTC-USDT-SWAP, HYPERLIQUID:BTCUSDC.P.) */
export const isPerpetual = (symbol: string): boolean => {
  const s = symbol.toUpperCase();
  return s.endsWith('.P') || s.endsWith('-SWAP');
};

/** A taxa de um período levada a um ano (sem juros compostos), como no TradingView. */
export const annualizedFunding = (rate: number, intervalHours: number): number =>
  intervalHours > 0 ? rate * (24 / intervalHours) * 365 : 0;

// ---------------------------------------------------------------- ajudas

export interface DerivativesOptions {
  fetch?: FetchFn;
  WebSocket?: typeof WebSocket;
}

const HOUR = 3_600_000;
const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const numOrNull = (v: unknown): number | null => {
  const n = num(v);
  return Number.isFinite(n) ? n : null;
};
/** O primeiro número positivo da lista (os campos vazios ou a zero saltam-se). */
const firstPositive = (...values: unknown[]): number => {
  for (const v of values) {
    const n = num(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return NaN;
};
const must = (n: number, what: string): number => {
  if (!Number.isFinite(n)) throw new Error(`Resposta inesperada: ${what}`);
  return n;
};
const byTime = <T extends { time: number }>(rows: T[]): T[] => rows.sort((a, b) => a.time - b.time);
const nextHour = (now = Date.now()) => Math.floor(now / HOUR) * HOUR + HOUR;
const clampLimit = (n: number, max: number) => Math.max(1, Math.min(max, Math.floor(n) || max));

/** Guarda as respostas (as promessas) durante `ms`: duas perguntas seguidas fazem um só pedido. */
class Memo {
  private entries = new Map<string, { at: number; value: Promise<unknown> }>();
  constructor(private readonly ms: number) {}
  get<T>(key: string, load: () => Promise<T>, ms = this.ms): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && now - hit.at < ms) return hit.value as Promise<T>;
    const value = load();
    this.entries.set(key, { at: now, value });
    // Um erro não fica guardado: a próxima pergunta tenta outra vez.
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    if (this.entries.size > 500) this.entries.delete(this.entries.keys().next().value as string);
    return value;
  }
}

abstract class Base {
  protected readonly fetchFn: FetchFn;
  protected readonly WS: typeof WebSocket;
  protected readonly memo = new Memo(2000);

  constructor(options: DerivativesOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args: Parameters<FetchFn>) => fetch(...args));
    this.WS = options.WebSocket ?? WebSocket;
  }

  /** GET com o tempo limite e os descansos de `requestJson`. Com vários hosts, passa ao seguinte se um falhar sem ser por limite. */
  protected async get<T>(hosts: string | string[], path: string, signal?: AbortSignal): Promise<T> {
    const list = Array.isArray(hosts) ? hosts : [hosts];
    let lastError: unknown;
    for (const host of list) {
      try {
        return await requestJson<T>(host + path, { fetch: this.fetchFn, signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal) });
      } catch (err) {
        if (signal?.aborted) throw err;
        // Um pedido errado ou um limite: o outro host diria o mesmo.
        if (err instanceof HttpError && (err.throttled || (err.status >= 400 && err.status < 500 && err.status !== 451))) throw err;
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

// ---------------------------------------------------------------- Binance

const BINANCE_REST = 'https://fapi.binance.com';
const BINANCE_WS = 'wss://fstream.binance.com/market';
const binanceCode = (symbol: string) => (symbol.toUpperCase().endsWith('.P') ? symbol.slice(0, -2) : symbol).toUpperCase();

/** Uma mensagem do stream forceOrder da Binance → liquidação (null se não for uma). */
export function parseBinanceForceOrder(data: unknown, symbol: string): Liquidation | null {
  const m = data as { e?: string; o?: Record<string, unknown> };
  const o = m?.o;
  if (m?.e !== 'forceOrder' || !o || !o.s || !o.T) return null;
  const price = firstPositive(o.ap, o.p);
  const quantity = firstPositive(o.z, o.q);
  if (!Number.isFinite(price) || !Number.isFinite(quantity)) return null;
  return { symbol, time: Number(o.T), side: o.S === 'SELL' ? 'long' : 'short', price, quantity, value: price * quantity };
}

/** Os perpétuos USDⓈ-M da Binance (fapi.binance.com). */
export class BinanceDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: OPEN_INTEREST_PERIODS, liquidations: true };
  private hoursMemo = new Memo(HOUR);

  /** De quantas em quantas horas: a Binance só lista em /fundingInfo os que não são de 8 h. */
  private async hours(code: string, signal?: AbortSignal): Promise<number> {
    try {
      const rows = await this.hoursMemo.get('info', () =>
        this.get<{ symbol: string; fundingIntervalHours?: number }[]>(BINANCE_REST, '/fapi/v1/fundingInfo', signal),
      );
      const row = Array.isArray(rows) ? rows.find((r) => r.symbol === code) : undefined;
      return row?.fundingIntervalHours && row.fundingIntervalHours > 0 ? row.fundingIntervalHours : 8;
    } catch {
      return 8;
    }
  }

  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const code = binanceCode(symbol);
    const [r, hours] = await Promise.all([
      this.get<{ markPrice?: string; indexPrice?: string; lastFundingRate?: string; nextFundingTime?: number; time?: number }>(
        BINANCE_REST,
        `/fapi/v1/premiumIndex?symbol=${encodeURIComponent(code)}`,
        signal,
      ),
      this.hours(code, signal),
    ]);
    return {
      symbol,
      rate: must(num(r.lastFundingRate), 'taxa de funding da Binance'),
      nextFundingTime: r.nextFundingTime || null,
      intervalHours: hours,
      markPrice: numOrNull(r.markPrice),
      indexPrice: numOrNull(r.indexPrice),
      time: r.time || Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const rows = await this.get<{ fundingTime: number; fundingRate: string }[]>(
      BINANCE_REST,
      `/fapi/v1/fundingRate?symbol=${encodeURIComponent(binanceCode(symbol))}&limit=${clampLimit(limit, 1000)}`,
      signal,
    );
    return byTime((Array.isArray(rows) ? rows : []).map((r) => ({ time: Number(r.fundingTime), rate: num(r.fundingRate) })).filter((p) => Number.isFinite(p.rate)));
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const r = await this.get<{ openInterest?: string; time?: number }>(BINANCE_REST, `/fapi/v1/openInterest?symbol=${encodeURIComponent(binanceCode(symbol))}`, signal);
    return { time: r.time || Date.now(), openInterest: must(num(r.openInterest), 'posições em aberto da Binance'), value: null };
  }

  /** /futures/data/openInterestHist: só os últimos 30 dias, até 500 amostras. */
  async openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number, signal?: AbortSignal): Promise<OpenInterestPoint[]> {
    const q = new URLSearchParams({ symbol: binanceCode(symbol), period, limit: String(clampLimit(limit, 500)) });
    const rows = await this.get<{ sumOpenInterest: string; sumOpenInterestValue: string; timestamp: number }[]>(BINANCE_REST, `/futures/data/openInterestHist?${q}`, signal);
    return byTime(
      (Array.isArray(rows) ? rows : [])
        .map((r) => ({ time: Number(r.timestamp), openInterest: num(r.sumOpenInterest), value: numOrNull(r.sumOpenInterestValue) }))
        .filter((p) => p.openInterest > 0),
    );
  }

  /** A Binance manda no máximo uma por segundo (a maior), e nada enquanto não houver. */
  subscribeLiquidations(symbol: string, onLiquidation: (l: Liquidation) => void): () => void {
    return reconnectingSocket({
      WS: this.WS,
      url: () => `${BINANCE_WS}/ws/${binanceCode(symbol).toLowerCase()}@forceOrder`,
      onMessage: (data) => {
        const l = parseBinanceForceOrder(data, symbol);
        if (l) onLiquidation(l);
      },
    });
  }
}

// ---------------------------------------------------------------- Bybit

const BYBIT_REST = ['https://api.bybit.com', 'https://api.bytick.com'];
const BYBIT_WS = ['wss://stream.bybit.com/v5/public/linear', 'wss://stream.bytick.com/v5/public/linear'];
const bybitCode = (symbol: string) => {
  const s = stripPrefix(symbol, 'BYBIT:').toUpperCase();
  return s.endsWith('.P') ? s.slice(0, -2) : s;
};
const BYBIT_INTERVAL: Partial<Record<OpenInterestPeriod, string>> = { '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1d' };

interface BybitTicker {
  markPrice?: string;
  indexPrice?: string;
  fundingRate?: string;
  nextFundingTime?: string;
  fundingIntervalHour?: string;
  openInterest?: string;
  openInterestValue?: string;
  /** Um só lado: a Bybit passou a somar os dois em openInterest. */
  singleOpenInterest?: string;
  singleOpenInterestValue?: string;
}

/** Uma mensagem do tópico allLiquidation da Bybit → liquidações. Na Bybit, S = Buy é uma compra liquidada. */
export function parseBybitLiquidations(data: unknown, symbol: string): Liquidation[] {
  const m = data as { topic?: string; data?: { T?: number; s?: string; S?: string; v?: string; p?: string }[] };
  if (!m?.topic?.startsWith('allLiquidation.') || !Array.isArray(m.data)) return [];
  const out: Liquidation[] = [];
  for (const d of m.data) {
    const price = num(d.p);
    const quantity = num(d.v);
    if (!(price > 0) || !(quantity > 0) || !d.T) continue;
    out.push({ symbol, time: Number(d.T), side: d.S === 'Buy' ? 'long' : 'short', price, quantity, value: price * quantity });
  }
  return out;
}

/** Os perpétuos lineares da Bybit (categoria linear da API v5). */
export class BybitDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: OPEN_INTEREST_PERIODS, liquidations: true };
  private wsIndex = 0;

  /** GET que desembrulha { retCode, retMsg, result }. */
  private async v5<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await this.get<{ retCode?: number; retMsg?: string; result?: T }>(BYBIT_REST, path, signal);
    if (body.retCode !== 0 || !body.result) throw new Error(`Bybit: ${body.retCode ?? ''} ${body.retMsg ?? 'resposta inesperada'}`.trim());
    return body.result;
  }

  /** O ticker serve o funding e as posições em aberto: um pedido para os dois. */
  private ticker(code: string, signal?: AbortSignal): Promise<BybitTicker> {
    return this.memo.get(`t|${code}`, async () => {
      const r = await this.v5<{ list?: BybitTicker[] }>(`/v5/market/tickers?category=linear&symbol=${encodeURIComponent(code)}`, signal);
      const t = r.list?.[0];
      if (!t) throw new Error(`Bybit: sem ticker para ${code}`);
      return t;
    });
  }

  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const t = await this.ticker(bybitCode(symbol), signal);
    const hours = num(t.fundingIntervalHour);
    return {
      symbol,
      rate: must(num(t.fundingRate), 'taxa de funding da Bybit'),
      nextFundingTime: numOrNull(t.nextFundingTime) || null,
      intervalHours: hours > 0 ? hours : 8,
      markPrice: numOrNull(t.markPrice),
      indexPrice: numOrNull(t.indexPrice),
      time: Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const r = await this.v5<{ list?: { fundingRate: string; fundingRateTimestamp: string }[] }>(
      `/v5/market/funding/history?category=linear&symbol=${encodeURIComponent(bybitCode(symbol))}&limit=${clampLimit(limit, 200)}`,
      signal,
    );
    return byTime((r.list ?? []).map((x) => ({ time: Number(x.fundingRateTimestamp), rate: num(x.fundingRate) })).filter((p) => Number.isFinite(p.rate)));
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const t = await this.ticker(bybitCode(symbol), signal);
    return {
      time: Date.now(),
      openInterest: must(firstPositive(t.singleOpenInterest, t.openInterest), 'posições em aberto da Bybit'),
      value: numOrNull(t.singleOpenInterestValue ?? t.openInterestValue),
    };
  }

  async openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number, signal?: AbortSignal): Promise<OpenInterestPoint[]> {
    const interval = BYBIT_INTERVAL[period];
    if (!interval) throw new Error(`Período não suportado pela Bybit: ${period}`);
    const r = await this.v5<{ list?: { openInterest: string; singleOpenInterest?: string; timestamp: string }[] }>(
      `/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(bybitCode(symbol))}&intervalTime=${interval}&limit=${clampLimit(limit, 200)}`,
      signal,
    );
    return byTime(
      (r.list ?? [])
        .map((x) => ({ time: Number(x.timestamp), openInterest: firstPositive(x.singleOpenInterest, x.openInterest), value: null }))
        .filter((p) => p.openInterest > 0),
    );
  }

  subscribeLiquidations(symbol: string, onLiquidation: (l: Liquidation) => void): () => void {
    const topic = `allLiquidation.${bybitCode(symbol)}`;
    return reconnectingSocket({
      WS: this.WS,
      url: () => BYBIT_WS[this.wsIndex % BYBIT_WS.length],
      onOpen: (send) => send(JSON.stringify({ op: 'subscribe', args: [topic] })),
      onMessage: (data) => parseBybitLiquidations(data, symbol).forEach(onLiquidation),
      onFailover: () => this.wsIndex++,
      ping: { everyMs: 20_000, payload: JSON.stringify({ op: 'ping' }) },
    });
  }
}

// ---------------------------------------------------------------- OKX

const OKX_REST = ['https://www.okx.com', 'https://my.okx.com'];
/** Na porta 443: a OKX avisa que a 8443 vai deixar de servir. */
const OKX_WS = ['wss://ws.okx.com/ws/v5/public', 'wss://wseea.okx.com/ws/v5/public'];
const okxInst = (symbol: string) => stripPrefix(symbol, 'OKX:').toUpperCase();
const OKX_PERIOD: Partial<Record<OpenInterestPeriod, string>> = { '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };

/** Uma mensagem do canal liquidation-orders da OKX → as liquidações deste instId (`sz` em contratos). */
export function parseOkxLiquidations(data: unknown, instId: string, symbol: string, contractValue: number): Liquidation[] {
  const m = data as { arg?: { channel?: string }; data?: { instId?: string; details?: { side?: string; posSide?: string; bkPx?: string; sz?: string; ts?: string }[] }[] };
  if (m?.arg?.channel !== 'liquidation-orders' || !Array.isArray(m.data)) return [];
  const out: Liquidation[] = [];
  for (const row of m.data) {
    if (row.instId !== instId) continue;
    for (const d of row.details ?? []) {
      const price = num(d.bkPx);
      const quantity = num(d.sz) * contractValue;
      if (!(price > 0) || !(quantity > 0)) continue;
      // Em modo líquido (posSide "net") a ordem de venda fecha uma compra.
      const side = d.posSide === 'long' || d.posSide === 'short' ? d.posSide : d.side === 'sell' ? 'long' : 'short';
      out.push({ symbol, time: Number(d.ts) || Date.now(), side, price, quantity, value: price * quantity });
    }
  }
  return out;
}

/** Os perpétuos da OKX (instType SWAP). */
export class OkxDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: OPEN_INTEREST_PERIODS, liquidations: true };
  private ctMemo = new Memo(6 * HOUR);
  private wsIndex = 0;

  /** GET que desembrulha { code: "0", msg, data }. */
  private async v5<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await this.get<{ code?: string; msg?: string; data?: T }>(OKX_REST, path, signal);
    if (body.code !== '0' || body.data === undefined) throw new Error(`OKX: ${body.code ?? ''} ${body.msg ?? 'resposta inesperada'}`.trim());
    return body.data;
  }

  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const [r] = await this.v5<{ fundingRate?: string; fundingTime?: string; prevFundingTime?: string; nextFundingTime?: string }[]>(
      `/api/v5/public/funding-rate?instId=${encodeURIComponent(okxInst(symbol))}`,
      signal,
    );
    if (!r) throw new Error('OKX: sem funding');
    // fundingTime é a próxima liquidação; o intervalo é a distância à anterior (ou à seguinte).
    const next = num(r.fundingTime);
    const span = next - num(r.prevFundingTime) || num(r.nextFundingTime) - next;
    return {
      symbol,
      rate: must(num(r.fundingRate), 'taxa de funding da OKX'),
      nextFundingTime: next > 0 ? next : null,
      intervalHours: span > 0 ? Math.round(span / HOUR) : 8,
      markPrice: null,
      indexPrice: null,
      time: Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const rows = await this.v5<{ fundingRate?: string; realizedRate?: string; fundingTime: string }[]>(
      `/api/v5/public/funding-rate-history?instId=${encodeURIComponent(okxInst(symbol))}&limit=${clampLimit(limit, 100)}`,
      signal,
    );
    return byTime(rows.map((r) => ({ time: Number(r.fundingTime), rate: num(r.realizedRate || r.fundingRate) })).filter((p) => Number.isFinite(p.rate)));
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const [r] = await this.v5<{ oiCcy?: string; oiUsd?: string; ts?: string }[]>(
      `/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(okxInst(symbol))}`,
      signal,
    );
    if (!r) throw new Error('OKX: sem posições em aberto');
    return { time: Number(r.ts) || Date.now(), openInterest: must(num(r.oiCcy), 'posições em aberto da OKX'), value: numOrNull(r.oiUsd) };
  }

  /** Pelas estatísticas (rubik): [ts, oi em contratos, oi na moeda, oi em USD], do mais recente para o mais antigo. */
  async openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number, signal?: AbortSignal): Promise<OpenInterestPoint[]> {
    const p = OKX_PERIOD[period];
    if (!p) throw new Error(`Período não suportado pela OKX: ${period}`);
    const rows = await this.v5<string[][]>(
      `/api/v5/rubik/stat/contracts/open-interest-history?instId=${encodeURIComponent(okxInst(symbol))}&period=${p}&limit=${clampLimit(limit, 100)}`,
      signal,
    );
    return byTime(rows.map((r) => ({ time: Number(r[0]), openInterest: num(r[2]), value: numOrNull(r[3]) })).filter((x) => x.openInterest > 0));
  }

  /** O tamanho de um contrato na moeda base (BTC-USDT-SWAP → 0.01). */
  private contractValue(instId: string): Promise<number> {
    return this.ctMemo.get(instId, async () => {
      const [r] = await this.v5<{ ctVal?: string }[]>(`/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(instId)}`);
      return must(num(r?.ctVal), 'tamanho do contrato da OKX');
    });
  }

  /** O canal liquidation-orders traz as de todos os perpétuos: ficam só as deste. */
  subscribeLiquidations(symbol: string, onLiquidation: (l: Liquidation) => void): () => void {
    const instId = okxInst(symbol);
    let ct = 0;
    let stopped = false;
    let stop: (() => void) | null = null;
    void this.contractValue(instId).then(
      (v) => {
        if (stopped) return;
        ct = v;
        stop = reconnectingSocket({
          WS: this.WS,
          url: () => OKX_WS[this.wsIndex % OKX_WS.length],
          onOpen: (send) => send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] })),
          onMessage: (data) => parseOkxLiquidations(data, instId, symbol, ct).forEach(onLiquidation),
          onFailover: () => this.wsIndex++,
          ping: { everyMs: 20_000, payload: 'ping' },
        });
      },
      () => undefined,
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }
}

// ---------------------------------------------------------------- Bitget

const BITGET_REST = 'https://api.bitget.com/api/v2';
const BITGET_PRODUCT = 'USDT-FUTURES';
const bitgetCode = (symbol: string) => {
  const s = stripPrefix(symbol, 'BITGET:').toUpperCase();
  return s.endsWith('.P') ? s.slice(0, -2) : s;
};

/** Os perpétuos USDT da Bitget. Sem histórico público das posições em aberto nem liquidações. */
export class BitgetDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: [], liquidations: false };

  private async v2<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await this.get<{ code?: string; msg?: string; data?: T }>(BITGET_REST, path, signal);
    if (body.code !== '00000' || body.data === undefined) throw new Error(`Bitget: ${body.code ?? ''} ${body.msg ?? 'resposta inesperada'}`.trim());
    return body.data;
  }

  private q(symbol: string, extra = '') {
    return `symbol=${encodeURIComponent(bitgetCode(symbol))}&productType=${BITGET_PRODUCT}${extra}`;
  }

  /** O OpenBar junta /current-fund-rate (taxa, hora, intervalo) e o ticker (marca e índice). */
  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const [rates, ticks] = await Promise.all([
      this.v2<{ fundingRate?: string; fundingRateInterval?: string; nextUpdate?: string }[]>(`/mix/market/current-fund-rate?${this.q(symbol)}`, signal),
      this.v2<{ markPrice?: string; indexPrice?: string }[]>(`/mix/market/ticker?${this.q(symbol)}`, signal).catch(() => []),
    ]);
    const r = rates[0];
    if (!r) throw new Error('Bitget: sem funding');
    const hours = num(r.fundingRateInterval);
    return {
      symbol,
      rate: must(num(r.fundingRate), 'taxa de funding da Bitget'),
      nextFundingTime: numOrNull(r.nextUpdate) || null,
      intervalHours: hours > 0 ? hours : 8,
      markPrice: numOrNull(ticks[0]?.markPrice),
      indexPrice: numOrNull(ticks[0]?.indexPrice),
      time: Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const rows = await this.v2<{ fundingRate: string; fundingTime: string }[]>(`/mix/market/history-fund-rate?${this.q(symbol, `&pageSize=${clampLimit(limit, 100)}`)}`, signal);
    return byTime(rows.map((r) => ({ time: Number(r.fundingTime), rate: num(r.fundingRate) })).filter((p) => Number.isFinite(p.rate)));
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const r = await this.v2<{ openInterestList?: { symbol: string; size: string }[]; ts?: string }>(`/mix/market/open-interest?${this.q(symbol)}`, signal);
    const row = r.openInterestList?.find((x) => x.symbol === bitgetCode(symbol)) ?? r.openInterestList?.[0];
    return { time: Number(r.ts) || Date.now(), openInterest: must(num(row?.size), 'posições em aberto da Bitget'), value: null };
  }
}

// ---------------------------------------------------------------- MEXC

const MEXC_REST = 'https://contract.mexc.com/api/v1/contract';
/** MEXC:BTCUSDT.P → BTC_USDT. */
const mexcContract = (symbol: string) => {
  let s = stripPrefix(symbol, 'MEXC:').toUpperCase();
  if (s.endsWith('.P')) s = s.slice(0, -2);
  return s.endsWith('USDT') && !s.includes('_') ? `${s.slice(0, -4)}_USDT` : s;
};

/** Os perpétuos USDT da MEXC. As posições em aberto vêm em contratos: convertem-se com o tamanho do contrato. */
export class MexcDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: [], liquidations: false };
  private sizeMemo = new Memo(6 * HOUR);

  /** GET que desembrulha { success, code, data }. */
  private async call<T>(path: string, signal?: AbortSignal): Promise<T> {
    const body = await this.get<{ success?: boolean; code?: number; message?: string; data?: T }>(MEXC_REST, path, signal);
    if (!body.success || body.data === undefined) throw new Error(`MEXC: ${body.code ?? ''} ${body.message ?? 'resposta inesperada'}`.trim());
    return body.data;
  }

  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const r = await this.call<{ fundingRate?: number; collectCycle?: number; nextSettleTime?: number; fairPrice?: number; idxPrice?: number; timestamp?: number }>(
      `/funding_rate/${encodeURIComponent(mexcContract(symbol))}`,
      signal,
    );
    return {
      symbol,
      rate: must(num(r.fundingRate), 'taxa de funding da MEXC'),
      nextFundingTime: r.nextSettleTime || null,
      intervalHours: r.collectCycle && r.collectCycle > 0 ? r.collectCycle : 8,
      markPrice: numOrNull(r.fairPrice),
      indexPrice: numOrNull(r.idxPrice),
      time: r.timestamp || Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const r = await this.call<{ resultList?: { fundingRate: number; settleTime: number }[] }>(
      `/funding_rate/history?symbol=${encodeURIComponent(mexcContract(symbol))}&page_num=1&page_size=${clampLimit(limit, 100)}`,
      signal,
    );
    return byTime((r.resultList ?? []).map((x) => ({ time: Number(x.settleTime), rate: num(x.fundingRate) })).filter((p) => Number.isFinite(p.rate)));
  }

  private contractSize(contract: string, signal?: AbortSignal): Promise<number> {
    return this.sizeMemo.get(contract, async () => {
      const d = await this.call<{ contractSize?: number }>(`/detail?symbol=${encodeURIComponent(contract)}`, signal);
      return must(num(d.contractSize), 'tamanho do contrato da MEXC');
    });
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const contract = mexcContract(symbol);
    const [t, size] = await Promise.all([
      this.call<{ holdVol?: number; fairPrice?: number; timestamp?: number }>(`/ticker?symbol=${encodeURIComponent(contract)}`, signal),
      this.contractSize(contract, signal),
    ]);
    const oi = must(num(t.holdVol), 'posições em aberto da MEXC') * size;
    const fair = num(t.fairPrice);
    return { time: t.timestamp || Date.now(), openInterest: oi, value: fair > 0 ? oi * fair : null };
  }
}

// ---------------------------------------------------------------- Hyperliquid

const HYPERLIQUID_INFO = 'https://api.hyperliquid.xyz/info';
/** HYPERLIQUID:BTCUSDC.P → BTC; HYPERLIQUID:xyz:XYZ100USDC.P → xyz:XYZ100 (sem mexer nas maiúsculas). */
const hyperliquidCoinOf = (symbol: string) => {
  let c = stripPrefix(symbol, 'HYPERLIQUID:');
  if (c.endsWith('.P')) c = c.slice(0, -2);
  if (c.endsWith('USDC')) c = c.slice(0, -4);
  return c;
};

interface HyperliquidCtx {
  funding?: string;
  openInterest?: string;
  markPx?: string;
  midPx?: string | null;
  oraclePx?: string;
}

/** Os perpétuos da Hyperliquid (e dos dex HIP-3). O funding liquida-se de hora a hora, à hora certa. */
export class HyperliquidDerivatives extends Base implements DerivativesSource {
  readonly features: DerivativesFeatures = { fundingHistory: true, openInterestHistory: [], liquidations: false };

  private info<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return requestJson<T>(HYPERLIQUID_INFO, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: timeoutSignal(PROBE_TIMEOUT_MS * 2, signal),
      fetch: this.fetchFn,
    });
  }

  /** O contexto do ativo no metaAndAssetCtxs do dex dele (o funding e as posições em aberto vêm do mesmo pedido). */
  private ctx(symbol: string, signal?: AbortSignal): Promise<HyperliquidCtx> {
    const coin = hyperliquidCoinOf(symbol);
    const i = coin.indexOf(':');
    const dex = i >= 0 ? coin.slice(0, i) : '';
    const name = i >= 0 ? coin.slice(i + 1) : coin;
    return this.memo.get(`c|${coin}`, async () => {
      const pair = await this.info<[{ universe?: { name: string }[] }, HyperliquidCtx[]]>(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }, signal);
      if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Hyperliquid: resposta inesperada do meta');
      const k = (pair[0]?.universe ?? []).findIndex((a) => a.name === coin || a.name === name);
      const c = k >= 0 ? pair[1]?.[k] : undefined;
      if (!c) throw new Error(`Hyperliquid: sem ${coin}`);
      return c;
    });
  }

  async funding(symbol: string, signal?: AbortSignal): Promise<FundingInfo> {
    const c = await this.ctx(symbol, signal);
    return {
      symbol,
      rate: must(num(c.funding), 'taxa de funding da Hyperliquid'),
      nextFundingTime: nextHour(),
      intervalHours: 1,
      markPrice: numOrNull(c.markPx || c.midPx),
      indexPrice: numOrNull(c.oraclePx),
      time: Date.now(),
    };
  }

  async fundingHistory(symbol: string, limit: number, signal?: AbortSignal): Promise<FundingPoint[]> {
    const n = clampLimit(limit, 500);
    const rows = await this.info<{ fundingRate: string; time: number }[]>(
      { type: 'fundingHistory', coin: hyperliquidCoinOf(symbol), startTime: Date.now() - (n + 1) * HOUR },
      signal,
    );
    return byTime((Array.isArray(rows) ? rows : []).map((r) => ({ time: Number(r.time), rate: num(r.fundingRate) })).filter((p) => Number.isFinite(p.rate))).slice(-n);
  }

  async openInterest(symbol: string, signal?: AbortSignal): Promise<OpenInterestPoint> {
    const c = await this.ctx(symbol, signal);
    const oi = must(num(c.openInterest), 'posições em aberto da Hyperliquid');
    const mark = num(c.markPx || c.midPx);
    return { time: Date.now(), openInterest: oi, value: mark > 0 ? oi * mark : null };
  }
}

// ---------------------------------------------------------------- o hub

/** O que o hub precisa do `Market`: a fonte de derivados de um símbolo. */
export interface DerivativesRouter {
  derivativesFor(symbol: string): Promise<{ provider: ProviderId; source: DerivativesSource } | null>;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Junta os pedidos de quem está a ver o mesmo perpétuo: o resumo fica 5 s, os históricos 1 min,
 * e cada símbolo tem uma só ligação de liquidações, partilhada por todos os que a pedem.
 * O servidor e a app (modo local) usam um cada.
 */
export class DerivativesHub {
  private snapshots = new Memo(5000);
  private histories = new Memo(60_000);
  private streams = new Map<string, { listeners: Set<(l: Liquidation) => void>; stop: () => void }>();

  constructor(private readonly router: DerivativesRouter) {}

  private async route(symbol: string) {
    if (!isPerpetual(symbol)) return null;
    return this.router.derivativesFor(symbol).catch(() => null);
  }

  snapshot(symbol: string): Promise<DerivativesSnapshot> {
    return this.snapshots.get(symbol, async () => {
      const found = await this.route(symbol);
      if (!found) {
        return { symbol, supported: false, provider: null, funding: null, openInterest: null, errors: {}, features: NO_DERIVATIVES };
      }
      const { provider, source } = found;
      const [funding, oi] = await Promise.allSettled([source.funding(symbol), source.openInterest(symbol)]);
      const f = funding.status === 'fulfilled' ? funding.value : null;
      let openInterest = oi.status === 'fulfilled' ? oi.value : null;
      // Sem valor (Binance, Bitget): calcula-se com o preço de marca do funding.
      if (openInterest && openInterest.value === null && f?.markPrice) openInterest = { ...openInterest, value: openInterest.openInterest * f.markPrice };
      const errors: DerivativesSnapshot['errors'] = {};
      if (funding.status === 'rejected') errors.funding = errorText(funding.reason);
      if (oi.status === 'rejected') errors.openInterest = errorText(oi.reason);
      return { symbol, supported: true, provider, funding: f, openInterest, errors, features: source.features };
    });
  }

  fundingHistory(symbol: string, limit = 90): Promise<FundingPoint[]> {
    return this.histories.get(`f|${symbol}|${limit}`, async () => {
      const found = await this.route(symbol);
      if (!found?.source.fundingHistory) return [];
      return found.source.fundingHistory(symbol, limit);
    });
  }

  openInterestHistory(symbol: string, period: OpenInterestPeriod, limit = 200): Promise<OpenInterestPoint[]> {
    return this.histories.get(`o|${symbol}|${period}|${limit}`, async () => {
      const found = await this.route(symbol);
      const source = found?.source;
      if (!source?.openInterestHistory || !source.features.openInterestHistory.includes(period)) return [];
      return source.openInterestHistory(symbol, period, limit);
    });
  }

  /** As liquidações do símbolo; sem nada se a bolsa não as publicar. */
  subscribeLiquidations(symbol: string, onLiquidation: (l: Liquidation) => void): () => void {
    let entry = this.streams.get(symbol);
    if (!entry) {
      const listeners = new Set<(l: Liquidation) => void>();
      let stop: (() => void) | null = null;
      let stopped = false;
      const close = () => {
        stopped = true;
        stop?.();
      };
      entry = { listeners, stop: close };
      this.streams.set(symbol, entry);
      void this.route(symbol).then((found) => {
        if (stopped || !found?.source.subscribeLiquidations) return;
        stop = found.source.subscribeLiquidations(symbol, (l) => listeners.forEach((fn) => fn(l)));
      });
    }
    const current = entry;
    current.listeners.add(onLiquidation);
    return () => {
      current.listeners.delete(onLiquidation);
      if (current.listeners.size === 0 && this.streams.get(symbol) === current) {
        this.streams.delete(symbol);
        current.stop();
      }
    };
  }

  close(): void {
    for (const s of this.streams.values()) s.stop();
    this.streams.clear();
  }
}
