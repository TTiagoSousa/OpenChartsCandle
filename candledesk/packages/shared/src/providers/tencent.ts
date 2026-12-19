// Baseado no OpenBar (MIT): tencent.go.
import { sliceBefore } from '../time';
import type { Bar, BarsBlock, Quote } from '../types';
import {
  DAY,
  formatDay,
  formatLocalMinute,
  groupBars,
  mergeBar,
  openingOf,
  parseDay,
  parseLocalMinute,
  periodTime,
  wholeDays,
  type CnInstrument,
} from './cn-markets';
import { BROWSER_UA, HttpError, noteThrottle, requestJson, restingFor, retryAfterMs, type FetchFn } from './http';
import { PROBE_TIMEOUT_MS, timeoutSignal } from './provider';

/**
 * O Tencent (腾讯财经, gtimg.cn), a reserva do Eastmoney: as mesmas ações A, as de Hong Kong e os
 * índices, sem chave. As velas vêm ajustadas para trás a partir da mais recente (前复权) como as
 * do Eastmoney, e os volumes das ações A em lotes de 100, também como no Eastmoney.
 *
 * - Dias e semanas: /appstock/app/fqkline/get (hkfqkline em Hong Kong), até 640 por pedido.
 * - Minutos das ações A: /appstock/app/kline/mkline (no ifzq.gtimg.cn: o web.ifzq redireciona
 *   para um servidor inalcançável), 800 por pedido, para trás a partir de uma hora; guarda mais
 *   do que o Eastmoney (cerca de 4 semanas de 1 min, 6 meses de 5 min, um ano de 60 min).
 * - Hong Kong não tem velas abaixo do dia: só o preço de cada minuto dos últimos 5 dias
 *   (/appstock/app/day/query), de onde se fazem as velas de 1 min e as outras.
 * - Os volumes dos índices de Hong Kong não são ações (152 mil milhões no HSI num dia): ficam 0.
 * - Cotações: qt.gtimg.cn/q=sh600519,hk00700 em GBK.
 */

export const TENCENT_WEB = 'https://web.ifzq.gtimg.cn';
export const TENCENT_BARS = 'https://ifzq.gtimg.cn';
export const TENCENT_PRICES = 'https://qt.gtimg.cn';

const DAYS_PAGE = 640;
const MINUTES_PAGE = 800;
/** No máximo 8 páginas de minutos por pedido de histórico (1000 velas de 3 min = 3000 de 1). */
const MAX_PAGES = 8;
const QUOTES_PER_REQUEST = 50;

/** Como fazer as nossas velas com as do Tencent. */
interface TencentPlan {
  /** Dias ou semanas. */
  days?: 'day' | 'week';
  /** A unidade dos minutos das ações A (m1, m5, m15, m30, m60) e a duração, em segundos. */
  unit?: string;
  unitSec?: number;
  /** Agrupar de `n` em `n` passos de `step` segundos (a partir de cada abertura). */
  step?: number;
  n?: number;
  /** Em Hong Kong: velas de `hkStep` segundos de `hkN` em `hkN`, feitas dos minutos. */
  hkStep: number;
  hkN: number;
}

const m = (unitSec: number, step?: number, n?: number, hkStep = unitSec, hkN = 1): TencentPlan => ({
  unit: `m${unitSec / 60}`,
  unitSec,
  step,
  n,
  hkStep,
  hkN,
});

const PLANS: Record<number, TencentPlan> = {
  60: m(60),
  180: m(60, 60, 3, 60, 3),
  300: m(300),
  900: m(900),
  1800: m(1800),
  3600: m(3600),
  7200: m(3600, 3600, 2, 3600, 2),
  14400: m(3600, 3600, 4, 3600, 4),
  86400: { days: 'day', hkStep: 0, hkN: 0 },
  604800: { days: 'week', hkStep: 0, hkN: 0 },
};

export function tencentPlan(tf: number): TencentPlan {
  const p = PLANS[tf];
  if (!p) throw new HttpError(400, `Intervalo não suportado pelo Tencent: ${tf} s`);
  return p;
}

/** Os volumes do Tencent em ações: lotes de 100 nas ações A; nenhum nos índices de Hong Kong. */
const lotOf = (inst: CnInstrument) => (inst.mainland ? 100 : inst.kind === 'index' ? 0 : 1);

/** Uma linha de velas do Tencent: [quando, abertura, fecho, máximo, mínimo, volume, …]. */
type Row = [string, ...unknown[]];

