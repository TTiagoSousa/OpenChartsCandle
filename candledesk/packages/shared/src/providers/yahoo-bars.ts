/**
 * As contas das velas do Yahoo (e das reservas dele): que intervalo do Yahoo serve cada um dos
 * nossos, acertar as horas, juntar velas a partir da abertura de cada sessão, as semanas a
 * partir dos dias. Sem pedidos: só contas, para se poderem testar.
 */
import { bucketStart } from '../time';
import type { Bar } from '../types';

const DAY = 86400;
const WEEK = 604800;

/** Como servir um intervalo nosso com o que o Yahoo tem. */
export interface YahooPlan {
  /** O intervalo do Yahoo que se pede. */
  interval: string;
  /** A duração das velas do Yahoo, em segundos. */
  base: number;
  /** Juntam-se velas do Yahoo para fazer as nossas? */
  derived: boolean;
  /** Quantos dias para trás o Yahoo guarda (null = tudo). */
  maxDays: number | null;
  /** O maior intervalo de tempo que se pode pedir de uma vez, em dias (null = sem limite). */
  maxSpanDays: number | null;
}

export const plan = (interval: string, base: number, tf: number, maxDays: number | null, maxSpanDays: number | null): YahooPlan => ({
  interval,
  base,
  derived: base !== tf,
  maxDays,
  maxSpanDays,
});

const PLANS: Record<number, YahooPlan> = {
  60: plan('1m', 60, 60, 30, 7),
  180: plan('1m', 60, 180, 30, 7),
  300: plan('5m', 300, 300, 60, 60),
  900: plan('15m', 900, 900, 60, 60),
  1800: plan('30m', 1800, 1800, 60, 60),
  3600: plan('60m', 3600, 3600, 730, 730),
  7200: plan('60m', 3600, 7200, 730, 730),
  14400: plan('60m', 3600, 14400, 730, 730),
  86400: plan('1d', DAY, DAY, null, null),
  // As semanas fazem-se com os dias: o 1wk do Yahoo traz a semana em curso cortada ao pedido.
  604800: plan('1d', DAY, WEEK, null, null),
};

/** O plano do Yahoo para um intervalo nosso (em segundos). */
export function yahooPlan(tf: number): YahooPlan {
  const p = PLANS[tf];
  if (!p) throw new Error(`Intervalo não suportado pelo Yahoo: ${tf} s`);
  return p;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** O dia local (no fuso `timezone`) de `t`, como meia-noite UTC desse dia, em segundos. */
export function localDay(t: number, timezone: string): number {
  let format = dayFormats.get(timezone);
  if (!format) {
    const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
    try {
      format = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: timezone });
    } catch {
      format = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' });
    }
    dayFormats.set(timezone, format);
  }
  const parts = format.formatToParts(new Date(t * 1000));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day')) / 1000;
}

/** Junta a `into` uma vela seguinte do mesmo período (`b` é a mais recente). */
export function merge(into: Bar, b: Bar): void {
  if (b.high > into.high) into.high = b.high;
  if (b.low < into.low) into.low = b.low;
  into.close = b.close;
  into.volume += b.volume;
}

/**
 * Acerta as horas das velas do Yahoo. Nas intradiárias, a última traz muitas vezes a hora da
 * última cotação (15:59:58) em vez do início do período: alinha-se pela grelha de `alignRef`
 * (uma hora de início de vela conhecida). Os dias passam a meia-noite UTC do dia local (o Yahoo
 * dá a hora de abertura da sessão). O ponto que o Yahoo acrescenta no fecho da sessão (16:00 em
 * Nova Iorque, `sessionEnds`) junta-se à última vela em vez de fazer uma vela sozinho.
 *
 * `dayShift` (segundos) adianta o dia: os futuros da CME abrem às 18:00 de Nova Iorque o dia de
 * negociação seguinte, por isso o dia deles é o de `t + 6 h`.
 */
export function normalizeYahoo(raw: Bar[], plan: YahooPlan, timezone: string, alignRef?: number, sessionEnds?: Set<number>, dayShift = 0): Bar[] {
  const out: Bar[] = [];
  const ref = alignRef ?? raw[0]?.time ?? 0;
  for (const r of raw) {
    let time: number;
    const prev = out[out.length - 1];
    if (plan.base < DAY && sessionEnds?.has(r.time)) {
      if (!prev) continue;
      time = prev.time;
    } else if (plan.base < DAY) time = r.time - ((((r.time - ref) % plan.base) + plan.base) % plan.base);
    else time = localDay(r.time + dayShift, timezone);
    if (prev && prev.time === time) {
      // É a mesma vela outra vez (o ponto final do Yahoo repete a vela em curso, ou o dia de
      // hoje dentro da semana): os volumes não se somam.
      if (r.high > prev.high) prev.high = r.high;
      if (r.low < prev.low) prev.low = r.low;
      prev.close = r.close;
      prev.volume = Math.max(prev.volume, r.volume);
    }
    else if (prev && prev.time > time) continue; // fora de ordem: ignora
    else out.push({ ...r, time });
  }
  return out;
}

