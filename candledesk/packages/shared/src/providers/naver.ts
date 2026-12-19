/**
 * Baseado no OpenBar (MIT): o Naver Finance como reserva do Yahoo, pelos pedidos públicos do
 * site móvel (sem chave). Tem as ações coreanas (minutos de cerca de 6 dias e anos de dias), as
 * japonesas e os índices (só dias). O VIX tem ainda o CSV diário da Cboe, se o Naver falhar.
 * Só se usa quando o Yahoo falha.
 */
import type { Bar, Quote } from '../types';
import { requestText, type FetchFn } from './http';
import type { YahooInstrument } from './yahoo-catalog';
import { parseLocal, utcDay } from './yahoo-zone';

export const NAVER_REFERER = 'https://m.stock.naver.com/';
const NAVER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const DAY = 86400;
const SEOUL = 'Asia/Seoul';

/** Os índices que o Naver tem (o nosso id → o código do Naver). */
const NAVER_INDICES: Record<string, string> = {
  'SP:SPX': '.INX',
  'DJ:DJI': '.DJI',
  'NASDAQ:IXIC': '.IXIC',
  'NASDAQ:NDX': '.NDX',
  'CBOE:VIX': '.VIX',
  'TVC:NI225': '.N225',
  'TVC:UKX': '.FTSE',
  'XETR:DAX': '.GDAXI',
  'EURONEXT:PX1': '.FCHI',
  'KRX:KOSPI': 'KOSPI',
};

/** Como o Naver conhece um mercado. */
export interface NaverMarket {
  /** domestic: as ações e os índices coreanos; foreign: os outros. */
  scope: 'domestic' | 'foreign';
  what: 'item' | 'index';
  /** 005930, 7203.T, .N225, KOSPI. */
  code: string;
  timezone: string;
}

/** O mercado do Naver de um instrumento, se o Naver o tiver. */
export function naverMarket(inst: YahooInstrument): NaverMarket | undefined {
  const id = inst.symbol.symbol;
  const tz = inst.symbol.timezone ?? 'UTC';
  const index = NAVER_INDICES[id];
  if (index) return { scope: index.startsWith('.') ? 'foreign' : 'domestic', what: 'index', code: index, timezone: tz };
  if (inst.kind === 'krx') return { scope: 'domestic', what: 'item', code: id.slice(4), timezone: SEOUL };
  if (inst.kind === 'tse') return { scope: 'foreign', what: 'item', code: `${id.slice(4)}.T`, timezone: 'Asia/Tokyo' };
  return undefined;
}

/** Os minutos que o Naver tem: só das ações coreanas. */
const MINUTE_PATHS: [number, string][] = [
  [3600, 'minute60'],
  [900, 'minute15'],
  [300, 'minute5'],
  [60, 'minute'],
];

/** A vela do Naver de onde se fazem as de `tf`, se houver. */
export function naverBase(m: NaverMarket, tf: number): number | undefined {
  if (tf >= DAY) return DAY;
  if (m.scope !== 'domestic' || m.what !== 'item') return undefined;
  return MINUTE_PATHS.find(([b]) => tf % b === 0)?.[0];
}

const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

interface NaverRow {
  localDate?: string;
  localDateTime?: string;
  openPrice?: number | string;
  highPrice?: number | string;
  lowPrice?: number | string;
  closePrice?: number | string;
  /** O fecho das velas de minutos coreanas. */
  currentPrice?: number | string;
  accumulatedTradingVolume?: number | string;
}

interface NaverQuoteRow {
  itemCode?: string;
  reutersCode?: string;
  closePrice?: number | string;
  compareToPreviousClosePrice?: number | string;
}