function rowsOf(raw: unknown, code: string): Row[] {
  if (!Array.isArray(raw)) throw new Error(`tencent ${code}: sem velas`);
  return raw.filter((r): r is Row => Array.isArray(r) && r.length >= 6 && typeof r[0] === 'string');
}

function rowBar(r: Row, time: number, lot: number): Bar | null {
  const [o, c, h, l, v] = [r[1], r[2], r[3], r[4], r[5]].map((x) => Number(x));
  if (![o, c, h, l].every(Number.isFinite) || !Number.isFinite(time)) return null;
  return { time, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v * lot : 0 };
}

export interface TencentOptions {
  fetch?: FetchFn;
  /** Tempo limite por pedido, em ms. */
  timeoutMs?: number;
}

export class TencentSource {
  private fetchFn: FetchFn;
  private timeoutMs: number;

  constructor(options: TencentOptions = {}) {
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS * 2;
  }

  /** O que o Tencent tem de `code` num pedido de velas. */
  private async get(base: string, path: string, code: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const r = await requestJson<{ msg?: string; data?: unknown }>(base + path, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: timeoutSignal(this.timeoutMs, signal),
      fetch: this.fetchFn,
    });
    // Um código desconhecido recebe "data":[] e uma mensagem.
    const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? (r.data as Record<string, unknown>)[code] : undefined;
    if (!data || typeof data !== 'object') throw new HttpError(404, `tencent: sem o mercado ${code}${r.msg ? ` (${r.msg})` : ''}`);
    return data as Record<string, unknown>;
  }

  /**
   * Até `limit` dias (ou semanas) datados até `endDay` ("YYYY-MM-DD", "" = hoje), das mais antigas
   * para as mais novas, e se o Tencent ainda tem mais antigas. Páginas de 640.
   */
  async days(inst: CnInstrument, weekly: boolean, endDay: string, limit: number, signal?: AbortSignal): Promise<{ bars: Bar[]; more: boolean }> {
    const unit = weekly ? 'week' : 'day';
    const path = inst.exchange === 'HKEX' ? '/appstock/app/hkfqkline/get' : '/appstock/app/fqkline/get';
    const lot = lotOf(inst);
    let day = endDay;
    let out: Bar[] = [];
    let more = true;
    while (out.length < limit) {
      const n = Math.min(limit - out.length, DAYS_PAGE);
      const f = await this.get(TENCENT_WEB, `${path}?param=${inst.tencent},${unit},,${day},${n},qfq`, inst.tencent, signal);
      // As ações vêm ajustadas (qfqday); os índices nunca (day).
      const rows = rowsOf(f[`qfq${unit}`] ?? f[unit], inst.tencent);
      const page: Bar[] = [];
      for (const r of rows) {
        const b = rowBar(r, periodTime(parseDay(r[0]), weekly), lot);
        if (b && (!page.length || b.time > page[page.length - 1].time)) page.push(b);
      }
      const oldest = out[0]?.time ?? Infinity;
      out = [...page.filter((b) => b.time < oldest), ...out];
      if (rows.length < n) {
        more = false;
        break;
      }
      day = formatDay(parseDay(rows[0][0]) - DAY, '-');
    }
    return { bars: out, more };
  }

  /**
   * Velas de `unit` (m1…m60) de uma ação A datadas antes de `before` ("YYYYMMDDHHmm", "" = agora),
   * pelo menos `rows` (páginas de 800 para trás) ou todas as que o Tencent guarda, e se pode ter
   * mais. O Tencent data-as pelo fim, em hora de Pequim: 202612021450 são os 5 min desde as 14:45;
   * a de 1 min das 09:30 (o leilão) junta-se ao primeiro minuto.
   */
  async minutes(
    inst: CnInstrument,
    plan: TencentPlan,
    before: string,
    rows: number,
    signal?: AbortSignal,
    page = MINUTES_PAGE,
  ): Promise<{ bars: Bar[]; more: boolean }> {
    const unit = plan.unit!;
    const step = plan.unitSec!;
    let raw: Row[] = [];
    let more = true;
    for (let n = 0; more && raw.length < rows && n < MAX_PAGES; n++) {
      let got: Row[];
      try {
        const f = await this.get(TENCENT_BARS, `/appstock/app/kline/mkline?param=${inst.tencent},${unit},${before},${page}`, inst.tencent, signal);
        got = rowsOf(f[unit], inst.tencent);
      } catch (err) {
        if (raw.length && !signal?.aborted) break; // as mais antigas ficam para outra vez
        throw err;
      }
      raw = [...got, ...raw];
      more = got.length === page;
      if (more) before = got[0][0];
    }
    const lot = lotOf(inst);
    const out: Bar[] = [];
    for (const r of raw) {
      const b = rowBar(r, openingOf(inst, parseLocalMinute(r[0]), step), lot);
      if (b && (!out.length || b.time >= out[out.length - 1].time)) mergeBar(out, b);
    }
    return { bars: out, more };
  }

  /**
   * As velas de 1 min dos últimos 5 dias de um mercado de Hong Kong, feitas do preço de cada
   * minuto ("0931 349.600 1041811 …": o fim do minuto, o último preço, o volume do dia até aí).
   * Um minuto abre ao preço do anterior; os leilões (9:30, 13:00) juntam-se ao minuto seguinte.
   */
  async points(inst: CnInstrument, signal?: AbortSignal): Promise<Bar[]> {
    const f = await this.get(TENCENT_WEB, `/appstock/app/day/query?code=${inst.tencent}`, inst.tencent, signal);
    const days = Array.isArray(f.data) ? (f.data as { date?: string; data?: unknown }[]) : [];
    const lot = lotOf(inst);
    const out: Bar[] = [];
    for (const d of [...days].reverse()) {
      // Vêm do mais recente para o mais antigo.
      const midnight = parseDay(d.date ?? '') - 8 * 3600;
      if (!Number.isFinite(midnight) || !Array.isArray(d.data)) continue;
      let last = NaN;
      let total = 0;
      for (const p of d.data) {
        const [hhmm, priceS, sumS] = String(p).trim().split(/\s+/);
        const price = Number(priceS);
        const sum = Number(sumS);
        if (!/^\d{4}$/.test(hhmm ?? '') || !Number.isFinite(price) || !Number.isFinite(sum)) continue;
        const end = midnight + Number(hhmm.slice(0, 2)) * 3600 + Number(hhmm.slice(2)) * 60;
        const open = Number.isFinite(last) ? last : price;
        mergeBar(out, {
          time: openingOf(inst, end, 60),
          open,
          high: Math.max(open, price),
          low: Math.min(open, price),
          close: price,
          volume: Math.max(0, sum - total) * lot,
        });
        last = price;
        total = sum;
      }
    }
    return out;
  }

  /** Um bloco de histórico, das mais antigas para as mais novas, antes de `to` (exclusivo). */
  async bars(inst: CnInstrument, tf: number, to: number, countBack: number, signal?: AbortSignal): Promise<BarsBlock> {
    const p = tencentPlan(tf);
    if (p.days) {
      const weekly = p.days === 'week';
      // As semanas vêm datadas pelo último dia de negociação: pede-se até ao fim da semana de `to`.
      const end = formatDay(to - 1 + (weekly ? 6 * DAY : 0), '-');
      const got = await this.days(inst, weekly, end, countBack + 1, signal);
      const block = sliceBefore(got.bars, to, countBack);
      return { bars: block.bars, noMore: !got.more && block.noMore };
    }
    if (inst.exchange === 'HKEX') {
      const pts = await this.points(inst, signal);
      const bars = tf === 60 ? pts : groupBars(inst, pts, p.hkStep, p.hkN);
      const block = sliceBefore(bars, to, countBack);
      return { bars: block.bars, noMore: block.noMore };
    }
    const per = p.n ? Math.max(1, Math.round((p.step! * p.n) / p.unitSec!)) : 1;
    const got = await this.minutes(inst, p, formatLocalMinute(to + 60), countBack * per + per, signal);
    let bars = got.bars;
    if (p.n) bars = groupBars(inst, got.more ? wholeDays(bars) : bars, p.step!, p.n);
    const block = sliceBefore(bars, to, countBack);
    return { bars: block.bars, noMore: !got.more && block.noMore };
  }

  /** As velas mais recentes (a em curso e as anteriores), para as consultas em tempo real. */
  async latest(inst: CnInstrument, tf: number, signal?: AbortSignal): Promise<Bar[]> {
    const p = tencentPlan(tf);
    if (p.days) return (await this.days(inst, p.days === 'week', '', 2, signal)).bars;
    if (inst.exchange === 'HKEX') {
      const pts = await this.points(inst, signal);
      return (tf === 60 ? pts : groupBars(inst, pts, p.hkStep, p.hkN)).slice(-3);
    }
    const per = p.n ? Math.max(1, Math.round((p.step! * p.n) / p.unitSec!)) : 1;
    const got = await this.minutes(inst, p, '', 1, signal, Math.min(MINUTES_PAGE, per * 3 + 5));
    const bars = p.n ? groupBars(inst, got.bars, p.step!, p.n) : got.bars;
    return bars.slice(-3);
  }

  /** O nome e as casas decimais de um mercado (o nome do resumo que vem com as velas). */
  async symbol(inst: CnInstrument, signal?: AbortSignal): Promise<{ name: string; englishName?: string; precision: number }> {
    const path = inst.exchange === 'HKEX' ? '/appstock/app/hkfqkline/get' : '/appstock/app/fqkline/get';
    const f = await this.get(TENCENT_WEB, `${path}?param=${inst.tencent},day,,,1,qfq`, inst.tencent, signal);
    const qt = (f.qt as Record<string, unknown> | undefined)?.[inst.tencent];
    if (!Array.isArray(qt) || qt.length < 4 || typeof qt[1] !== 'string') throw new HttpError(404, `tencent: sem o mercado ${inst.tencent}`);
    const price = String(qt[3]);
    const dot = price.indexOf('.');
    // Os índices ficam com a precisão nossa (o Tencent escreve o HSI com 3 casas, o Eastmoney com 2).
    const precision = inst.kind === 'index' || dot < 0 ? inst.precision : price.length - dot - 1;
    const english = typeof qt[46] === 'string' && /^[A-Za-z][\x20-\x7e]*$/.test(qt[46]) ? qt[46] : undefined;
    return { name: qt[1], englishName: english, precision };
  }

  /** Um pedido ao qt.gtimg.cn, que responde em GBK (o `requestText` leria UTF-8). */
  private async gbk(url: string, signal?: AbortSignal): Promise<string> {
    const host = new URL(url).host;
    const rest = restingFor(host);
    if (rest > 0) throw new HttpError(429, `${host}: em descanso mais ${Math.ceil(rest / 1000)} s depois de um limite de pedidos`, rest);
    const res = await this.fetchFn(url, { headers: { 'User-Agent': BROWSER_UA }, signal: timeoutSignal(this.timeoutMs, signal) });
    const bytes = new Uint8Array(await res.arrayBuffer());
    let text: string;
    try {
      text = new TextDecoder('gbk').decode(bytes);
    } catch {
      text = new TextDecoder().decode(bytes);
    }
    if (!res.ok) {
      const err = new HttpError(res.status, `${host}: HTTP ${res.status} ${text.slice(0, 200)}`.trim(), retryAfterMs(res.headers.get('retry-after')));
      noteThrottle(host, err);
      throw err;
    }
    return text;
  }

  /**
   * As cotações, 50 por pedido, em linhas v_sh600795="1~国电电力~600795~5.42~5.46~5.45~…": o
   * nome, o código, o preço, o fecho anterior, a abertura, o volume; máximo e mínimo 31 e 32
   * campos depois do código. Procura-se o código em vez de contar campos desde o início.
   */
  async quotes(insts: CnInstrument[], signal?: AbortSignal): Promise<Quote[]> {
    const byCode = new Map(insts.map((i) => [i.tencent, i]));
    const codes = [...byCode.keys()];
    const out: Quote[] = [];
    for (let i = 0; i < codes.length; i += QUOTES_PER_REQUEST) {
      const text = await this.gbk(`${TENCENT_PRICES}/q=${codes.slice(i, i + QUOTES_PER_REQUEST).join(',')}`, signal);
      for (const line of text.split(';')) {
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const inst = byCode.get(line.slice(0, eq).trim().replace(/^v_/, ''));
        if (!inst) continue;
        const f = line.slice(eq + 1).trim().replace(/^"|"$/g, '').split('~');
        const at = f.indexOf(inst.code);
        if (at < 0) continue;
        const num = (k: number) => {
          const v = Number(f[at + k]);
          return Number.isFinite(v) && v > 0 ? v : undefined;
        };
        const last = num(1);
        if (!last) continue; // suspensa, ou ainda sem negócio
        const prev = num(2);
        const vol = num(4);
        const lot = lotOf(inst);
        const change = prev ? last - prev : 0;
        out.push({
          symbol: inst.symbol,
          last,
          change,
          changePct: prev ? (change / prev) * 100 : 0,
          open: num(3),
          high: num(31),
          low: num(32),
          volume: vol !== undefined && lot ? vol * lot : undefined,
        });
      }
    }
    return out;
  }
}
