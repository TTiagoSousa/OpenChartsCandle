/**
 * Os futuros da China pelos dados de mercado da Shinnytech (天勤量化), como o TqSdk deles os lê.
 * Baseado no OpenBar (MIT), work/market/tqsdk.go.
 *
 * Precisa de uma conta 快期 (gratuita): um início de sessão em auth.shinnytech.com dá um token, o
 * serviço de nomes dá o endereço dos dados de mercado e um único WebSocket serve todos os
 * gráficos e cotações, a falar DIFF (https://doc.shinnytech.com/diff/latest/): o servidor manda
 * alterações a um só documento JSON, que se juntam aqui (objetos juntam-se, null apaga, o resto
 * substitui), e o cliente pede a seguinte com peek_message.
 *
 * Quando a ligação cai, volta-se a entrar (novo início de sessão, como no OpenBar) e repõem-se os
 * gráficos e as cotações; os gráficos recebem `onResync`. Utilizador ou palavra-passe errados não
 * se repetem durante 5 minutos (a não ser que mudem). A palavra-passe e o token nunca entram em
 * mensagens de erro.
 */

import { aggregate, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { HttpError, requestJson, type FetchFn } from './http';
import { PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, unconfiguredCheck, type MarketProvider } from './provider';
import { CN_FUTURE_SYMBOLS, cnFutureOf, cnTradingDay, isCnNight } from './cn-futures';

/** O início de sessão e o serviço de nomes, como o tqsdk-python (Apache-2.0) os pede. */
export const TQ_AUTH_URL = 'https://auth.shinnytech.com/auth/realms/shinnytech/protocol/openid-connect/token';
export const TQ_NAME_SERVICE_URL = 'https://api.shinnytech.com/ns?stock=true&backtest=false';
const CLIENT_ID = 'shinny_tq';
const CLIENT_SECRET = 'be30b9f4-6862-488a-99ad-21bde0400081'; // público, o do cliente do TqSdk

export const TQ_NEEDS_ACCOUNT = 'Precisa de uma conta Shinnytech (快期) em Fontes de dados.';
export const TQ_REFUSED = 'A Shinnytech recusou o utilizador ou a palavra-passe (快期): corrija-os em Fontes de dados.';

/** Um erro da Shinnytech: `account` sem conta, `refused` conta recusada. */
export class TqError extends Error {
  constructor(
    message: string,
    readonly kind: 'account' | 'refused' | 'other' = 'other',
  ) {
    super(message);
    this.name = 'TqError';
  }
}

const DAY = 86400;
const WEEK = 604800;
const MAX_WIDTH = 10_000; // o maior gráfico que a Shinnytech manda (numa só mensagem)
const HTTP_TIMEOUT_MS = 15_000;
const HISTORY_TIMEOUT_MS = 30_000;
const REFUSED_PAUSE_MS = 5 * 60_000;
const NO_ACCOUNT_RETRY_MS = 30_000;
const PEEK = '{"aid":"peek_message"}';

type Doc = Record<string, unknown>;

const isObject = (v: unknown): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Junta uma alteração DIFF: objetos juntam-se a objetos, null apaga, o resto substitui. */
export function mergeDiff(to: Doc, diff: Doc): void {
  for (const [k, v] of Object.entries(diff)) {
    if (v === null) delete to[k];
    else if (isObject(v)) {
      let sub = to[k];
      if (!isObject(sub)) {
        sub = {};
        to[k] = sub;
      }
      mergeDiff(sub as Doc, v);
    } else to[k] = v;
  }
}

/** O objeto em `path` do documento, ou undefined. */
function at(doc: Doc, ...path: string[]): Doc | undefined {
  let cur: unknown = doc;
  for (const k of path) {
    if (!isObject(cur)) return undefined;
    cur = cur[k];
  }
  return isObject(cur) ? cur : undefined;
}

/** Um número do documento; NaN para o "-" que o DIFF manda quando não há. */
const num = (v: unknown): number => (typeof v === 'number' ? v : NaN);

/**
 * As velas de um gráfico, da esquerda para a direita, com a hora em segundos; null enquanto o
 * documento não as tem todas.
 */
export function tqBars(doc: Doc, chartId: string, tq: string, durationNs: number): Bar[] | null {
  const ch = at(doc, 'charts', chartId);
  if (!ch || ch.ready !== true || ch.more_data === true || doc.mdhis_more_data === true) return null;
  const left = num(ch.left_id);
  const right = num(ch.right_id);
  if (!(right >= 0 && right >= left)) return []; // gráfico vazio
  const rows = at(doc, 'klines', tq, String(durationNs), 'data') ?? {};
  const out: Bar[] = [];
  for (let id = Math.max(left, 0); id <= right; id++) {
    const r = rows[String(id)];
    if (!isObject(r)) return null;
    const bar: Bar = {
      time: Math.round(num(r.datetime) / 1e9),
      open: num(r.open),
      high: num(r.high),
      low: num(r.low),
      close: num(r.close),
      volume: num(r.volume) || 0,
    };
    if (bar.time > 0 && !Number.isNaN(bar.open) && !Number.isNaN(bar.close)) out.push(bar);
  }
  return out;
}

type WebSocketCtor = new (url: string, options?: unknown) => WebSocket;

/** A ligação aos dados de mercado: o documento até agora e quem quer saber das alterações. */
class TqConn {
  readonly data: Doc = {};
  /** Chamados a cada alteração e quando a ligação fecha. */
  readonly listeners = new Set<() => void>();
  error: Error | null = null;
  onClose?: (error: Error) => void;

  constructor(
    private readonly ws: WebSocket,
    /** Identifica a conta com que se entrou (nunca sai daqui). */
    readonly key: string,
    /** O nfmd do free-api fecha a ligação se o set_chart levar focus_datetime. */
    readonly noFocus: boolean,
  ) {
    ws.onmessage = (e: MessageEvent) => this.receive(String(e.data));
    ws.onclose = () => this.close(new Error('Shinnytech: a ligação aos dados de mercado caiu'));
    ws.onerror = () => this.close(new Error('Shinnytech: erro na ligação aos dados de mercado'));
    this.send(PEEK);
  }

  get closed(): boolean {
    return this.error !== null;
  }

  send(message: string | object): void {
    if (this.closed) return;
    try {
      this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    } catch (error) {
      this.close(new Error(`Shinnytech: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  private receive(raw: string): void {
    if (this.closed) return;
    let msg: { aid?: string; data?: unknown };
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // mensagem estragada: ignora
    }
    if (msg?.aid !== 'rtn_data' || !Array.isArray(msg.data)) return;
    for (const d of msg.data) if (isObject(d)) mergeDiff(this.data, d);
    this.notify();
    this.send(PEEK);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        /* um ouvinte com erro não pára os outros */
      }
    }
  }

  close(error: Error = new Error('Shinnytech: ligação fechada')): void {
    if (this.closed) return;
    this.error = error;
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.onerror = null;
    try {
      this.ws.close();
    } catch {
      /* já fechada */
    }
    this.notify();
    this.onClose?.(error);
  }
}

/** Espera até `see` devolver um valor, a ligação fechar, `signal` disparar ou passar `timeoutMs`. */
function watch<T>(conn: TqConn, see: () => T | null, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (value: T | null, error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.listeners.delete(check);
      signal?.removeEventListener('abort', onAbort);
      if (error !== undefined) reject(error);
      else resolve(value as T);
    };
    const check = () => {
      if (conn.error) return finish(null, conn.error);
      const value = see();
      if (value !== null) finish(value);
    };
    const onAbort = () => finish(null, signal?.reason ?? new Error('Cancelado'));
    const timer = setTimeout(() => finish(null, new Error(`Shinnytech: sem resposta em ${timeoutMs / 1000} s`)), timeoutMs);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    conn.listeners.add(check);
    check();
  });
}

/** Uma vela em tempo real subscrita. */
interface ChartSub {
  id: string;
  tq: string;
  tf: number;
  durationNs: number;
  width: number;
  onBar: (bar: Bar) => void;
  onResync?: () => void;
  last: Bar | null;
  needsResync: boolean;
}

/** Cotações subscritas: o símbolo do TqSdk → os nossos símbolos. */
interface QuoteSub {
  byTq: Map<string, string[]>;
  onQuote: (quote: Quote) => void;
  sent: Map<string, string>;
}

export interface TqsdkOptions {
  /** A conta 快期: `key` = utilizador, `secret` = palavra-passe. Pedida a cada nova ligação. */
  credentials?: () => Credentials | null;
  /** Para os testes: outro `fetch` e outro `WebSocket` (tem de aceitar `{ headers }` como o do Node). */
  fetch?: FetchFn;
  WebSocket?: typeof WebSocket;
  authUrl?: string;
  nameServiceUrl?: string;
  /** Quanto se espera por um gráfico de histórico (30 s). */
  historyTimeoutMs?: number;
  /**
   * A sessão noturna nas velas intradiárias: `include` (por omissão) ou `exclude`, só a sessão
   * de dia. As velas diárias ficam como a bolsa as dá (a noite conta para o dia seguinte).
   */
  nightSession?: 'include' | 'exclude';
}

const sameBar = (a: Bar, b: Bar) =>
  a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

/** As velas diárias do TqSdk com a hora do dia de negociação (meia-noite UTC desse dia). */
function toDays(native: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of native) {
    const time = cnTradingDay(b.time);
    const prev = out[out.length - 1];
    if (prev && prev.time >= time) continue; // o mesmo dia outra vez: fica o primeiro
    out.push({ ...b, time });
  }
  return out;
}

function usable(c: Credentials | null | undefined): Credentials | null {
  return c && c.key?.trim() && c.secret ? c : null;
}

export class TqsdkProvider implements MarketProvider {
  readonly id = 'tqsdk' as const;
  readonly name = 'Shinnytech (快期)';
  readonly needsKey = true;
  private readonly creds: () => Credentials | null;
  private readonly fetchFn: FetchFn;
  private readonly WS: WebSocketCtor;
  private readonly authUrl: string;
  private readonly nsUrl: string;
  private readonly historyTimeout: number;
  private dayOnly: boolean;

  private conn: TqConn | null = null;
  private connecting: Promise<TqConn> | null = null;
  private connectingKey = '';
  private refused: { key: string; until: number } | null = null;
  private chartSeq = 0;
  private readonly charts = new Map<string, ChartSub>();
  private readonly quoteSubs = new Set<QuoteSub>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private lastError: unknown = null;
  private stopped = false;

  constructor(options: TqsdkOptions = {}) {
    this.creds = options.credentials ?? (() => null);
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.WS = (options.WebSocket ?? WebSocket) as unknown as WebSocketCtor;
    this.authUrl = options.authUrl ?? TQ_AUTH_URL;
    this.nsUrl = options.nameServiceUrl ?? TQ_NAME_SERVICE_URL;
    this.historyTimeout = options.historyTimeoutMs ?? HISTORY_TIMEOUT_MS;
    this.dayOnly = options.nightSession === 'exclude';
  }

  /** As velas intradiárias sem as da sessão noturna, se a definição o pedir. */
  private session(bars: Bar[]): Bar[] {
    return this.dayOnly ? bars.filter((b) => !isCnNight(b.time)) : bars;
  }

  /** A definição da sessão noturna mudou: os gráficos abertos voltam a pedir o histórico. */
  settingsChanged(values: Record<string, string>): void {
    const dayOnly = values.nightSession === 'exclude';
    if (dayOnly === this.dayOnly) return;
    this.dayOnly = dayOnly;
    for (const sub of this.charts.values()) {
      sub.last = null;
      sub.onResync?.();
    }
  }

  /** Os 77 produtos (o contrato principal de cada um), sem rede nem conta. */
  async symbols(): Promise<MarketSymbol[]> {
    return CN_FUTURE_SYMBOLS;
  }

  /** Os produtos e os seus meses (SHFE:au2606, CZCE:SR605), mesmo sem estarem na lista. */
  owns(symbol: string): boolean {
    return cnFutureOf(symbol) !== null;
  }

  private credentials(): Credentials | null {
    try {
      return usable(this.creds());
    } catch {
      return null;
    }
  }

  private static keyOf(c: Credentials): string {
    return `${c.key.trim()}\u0000${c.secret ?? ''}`;
  }

  // ---- ligação ----

  /** O token de acesso. Utilizador ou palavra-passe errados dão `TqError` `refused`. */
  private async login(c: Credentials, signal?: AbortSignal): Promise<string> {
    const body = new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'password',
      username: c.key.trim(),
      password: c.secret ?? '',
    }).toString();
    let res: { access_token?: string };
    try {
      res = await requestJson<{ access_token?: string }>(this.authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
        signal: timeoutSignal(HTTP_TIMEOUT_MS, signal),
        fetch: this.fetchFn,
      });
    } catch (error) {
      // O Keycloak da Shinnytech responde 401/403 invalid_grant ("Invalid user credentials").
      if (error instanceof HttpError && (error.status === 401 || error.status === 403) && !error.throttled) {
        throw new TqError(TQ_REFUSED, 'refused');
      }
      throw error;
    }
    if (!res?.access_token) throw new TqError('Shinnytech: o início de sessão não deu um token');
    return res.access_token;
  }

  /** O endereço dos dados de mercado, do serviço de nomes. */
  private async mdUrl(token: string, signal?: AbortSignal): Promise<string> {
    const ns = await requestJson<{ mdurl?: string }>(this.nsUrl, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: timeoutSignal(HTTP_TIMEOUT_MS, signal),
      fetch: this.fetchFn,
    });
    if (!ns?.mdurl) throw new TqError('Shinnytech: o serviço de nomes não deu o endereço dos dados de mercado');
    return ns.mdurl;
  }

  /** Abre o WebSocket com o token no cabeçalho (o WebSocket do Node aceita `{ headers }`). */
  private openSocket(url: string, token: string, timeoutMs = HTTP_TIMEOUT_MS): Promise<WebSocket> {
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    })();
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new this.WS(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
      } catch (error) {
        return reject(new TqError(`Shinnytech ${host}: ${error instanceof Error ? error.message : String(error)}`));
      }
      const fail = (message: string) => {
        clearTimeout(timer);
        ws.onopen = ws.onerror = ws.onclose = null;
        try {
          ws.close();
        } catch {
          /* já fechada */
        }
        reject(new TqError(`Shinnytech ${host}: ${message}`));
      };
      const timer = setTimeout(() => fail(`sem resposta em ${timeoutMs / 1000} s`), timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        ws.onopen = ws.onerror = ws.onclose = null;
        resolve(ws);
      };
      ws.onerror = () => fail('a ligação foi recusada');
      ws.onclose = () => fail('a ligação foi fechada');
    });
  }

  private async dial(c: Credentials, key: string): Promise<TqConn> {
    const token = await this.login(c);
    const url = await this.mdUrl(token);
    const ws = await this.openSocket(url, token);
    return new TqConn(ws, key, url.includes('/nfmd/') || url.includes('free-api'));
  }

  /** A ligação, entrando quando não há (uma entrada de cada vez). */
  private open(): Promise<TqConn> {
    const c = this.credentials();
    if (!c) return Promise.reject(new TqError(TQ_NEEDS_ACCOUNT, 'account'));
    const key = TqsdkProvider.keyOf(c);
    const conn = this.conn;
    if (conn && !conn.closed) {
      if (conn.key === key) return Promise.resolve(conn);
      this.conn = null;
      conn.close(new Error('Shinnytech: a conta mudou'));
    }
    if (this.connecting && this.connectingKey === key) return this.connecting;
    if (this.refused?.key === key && Date.now() < this.refused.until) return Promise.reject(new TqError(TQ_REFUSED, 'refused'));
    const p: Promise<TqConn> = this.dial(c, key).then(
      (fresh) => {
        if (this.stopped || this.connecting !== p) {
          fresh.close(new Error('Shinnytech: a conta mudou'));
          throw new TqError('Shinnytech: a conta mudou enquanto se entrava');
        }
        this.connecting = null;
        this.refused = null;
        this.attempt = 0;
        this.lastError = null;
        this.conn = fresh;
        this.attach(fresh);
        return fresh;
      },
      (error) => {
        if (this.connecting === p) this.connecting = null;
        if (error instanceof TqError && error.kind === 'refused') this.refused = { key, until: Date.now() + REFUSED_PAUSE_MS };
        this.lastError = error;
        throw error;
      },
    );
    this.connecting = p;
    this.connectingKey = key;
    return p;
  }

  /** Numa ligação nova: repõe os gráficos e as cotações, e avisa quem perdeu velas. */
  private attach(conn: TqConn): void {
    conn.onClose = (error) => {
      if (this.conn !== conn) return;
      this.conn = null;
      this.lastError = error;
      for (const sub of this.charts.values()) sub.needsResync = true;
      this.scheduleReconnect();
    };
    conn.listeners.add(() => this.onDoc(conn));
    for (const sub of this.charts.values()) this.sendChart(conn, sub);
    if (this.quoteSubs.size) this.sendQuotes(conn);
    for (const sub of this.charts.values()) {
      if (!sub.needsResync) continue;
      sub.needsResync = false;
      sub.last = null;
      sub.onResync?.();
    }
  }

  private hasSubs(): boolean {
    return this.charts.size > 0 || this.quoteSubs.size > 0;
  }

  /** Volta a entrar mais tarde, se ainda houver quem queira dados. */
  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer || this.connecting || !this.hasSubs()) return;
    const err = this.lastError;
    const kind = err instanceof TqError ? err.kind : 'other';
    let wait = Math.min(30_000, 500 * 2 ** this.attempt);
    if (kind === 'account') wait = NO_ACCOUNT_RETRY_MS;
    else if (kind === 'refused') wait = REFUSED_PAUSE_MS;
    else if (err instanceof HttpError && err.throttled) wait = Math.max(wait, err.restMs);
    this.attempt++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.ensure();
    }, wait);
  }

  /** Liga em segundo plano (para as subscrições); se falhar, tenta mais tarde. */
  private ensure(): void {
    if (this.stopped || !this.hasSubs()) return;
    this.open().catch((error) => {
      this.lastError = error;
      for (const sub of this.charts.values()) sub.needsResync = true;
      this.scheduleReconnect();
    });
  }

  /** Esquece a sessão (por exemplo, depois de mudar a conta): volta a entrar se for preciso. */
  credentialsChanged(): void {
    this.resetLogin();
  }

  resetLogin(): void {
    this.refused = null;
    this.attempt = 0;
    const conn = this.conn;
    this.conn = null;
    conn?.close(new Error('Shinnytech: a conta mudou'));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.hasSubs()) {
      for (const sub of this.charts.values()) sub.needsResync = true;
      this.ensure();
    }
  }

  close(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.charts.clear();
    this.quoteSubs.clear();
    const conn = this.conn;
    this.conn = null;
    conn?.close();
  }

  // ---- histórico ----

  private nextChartId(): string {
    return `candledesk${++this.chartSeq}`;
  }

  /**
   * Um gráfico de até `limit` velas que abrem até `endMs` (inclusive; null = agora). Com foco,
   * a vela de `endMs` + 1 ms fica logo à direita do gráfico; o nfmd não aceita foco, por isso aí
   * pede-se o máximo e corta-se.
   */
  private async chartOnce(conn: TqConn, tq: string, durationNs: number, endMs: number | null, limit: number, signal?: AbortSignal): Promise<Bar[]> {
    const id = this.nextChartId();
    const width = endMs !== null && conn.noFocus ? MAX_WIDTH : limit;
    let req = JSON.stringify({ aid: 'set_chart', chart_id: id, ins_list: tq, duration: durationNs, view_width: width });
    if (endMs !== null && !conn.noFocus) {
      // Em nanossegundos exatos (passa dos 2^53): escreve-se à mão.
      const focus = (BigInt(Math.floor(endMs)) + 1n) * 1_000_000n;
      req = `${req.slice(0, -1)},"focus_datetime":${focus},"focus_position":${limit}}`;
    }
    conn.send(req);
    let bars: Bar[];
    try {
      bars = await watch(conn, () => tqBars(conn.data, id, tq, durationNs), this.historyTimeout, signal);
    } finally {
      conn.send({ aid: 'set_chart', chart_id: id, ins_list: '', duration: durationNs, view_width: width });
    }
    if (endMs !== null) {
      bars = bars.filter((b) => b.time * 1000 <= endMs);
      if (bars.length > limit) bars = bars.slice(-limit);
    }
    return bars;
  }

  /** Até `want` velas do TqSdk até `endMs`, em gráficos de 10 000; `more` = pode haver mais antigas. */
  private async history(conn: TqConn, tq: string, tf: number, endMs: number | null, want: number, signal?: AbortSignal): Promise<{ bars: Bar[]; more: boolean }> {
    let out: Bar[] = [];
    let end = endMs;
    let more = true;
    while (out.length < want) {
      const k = Math.min(MAX_WIDTH, want - out.length);
      const got = await this.chartOnce(conn, tq, tf * 1e9, end, k, signal);
      out = got.concat(out);
      if (got.length < k) {
        more = false;
        break;
      }
      if (conn.noFocus) break; // sem foco não se recua mais
      end = got[0].time * 1000 - 1;
    }
    return { bars: out, more };
  }

  private static checkTf(tf: number): void {
    if (!(Number.isInteger(tf) && tf > 0 && (tf < DAY || tf === DAY || tf === WEEK))) {
      throw new Error(`Intervalo não suportado pela Shinnytech: ${tf} s`);
    }
  }

  /**
   * Os minutos e as horas vêm feitos do TqSdk. Os dias também, com a hora do dia de negociação
   * (a sessão noturna conta para o dia seguinte); as semanas juntam-se dos dias, a começar à
   * segunda.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const contract = cnFutureOf(query.symbol);
    if (!contract) throw new Error(`Símbolo desconhecido na Shinnytech: ${query.symbol}`);
    TqsdkProvider.checkTf(query.tf);
    if (!this.credentials()) throw new TqError(TQ_NEEDS_ACCOUNT, 'account');
    const conn = await this.open();
    const toMs = query.to * 1000;
    const endMs = toMs > Date.now() ? null : toMs - 1;
    const count = Math.max(1, Math.floor(query.countBack));

    if (query.tf < DAY) {
      const h = await this.history(conn, contract.tq, query.tf, endMs, count, signal);
      const bars = this.session(h.bars.filter((b) => b.time < query.to));
      return { bars: bars.slice(-count), noMore: !h.more };
    }
    if (query.tf === DAY) {
      const h = await this.history(conn, contract.tq, DAY, endMs, count + 1, signal);
      const block = sliceBefore(toDays(h.bars), query.to, count);
      return { bars: block.bars, noMore: !h.more && block.noMore };
    }
    const h = await this.history(conn, contract.tq, DAY, endMs, count * 5 + 5, signal);
    let weeks = aggregate(toDays(h.bars), WEEK);
    if (h.more && weeks.length) weeks = weeks.slice(1); // a semana mais antiga pode estar cortada
    const block = sliceBefore(weeks, query.to, count);
    return { bars: block.bars, noMore: !h.more && block.noMore };
  }

  // ---- tempo real ----

  private sendChart(conn: TqConn, sub: ChartSub): void {
    conn.send({ aid: 'set_chart', chart_id: sub.id, ins_list: sub.tq, duration: sub.durationNs, view_width: sub.width });
  }

  /** O DIFF segue a última lista mandada: manda-se sempre a lista toda. */
  private sendQuotes(conn: TqConn): void {
    const all = new Set<string>();
    for (const sub of this.quoteSubs) for (const tq of sub.byTq.keys()) all.add(tq);
    conn.send({ aid: 'subscribe_quote', ins_list: [...all].sort().join(',') });
  }

  private liveConn(): TqConn | null {
    const conn = this.conn;
    const c = this.credentials();
    if (!conn || conn.closed || !c || conn.key !== TqsdkProvider.keyOf(c)) return null;
    return conn;
  }

  private onDoc(conn: TqConn): void {
    if (conn.closed || this.conn !== conn) return;
    for (const sub of this.charts.values()) this.updateChart(conn, sub);
    for (const sub of this.quoteSubs) this.updateQuotes(conn, sub);
  }

  private updateChart(conn: TqConn, sub: ChartSub): void {
    const native = tqBars(conn.data, sub.id, sub.tq, sub.durationNs);
    if (!native) return;
    let bars = native;
    if (sub.tf === DAY) bars = toDays(native);
    else if (sub.tf === WEEK) bars = aggregate(toDays(native), WEEK);
    else bars = this.session(native);
    for (const b of bars) {
      const last = sub.last;
      if (last && (b.time < last.time || sameBar(b, last))) continue;
      sub.last = b;
      sub.onBar(b);
    }
  }

  private updateQuotes(conn: TqConn, sub: QuoteSub): void {
    for (const [tq, symbols] of sub.byTq) {
      const q = at(conn.data, 'quotes', tq);
      if (!q) continue;
      const last = num(q.last_price);
      // A variação conta da liquidação da véspera, como nos futuros da China.
      let ref = num(q.pre_settlement);
      if (Number.isNaN(ref) || ref === 0) ref = num(q.pre_close);
      if (Number.isNaN(last) || Number.isNaN(ref)) continue;
      const extra: Partial<Quote> = {};
      const put = (k: 'open' | 'high' | 'low' | 'volume', v: unknown) => {
        if (!Number.isNaN(num(v))) extra[k] = num(v);
      };
      put('open', q.open);
      put('high', q.highest);
      put('low', q.lowest);
      put('volume', q.volume);
      const sig = `${last}|${ref}|${extra.high}|${extra.low}|${extra.volume}`;
      if (sub.sent.get(tq) === sig) continue;
      sub.sent.set(tq, sig);
      for (const symbol of symbols) {
        sub.onQuote({ ...extra, symbol, last, change: last - ref, changePct: ref ? ((last - ref) / ref) * 100 : 0 });
      }
    }
  }

  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    const contract = cnFutureOf(symbol);
    if (!contract) return () => {};
    TqsdkProvider.checkTf(tf);
    const native = tf >= DAY ? DAY : tf;
    const sub: ChartSub = {
      id: this.nextChartId(),
      tq: contract.tq,
      tf,
      durationNs: native * 1e9,
      width: tf === WEEK ? 7 : 2, // uma semana tem no máximo 5 dias de negociação
      onBar,
      onResync,
      last: null,
      needsResync: false,
    };
    this.charts.set(sub.id, sub);
    const conn = this.liveConn();
    if (conn) this.sendChart(conn, sub);
    else this.ensure();
    return () => {
      if (!this.charts.delete(sub.id)) return;
      const live = this.liveConn();
      live?.send({ aid: 'set_chart', chart_id: sub.id, ins_list: '', duration: sub.durationNs, view_width: sub.width });
    };
  }

  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const byTq = new Map<string, string[]>();
    for (const s of new Set(symbols)) {
      const tq = cnFutureOf(s)?.tq;
      if (!tq) continue;
      byTq.set(tq, [...(byTq.get(tq) ?? []), s]);
    }
    if (!byTq.size) return () => {};
    const sub: QuoteSub = { byTq, onQuote, sent: new Map() };
    this.quoteSubs.add(sub);
    const conn = this.liveConn();
    if (conn) {
      this.sendQuotes(conn);
      this.updateQuotes(conn, sub); // as que já se conhecem
    } else this.ensure();
    return () => {
      if (!this.quoteSubs.delete(sub)) return;
      const live = this.liveConn();
      if (live) this.sendQuotes(live);
    };
  }

  // ---- estado ----

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const c = usable(credentials) ?? this.credentials();
    const loginBase = { id: 'tqsdk.login', provider: 'tqsdk' as const, label: 'Shinnytech conta (快期)' };
    const mdBase = { id: 'tqsdk.md', provider: 'tqsdk' as const, label: 'Shinnytech WebSocket' };
    if (!c) return [unconfiguredCheck(loginBase.id, 'tqsdk', loginBase.label), unconfiguredCheck(mdBase.id, 'tqsdk', mdBase.label)];

    // Com a sessão aberta e a mesma conta, não se volta a entrar (seria um início de sessão a cada verificação).
    const conn = this.conn;
    if (conn && !conn.closed && conn.key === TqsdkProvider.keyOf(c)) {
      return Promise.all([timedCheck(loginBase, async () => {}), timedCheck(mdBase, async () => {})]);
    }

    const session = { token: '' };
    const login = await timedCheck(loginBase, async () => {
      try {
        session.token = await this.login(c, timeoutSignal(PROBE_TIMEOUT_MS));
      } catch (error) {
        if (error instanceof TqError && error.kind === 'refused') return { status: 'key_rejected', error: TQ_REFUSED };
        throw error;
      }
    });
    if (!session.token) {
      return [login, { ...unconfiguredCheck(mdBase.id, 'tqsdk', mdBase.label), status: 'offline', error: 'Não se ligou: o início de sessão falhou.' }];
    }
    const tok = session.token;
    const md = await timedCheck(mdBase, async () => {
      const url = await this.mdUrl(tok, timeoutSignal(PROBE_TIMEOUT_MS));
      const ws = await this.openSocket(url, tok, PROBE_TIMEOUT_MS);
      ws.close();
    });
    return [login, md];
  }
}
