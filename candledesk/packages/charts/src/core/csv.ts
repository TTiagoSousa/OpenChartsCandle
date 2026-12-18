import type { Chart } from './chart';

function cell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function num(v: number, digits?: number): string {
  if (!isFinite(v)) return '';
  return digits === undefined ? String(+v.toPrecision(12)) : v.toFixed(digits);
}

/**
 * CSV com as barras carregadas (tempo em ISO UTC e em unix segundos, OHLCV) e, para cada indicador calculado
 * nas barras do gráfico, os seus valores (uma coluna por linha do indicador).
 */
export function chartToCsv(chart: Chart): string {
  const bars = chart.bars;
  const p = chart.symbol.precision;
  const n = bars.length;
  const cols: { name: string; values: number[] }[] = [];
  for (const ind of chart.indicators) {
    if (ind.values.length !== n) continue; // ainda sem valores para estas barras
    const title = ind.title();
    cols.push({ name: title, values: ind.values });
    ind.lines.forEach((l, k) => {
      if (l.length === n) cols.push({ name: `${title} (${k + 2})`, values: l });
    });
  }
  const head = ['time', 'unix', 'open', 'high', 'low', 'close', 'volume', ...cols.map((c) => c.name)].map(cell).join(',');
  const rows = [head];
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    rows.push(
      [new Date(b.time * 1000).toISOString(), String(b.time), num(b.open, p), num(b.high, p), num(b.low, p), num(b.close, p), num(b.volume), ...cols.map((c) => num(c.values[i]))].join(','),
    );
  }
  return rows.join('\n') + '\n';
}
