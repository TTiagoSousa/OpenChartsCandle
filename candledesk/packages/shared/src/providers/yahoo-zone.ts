/**
 * Horas locais das bolsas para as fontes de reserva do Yahoo (Sina, Naver, Cboe), que escrevem
 * as datas como texto na hora da bolsa ("2026-12-01 15:20:00" em Nova Iorque, ou em Pequim).
 * Só com o Intl: sem bibliotecas de fusos.
 */

const offsetFormats = new Map<string, Intl.DateTimeFormat>();

/** Quantos segundos o fuso `timezone` está à frente do UTC no instante `t` (segundos). */
export function zoneOffset(t: number, timezone: string): number {
  let format = offsetFormats.get(timezone);
  if (!format) {
    const opts: Intl.DateTimeFormatOptions = {
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    };
    try {
      format = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: timezone });
    } catch {
      format = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' });
    }
    offsetFormats.set(timezone, format);
  }
  const parts = format.formatToParts(new Date(t * 1000));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) / 1000;
  return local - Math.floor(t);
}

/** O instante UTC (segundos) de uma hora local do fuso `timezone`. */
export function zonedTime(y: number, mo: number, d: number, h: number, mi: number, s: number, timezone: string): number {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s) / 1000;
  // Duas passagens acertam a hora nas mudanças de hora (a 2.ª corrige o desvio da 1.ª).
  let t = asUtc - zoneOffset(asUtc, timezone);
  t = asUtc - zoneOffset(t, timezone);
  return t;
}

/**
 * Lê "2026-12-01 15:20:00", "20261211090000", "2026-12-01" ou "20261201" como hora local de
 * `timezone`. Devolve segundos UTC, ou NaN se não for uma data.
 */
export function parseLocal(text: string, timezone: string): number {
  const digits = text.replace(/\D/g, '');
  if (digits.length < 8) return NaN;
  const n = (from: number, len: number) => Number(digits.slice(from, from + len) || 0);
  const y = n(0, 4);
  const mo = n(4, 2);
  const d = n(6, 2);
  if (!(y > 1900 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return NaN;
  return zonedTime(y, mo, d, n(8, 2), n(10, 2), n(12, 2), timezone);
}

/** Um dia ("2026-12-01", "20261201" ou "12/01/2026" com `us`) como meia-noite UTC desse dia, em segundos. */
export function utcDay(text: string, us = false): number {
  if (us) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
    return m ? Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])) / 1000 : NaN;
  }
  const digits = text.replace(/\D/g, '');
  if (digits.length < 8) return NaN;
  return Date.UTC(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)) - 1, Number(digits.slice(6, 8))) / 1000;
}

/** Os segundos desde a meia-noite local de `t` no fuso `timezone`. */
export function secondsOfDay(t: number, timezone: string): number {
  const local = t + zoneOffset(t, timezone);
  return ((local % 86400) + 86400) % 86400;
}
