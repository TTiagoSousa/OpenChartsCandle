/**
 * Baseado no OpenBar (MIT): o Sina Finance como reserva do Yahoo, pelos pedidos públicos que o
 * próprio site faz (sem chave). Tem as ações e ETFs dos EUA (minutos e dias), os futuros
 * principais da CME (NQ, ES, YM, GC, SI, CL; os micro são outro produto e não se passam por
 * estes) e os pares de moedas. Só se usa quando o Yahoo falha.
 *
 * O Sina responde 403 sem o Referer do site; as cotações vêm em GBK e as velas em JSONP. As
 * velas intradiárias trazem a hora do fim do período (em Nova Iorque nas ações, em Pequim nos
 * futuros e no forex).
 */
import type { Bar, Quote } from '../types';
import { requestText, type FetchFn } from './http';
import { futureCode, type YahooInstrument } from './yahoo-catalog';
import { parseLocal, utcDay } from './yahoo-zone';

export const SINA_REFERER = 'https://finance.sina.com.cn';
const SINA_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const NY = 'America/New_York';
const BEIJING = 'Asia/Shanghai';
const DAY = 86400;

/** Os futuros que o Sina cota (os contratos principais, não os micro). */
const SINA_FUTURES = new Set(['NQ', 'ES', 'YM', 'GC', 'SI', 'CL']);

/** Como o Sina conhece um mercado. */
export interface SinaMarket {
  kind: 'us' | 'future' | 'fx';
  /** O código nas velas: AAPL, NQ, fx_seurusd. */
  code: string;
  /** O código nas cotações (hq.sinajs.cn): gb_aapl, hf_NQ, fx_seurusd. */
  quote: string;
}

/** O mercado do Sina de um instrumento, se o Sina o tiver. */
export function sinaMarket(inst: YahooInstrument): SinaMarket | undefined {
  if (inst.kind === 'us') {
    // A classe vai com ponto nas velas (BRK.B) e com $ nas cotações (gb_brk$b).
    const code = inst.symbol.symbol.slice(inst.symbol.symbol.indexOf(':') + 1);
    return { kind: 'us', code, quote: `gb_${code.replace('.', '$').toLowerCase()}` };
  }
  if (inst.kind === 'future') {
    const code = futureCode(inst.symbol.symbol);
    return SINA_FUTURES.has(code) ? { kind: 'future', code, quote: `hf_${code}` } : undefined;
  }
  if (inst.kind === 'fx') {
    const code = `fx_s${inst.symbol.symbol.slice(3).toLowerCase()}`;
    return { kind: 'fx', code, quote: code };
  }
  return undefined;
}

/** Os minutos que o Sina tem de cada família, do maior para o menor (em segundos). */
const SINA_BASES: Record<SinaMarket['kind'], number[]> = {
  us: [3600, 1800, 900, 300, 60],
  future: [3600, 900, 300],
  fx: [3600, 900, 300],
};

/** A vela do Sina de onde se fazem as de `tf` (a maior que divide `tf`; dias para dias e semanas). */
export function sinaBase(kind: SinaMarket['kind'], tf: number): number | undefined {
  if (tf >= DAY) return DAY;
  return SINA_BASES[kind].find((b) => tf % b === 0);
}

/** Tira o JSONP: "/*…*\/ var _x=(…);" → o que está entre os parênteses. */
export function jsonpBody(text: string): string {
  let s = text.trim();
  const comment = s.indexOf('*/');
  if (comment >= 0) s = s.slice(comment + 2).trim();
  s = s.replace(/;$/, '').trim();
  const open = s.indexOf('(');
  if (open >= 0 && s.endsWith(')')) s = s.slice(open + 1, -1);
  if (!s || s === 'null') throw new Error('Sina: resposta vazia');
  return s;
}

const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

/** Um fator de 前复权 do Sina: preço ajustado = preço × f + c, a partir do dia `t` (segundos UTC). */
export interface SinaFactor {
  t: number;
  f: number;
  c: number;
}

/** Lê "var AAPL_qfq= {…};" nos fatores, dos mais antigos para os mais novos. */
export function parseSinaFactors(text: string): SinaFactor[] {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) throw new Error('Sina: fatores de ajuste ilegíveis');
  const body = JSON.parse(text.slice(i, j + 1)) as { data?: { d?: string; f?: string; c?: string }[] };
  const out: SinaFactor[] = [];
  for (const row of body.data ?? []) {
    const t = utcDay(row.d ?? '');
    const f = num(row.f);
    const c = num(row.c);
    if (!Number.isFinite(t) || !(f > 0)) continue;
    out.push({ t, f, c });
  }
  if (!out.length) throw new Error('Sina: sem fatores de ajuste');
  return out.sort((a, b) => a.t - b.t);
}

