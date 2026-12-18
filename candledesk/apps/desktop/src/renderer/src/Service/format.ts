const decimalsFor = (v: number): number => {
  const a = Math.abs(v);
  if (a >= 1000) return 2;
  if (a >= 1) return 2;
  if (a >= 0.01) return 4;
  return 6;
};

export function formatPrice(v: number, precision?: number): string {
  const d = precision ?? decimalsFor(v);
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function formatSigned(v: number, precision?: number): string {
  const s = formatPrice(Math.abs(v), precision);
  return v > 0 ? `+${s}` : v < 0 ? `−${s}` : s;
}

export function formatVolume(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  return v.toFixed(0);
}

export function formatDateTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale === 'en' ? 'en-GB' : 'pt-PT', { dateStyle: 'short', timeStyle: 'short' });
}