/** Onde começa a sessão (o dia local) em curso, para juntar velas a partir da abertura. */
export interface SessionAnchor {
  day: number;
  start: number;
}

/**
 * Junta velas intradiárias em velas de `tf` segundos a contar da primeira vela de cada dia local
 * (a abertura da sessão: 9:30, 13:30, 17:30 em Nova Iorque para 4 h; 18:00, 22:00, 2:00… nos
 * futuros, com `dayShift` de 6 h). `anchor` continua um dia já começado (nas consultas em tempo
 * real, que só pedem as velas mais recentes).
 */
export function sessionAggregate(
  bars: Bar[],
  tf: number,
  timezone: string,
  anchor?: SessionAnchor,
  dayShift = 0,
): { bars: Bar[]; anchor?: SessionAnchor } {
  const out: Bar[] = [];
  let a = anchor;
  const days = new Map<number, number>(); // cache: 15 min → dia local (há fusos com :30 e :45)
  for (const b of bars) {
    const slot = Math.floor(b.time / 900);
    let day = days.get(slot);
    if (day === undefined) {
      day = localDay(b.time + dayShift, timezone);
      days.set(slot, day);
    }
    if (!a || a.day !== day) a = { day, start: b.time };
    const time = a.start + Math.floor((b.time - a.start) / tf) * tf;
    const cur = out[out.length - 1];
    if (cur && cur.time === time) merge(cur, b);
    else out.push({ ...b, time });
  }
  return { bars: out, anchor: a };
}

/** A segunda-feira da semana de um dia (um domingo, que no forex abre a semana, conta para a seguinte). */
export const weekOf = (day: number): number => bucketStart(day + DAY, WEEK);

/**
 * As nossas velas a partir das do Yahoo já normalizadas: semanas a partir dos dias, os
 * intervalos intradiários em falta a partir da abertura de cada sessão.
 */
export function deriveYahoo(bars: Bar[], tf: number, timezone: string, anchor?: SessionAnchor, dayShift = 0): { bars: Bar[]; anchor?: SessionAnchor } {
  if (tf !== WEEK) return sessionAggregate(bars, tf, timezone, anchor, dayShift);
  const out: Bar[] = [];
  for (const b of bars) {
    const time = weekOf(b.time);
    const cur = out[out.length - 1];
    if (cur && cur.time === time) merge(cur, b);
    else out.push({ ...b, time });
  }
  return { bars: out };
}

/** Como se contam as sessões de um mercado: o fuso, o desvio do dia e as velas que ficam. */
export interface SessionShape {
  timezone: string;
  /** Ver `normalizeYahoo`. */
  dayShift: number;
  /** Só ficam as velas intradiárias em que isto diz que sim (o horário normal dos futuros, RTH). */
  keep?: (t: number) => boolean;
}

/** O grupo (dia ou semana) de uma vela, para deitar fora o mais antigo quando vem cortado. */
export function groupOf(t: number, tf: number, shape: SessionShape): number {
  return tf === WEEK ? weekOf(t) : localDay(t + shape.dayShift, shape.timezone);
}

/**
 * Faz as velas de `tf` a partir das de `base` de uma fonte (as reservas): iguais se forem do
 * mesmo tamanho, senão juntas como as do Yahoo. Com `dropFirst`, o dia (ou a semana) mais antigo
 * fica de fora quando as velas se juntam, porque pode vir cortado a meio.
 */
export function shapeBars(bars: Bar[], base: number, tf: number, shape: SessionShape, dropFirst = true): Bar[] {
  let src = base < DAY && shape.keep ? bars.filter((b) => shape.keep!(b.time)) : bars;
  if (base === tf) return src;
  if (dropFirst && src.length) {
    const oldest = groupOf(src[0].time, tf, shape);
    src = src.filter((b) => groupOf(b.time, tf, shape) !== oldest);
  }
  return deriveYahoo(src, tf, shape.timezone, undefined, shape.dayShift).bars;
}