/** O fator em vigor em `t`: o mais recente até esse dia, ou o mais antigo antes do início da lista. */
export function sinaFactorAt(factors: SinaFactor[], t: number): SinaFactor {
  if (!factors.length) return { t: 0, f: 1, c: 0 };
  let lo = 0;
  let hi = factors.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (factors[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return factors[found];
}

/**
 * Ajusta as velas. `splits` só aplica o fator multiplicativo (os desdobramentos: como o
 * Yahoo e o TradingView mostram por omissão); `all` também os dividendos (前复权, como o
 * adjclose do Yahoo).
 */
export function applySinaFactors(bars: Bar[], factors: SinaFactor[], mode: 'splits' | 'all'): void {
  if (!factors.length) return;
  for (const b of bars) {
    const { f, c: add } = sinaFactorAt(factors, b.time);
    const c = mode === 'all' ? add : 0;
    b.open = b.open * f + c;
    b.high = b.high * f + c;
    b.low = b.low * f + c;
    b.close = b.close * f + c;
  }
}

/** Um `fetch` que lê a resposta em GBK (as cotações do Sina), ou em UTF-8 se não houver GBK. */
export function gbkFetch(fetchFn: FetchFn): FetchFn {
  return (async (input: Parameters<FetchFn>[0], init?: Parameters<FetchFn>[1]) => {
    const res = await fetchFn(input, init);
    const bytes = await res.arrayBuffer();
    let text: string;
    try {
      text = new TextDecoder('gbk').decode(bytes);
    } catch {
      text = new TextDecoder().decode(bytes);
    }
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as FetchFn;
}

interface SinaRow {
  d?: string;
  o?: string;
  h?: string;
  l?: string;
  c?: string;
  v?: string;
}

const rowBar = (time: number, r: SinaRow): Bar | null => {
  const open = num(r.o);
  const high = num(r.h);
  const low = num(r.l);
  const close = num(r.c);
  if (!(open > 0 && high > 0 && low > 0 && close > 0) || !Number.isFinite(time)) return null;
  return { time, open, high, low, close, volume: num(r.v) };
};

export interface SinaOptions {
  fetch?: FetchFn;
  now?: () => number;
  adjustment?: 'splits' | 'all';
}

/** O cliente do Sina: velas e cotações dos mercados que `sinaMarket` conhece. */
export class SinaClient {
  private fetchFn: FetchFn;
  private now: () => number;
  /** Pode mudar com as definições do Yahoo (`YahooBackup.setAdjustment`). */
  adjustment: 'splits' | 'all';
  /** Os fatores de ajuste de cada ação, partilhados por todos os gráficos (1 dia; 10 min depois de um erro). */
  private factors = new Map<string, { at: number; factors: SinaFactor[]; failed: boolean }>();

  constructor(options: SinaOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.adjustment = options.adjustment ?? 'splits';
  }

  private get(url: string, signal?: AbortSignal, gbk = false): Promise<string> {
    return requestText(url, {
      headers: { 'User-Agent': SINA_UA, Accept: '*/*', Referer: SINA_REFERER },
      signal,
      fetch: gbk ? gbkFetch(this.fetchFn) : this.fetchFn,
    });
  }

  private async rows<T>(url: string, signal?: AbortSignal): Promise<T[]> {
    const rows = JSON.parse(jsonpBody(await this.get(url, signal))) as unknown;
    if (!Array.isArray(rows)) throw new Error('Sina: resposta sem velas');
    return rows as T[];
  }

  /** Os fatores de ajuste de uma ação dos EUA; sem eles ficam as velas como vêm (melhor do que nada). */
  async factorsOf(code: string, signal?: AbortSignal): Promise<SinaFactor[]> {
    const cached = this.factors.get(code);
    const ttl = cached?.failed ? 10 * 60_000 : 24 * 3600_000;
    if (cached && this.now() - cached.at < ttl) return cached.factors;
    try {
      const text = await this.get(`${SINA_REFERER}/us_stock/company/reinstatement/${encodeURIComponent(code)}_qfq.js`, signal);
      const factors = parseSinaFactors(text);
      this.factors.set(code, { at: this.now(), factors, failed: false });
      return factors;
    } catch (err) {
      if (signal?.aborted) throw err;
      this.factors.set(code, { at: this.now(), factors: [], failed: true });
      return [];
    }
  }

  /**
   * As velas que o Sina tem de `m` em `base` segundos (60 a 3600, ou um dia), das mais antigas
   * para as mais novas, com a hora do início de cada uma. Os dias à meia-noite UTC do dia local.
   */
  async bars(m: SinaMarket, base: number, signal?: AbortSignal): Promise<Bar[]> {
    const minutes = base / 60;
    const out: Bar[] = [];
    if (m.kind === 'us') {
      const code = encodeURIComponent(m.code);
      const url =
        base >= DAY
          ? `https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20_x=/US_MinKService.getDailyK?symbol=${code}&_=1`
          : `https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20_x=/US_MinKService.getMinK?symbol=${code}&type=${minutes}`;
      const [rows, factors] = await Promise.all([this.rows<SinaRow>(url, signal), this.factorsOf(m.code, signal)]);
      for (const r of rows) {
        const t = base >= DAY ? utcDay(r.d ?? '') : parseLocal(r.d ?? '', NY) - base;
        const bar = rowBar(t, r);
        if (bar) out.push(bar);
      }
      // As velas do Sina vêm sem ajuste: põem-se na mesma base do Yahoo.
      const sorted = out.sort((a, b) => a.time - b.time);
      applySinaFactors(sorted, factors, this.adjustment);
      return sorted;
    }
    if (m.kind === 'future') {
      const code = encodeURIComponent(m.code);
      if (base >= DAY) {
        const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_x=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=${code}&_=1`;
        const rows = await this.rows<{ date?: string; open?: string; high?: string; low?: string; close?: string; volume?: string }>(url, signal);
        for (const r of rows) {
          const bar = rowBar(utcDay(r.date ?? ''), { o: r.open, h: r.high, l: r.low, c: r.close, v: r.volume });
          if (bar) out.push(bar);
        }
      } else {
        const url = `https://gu.sina.cn/ft/api/jsonp.php/var%20_x=/GlobalService.getMink?symbol=${code}&type=${minutes}`;
        for (const r of await this.rows<SinaRow>(url, signal)) {
          const bar = rowBar(parseLocal(r.d ?? '', BEIJING) - base, r);
          if (bar) out.push(bar);
        }
      }
      return out.sort((a, b) => a.time - b.time);
    }
    // Forex: sem volume.
    const code = encodeURIComponent(m.code);
    if (base >= DAY) {
      const text = await this.get(`https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_x=/NewForexService.getDayKLine?symbol=${code}&_=1`, signal);
      const start = text.indexOf('("');
      const end = text.lastIndexOf('")');
      if (start < 0 || end <= start) throw new Error('Sina: dias de forex ilegíveis');
      // "data,abertura,mínimo,máximo,fecho," separados por |.
      for (const row of text.slice(start + 2, end).split('|')) {
        const f = row.trim().replace(/^,+|,+$/g, '').split(',');
        if (f.length < 5) continue;
        const bar = rowBar(utcDay(f[0]), { o: f[1], l: f[2], h: f[3], c: f[4] });
        if (bar) out.push(bar);
      }
    } else {
      const url = `https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_x=/NewForexService.getMinKline?symbol=${code}&scale=${minutes}&datalen=1000`;
      for (const r of await this.rows<SinaRow>(url, signal)) {
        const bar = rowBar(parseLocal(r.d ?? '', BEIJING) - base, { ...r, v: '0' });
        if (bar) out.push(bar);
      }
    }
    return out.sort((a, b) => a.time - b.time);
  }

  /** A cotação de `m` (o símbolo da resposta é `symbol`). */
  async quote(m: SinaMarket, symbol: string, signal?: AbortSignal): Promise<Quote> {
    const text = await this.get(`https://hq.sinajs.cn/list=${m.quote}`, signal, true);
    const line = text.split('\n').find((l) => l.includes(`hq_str_${m.quote}=`));
    const match = line ? /="(.*)"/.exec(line) : null;
    const f = match ? match[1].split(',') : [];
    const q = sinaQuote(symbol, f);
    if (!q) throw new Error(`Sina: sem cotação de ${m.quote}`);
    return q;
  }
}

/**
 * Uma linha de hq.sinajs.cn numa cotação. Ações dos EUA: o último em 1 e o fecho da sessão
 * normal em 26; futuros: o último em 0 e a liquidação anterior em 7; forex: o último em 8 e a
 * variação do dia em 11.
 */
export function sinaQuote(symbol: string, f: string[]): Quote | null {
  let last: number;
  let prev: number;
  let extra: Partial<Quote> = {};
  if (f.length >= 27) {
    last = num(f[1]);
    prev = num(f[26]);
    extra = { open: num(f[5]) || undefined, high: num(f[6]) || undefined, low: num(f[7]) || undefined, volume: num(f[10]) || undefined };
  } else if (f.length >= 17) {
    // Forex: o último em 8, a variação em 11 (o fecho anterior não vem tal e qual).
    last = num(f[8]);
    prev = last - num(f[11]);
    extra = { high: num(f[6]) || undefined, low: num(f[7]) || undefined };
  } else if (f.length >= 12) {
    last = num(f[0]);
    prev = num(f[7]);
    extra = { open: num(f[8]) || undefined, high: num(f[4]) || undefined, low: num(f[5]) || undefined };
  } else return null;
  if (!(last > 0)) return null;
  const change = prev > 0 ? last - prev : 0;
  return { symbol, last, change, changePct: prev > 0 ? (change / prev) * 100 : 0, ...extra };
}