/** "AAAAMMDD" (com HHmm se `withTime`) no fuso `timezone`, `days` dias a contar de `t` (segundos). */
function stamp(t: number, days: number, timezone: string, withTime: string | null): string {
  const d = new Date((t + days * DAY) * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return parts.replace(/-/g, '') + (withTime ?? '');
}

export interface NaverOptions {
  fetch?: FetchFn;
  now?: () => number;
  /** Quantos anos de dias se pedem. */
  dayYears?: number;
}

export class NaverClient {
  private fetchFn: FetchFn;
  private now: () => number;
  private dayYears: number;

  constructor(options: NaverOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.dayYears = options.dayYears ?? 3;
  }

  private get(url: string, signal?: AbortSignal, referer = NAVER_REFERER): Promise<string> {
    return requestText(url, { headers: { 'User-Agent': NAVER_UA, Accept: '*/*', Referer: referer }, signal, fetch: this.fetchFn });
  }

  private async json<T>(url: string, signal?: AbortSignal): Promise<T> {
    const text = await this.get(url, signal);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error('Naver: resposta que não é JSON');
    }
  }

  /** As velas de `m` em `base` segundos, das mais antigas para as mais novas (dias à meia-noite UTC do dia local). */
  async bars(m: NaverMarket, base: number, signal?: AbortSignal): Promise<Bar[]> {
    const nowSec = Math.floor(this.now() / 1000);
    const domestic = m.scope === 'domestic';
    let url: string;
    if (base >= DAY) {
      const from = stamp(nowSec, -Math.round(this.dayYears * 365), m.timezone, domestic ? '0000' : null);
      const to = stamp(nowSec, 1, m.timezone, domestic ? '2359' : null);
      url = `https://api.stock.naver.com/chart/${m.scope}/${m.what}/${encodeURIComponent(m.code)}/day?startDateTime=${from}&endDateTime=${to}`;
    } else {
      const path = MINUTE_PATHS.find(([b]) => b === base)?.[1];
      if (!path || !domestic || m.what !== 'item') throw new Error(`Naver: sem velas de ${base / 60} min de ${m.code}`);
      const from = stamp(nowSec, -12, SEOUL, '0000');
      const to = stamp(nowSec, 1, SEOUL, '2359');
      url = `https://api.stock.naver.com/chart/domestic/item/${encodeURIComponent(m.code)}/${path}?startDateTime=${from}&endDateTime=${to}`;
    }
    const rows = await this.json<NaverRow[]>(url, signal);
    if (!Array.isArray(rows)) throw new Error('Naver: resposta sem velas');
    const out: Bar[] = [];
    for (const r of rows) {
      const time = base >= DAY ? utcDay(r.localDate ?? '') : parseLocal(r.localDateTime ?? '', SEOUL);
      const open = num(r.openPrice);
      const close = num(r.closePrice ?? r.currentPrice) || num(r.currentPrice);
      if (!Number.isFinite(time) || !(open > 0 && close > 0)) continue;
      out.push({ time, open, high: num(r.highPrice) || Math.max(open, close), low: num(r.lowPrice) || Math.min(open, close), close, volume: num(r.accumulatedTradingVolume) });
    }
    return out.sort((a, b) => a.time - b.time);
  }

  /** A cotação de `m` (o símbolo da resposta é `symbol`). */
  async quote(m: NaverMarket, symbol: string, signal?: AbortSignal): Promise<Quote> {
    let row: NaverQuoteRow | undefined;
    if (m.what === 'item') {
      const kind = m.scope === 'domestic' ? 'domestic' : 'worldstock';
      const body = await this.json<{ datas?: NaverQuoteRow[] }>(`https://polling.finance.naver.com/api/realtime/${kind}/stock/${encodeURIComponent(m.code)}`, signal);
      row = body.datas?.find((d) => d.itemCode === m.code || d.reutersCode === m.code) ?? body.datas?.[0];
    } else if (m.scope === 'foreign') {
      row = await this.json<NaverQuoteRow>(`https://api.stock.naver.com/index/${encodeURIComponent(m.code)}/basic`, signal);
    } else {
      // Os índices coreanos: a partir dos dois últimos dias.
      const days = await this.bars(m, DAY, signal);
      const last = days[days.length - 1];
      const prev = days[days.length - 2];
      if (!last) throw new Error(`Naver: sem cotação de ${m.code}`);
      row = { closePrice: last.close, compareToPreviousClosePrice: prev ? last.close - prev.close : 0 };
    }
    const last = num(row?.closePrice);
    if (!(last > 0)) throw new Error(`Naver: sem cotação de ${m.code}`);
    const change = num(row?.compareToPreviousClosePrice);
    const prev = last - change;
    return { symbol, last, change, changePct: prev > 0 ? (change / prev) * 100 : 0 };
  }

  /** Os dias do VIX pelo CSV público da Cboe (a reserva da reserva). */
  async cboeVixDays(signal?: AbortSignal): Promise<Bar[]> {
    const text = await this.get('https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv', signal, 'https://www.cboe.com/');
    const out: Bar[] = [];
    for (const line of text.split('\n').slice(1)) {
      const f = line.trim().split(',');
      if (f.length < 5) continue;
      const time = utcDay(f[0], true);
      const [open, high, low, close] = f.slice(1, 5).map(num);
      if (Number.isFinite(time) && open > 0 && close > 0) out.push({ time, open, high, low, close, volume: 0 });
    }
    if (!out.length) throw new Error('Cboe: CSV do VIX sem dias');
    return out.sort((a, b) => a.time - b.time);
  }
}
