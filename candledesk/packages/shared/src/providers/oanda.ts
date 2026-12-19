import { bucketStart, sliceBefore } from '../time';
import type { Bar, BarsBlock, BarsQuery, CheckResult, Credentials, MarketSymbol, Quote } from '../types';
import { HttpError, noteThrottle, requestJson, restingFor, retryAfterMs, type FetchFn } from './http';
import { delay, PROBE_TIMEOUT_MS, timedCheck, timeoutSignal, unconfiguredCheck, type MarketProvider } from './provider';

/**
 * A OANDA pela API v20, com o token do utilizador. Baseado no OpenBar (MIT): os pares de
 * forex, os metais e os CFD que a conta tem, com os nomes do TradingView (OANDA:XAUUSD para o
 * XAU_USD da conta). Velas e preços são o meio entre compra e venda; o volume de uma vela é o
 * número de ticks. O tempo real vem do fluxo de preços (HTTP em pedaços, uma linha JSON por
 * preço, com um sinal de vida a cada 5 s); um mercado que a conta não negoceia (o ouro e a
 * prata numa conta só de pares) continua a ter velas e é consultado de 2 em 2 s.
 *
 * Credenciais: `key` = token da API, `secret` = id da conta (opcional: sem ele usa-se a
 * primeira de /v3/accounts), `passphrase` = 'practice' ou 'live' (sem ela experimenta-se a
 * practice e, se recusar o token, a live).
 */

export const OANDA_PREFIX = 'OANDA:';
/** O OpenBar escreve "Oanda:": também se aceita. */
const PREFIXES = [OANDA_PREFIX, 'Oanda:'];

export type OandaEnv = 'practice' | 'live';

const HOSTS: Record<OandaEnv, { rest: string; stream: string }> = {
  practice: { rest: 'https://api-fxpractice.oanda.com', stream: 'https://stream-fxpractice.oanda.com' },
  live: { rest: 'https://api-fxtrade.oanda.com', stream: 'https://stream-fxtrade.oanda.com' },
};

export const OANDA_NO_TOKEN = 'Precisa de um token da OANDA em Fontes de dados.';
const REJECTED = 'A OANDA recusou o token (confirme o token e se é da conta practice ou live).';

const DAY = 86400;
const WEEK = 604800;
const PAGE = 5000; // velas por pedido (o máximo da OANDA)
const MAX_REQUESTS = 10;
const REQUEST_TIMEOUT_MS = 15_000;
const LIST_TTL_MS = 6 * 3600_000;
const LIST_RETRY_MS = 60_000;
const POLL_MS = 2000; // velas sem fluxo
const QUOTE_POLL_MS = 5000; // cotações sem fluxo
const VOLUME_MS = 5000; // de quanto em quanto tempo se pede o volume da vela em curso
const SILENCE_MS = 60_000; // o fluxo manda um sinal de vida a cada 5 s: um minuto calado é morto
const REJECTED_RETRY_MS = 60_000;

// ---------------------------------------------------------------------------------------------
// Fusos e sessões (também usados pelo Biquote)

const offsetFormats = new Map<string, Intl.DateTimeFormat>();
const offsetCache = new Map<string, number>();

/** A diferença do fuso `tz` para UTC no instante `t` (segundos). */
export function zoneOffset(t: number, tz: string): number {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 0;
  const slot = `${tz}|${Math.floor(t / 900)}`;
  const hit = offsetCache.get(slot);
  if (hit !== undefined) return hit;
  let f = offsetFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    offsetFormats.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(Math.floor(t) * 1000))) p[part.type] = Number(part.value);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000;
  const off = local - Math.floor(t);
  if (offsetCache.size > 20_000) offsetCache.clear();
  offsetCache.set(slot, off);
  return off;
}

/** Onde começa o dia de negociação de um mercado: a hora (segundos depois da meia-noite) no fuso. */
export interface DayRule {
  tz: string;
  open: number;
}

/** O forex e o resto da OANDA: o dia começa às 17:00 em Nova Iorque, como no TradingView. */
export const FX_DAY: DayRule = { tz: 'America/New_York', open: 17 * 3600 };
/** Metais, índices, petróleo WTI e gás no horário da CME: das 18:00 em Nova Iorque. */
export const CME_DAY: DayRule = { tz: 'America/New_York', open: 18 * 3600 };
/** Brent e os metais da LME: da 01:00 em Londres. */
export const LONDON_1AM: DayRule = { tz: 'Europe/London', open: 3600 };
export const UTC_DAY: DayRule = { tz: 'UTC', open: 0 };

/**
 * O dia de negociação de `t`, como meia-noite UTC dessa data (como as outras fontes escrevem os
 * dias). Uma sessão que abre à tarde (18:00 em Nova Iorque) conta para o dia seguinte.
 */
export function tradingDay(t: number, rule: DayRule): number {
  const lt = t + zoneOffset(t, rule.tz);
  return Math.floor((lt - rule.open) / DAY) * DAY + (rule.open >= 12 * 3600 ? DAY : 0);
}

