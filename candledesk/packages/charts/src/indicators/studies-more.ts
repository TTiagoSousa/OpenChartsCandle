import { N, S, type ParamDef, rsiInto, stdevAt } from './base';
import {
  BLUE,
  GREY,
  ORANGE,
  PURPLE,
  type PlotDef,
  type Src,
  type StudyContext,
  type StudyDef,
  at,
  each,
  highest,
  len,
  lowest,
  ma,
  maSelect,
  maWarm,
  num,
  nz,
  oscFill,
  oscLevels,
  src,
  sum,
  trueRange,
  zeroLevel,
} from './studies';

/*
 * Still more TradingView indicators on the engine of `studies.ts`: oscillators (Price Oscillator, KST, SMI
 * Ergodic, Connors RSI, Rank Correlation Index…), volume (Klinger, Net Volume, Volume Oscillator), stops
 * (Chande Kroll, Volatility Stop), volatility (Standard Deviation, Mass Index, Average Day Range) and the
 * moving average sets (Ribbon, MA / EMA Cross, Channel, Median). Public formulas, written here.
 */

const GREEN = '#43a047';
const TEAL = '#089981';
const RED = '#f23645';

/** Change from `n` bars before (NaN while there is none), like Pine's `ta.change`. */
const change = (s: Src, i: number, n = 1): number => (i - n < 0 ? NaN : s(i) - s(i - n));

/** Pine's `ta.roc`: the change in % of the value `n` bars before. */
const roc = (s: Src, i: number, n: number): number => (i - n < 0 || s(i - n) === 0 ? NaN : (100 * (s(i) - s(i - n))) / s(i - n));

const close = (c: StudyContext): Src => (i) => c.bars[i].close;

/** Pine's `ta.atr`: the RMA of the true range (the first bar counts high − low). */
function atrInto(c: StudyContext, out: number[], n: number): void {
  const tr = c.tmp('_tr');
  each(c, tr, (i) => trueRange(c.bars, i));
  ma(c, out, at(tr), n, 'rma');
}

/** Pine's `ta.tsi` (from −1 to 1): the change and its absolute value, each an EMA of an EMA. */
function tsiInto(c: StudyContext, out: number[], s: Src, short: number, long: number): void {
  const pc = c.tmp('_pc');
  const apc = c.tmp('_apc');
  each(c, pc, (i) => change(s, i));
  each(c, apc, (i) => Math.abs(pc[i]));
  const l1 = c.tmp('_l1');
  const l2 = c.tmp('_l2');
  const a1 = c.tmp('_a1');
  const a2 = c.tmp('_a2');
  ma(c, l1, at(pc), long, 'ema');
  ma(c, l2, at(l1), short, 'ema');
  ma(c, a1, at(apc), long, 'ema');
  ma(c, a2, at(a1), short, 'ema');
  each(c, out, (i) => (a2[i] === 0 ? NaN : l2[i] / a2[i]));
}

/** The SMI Ergodic line and its signal (shared by the indicator and the oscillator). */
function smiInto(c: StudyContext, erg: number[], sig: number[]): void {
  tsiInto(c, erg, close(c), len(c.p, 'shortlen'), len(c.p, 'longlen'));
  ma(c, sig, at(erg), len(c.p, 'siglen'), 'ema');
}

/** Two moving averages of the close and a cross where they cross (MA Cross, EMA Cross). */
function crossStudy(type: string, name: string, short: string, description: string, kind: 'sma' | 'ema', shortLen: number, longLen: number, word: string): StudyDef {
  return {
    type,
    name,
    short,
    description,
    overlay: true,
    inputs: [num('shortlen', `Período da ${word} curta`, 1, 1000), num('longlen', `Período da ${word} longa`, 1, 1000)],
    defaults: { shortlen: shortLen, longlen: longLen },
    plots: [
      { key: 'short', label: `${word} curta`, color: ORANGE },
      { key: 'long', label: `${word} longa`, color: GREEN },
      { key: 'cross', label: 'Cruzamento', kind: 'cross', color: BLUE, width: 4 },
    ],
    warmup: (p) => maWarm(kind, Math.max(len(p, 'shortlen'), len(p, 'longlen'))),
    compute: (c) => {
      const a = c.out('short');
      const b = c.out('long');
      ma(c, a, close(c), len(c.p, 'shortlen'), kind);
      ma(c, b, close(c), len(c.p, 'longlen'), kind);
      // Pine's ta.cross: one crosses over or under the other on this bar
      each(c, c.out('cross'), (i) => {
        if (i === 0) return NaN;
        const up = a[i] > b[i] && a[i - 1] <= b[i - 1];
        const down = a[i] < b[i] && a[i - 1] >= b[i - 1];
        return up || down ? a[i] : NaN;
      });
    },
  };
}

