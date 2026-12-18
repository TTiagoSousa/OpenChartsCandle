import i18n, { dateLocale } from '../i18n';

/** "há 3 min", "agora mesmo"… */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return i18n.t('time.never');
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 5) return i18n.t('time.justNow');
  if (s < 60) return i18n.t('time.seconds', { count: s });
  if (s < 3600) return i18n.t('time.minutes', { count: Math.floor(s / 60) });
  if (s < 86400) return i18n.t('time.hours', { count: Math.floor(s / 3600) });
  return i18n.t('time.days', { count: Math.floor(s / 86400) });
}

export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString(dateLocale(), { dateStyle: 'short', timeStyle: 'short' });

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

export const percent = (v: number | null): string => (v === null ? '—' : `${(v * 100).toFixed(v === 1 ? 0 : 1)}%`);