/** O início da vela intradiária de `tf` segundos que contém `t`, contada a partir da abertura do dia. */
export function sessionBucket(t: number, tf: number, rule: DayRule): number {
  const off = zoneOffset(t, rule.tz);
  return Math.floor((t + off - rule.open) / tf) * tf + rule.open - off;
}

/** A segunda-feira da semana de um dia (um domingo, que no forex abre a semana, conta para a seguinte). */
export const weekOfDay = (day: number): number => bucketStart(day + DAY, WEEK);

/** A vela de `tf` que contém `t`, pelas regras do dia do mercado. */
export function barTime(t: number, tf: number, rule: DayRule): number {
  if (tf === WEEK) return weekOfDay(tradingDay(t, rule));
  if (tf === DAY) return tradingDay(t, rule);
  return sessionBucket(t, tf, rule);
}

/** Junta velas já com a hora certa (as do mesmo período ficam numa só). */
export function mergeByTime(bars: Bar[], timeOf: (t: number) => number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const time = timeOf(b.time);
    const cur = out[out.length - 1];
    if (cur && cur.time === time) {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume;
    } else if (!cur || cur.time < time) out.push({ ...b, time });
  }
  return out;
}

const METALS = ['XAU', 'XAG', 'XPT', 'XPD'];
const CURRENCIES = new Set(
  (
    'AED AMD AOA ARS AUD BDT BGN BHD BND BRL CAD CHF CLP CNH CNY COP CZK DKK DZD EGP EUR GBP GEL GHS GTQ HKD HNL HRK HUF IDR ' +
    'ILS INR IQD ISK JPY KES KRW KWD KZT LBP LKR MAD MXN MYR NGN NOK NPR NZD PHP PKR PLN RON RUB SAR SEK SGD SYP THB TMT TND ' +
    'TRY TWD UAH USD UZS VND VUV XOF ZAR'
  ).split(' '),
);

export const isCurrency = (c: string): boolean => CURRENCIES.has(c);
export const isMetalPair = (code: string): boolean => code.length === 6 && METALS.includes(code.slice(0, 3)) && CURRENCIES.has(code.slice(3));
export const isCurrencyPair = (code: string): boolean => code.length === 6 && CURRENCIES.has(code.slice(0, 3)) && CURRENCIES.has(code.slice(3));

/** Os CFD da OANDA que seguem um índice (a OANDA chama CFD tanto a estes como às matérias-primas). */
const OANDA_INDICES = new Set(
  'AU200 CH20 CN50 DE30 DE40 DE50 EU50 FR40 HK33 IN50 JP225 NAS100 NL25 SG30 SPX500 TWIX UK100 US2000 US30 US400'.split(' '),
);
const OANDA_CME = new Set(['WTICOUSD', 'NATGASUSD', 'XCUUSD']);

/** As regras do dia de um mercado da OANDA (pelo nome sem o traço: XAUUSD). */
export function oandaDayRule(code: string): DayRule {
  code = code.replace('_', '');
  if (isMetalPair(code) || OANDA_CME.has(code)) return CME_DAY;
  for (const base of OANDA_INDICES) if (code.startsWith(base) && CURRENCIES.has(code.slice(base.length))) return CME_DAY;
  if (code === 'BCOUSD') return LONDON_1AM;
  return FX_DAY;
}

// ---------------------------------------------------------------------------------------------
// Nomes e listas

/** O nome nosso de um mercado da OANDA: OANDA:XAUUSD para XAU_USD. */
export const oandaName = (code: string): string => OANDA_PREFIX + code.replace(/_/g, '');

/** O nome da OANDA (XAU_USD) de um dos nossos; sem o traço, a moeda da cotação são as 3 últimas letras. */
export function oandaCode(symbol: string): string {
  let code = symbol;
  for (const p of PREFIXES) if (symbol.startsWith(p)) code = symbol.slice(p.length);
  if (code.includes('_') || code.length <= 3) return code;
  return `${code.slice(0, -3)}_${code.slice(-3)}`;
}

/** Um instrumento de /v3/accounts/{id}/instruments, só com o que se usa. */
export interface OandaInstrument {
  name: string;
  type: string;
  displayName?: string;
  pipLocation?: number;
  displayPrecision?: number;
}

/** O ouro e a prata têm velas mesmo numa conta que não os negoceia. */
const EXTRAS: OandaInstrument[] = [
  { name: 'XAU_USD', type: 'METAL', displayName: 'Gold/USD', displayPrecision: 3 },
  { name: 'XAG_USD', type: 'METAL', displayName: 'Silver/USD', displayPrecision: 5 },
];

export function oandaKind(i: OandaInstrument): 'forex' | 'commodity' | 'index' {
  if (i.type === 'CURRENCY') return 'forex';
  if (i.type === 'CFD' && OANDA_INDICES.has(i.name.split('_')[0])) return 'index';
  return 'commodity';
}