/** Pine's `ta.percentile_nearest_rank` over the last `n` values. */
function percentileNearestRank(s: Src, i: number, n: number, pct: number): number {
  if (i - n + 1 < 0) return NaN;
  const w: number[] = [];
  for (let k = i - n + 1; k <= i; k++) {
    const x = s(k);
    if (!isFinite(x)) return NaN;
    w.push(x);
  }
  w.sort((x, y) => x - y);
  const rank = Math.max(1, Math.ceil((pct / 100) * n));
  return w[Math.min(n, rank) - 1];
}

/** Pine's `ta.percentrank`: % of the `n` values before this one that are not above it. */
function percentRank(s: Src, i: number, n: number): number {
  if (i - n < 0) return NaN;
  const x = s(i);
  if (!isFinite(x)) return NaN;
  let count = 0;
  for (let k = 1; k <= n; k++) {
    const y = s(i - k);
    if (!isFinite(y)) return NaN;
    if (y <= x) count++;
  }
  return (100 * count) / n;
}

/** Spearman's rank correlation between time and price over `n` bars, ×100 (ties share their average rank). */
function rankCorrelation(s: Src, i: number, n: number): number {
  if (i - n + 1 < 0 || n < 2) return NaN;
  const v: number[] = [];
  for (let k = 0; k < n; k++) {
    const x = s(i - k);
    if (!isFinite(x)) return NaN;
    v.push(x);
  }
  let d2 = 0;
  for (let k = 0; k < n; k++) {
    let above = 0;
    let same = 0;
    for (let j = 0; j < n; j++) {
      if (v[j] > v[k]) above++;
      else if (v[j] === v[k]) same++;
    }
    // the newest bar has time rank 1, the highest price has price rank 1
    const priceRank = 1 + above + (same - 1) / 2;
    d2 += (k + 1 - priceRank) ** 2;
  }
  return 100 * (1 - (6 * d2) / (n * (n * n - 1)));
}

const RIBBON = [
  { length: 20, color: '#f6c309' },
  { length: 50, color: '#fb9800' },
  { length: 100, color: '#fb6500' },
  { length: 200, color: '#f60c0c' },
];

const ribbonInputs: ParamDef[] = RIBBON.flatMap((_, k) => {
  const section = `Média nº ${k + 1}`;
  return [{ ...maSelect(`ma${k + 1}Type`, 'Tipo'), section }, { ...src(), key: `ma${k + 1}Source`, section }, num(`ma${k + 1}Length`, 'Período', 1, 1000, undefined, section)];
});

const CHOP_ZONE_COLORS: PlotDef['colors'] = [
  { label: 'Ângulo ≥ 3,57 (verde-escuro)', color: '#43a047' },
  { label: 'Ângulo ≥ 2,14 (verde-claro)', color: '#a5d6a7' },
  { label: 'Ângulo ≥ 0,71 (verde-lima)', color: '#009688' },
  { label: 'Ângulo ≤ −5 (vermelho-escuro)', color: '#d50000' },
  { label: 'Ângulo ≤ −3,57 (vermelho)', color: '#e91e63' },
  { label: 'Ângulo ≤ −2,14 (laranja)', color: '#ff6d00' },
  { label: 'Ângulo ≤ −0,71 (laranja-claro)', color: '#ffb74d' },
  { label: 'Sem inclinação (amarelo)', color: '#fdd835' },
];