function timezoneOf(rule: DayRule): string {
  return rule.tz === 'UTC' ? 'Etc/UTC' : rule.tz;
}

export function oandaSymbol(i: OandaInstrument): MarketSymbol {
  const quote = i.name.split('_')[1] ?? 'USD';
  const precision = i.displayPrecision ?? (i.pipLocation !== undefined ? Math.max(0, -i.pipLocation + 1) : 5);
  return {
    symbol: oandaName(i.name),
    name: i.displayName || i.name.replace('_', '/'),
    exchange: 'OANDA',
    type: oandaKind(i),
    precision,
    currency: quote,
    timezone: timezoneOf(oandaDayRule(i.name)),
    provider: 'oanda',
  };
}

/** Os mercados da conta, com o ouro e a prata se faltarem, por nome. */
export function oandaSymbols(list: OandaInstrument[]): MarketSymbol[] {
  const seen = new Set(list.map((i) => i.name));
  const all = [...list.filter((i) => i.name), ...EXTRAS.filter((e) => !seen.has(e.name))];
  return all.map(oandaSymbol).sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
}

interface Candle {
  time: string;
  volume?: number;
  complete?: boolean;
  mid?: { o: string; h: string; l: string; c: string };
  bid?: { o: string; h: string; l: string; c: string };
  ask?: { o: string; h: string; l: string; c: string };
}

/** A hora de uma resposta da OANDA (RFC3339 com nanossegundos, ou UNIX), em segundos. */
export function oandaTime(s: string): number {
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  return Date.parse(s.replace(/\.(\d{3})\d*Z$/, '.$1Z')) / 1000;
}

/** As velas de uma resposta de /candles, das mais antigas para as mais novas. */
export function parseOandaCandles(body: { candles?: Candle[] }): Bar[] {
  const out: Bar[] = [];
  for (const c of body.candles ?? []) {
    const p = c.mid ?? c.bid ?? c.ask;
    if (!p) continue;
    const time = oandaTime(c.time);
    const bar = { time, open: +p.o, high: +p.h, low: +p.l, close: +p.c, volume: c.volume ?? 0 };
    if (Number.isFinite(time) && Number.isFinite(bar.close)) out.push(bar);
  }
  return out.sort((a, b) => a.time - b.time);
}

interface PriceLine {
  type?: string;
  instrument?: string;
  time?: string;
  bids?: { price: string }[];
  asks?: { price: string }[];
}

/** O meio entre a melhor compra e a melhor venda. */
export function midOf(p: PriceLine): number {
  const bid = Number(p.bids?.[0]?.price) || 0;
  const ask = Number(p.asks?.[0]?.price) || 0;
  if (bid > 0 && ask > 0) return (bid + ask) / 2;
  return bid > 0 ? bid : ask;
}

/** Duração da nossa vela → a granularidade da OANDA de onde se faz. */
const PLAN: Record<number, { gran: string; base: number }> = {
  60: { gran: 'M1', base: 60 },
  180: { gran: 'M1', base: 60 },
  300: { gran: 'M5', base: 300 },
  900: { gran: 'M15', base: 900 },
  1800: { gran: 'M30', base: 1800 },
  3600: { gran: 'H1', base: 3600 },
  7200: { gran: 'H2', base: 7200 },
  14400: { gran: 'H4', base: 14400 },
  86400: { gran: 'D', base: DAY },
  604800: { gran: 'D', base: DAY }, // as semanas fazem-se com os dias
};

export function oandaGranularity(tf: number): { gran: string; base: number } {
  const p = PLAN[tf];
  if (!p) throw new Error(`Intervalo não suportado pela OANDA: ${tf} s`);
  return p;
}

// ---------------------------------------------------------------------------------------------

export interface OandaOptions {
  /** As credenciais guardadas (lidas sempre que são precisas: podem mudar). */
  credentials?: () => Credentials | null;
  /** Para os testes: outro `fetch` e outro relógio (ms). */
  fetch?: FetchFn;
  now?: () => number;
  /** De quanto em quanto tempo se consultam as velas sem fluxo, em ms. */
  pollMs?: number;
  /** De quanto em quanto tempo se consultam as cotações sem fluxo, em ms. */
  quotePollMs?: number;
  /** De quanto em quanto tempo se volta a abrir um fluxo que caiu, em ms (cresce até 60 s). */
  streamRetryMs?: number;
  /** Quanto tempo o fluxo pode estar calado antes de se dar por morto, em ms. */
  silenceMs?: number;
}

interface Config {
  token: string;
  account?: string;
  env?: OandaEnv;
}

interface Session {
  token: string;
  account: string;
  env: OandaEnv;
  rest: string;
  stream: string;
}

/** Lê as credenciais: token, conta e ambiente (`null` sem token). */
export function oandaConfig(c: Credentials | null | undefined): Config | null {
  const token = c?.key?.trim();
  if (!token) return null;
  const p = c?.passphrase?.trim().toLowerCase();
  const env: OandaEnv | undefined = !p ? undefined : /^(live|fxtrade|real)$/.test(p) ? 'live' : 'practice';
  return { token, account: c?.secret?.trim() || undefined, env };
}

const isRejected = (err: unknown): boolean => err instanceof HttpError && (err.status === 401 || err.status === 403);

/** Tira a mensagem da OANDA do corpo de um erro ({"errorMessage": …}). */
function oandaMessage(err: HttpError): string {
  const m = /"errorMessage"\s*:\s*"([^"]*)"/.exec(err.message);
  return m ? m[1] : `HTTP ${err.status}`;
}

/** Um erro da OANDA em português, sem o token nem a conta. */
function translate(err: unknown): unknown {
  if (!(err instanceof HttpError)) return err;
  if (isRejected(err)) return new HttpError(err.status, REJECTED, err.retryAfterMs);
  if (err.throttled) return new HttpError(err.status, `A OANDA está a limitar os pedidos (HTTP ${err.status}).`, err.retryAfterMs);
  return new HttpError(err.status, `A OANDA respondeu HTTP ${err.status}: ${oandaMessage(err)}`, err.retryAfterMs);
}

const EMPTY: MarketSymbol[] = [];

interface ListState {
  key: string;
  symbols: MarketSymbol[];
  codes: Map<string, string>;
  tradeable: Set<string>;
  loadedAt: number;
  failedAt: number;
  pending: Promise<void> | null;
}

export class OandaProvider implements MarketProvider {
  readonly id = 'oanda' as const;
  readonly name = 'OANDA';
  readonly needsKey = true;
  private readonly getCredentials: () => Credentials | null;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly quotePollMs: number;
  private readonly streamRetryMs: number;
  private readonly silenceMs: number;
  private sessions = new Map<string, Promise<Session>>();
  private list: ListState | null = null;
  private stops = new Set<() => void>();

  constructor(options: OandaOptions = {}) {
    this.getCredentials = options.credentials ?? (() => null);
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.quotePollMs = options.quotePollMs ?? QUOTE_POLL_MS;
    this.streamRetryMs = options.streamRetryMs ?? 5000;
    this.silenceMs = options.silenceMs ?? SILENCE_MS;
  }

  owns(symbol: string): boolean {
    return PREFIXES.some((p) => symbol.startsWith(p));
  }

  /** Outro token ou conta: esquece a lista e as sessões (as subscrições novas usam as novas). */
  credentialsChanged(): void {
    this.sessions.clear();
    this.list = null;
  }

  private config(): Config | null {
    try {
      return oandaConfig(this.getCredentials());
    } catch {
      return null;
    }
  }

  private requireConfig(): Config {
    const c = this.config();
    if (!c) throw new Error(OANDA_NO_TOKEN);
    return c;
  }