export const MORE_STUDY_DEFS: StudyDef[] = [
  // ---------------- moving averages ----------------
  {
    type: 'maribbon',
    name: 'Moving Average Ribbon',
    short: 'MA Ribbon',
    description: 'Fita de quatro médias móveis (20, 50, 100 e 200)',
    overlay: true,
    inputs: ribbonInputs,
    defaults: Object.fromEntries(RIBBON.flatMap((r, k) => [[`ma${k + 1}Type`, 'sma'], [`ma${k + 1}Source`, 'close'], [`ma${k + 1}Length`, r.length]])),
    plots: RIBBON.map((r, k) => ({ key: `ma${k + 1}`, label: `Média nº ${k + 1}`, color: r.color })),
    warmup: (p) => Math.max(...RIBBON.map((_, k) => maWarm(S(p, `ma${k + 1}Type`), len(p, `ma${k + 1}Length`)))),
    compute: (c) => {
      RIBBON.forEach((_, k) => ma(c, c.out(`ma${k + 1}`), c.src(S(c.p, `ma${k + 1}Source`)), len(c.p, `ma${k + 1}Length`), S(c.p, `ma${k + 1}Type`)));
    },
    title: (p) => `MA Ribbon ${RIBBON.map((_, k) => len(p, `ma${k + 1}Length`)).join(' ')}`,
  },
  crossStudy('macross', 'MA Cross', 'MA Cross', 'Cruzamento de duas médias móveis simples, marcado com uma cruz', 'sma', 9, 21, 'MM'),
  crossStudy('emacross', 'EMA Cross', 'EMA Cross', 'Cruzamento de duas médias exponenciais, marcado com uma cruz', 'ema', 9, 26, 'MME'),
  {
    type: 'typprice',
    name: 'Typical Price',
    short: 'Typical Price',
    description: 'Preço típico: (máxima + mínima + fecho) / 3',
    overlay: true,
    inputs: [],
    defaults: {},
    plots: [{ key: 'tp', label: 'Preço típico', color: BLUE }],
    warmup: () => 0,
    compute: (c) => each(c, c.out('tp'), (i) => (c.bars[i].high + c.bars[i].low + c.bars[i].close) / 3),
  },

  // ---------------- bands & channels ----------------
  {
    type: 'mac',
    name: 'Moving Average Channel',
    short: 'MAC',
    description: 'Canal de médias móveis: média das máximas e média das mínimas',
    overlay: true,
    inputs: [num('upperLength', 'Período superior', 1, 1000), num('lowerLength', 'Período inferior', 1, 1000), num('upperOffset', 'Deslocamento superior', -500, 500), num('lowerOffset', 'Deslocamento inferior', -500, 500)],
    defaults: { upperLength: 20, lowerLength: 20, upperOffset: 0, lowerOffset: 0 },
    plots: [
      { key: 'upper', label: 'Superior', color: BLUE, offset: (p) => N(p, 'upperOffset') },
      { key: 'lower', label: 'Inferior', color: BLUE, offset: (p) => N(p, 'lowerOffset') },
    ],
    fills: [{ key: 'bg', label: 'Fundo', a: 'upper', b: 'lower', color: 'rgba(33,150,243,0.05)' }],
    warmup: (p) => Math.max(len(p, 'upperLength'), len(p, 'lowerLength')),
    compute: (c) => {
      ma(c, c.out('upper'), (i) => c.bars[i].high, len(c.p, 'upperLength'), 'sma');
      ma(c, c.out('lower'), (i) => c.bars[i].low, len(c.p, 'lowerLength'), 'sma');
    },
    title: (p) => `MAC ${len(p, 'upperLength')} ${len(p, 'lowerLength')}`,
  },
  {
    type: 'median',
    name: 'Median',
    short: 'Median',
    description: 'Mediana do preço com a sua EMA e bandas pela ATR',
    overlay: true,
    inputs: [src('Fonte da mediana'), num('length', 'Período da mediana', 1, 1000), num('atrLength', 'Período da ATR', 1, 1000), num('atrMult', 'Multiplicador da ATR', 0, 50, 0.1)],
    defaults: { source: 'hl2', length: 3, atrLength: 14, atrMult: 2 },
    plots: [
      { key: 'median', label: 'Mediana', color: '#ff6d00', width: 3 },
      { key: 'ema', label: 'EMA da mediana', color: BLUE },
      { key: 'upper', label: 'Banda superior', color: TEAL },
      { key: 'lower', label: 'Banda inferior', color: RED },
    ],
    fills: [
      { key: 'cloud', label: 'Fundo mediana / EMA', a: 'median', b: 'ema', color: 'rgba(8,153,129,0.2)', colorDown: 'rgba(242,54,69,0.2)' },
      { key: 'bg', label: 'Fundo das bandas', a: 'upper', b: 'lower', color: 'rgba(33,150,243,0.05)' },
    ],
    warmup: (p) => 10 * Math.max(len(p, 'length'), len(p, 'atrLength')),
    compute: (c) => {
      const n = len(c.p, 'length');
      const s = c.src(S(c.p, 'source'));
      const median = c.out('median');
      each(c, median, (i) => percentileNearestRank(s, i, n, 50));
      ma(c, c.out('ema'), at(median), n, 'ema');
      const atr = c.tmp('atr');
      atrInto(c, atr, len(c.p, 'atrLength'));
      const m = N(c.p, 'atrMult');
      each(c, c.out('upper'), (i) => median[i] + m * atr[i]);
      each(c, c.out('lower'), (i) => median[i] - m * atr[i]);
    },
    title: (p) => `Median ${p.source} ${len(p, 'length')} ${len(p, 'atrLength')} ${N(p, 'atrMult')}`,
  },

  // ---------------- trend & stops ----------------
  {
    type: 'cks',
    name: 'Chande Kroll Stop',
    short: 'Chande Kroll Stop',
    description: 'Paragens de Chande e Kroll: stops para posições longas e curtas pela ATR',
    overlay: true,
    inputs: [num('atrLength', 'Período da ATR', 1, 1000), num('atrCoef', 'Coeficiente da ATR', 0.01, 100, 0.1), num('stopLength', 'Período do stop', 1, 1000)],
    defaults: { atrLength: 10, atrCoef: 1, stopLength: 9 },
    plots: [
      { key: 'long', label: 'Stop longo', color: BLUE },
      { key: 'short', label: 'Stop curto', color: ORANGE },
    ],
    warmup: (p) => 10 * len(p, 'atrLength') + len(p, 'stopLength'),
    compute: (c) => {
      const b = c.bars;
      const p = len(c.p, 'atrLength');
      const x = N(c.p, 'atrCoef');
      const q = len(c.p, 'stopLength');
      const atr = c.tmp('atr');
      atrInto(c, atr, p);
      const hs = c.tmp('hs');
      const ls = c.tmp('ls');
      each(c, hs, (i) => highest((k) => b[k].high, i, p) - x * atr[i]);
      each(c, ls, (i) => lowest((k) => b[k].low, i, p) + x * atr[i]);
      each(c, c.out('short'), (i) => highest(at(hs), i, q));
      each(c, c.out('long'), (i) => lowest(at(ls), i, q));
    },
  },
  {
    type: 'vstop',
    name: 'Volatility Stop',
    short: 'VStop',
    description: 'Paragem de volatilidade: um stop que segue o preço à distância de N ATR',
    overlay: true,
    inputs: [num('length', 'Período', 1, 1000), src(), num('factor', 'Multiplicador', 0.01, 100, 0.1)],
    defaults: { length: 20, source: 'close', factor: 2 },
    plots: [
      { key: 'up', label: 'Tendência de alta', kind: 'cross', color: '#009688' },
      { key: 'down', label: 'Tendência de baixa', kind: 'cross', color: '#f44336' },
    ],
    warmup: (p) => 10 * len(p, 'length'),
    compute: (c) => {
      const b = c.bars;
      const s = c.src(S(c.p, 'source'));
      const f = N(c.p, 'factor');
      const atr = c.tmp('atr');
      atrInto(c, atr, len(c.p, 'length'));
      const mxA = c.tmp('max');
      const mnA = c.tmp('min');
      const stA = c.tmp('stop');
      const upA = c.tmp('trend');
      const up = c.out('up');
      const down = c.out('down');
      for (let i = c.from; i < c.n; i++) {
        const x = s(i);
        const prevUp = i > 0 ? upA[i - 1] === 1 : true;
        let mx = i > 0 ? mxA[i - 1] : x;
        let mn = i > 0 ? mnA[i - 1] : x;
        let stop = i > 0 ? stA[i - 1] : NaN;
        const a = atr[i] * f;
        const atrM = isFinite(a) ? a : trueRange(b, i, false);
        mx = Math.max(mx, x);
        mn = Math.min(mn, x);
        const next = prevUp ? Math.max(stop, mx - atrM) : Math.min(stop, mn + atrM);
        stop = isFinite(next) ? next : x;
        const trend = x - stop >= 0;
        if (trend !== prevUp) {
          mx = x;
          mn = x;
          stop = trend ? mx - atrM : mn + atrM;
        }
        mxA[i] = mx;
        mnA[i] = mn;
        stA[i] = stop;
        upA[i] = trend ? 1 : 0;
        const ok = isFinite(atr[i]);
        up[i] = ok && trend ? stop : NaN;
        down[i] = ok && !trend ? stop : NaN;
      }
    },
  },
  {
    type: 'chopzone',
    name: 'Chop Zone',
    short: 'Chop Zone',
    description: 'Zona de agitação: cor pela inclinação da EMA de 34',
    overlay: false,
    inputs: [],
    defaults: {},
    plots: [{ key: 'zone', label: 'Chop Zone', kind: 'columns', color: '#26c6da', colorLabel: 'Ângulo ≥ 5 (turquesa)', colors: CHOP_ZONE_COLORS }],
    format: 0,
    warmup: () => 340,
    compute: (c) => {
      const b = c.bars;
      const ema = c.tmp('ema');
      ma(c, ema, close(c), 34, 'ema');
      const zone = c.out('zone');
      const st = c.state('zone');
      for (let i = c.from; i < c.n; i++) {
        const hh = highest((k) => b[k].high, i, 30);
        const ll = lowest((k) => b[k].low, i, 30);
        const avg = (b[i].high + b[i].low + b[i].close) / 3;
        const span = (25 / (hh - ll)) * ll;
        const y2 = i > 0 ? ((ema[i - 1] - ema[i]) / avg) * span : NaN;
        if (!isFinite(y2)) {
          zone[i] = NaN;
          st[i] = 0;
          continue;
        }
        const a1 = Math.round((180 * Math.acos(1 / Math.sqrt(1 + y2 * y2))) / Math.PI);
        const angle = y2 > 0 ? -a1 : a1;
        zone[i] = 1;
        st[i] =
          angle >= 5 ? 0 : angle >= 3.57 ? 1 : angle >= 2.14 ? 2 : angle >= 0.71 ? 3 : angle <= -5 ? 4 : angle <= -3.57 ? 5 : angle <= -2.14 ? 6 : angle <= -0.71 ? 7 : 8;
      }
    },
  },

  // ---------------- oscillators ----------------
  {
    type: 'ppo',
    name: 'Price Oscillator',
    short: 'PPO',
    description: 'Oscilador de preço: diferença entre duas médias, em % da longa',
    overlay: false,
    inputs: [num('shortlen', 'Período curto', 1, 1000), num('longlen', 'Período longo', 1, 1000), src(), { key: 'exponential', label: 'Usar média exponencial', type: 'bool' }],
    defaults: { shortlen: 10, longlen: 21, source: 'close', exponential: false },
    plots: [{ key: 'po', label: 'Oscilador', color: TEAL }],
    levels: zeroLevel(),
    format: 2,
    warmup: (p) => (p.exponential ? 10 : 1) * Math.max(len(p, 'shortlen'), len(p, 'longlen')),
    compute: (c) => {
      const s = c.src(S(c.p, 'source'));
      const type = c.p.exponential ? 'ema' : 'sma';
      const a = c.tmp('short');
      const b = c.tmp('long');
      ma(c, a, s, len(c.p, 'shortlen'), type);
      ma(c, b, s, len(c.p, 'longlen'), type);
      each(c, c.out('po'), (i) => (b[i] === 0 ? NaN : ((a[i] - b[i]) / b[i]) * 100));
    },
    title: (p) => `PPO ${len(p, 'shortlen')} ${len(p, 'longlen')} ${p.source} ${p.exponential ? 'EMA' : 'SMA'}`,
  },
  {
    type: 'kst',
    name: 'Know Sure Thing',
    short: 'KST',
    description: 'Know Sure Thing: soma ponderada de quatro taxas de variação suavizadas',
    overlay: false,
    inputs: [
      num('roc1', 'Período ROC nº 1', 1, 1000),
      num('roc2', 'Período ROC nº 2', 1, 1000),
      num('roc3', 'Período ROC nº 3', 1, 1000),
      num('roc4', 'Período ROC nº 4', 1, 1000),
      num('sma1', 'Período SMA nº 1', 1, 1000),
      num('sma2', 'Período SMA nº 2', 1, 1000),
      num('sma3', 'Período SMA nº 3', 1, 1000),
      num('sma4', 'Período SMA nº 4', 1, 1000),
      num('signal', 'Período da linha de sinal', 1, 1000),
    ],
    defaults: { roc1: 10, roc2: 15, roc3: 20, roc4: 30, sma1: 10, sma2: 10, sma3: 10, sma4: 15, signal: 9 },
    plots: [
      { key: 'kst', label: 'KST', color: TEAL },
      { key: 'sig', label: 'Sinal', color: RED },
    ],
    levels: zeroLevel(),
    format: 2,
    warmup: (p) => Math.max(...[1, 2, 3, 4].map((k) => len(p, `roc${k}`) + len(p, `sma${k}`))) + len(p, 'signal'),
    compute: (c) => {
      const s = close(c);
      const parts = [1, 2, 3, 4].map((k) => {
        const r = c.tmp(`roc${k}`);
        const m = c.tmp(`sma${k}`);
        const n = len(c.p, `roc${k}`);
        each(c, r, (i) => roc(s, i, n));
        ma(c, m, at(r), len(c.p, `sma${k}`), 'sma');
        return m;
      });
      const kst = c.out('kst');
      each(c, kst, (i) => parts[0][i] + 2 * parts[1][i] + 3 * parts[2][i] + 4 * parts[3][i]);
      ma(c, c.out('sig'), at(kst), len(c.p, 'signal'), 'sma');
    },
  },
  {
    type: 'smii',
    name: 'SMI Ergodic Indicator',
    short: 'SMII',
    description: 'Indicador ergódico SMI: o TSI com uma linha de sinal',
    overlay: false,
    inputs: [num('longlen', 'Período longo', 1, 1000), num('shortlen', 'Período curto', 1, 1000), num('siglen', 'Período da linha de sinal', 1, 1000)],
    defaults: { longlen: 20, shortlen: 5, siglen: 5 },
    plots: [
      { key: 'erg', label: 'SMI', color: BLUE },
      { key: 'sig', label: 'Sinal', color: ORANGE },
    ],
    format: 4,
    warmup: (p) => 10 * (len(p, 'longlen') + len(p, 'shortlen') + len(p, 'siglen')),
    compute: (c) => smiInto(c, c.out('erg'), c.out('sig')),
  },
  {
    type: 'smio',
    name: 'SMI Ergodic Oscillator',
    short: 'SMIO',
    description: 'Oscilador ergódico SMI: o SMI menos a sua linha de sinal, em histograma',
    overlay: false,
    inputs: [num('longlen', 'Período longo', 1, 1000), num('shortlen', 'Período curto', 1, 1000), num('siglen', 'Período da linha de sinal', 1, 1000)],
    defaults: { longlen: 20, shortlen: 5, siglen: 5 },
    plots: [{ key: 'osc', label: 'SMIO', kind: 'columns', color: '#ff5252' }],
    format: 4,
    warmup: (p) => 10 * (len(p, 'longlen') + len(p, 'shortlen') + len(p, 'siglen')),
    compute: (c) => {
      const erg = c.tmp('erg');
      const sig = c.tmp('sig');
      smiInto(c, erg, sig);
      each(c, c.out('osc'), (i) => erg[i] - sig[i]);
    },
  },
  {
    type: 'crsi',
    name: 'Connors RSI',
    short: 'CRSI',
    description: 'RSI de Connors: média do RSI, do RSI da sequência de subidas / descidas e do percentil da variação',
    overlay: false,
    inputs: [num('lenrsi', 'Período do RSI', 1, 1000), num('lenupdown', 'Período da sequência', 1, 1000), num('lenroc', 'Período do ROC', 1, 1000)],
    defaults: { lenrsi: 3, lenupdown: 2, lenroc: 100 },
    plots: [{ key: 'crsi', label: 'CRSI', color: BLUE }],
    levels: oscLevels(70, 50, 30),
    fills: oscFill(),
    format: 2,
    warmup: (p) => Math.max(10 * len(p, 'lenrsi'), 10 * len(p, 'lenupdown'), len(p, 'lenroc') + 1),
    compute: (c) => {
      const s = close(c);
      // the streak: +1, +2… bars closing higher in a row, −1, −2… lower, 0 when unchanged
      const ud = c.tmp('ud');
      for (let i = c.from; i < c.n; i++) {
        const prev = i > 0 ? nz(ud[i - 1]) : 0;
        if (i > 0 && s(i) === s(i - 1)) ud[i] = 0;
        else if (i > 0 && s(i) > s(i - 1)) ud[i] = prev <= 0 ? 1 : prev + 1;
        else ud[i] = prev >= 0 ? -1 : prev - 1;
      }
      const rsi = c.tmp('rsi');
      const udRsi = c.tmp('udRsi');
      rsiInto(rsi, c.tmp('g1'), c.tmp('l1'), s, c.n, len(c.p, 'lenrsi'), c.from);
      rsiInto(udRsi, c.tmp('g2'), c.tmp('l2'), at(ud), c.n, len(c.p, 'lenupdown'), c.from);
      const r1 = c.tmp('roc1');
      each(c, r1, (i) => roc(s, i, 1));
      const n = len(c.p, 'lenroc');
      each(c, c.out('crsi'), (i) => (rsi[i] + udRsi[i] + percentRank(at(r1), i, n)) / 3);
    },
  },
  {
    type: 'rci',
    name: 'Rank Correlation Index',
    short: 'RCI',
    description: 'Índice de correlação de postos (RCI): a correlação de Spearman entre o tempo e o preço',
    overlay: false,
    inputs: [num('length', 'Período', 2, 1000), src()],
    defaults: { length: 10, source: 'close' },
    plots: [{ key: 'rci', label: 'RCI', color: BLUE }],
    levels: oscLevels(80, 0, -80),
    fills: oscFill(),
    format: 2,
    warmup: (p) => len(p, 'length'),
    compute: (c) => {
      const n = Math.max(2, len(c.p, 'length'));
      const s = c.src(S(c.p, 'source'));
      each(c, c.out('rci'), (i) => rankCorrelation(s, i, n));
    },
  },
  {
    type: 'bbpower',
    name: 'Bull Bear Power',
    short: 'BBPower',
    description: 'Força de compradores e vendedores: máxima e mínima menos uma EMA do fecho',
    overlay: false,
    inputs: [num('length', 'Período', 1, 1000)],
    defaults: { length: 13 },
    plots: [{ key: 'bbp', label: 'BBPower', kind: 'columns', color: '#26a69a', colorLabel: 'Acima de zero', colors: [{ label: 'Abaixo de zero', color: '#ef5350' }] }],
    levels: [{ ...zeroLevel()[0], hidden: true }],
    warmup: (p) => 10 * len(p, 'length'),
    compute: (c) => {
      const b = c.bars;
      const ema = c.tmp('ema');
      ma(c, ema, close(c), len(c.p, 'length'), 'ema');
      const bbp = c.out('bbp');
      each(c, bbp, (i) => b[i].high - ema[i] + (b[i].low - ema[i]));
      each(c, c.state('bbp'), (i) => (bbp[i] >= 0 ? 0 : 1));
    },
  },
  {
    type: 'asi',
    name: 'Accumulative Swing Index',
    short: 'ASI',
    description: 'Índice de oscilação acumulado (ASI) de Wilder',
    overlay: false,
    inputs: [num('limit', 'Valor do movimento limite', 0.0001, 1e9, 0.1)],
    defaults: { limit: 10 },
    plots: [{ key: 'asi', label: 'ASI', color: BLUE }],
    levels: [{ ...zeroLevel()[0], hidden: true }],
    format: 2,
    warmup: () => 0,
    compute: (c) => {
      const b = c.bars;
      const lim = N(c.p, 'limit') || 1;
      const asi = c.out('asi');
      for (let i = c.from; i < c.n; i++) {
        if (i === 0) {
          asi[i] = 0;
          continue;
        }
        const x = b[i];
        const pc = b[i - 1].close;
        const po = b[i - 1].open;
        const k = Math.max(Math.abs(x.high - pc), Math.abs(x.low - pc));
        const er = pc > x.high ? Math.abs(x.high - pc) : pc < x.low ? Math.abs(x.low - pc) : 0;
        const r = trueRange(b, i) - 0.5 * er + 0.25 * Math.abs(pc - po);
        const si = r === 0 ? 0 : ((50 * (x.close - pc + 0.5 * (x.close - x.open) + 0.25 * (pc - po))) / r) * (k / lim);
        asi[i] = nz(asi[i - 1]) + si;
      }
    },
  },

  // ---------------- volume ----------------
  {
    type: 'klinger',
    name: 'Klinger Oscillator',
    short: 'KO',
    description: 'Oscilador de Klinger: diferença de duas EMAs do volume com o sinal da variação',
    overlay: false,
    inputs: [num('fast', 'Período rápido', 1, 1000), num('slow', 'Período lento', 1, 1000), num('signal', 'Período do sinal', 1, 1000)],
    defaults: { fast: 34, slow: 55, signal: 13 },
    plots: [
      { key: 'kvo', label: 'Klinger Oscillator', color: BLUE },
      { key: 'sig', label: 'Sinal', color: GREEN },
    ],
    format: 'volume',
    warmup: (p) => 10 * (len(p, 'slow') + len(p, 'signal')),
    compute: (c) => {
      const b = c.bars;
      const hlc3 = c.src('hlc3');
      const sv = c.tmp('sv');
      // Pine: change(hlc3) >= 0 is false on the first bar (no change), so it counts as a fall
      each(c, sv, (i) => (change(hlc3, i) >= 0 ? b[i].volume : -b[i].volume));
      const f = c.tmp('f');
      const s = c.tmp('s');
      ma(c, f, at(sv), len(c.p, 'fast'), 'ema');
      ma(c, s, at(sv), len(c.p, 'slow'), 'ema');
      const kvo = c.out('kvo');
      each(c, kvo, (i) => f[i] - s[i]);
      ma(c, c.out('sig'), at(kvo), len(c.p, 'signal'), 'ema');
    },
  },
  {
    type: 'netvol',
    name: 'Net Volume',
    short: 'Net Volume',
    description: 'Volume líquido: o volume com sinal positivo quando o fecho sobe e negativo quando desce',
    overlay: false,
    inputs: [],
    defaults: {},
    plots: [{ key: 'nv', label: 'Volume líquido', color: BLUE }],
    levels: [{ ...zeroLevel()[0], hidden: true }],
    format: 'volume',
    warmup: () => 1,
    compute: (c) => {
      const b = c.bars;
      each(c, c.out('nv'), (i) => {
        const d = change(close(c), i);
        return !isFinite(d) ? NaN : d > 0 ? b[i].volume : d < 0 ? -b[i].volume : 0;
      });
    },
  },
  {
    type: 'volosc',
    name: 'Volume Oscillator',
    short: 'Volume Osc',
    description: 'Oscilador de volume: diferença de duas EMAs do volume, em %',
    overlay: false,
    inputs: [num('shortlen', 'Período curto', 1, 1000), num('longlen', 'Período longo', 1, 1000)],
    defaults: { shortlen: 5, longlen: 10 },
    plots: [{ key: 'osc', label: 'Oscilador', color: BLUE }],
    levels: zeroLevel(),
    format: 2,
    warmup: (p) => 10 * Math.max(len(p, 'shortlen'), len(p, 'longlen')),
    compute: (c) => {
      const vol = (i: number): number => c.bars[i].volume;
      const a = c.tmp('short');
      const b = c.tmp('long');
      ma(c, a, vol, len(c.p, 'shortlen'), 'ema');
      ma(c, b, vol, len(c.p, 'longlen'), 'ema');
      each(c, c.out('osc'), (i) => (b[i] === 0 ? NaN : (100 * (a[i] - b[i])) / b[i]));
    },
  },

  // ---------------- volatility ----------------
  {
    type: 'stdev',
    name: 'Standard Deviation',
    short: 'StdDev',
    description: 'Desvio padrão do preço no período',
    overlay: false,
    inputs: [num('length', 'Período', 1, 1000), src()],
    defaults: { length: 20, source: 'close' },
    plots: [{ key: 'sd', label: 'Desvio padrão', color: BLUE }],
    warmup: (p) => len(p, 'length'),
    compute: (c) => {
      const n = len(c.p, 'length');
      const s = c.src(S(c.p, 'source'));
      each(c, c.out('sd'), (i) => stdevAt(s, i, n));
    },
  },
  {
    type: 'rvoli',
    name: 'Relative Volatility Index',
    short: 'RVI',
    description: 'Índice de volatilidade relativa: um RSI do desvio padrão',
    overlay: false,
    inputs: [num('length', 'Período', 1, 1000), num('offset', 'Deslocamento', -500, 500)],
    defaults: { length: 10, offset: 0 },
    plots: [{ key: 'rvi', label: 'RVI', color: PURPLE, offset: (p) => N(p, 'offset') }],
    levels: [
      { key: 'upper', label: 'Banda superior', value: 80, color: GREY },
      { key: 'lower', label: 'Banda inferior', value: 20, color: GREY },
    ],
    fills: oscFill('rgba(126,87,194,0.1)'),
    format: 2,
    warmup: (p) => len(p, 'length') + 140,
    compute: (c) => {
      const s = close(c);
      const n = len(c.p, 'length');
      const sd = c.tmp('sd');
      each(c, sd, (i) => stdevAt(s, i, n));
      // Pine: change <= 0 is false on the first bar (no change), so the deviation goes up there
      const upRaw = c.tmp('upRaw');
      const dnRaw = c.tmp('dnRaw');
      each(c, upRaw, (i) => (change(s, i) <= 0 ? 0 : sd[i]));
      each(c, dnRaw, (i) => (change(s, i) > 0 ? 0 : sd[i]));
      const up = c.tmp('up');
      const dn = c.tmp('dn');
      ma(c, up, at(upRaw), 14, 'ema');
      ma(c, dn, at(dnRaw), 14, 'ema');
      each(c, c.out('rvi'), (i) => (up[i] + dn[i] === 0 ? NaN : (100 * up[i]) / (up[i] + dn[i])));
    },
    title: (p) => `RVI ${len(p, 'length')}${N(p, 'offset') ? ` ${N(p, 'offset')}` : ''}`,
  },
  {
    type: 'massi',
    name: 'Mass Index',
    short: 'Mass Index',
    description: 'Índice de massa: alargamento da amplitude das velas que antecede as viragens',
    overlay: false,
    inputs: [num('length', 'Período', 1, 1000)],
    defaults: { length: 10 },
    plots: [{ key: 'mi', label: 'Mass Index', color: BLUE }],
    format: 4,
    warmup: (p) => 180 + len(p, 'length'),
    compute: (c) => {
      const e1 = c.tmp('e1');
      const e2 = c.tmp('e2');
      ma(c, e1, (i) => c.bars[i].high - c.bars[i].low, 9, 'ema');
      ma(c, e2, at(e1), 9, 'ema');
      const ratio = c.tmp('ratio');
      each(c, ratio, (i) => e1[i] / e2[i]);
      each(c, c.out('mi'), (i) => sum(at(ratio), i, len(c.p, 'length')));
    },
  },
  {
    type: 'adr',
    name: 'Average Day Range',
    short: 'ADR',
    description: 'Amplitude média das velas (máxima − mínima); com o tempo gráfico 1D, a amplitude média diária',
    overlay: false,
    inputs: [num('length', 'Período', 1, 1000)],
    defaults: { length: 14 },
    plots: [{ key: 'adr', label: 'ADR', color: BLUE }],
    warmup: (p) => len(p, 'length'),
    compute: (c) => ma(c, c.out('adr'), (i) => c.bars[i].high - c.bars[i].low, len(c.p, 'length'), 'sma'),
  },
];

export const MORE_STUDY_CATEGORIES: Record<string, 'ma' | 'trend' | 'osc' | 'volume' | 'volatility' | 'bands'> = {
  maribbon: 'ma',
  macross: 'ma',
  emacross: 'ma',
  typprice: 'ma',
  mac: 'bands',
  median: 'bands',
  cks: 'trend',
  vstop: 'trend',
  chopzone: 'trend',
  ppo: 'osc',
  kst: 'osc',
  smii: 'osc',
  smio: 'osc',
  crsi: 'osc',
  rci: 'osc',
  bbpower: 'osc',
  asi: 'osc',
  klinger: 'volume',
  netvol: 'volume',
  volosc: 'volume',
  stdev: 'volatility',
  rvoli: 'volatility',
  massi: 'volatility',
  adr: 'volatility',
};