  private headers(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}`, 'Accept-Datetime-Format': 'RFC3339', Accept: 'application/json' };
  }

  private async get<T>(base: string, token: string, path: string, signal?: AbortSignal): Promise<T> {
    try {
      return await requestJson<T>(base + path, {
        headers: this.headers(token),
        fetch: this.fetchFn,
        signal: timeoutSignal(REQUEST_TIMEOUT_MS, signal),
      });
    } catch (err) {
      throw translate(err);
    }
  }

  /**
   * O ambiente e a conta: os das credenciais, ou os que a OANDA disser (a primeira conta de
   * /v3/accounts; sem ambiente, a practice e depois a live). Guarda-se por credenciais.
   */
  private session(cfg: Config, signal?: AbortSignal): Promise<Session> {
    const key = `${cfg.env ?? ''}|${cfg.account ?? ''}|${cfg.token}`;
    let s = this.sessions.get(key);
    if (!s) {
      s = this.resolve(cfg, signal);
      this.sessions.set(key, s);
      s.catch(() => this.sessions.delete(key));
    }
    return s;
  }

  private async resolve(cfg: Config, signal?: AbortSignal): Promise<Session> {
    const envs: OandaEnv[] = cfg.env ? [cfg.env] : ['practice', 'live'];
    let last: unknown;
    for (const env of envs) {
      const hosts = HOSTS[env];
      if (cfg.account && cfg.env) return { token: cfg.token, account: cfg.account, env, ...hosts };
      try {
        const r = await this.get<{ accounts?: { id: string }[] }>(hosts.rest, cfg.token, '/v3/accounts', signal);
        const account = cfg.account ?? r.accounts?.[0]?.id;
        if (!account) throw new Error('O token da OANDA não tem nenhuma conta.');
        return { token: cfg.token, account, env, ...hosts };
      } catch (err) {
        last = err;
        if (!isRejected(err)) throw err; // só um token recusado passa ao outro ambiente
      }
    }
    throw last;
  }

  // -------------------------------------------------------------------------------------------
  // Símbolos

  /** Os mercados da conta (guardados 6 h; a mesma lista enquanto não mudar). Sem token, nenhum. */
  async symbols(): Promise<MarketSymbol[]> {
    const cfg = this.config();
    if (!cfg) return EMPTY;
    const key = `${cfg.env ?? ''}|${cfg.account ?? ''}|${cfg.token}`;
    if (!this.list || this.list.key !== key) {
      this.list = { key, symbols: EMPTY, codes: new Map(), tradeable: new Set(), loadedAt: -Infinity, failedAt: -Infinity, pending: null };
    }
    const st = this.list;
    const now = this.now();
    const loaded = st.loadedAt > -Infinity;
    const due = loaded ? now - st.loadedAt >= LIST_TTL_MS : now - st.failedAt >= LIST_RETRY_MS;
    if (due && !st.pending) {
      st.pending = (async () => {
        try {
          const s = await this.session(cfg);
          const r = await this.get<{ instruments?: OandaInstrument[] }>(s.rest, s.token, `/v3/accounts/${encodeURIComponent(s.account)}/instruments`);
          const instruments = r.instruments ?? [];
          if (this.list !== st) return;
          st.symbols = oandaSymbols(instruments);
          st.codes = new Map([...instruments, ...EXTRAS].map((i) => [oandaName(i.name), i.name]));
          st.tradeable = new Set(instruments.map((i) => i.name));
          st.loadedAt = this.now();
        } catch {
          st.failedAt = this.now(); // fica a última lista boa (ou nenhuma)
        } finally {
          st.pending = null;
        }
      })();
    }
    if (!loaded && st.pending) await st.pending;
    return st.symbols;
  }

  private code(symbol: string): string {
    return this.list?.codes.get(OANDA_PREFIX + oandaCode(symbol).replace(/_/g, '')) ?? oandaCode(symbol);
  }

  /** A conta negoceia este mercado? (Só esses vão no fluxo de preços.) */
  private async tradeable(code: string): Promise<boolean> {
    await this.symbols();
    return this.list?.tradeable.has(code) ?? false;
  }

  // -------------------------------------------------------------------------------------------
  // Velas

  private async candles(s: Session, code: string, gran: string, rule: DayRule, count: number, to: number | null, signal?: AbortSignal): Promise<Bar[]> {
    const q = new URLSearchParams({
      granularity: gran,
      price: 'M',
      count: String(count),
      dailyAlignment: String(Math.floor(rule.open / 3600)),
      alignmentTimezone: rule.tz === 'UTC' ? 'Etc/UTC' : rule.tz,
      weeklyAlignment: 'Monday',
    });
    if (to !== null) q.set('to', new Date(to * 1000).toISOString());
    const body = await this.get<{ candles?: Candle[] }>(s.rest, s.token, `/v3/instruments/${encodeURIComponent(code)}/candles?${q}`, signal);
    return parseOandaCandles(body);
  }

  /**
   * Histórico a recuar a partir de `to`, em páginas até 5000 velas da OANDA. Os dias levam a
   * data do dia de negociação (a sessão das 17:00 de quinta em Nova Iorque é sexta); as semanas
   * fazem-se com os dias, a começar à segunda; os 3 min com os de 1 min.
   */
  async bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsBlock> {
    const cfg = this.requireConfig();
    const plan = oandaGranularity(query.tf);
    const s = await this.session(cfg, signal);
    if (!this.list) await this.symbols().catch(() => undefined);
    const code = this.code(query.symbol);
    const rule = oandaDayRule(code);
    const ratio = query.tf === WEEK ? 5 : query.tf / plan.base;
    const derived = plan.base !== query.tf;
    const nowSec = Math.floor(this.now() / 1000);
    // As velas da OANDA têm a hora de abertura; o `to` dos dias é a data, a sessão abre antes.
    let cursor: number | null = plan.base === DAY ? query.to + DAY : query.to;
    let base: Bar[] = [];
    let noMore = false;
    let result: Bar[] = [];
    const timeOf = (t: number) => (plan.base === DAY ? tradingDay(t, rule) : t);
    for (let i = 0; i < MAX_REQUESTS; i++) {
      const have = result.filter((b) => b.time < query.to).length;
      const count = Math.min(PAGE, Math.ceil((query.countBack - have) * ratio) + ratio + 2);
      const to: number | null = cursor !== null && cursor <= nowSec ? cursor : null; // a OANDA recusa um `to` no futuro
      const page: Bar[] = (await this.candles(s, code, plan.gran, rule, count, to, signal)).filter((b) => cursor === null || b.time < cursor);
      if (page.length < count - 1) noMore = true;
      if (page.length) {
        base = [...page, ...base.filter((b) => b.time > page[page.length - 1].time)];
        cursor = page[0].time;
      }
      const labelled = plan.base === DAY ? mergeByTime(base, timeOf) : base;
      result = derived ? mergeByTime(labelled, (t) => barTime(t, query.tf, rule)) : labelled;
      // O período mais antigo pode estar cortado: só conta quando acabou o histórico.
      if (derived && !noMore && result.length) result = result.slice(1);
      if (noMore || !page.length || result.filter((b) => b.time < query.to).length >= query.countBack) break;
    }
    const block = sliceBefore(result, query.to, query.countBack);
    return { bars: block.bars, noMore: noMore && block.noMore };
  }

  // -------------------------------------------------------------------------------------------
  // Fluxo de preços

  /**
   * Segue o fluxo de preços da conta para `codes`: `onPrice` com o meio e a hora de cada preço,
   * `onState` quando o fluxo abre (true) ou cai (false). Volta a abrir sozinho, de 5 s em 5 s a
   * crescer até 60 s (60 s com o token recusado). Devolve a função que o para.
   */
  private pricing(
    codes: string[],
    onPrice: (code: string, mid: number, time: number) => void,
    onState: (up: boolean, reconnect: boolean) => void,
  ): () => void {
    let stopped = false;
    let aborter: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wait = this.streamRetryMs;
    let hadUp = false;

    const run = async () => {
      timer = null;
      if (stopped) return;
      const cfg = this.config();
      let up = false;
      let rejected = !cfg;
      if (cfg) {
        aborter = new AbortController();
        try {
          const s = await this.session(cfg, aborter.signal);
          await this.openStream(s, codes, aborter, onPrice, () => {
            up = true;
            wait = this.streamRetryMs;
            onState(true, hadUp);
            hadUp = true;
          });
        } catch (err) {
          rejected = isRejected(err) || (err instanceof HttpError && err.status === 400);
        }
      }
      if (up) onState(false, false);
      if (stopped) return;
      const next = rejected ? Math.max(REJECTED_RETRY_MS, wait) : wait;
      wait = Math.min(60_000, wait * 2);
      timer = setTimeout(() => void run(), next);
    };

    void run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      aborter?.abort();
    };
  }

  /** Uma ligação ao fluxo: lê as linhas até acabar, falhar ou ficar calada. */
  private async openStream(
    s: Session,
    codes: string[],
    aborter: AbortController,
    onPrice: (code: string, mid: number, time: number) => void,
    onOpen: () => void,
  ): Promise<void> {
    const url = `${s.stream}/v3/accounts/${encodeURIComponent(s.account)}/pricing/stream?instruments=${encodeURIComponent(codes.join(','))}`;
    const host = new URL(url).host;
    const rest = restingFor(host);
    if (rest > 0) throw new HttpError(429, `${host}: em descanso mais ${Math.ceil(rest / 1000)} s`, rest);
    const res = await this.fetchFn(url, { headers: this.headers(s.token), signal: aborter.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new HttpError(res.status, `${host}: HTTP ${res.status} ${text.slice(0, 200)}`, retryAfterMs(res.headers.get('retry-after')));
      noteThrottle(host, err);
      throw translate(err);
    }
    if (!res.body) throw new Error('O fluxo da OANDA veio sem corpo');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let heard = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - heard > this.silenceMs) aborter.abort(new Error('O fluxo da OANDA ficou calado'));
    }, Math.min(10_000, this.silenceMs));
    let buffer = '';
    let opened = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        heard = Date.now();
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let p: PriceLine;
          try {
            p = JSON.parse(line) as PriceLine;
          } catch {
            continue;
          }
          if (!opened) {
            opened = true;
            onOpen();
          }
          if (p.type !== 'PRICE' || !p.instrument) continue; // sinal de vida
          const mid = midOf(p);
          const time = p.time ? oandaTime(p.time) : this.now() / 1000;
          if (mid > 0 && Number.isFinite(time)) onPrice(p.instrument, mid, time);
        }
      }
    } finally {
      clearInterval(watchdog);
      reader.cancel().catch(() => undefined);
    }
  }

  private track(stop: () => void): () => void {
    this.stops.add(stop);
    return () => {
      this.stops.delete(stop);
      stop();
    };
  }

  /**
   * A vela em curso: o fluxo de preços dá o fecho, o máximo e o mínimo; o volume (ticks) vem
   * da REST quando a vela abre, de 5 em 5 s enquanto está aberta e quando fecha. Um mercado que a
   * conta não negoceia, ou um fluxo em baixo, consulta as velas de 2 em 2 s.
   */
  subscribeBars(symbol: string, tf: number, onBar: (bar: Bar) => void, onResync?: () => void): () => void {
    oandaGranularity(tf);
    if (!this.config()) return () => {};
    const stop = new AbortController();
    let cur: Bar | null = null;
    let streamUp = false;
    let polling = false;
    let asked = 0;
    let busy = false;
    let stopStream: (() => void) | null = null;
    let rule = oandaDayRule(this.code(symbol));

    const newest = async (): Promise<Bar[]> => {
      const block = await this.bars({ symbol, tf, to: barTime(this.now() / 1000, tf, rule) + tf, countBack: 2 }, stop.signal);
      return block.bars;
    };
    const emit = () => {
      if (cur && !stop.signal.aborted) onBar({ ...cur });
    };
    /** Acerta a vela em curso pela REST: o volume (ticks) e a abertura. */
    const refresh = async () => {
      if (busy) return;
      busy = true;
      asked = this.now();
      try {
        const bars = await newest();
        if (stop.signal.aborted) return;
        const last = bars[bars.length - 1];
        if (last && cur && last.time === cur.time) {
          cur.volume = Math.max(cur.volume, last.volume);
          cur.open = last.open;
          if (last.high > cur.high) cur.high = last.high;
          if (last.low < cur.low) cur.low = last.low;
          emit();
        }
      } catch {
        /* fica o que se tem */
      } finally {
        busy = false;
      }
    };

    /** As duas velas mais recentes de 2 em 2 s, enquanto o fluxo não estiver aberto. */
    const poll = async () => {
      if (polling) return;
      polling = true;
      while (!stop.signal.aborted && !streamUp) {
        let wait = this.pollMs;
        try {
          for (const b of await newest()) {
            if (stop.signal.aborted || (cur && b.time < cur.time)) continue;
            cur = { ...b };
            emit();
          }
        } catch (err) {
          if (isRejected(err)) wait = REJECTED_RETRY_MS;
        }
        if (streamUp) break;
        await delay(wait, stop.signal).catch(() => undefined);
      }
      polling = false;
    };

    const start = async () => {
      const streamable = await this.tradeable(this.code(symbol)).catch(() => false);
      if (stop.signal.aborted) return;
      const code = this.code(symbol);
      rule = oandaDayRule(code);
      void poll(); // a vela em curso antes de qualquer preço, e o recurso se o fluxo não abrir
      if (!streamable) return;
      stopStream = this.pricing(
        [code],
        (_code, mid, time) => {
          const k = barTime(time, tf, rule);
          if (cur && k < cur.time) return; // de uma vela já fechada
          if (!cur || k > cur.time) {
            cur = { time: k, open: mid, high: mid, low: mid, close: mid, volume: 0 };
            emit();
            void refresh();
            return;
          }
          if (mid > cur.high) cur.high = mid;
          if (mid < cur.low) cur.low = mid;
          cur.close = mid;
          emit();
          if (this.now() - asked > VOLUME_MS) void refresh();
        },
        (up, reconnect) => {
          streamUp = up;
          if (up && reconnect) onResync?.();
          if (!up) void poll();
        },
      );
    };
    void start();

    return this.track(() => {
      stop.abort();
      stopStream?.();
    });
  }

  /**
   * As cotações: o dia (abertura, máximo, mínimo) vem da vela diária da REST, o último preço do
   * fluxo. Com o fluxo em baixo, o preço da conta (/pricing) de 5 em 5 s; um mercado que a conta
   * não negoceia, a vela diária de 5 em 5 s.
   */
  subscribeQuotes(symbols: string[], onQuote: (quote: Quote) => void): () => void {
    const mine = [...new Set(symbols)].filter((s) => this.owns(s));
    if (!mine.length || !this.config()) return () => {};
    const stop = new AbortController();
    let streamUp = false;
    let polling = false;
    let stopStream: (() => void) | null = null;
    const days = new Map<string, { day: number; open: number; high: number; low: number; last: number }>();
    const bySymbol = new Map<string, string>(); // código da OANDA → símbolo nosso
    let streamed = new Set<string>(); // os códigos que vão no fluxo

    const emit = (symbol: string) => {
      const d = days.get(symbol);
      if (!d || stop.signal.aborted) return;
      const change = d.open ? d.last - d.open : 0;
      onQuote({ symbol, last: d.last, change, changePct: d.open ? (change / d.open) * 100 : 0, open: d.open || undefined, high: d.high, low: d.low });
    };
    /** O dia em curso de um mercado, pela vela diária. */
    const loadDay = async (symbol: string): Promise<void> => {
      const rule = oandaDayRule(this.code(symbol));
      const block = await this.bars({ symbol, tf: DAY, to: tradingDay(this.now() / 1000, rule) + DAY, countBack: 1 }, stop.signal);
      const b = block.bars[block.bars.length - 1];
      if (!b || stop.signal.aborted) return;
      const d = days.get(symbol);
      if (d && d.day > b.time) return;
      days.set(symbol, { day: b.time, open: b.open, high: b.high, low: b.low, last: b.close });
      emit(symbol);
    };
    const onPrice = (code: string, mid: number, time: number) => {
      const symbol = bySymbol.get(code);
      if (!symbol || !(mid > 0)) return;
      const d = days.get(symbol);
      const day = tradingDay(time, oandaDayRule(code));
      if (!d || day > d.day) {
        days.set(symbol, { day, open: mid, high: mid, low: mid, last: mid }); // um dia novo
        if (d) void loadDay(symbol).catch(() => undefined);
      } else {
        d.last = mid;
        if (mid > d.high) d.high = mid;
        if (mid < d.low) d.low = mid;
      }
      emit(symbol);
    };
    const polled = () => mine.filter((s) => !(streamUp && streamed.has(this.code(s))));

    const poll = async () => {
      if (polling) return;
      polling = true;
      for (;;) {
        await delay(this.quotePollMs, stop.signal).catch(() => undefined);
        const list = polled();
        if (stop.signal.aborted || !list.length) break;
        let wait = 0;
        try {
          const priced = list.filter((s) => streamed.has(this.code(s)));
          if (priced.length) {
            const s = await this.session(this.requireConfig(), stop.signal);
            const codes = priced.map((x) => this.code(x)).join(',');
            const r = await this.get<{ prices?: PriceLine[] }>(
              s.rest,
              s.token,
              `/v3/accounts/${encodeURIComponent(s.account)}/pricing?instruments=${encodeURIComponent(codes)}`,
              stop.signal,
            );
            for (const p of r.prices ?? []) if (p.instrument) onPrice(p.instrument, midOf(p), p.time ? oandaTime(p.time) : this.now() / 1000);
          }
          for (const symbol of list.filter((s) => !streamed.has(this.code(s)))) {
            if (stop.signal.aborted) break;
            await loadDay(symbol);
          }
        } catch (err) {
          if (isRejected(err)) wait = REJECTED_RETRY_MS;
        }
        if (wait) await delay(wait, stop.signal).catch(() => undefined);
      }
      polling = false;
    };

    const start = async () => {
      await this.symbols().catch(() => undefined);
      if (stop.signal.aborted) return;
      for (const s of mine) bySymbol.set(this.code(s), s);
      streamed = new Set([...bySymbol.keys()].filter((c) => this.list?.tradeable.has(c)));
      if (streamed.size) {
        stopStream = this.pricing([...streamed], onPrice, (up) => {
          streamUp = up;
          if (!up) void poll();
        });
      }
      // O dia de cada um (4 pedidos de cada vez): a primeira cotação, mesmo com o mercado fechado.
      for (let i = 0; i < mine.length && !stop.signal.aborted; i += 4) {
        await Promise.all(mine.slice(i, i + 4).map((s) => loadDay(s).catch(() => undefined)));
      }
      void poll();
    };
    void start();

    return this.track(() => {
      stop.abort();
      stopStream?.();
    });
  }

  // -------------------------------------------------------------------------------------------

  async probe(credentials?: Credentials | null): Promise<CheckResult[]> {
    const cfg = credentials ? oandaConfig(credentials) : this.config();
    if (!cfg) return [unconfiguredCheck('oanda.rest', 'oanda', 'OANDA REST'), unconfiguredCheck('oanda.stream', 'oanda', 'OANDA fluxo de preços')];
    let session: Session | null = null;
    /** Um erro HTTP da OANDA no formato da página de estado (401/403 = token recusado). */
    const asCheck = (err: unknown): Partial<CheckResult> => {
      if (!(err instanceof HttpError)) throw err;
      return { status: isRejected(err) ? 'key_rejected' : 'offline', latencyMs: null, httpStatus: err.status, error: err.message };
    };

    const rest = await timedCheck({ id: 'oanda.rest', provider: 'oanda', label: 'OANDA REST' }, async () => {
      try {
        const signal = timeoutSignal(PROBE_TIMEOUT_MS);
        const s = await this.resolve(cfg, signal);
        await this.get(s.rest, s.token, `/v3/accounts/${encodeURIComponent(s.account)}/summary`, signal);
        session = s;
        return { httpStatus: 200 };
      } catch (err) {
        return asCheck(translate(err));
      }
    });

    const stream = await timedCheck({ id: 'oanda.stream', provider: 'oanda', label: 'OANDA fluxo de preços' }, async () => {
      const s = session as Session | null;
      if (!s) return { status: rest.status === 'key_rejected' ? 'key_rejected' : 'offline', latencyMs: null, httpStatus: rest.httpStatus, error: rest.error };
      const aborter = new AbortController();
      const timer = setTimeout(() => aborter.abort(new Error(`Sem resposta em ${PROBE_TIMEOUT_MS / 1000} s`)), PROBE_TIMEOUT_MS);
      try {
        await new Promise<void>((resolve, reject) => {
          let opened = false;
          const onOpen = () => {
            opened = true;
            resolve();
            aborter.abort();
          };
          this.openStream(s, ['EUR_USD'], aborter, () => undefined, onOpen).then(
            () => opened || reject(new Error('O fluxo fechou sem mandar nada')),
            (err) => opened || reject(aborter.signal.aborted && aborter.signal.reason instanceof Error ? aborter.signal.reason : err),
          );
        });
        return { httpStatus: 200 };
      } catch (err) {
        return asCheck(err);
      } finally {
        clearTimeout(timer);
      }
    });
    return [rest, stream];
  }

  close(): void {
    for (const stop of [...this.stops]) stop();
    this.stops.clear();
  }
}
