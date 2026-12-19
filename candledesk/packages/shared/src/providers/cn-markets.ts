// Baseado no OpenBar (MIT): listed.go, eastfeed.go, zhnames.go.
import { bucketStart } from '../time';
import type { Bar, MarketSymbol } from '../types';

/**
 * Os mercados da China continental (Xangai, SSE; Shenzhen, SZSE) e de Hong Kong (HKEX), como o
 * OpenBar e o TradingView os escrevem: SSE:600519, SSE:000001 (o índice composto de Xangai),
 * SZSE:000001 (Ping An Bank), SZSE:399006, HKEX:00700, HKEX:HSI. Aqui estão as tabelas, as
 * sessões (com a pausa do almoço) e o agrupamento de velas a partir da abertura de cada sessão,
 * partilhados pelo Eastmoney e pelo Tencent.
 *
 * Xangai e Hong Kong estão sempre em UTC+8 (nenhum dos dois tem hora de verão), por isso as
 * contas de hora local fazem-se com um desvio fixo.
 */

export type CnExchange = 'SSE' | 'SZSE' | 'HKEX';
export type CnKind = 'stock' | 'index' | 'fund';

export interface CnInstrument {
  symbol: string;
  exchange: CnExchange;
  /** O código da bolsa: 600519, 00700, HSI. */
  code: string;
  /** O secid do Eastmoney: 1.600519, 0.399006, 116.00700, 100.HSI. */
  secid: string;
  /** O código do Tencent: sh600519, sz399006, hk00700, hkHSI. */
  tencent: string;
  kind: CnKind;
  /** Bolsas de Xangai e Shenzhen (volumes em lotes de 100 nas duas fontes). */
  mainland: boolean;
  timezone: 'Asia/Shanghai' | 'Asia/Hong_Kong';
  currency: 'CNY' | 'HKD';
  precision: number;
}

export const DAY = 86400;
export const WEEK = 604800;
/** UTC+8, em segundos. */
export const CN_OFFSET = 8 * 3600;

/** Os índices de Hong Kong que o OpenBar tem, com o secid do Eastmoney. */
const HK_INDICES: Record<string, string> = { HSI: '100.HSI', HSTECH: '124.HSTECH', HSCEI: '100.HSCEI' };

const isDigits = (s: string, n: number) => s.length === n && /^\d+$/.test(s);

/**
 * O instrumento de um símbolo nosso, ou null se não for destas bolsas. HKEX:700 e HKEX:00700 são
 * o mesmo (o símbolo fica com os 5 algarismos, como no OpenBar).
 */
export function cnInstrument(symbol: string): CnInstrument | null {
  const colon = symbol.indexOf(':');
  if (colon < 0) return null;
  const ex = symbol.slice(0, colon).toUpperCase();
  const code = symbol.slice(colon + 1).toUpperCase();
  if (ex === 'SSE' && isDigits(code, 6)) {
    // Em Xangai, 000xxx são índices; 5xxxxx fundos (ETF); 6xxxxx e 9xxxxx ações.
    const kind: CnKind = code.startsWith('000') ? 'index' : code.startsWith('5') ? 'fund' : 'stock';
    return mainland('SSE', code, kind, kind === 'fund' ? 3 : 2);
  }
  if (ex === 'SZSE' && isDigits(code, 6)) {
    // Em Shenzhen, 399xxx são índices; 15xxxx e 16xxxx fundos; 0, 2 e 3 ações.
    const kind: CnKind = code.startsWith('399') ? 'index' : code.startsWith('1') ? 'fund' : 'stock';
    return mainland('SZSE', code, kind, kind === 'fund' ? 3 : 2);
  }
  if (ex === 'HKEX') {
    if (HK_INDICES[code]) {
      return { ...hk(code, 'index', 2), secid: HK_INDICES[code] };
    }
    if (/^\d{1,5}$/.test(code)) return hk(code.padStart(5, '0'), 'stock', 3);
  }
  return null;
}

function mainland(exchange: 'SSE' | 'SZSE', code: string, kind: CnKind, precision: number): CnInstrument {
  const sh = exchange === 'SSE';
  return {
    symbol: `${exchange}:${code}`,
    exchange,
    code,
    secid: `${sh ? 1 : 0}.${code}`,
    tencent: `${sh ? 'sh' : 'sz'}${code}`,
    kind,
    mainland: true,
    timezone: 'Asia/Shanghai',
    currency: 'CNY',
    precision,
  };
}

function hk(code: string, kind: CnKind, precision: number): CnInstrument {
  return {
    symbol: `HKEX:${code}`,
    exchange: 'HKEX',
    code,
    secid: `116.${code}`,
    tencent: `hk${code}`,
    kind,
    mainland: false,
    timezone: 'Asia/Hong_Kong',
    currency: 'HKD',
    precision,
  };
}

/** O símbolo é de uma destas bolsas (pelo prefixo)? */
export const isCnSymbol = (symbol: string): boolean => /^(SSE|SZSE|HKEX):/i.test(symbol);

/**
 * Nomes em inglês dos mais conhecidos (o Eastmoney só dá nomes em chinês). Os outros ficam com
 * o nome chinês, como no OpenBar.
 */
export const CN_ENGLISH_NAMES: Record<string, string> = {
  'SSE:000001': 'SSE Composite Index',
  'SSE:000016': 'SSE 50 Index',
  'SSE:000010': 'SSE 180 Index',
  'SSE:000300': 'CSI 300 Index',
  'SSE:000688': 'STAR 50 Index',
  'SSE:000905': 'CSI 500 Index',
  'SSE:000852': 'CSI 1000 Index',
  'SZSE:399001': 'SZSE Component Index',
  'SZSE:399006': 'ChiNext Index',
  'SZSE:399330': 'SZSE 100 Index',
  'SZSE:399673': 'ChiNext 50 Index',
  'SZSE:399005': 'SZSE SME 100 Index',
  'HKEX:HSI': 'Hang Seng Index',
  'HKEX:HSTECH': 'Hang Seng TECH Index',
  'HKEX:HSCEI': 'Hang Seng China Enterprises Index',
  'SSE:600519': 'Kweichow Moutai',
  'SSE:601318': 'Ping An Insurance',
  'SSE:600036': 'China Merchants Bank',
  'SSE:601398': 'Industrial and Commercial Bank of China',
  'SSE:601288': 'Agricultural Bank of China',
  'SSE:601988': 'Bank of China',
  'SSE:600900': 'China Yangtze Power',
  'SSE:601857': 'PetroChina',
  'SSE:600028': 'Sinopec',
  'SSE:600276': 'Jiangsu Hengrui Pharmaceuticals',
  'SSE:601899': 'Zijin Mining',
  'SSE:600795': 'GD Power Development',
  'SSE:688981': 'SMIC',
  'SSE:510300': 'Huatai-PineBridge CSI 300 ETF',
  'SSE:510050': 'ChinaAMC SSE 50 ETF',
  'SSE:588000': 'ChinaAMC STAR 50 ETF',
  'SZSE:000001': 'Ping An Bank',
  'SZSE:000002': 'China Vanke',
  'SZSE:000333': 'Midea Group',
  'SZSE:000858': 'Wuliangye Yibin',
  'SZSE:002594': 'BYD',
  'SZSE:300750': 'Contemporary Amperex Technology (CATL)',
  'SZSE:002415': 'Hikvision',
  'SZSE:300059': 'East Money Information',
  'SZSE:159915': 'E Fund ChiNext ETF',
  'SZSE:159919': 'Harvest CSI 300 ETF',
  'HKEX:00700': 'Tencent Holdings',
  'HKEX:09988': 'Alibaba Group',
  'HKEX:03690': 'Meituan',
  'HKEX:01810': 'Xiaomi',
  'HKEX:00005': 'HSBC Holdings',
  'HKEX:01299': 'AIA Group',
  'HKEX:00941': 'China Mobile',
  'HKEX:00388': 'Hong Kong Exchanges and Clearing',
  'HKEX:09618': 'JD.com',
  'HKEX:01211': 'BYD Company',
  'HKEX:02318': 'Ping An Insurance',
  'HKEX:00939': 'China Construction Bank',
  'HKEX:01398': 'ICBC',
  'HKEX:09999': 'NetEase',
  'HKEX:01024': 'Kuaishou Technology',
  'HKEX:00981': 'SMIC',
  'HKEX:02020': 'ANTA Sports',
  'HKEX:00883': 'CNOOC',
  'HKEX:00001': 'CK Hutchison',
  'HKEX:00016': 'Sun Hung Kai Properties',
  'HKEX:02800': 'Tracker Fund of Hong Kong',
  'HKEX:03033': 'CSOP Hang Seng TECH Index ETF',
};

/** Os nomes chineses dos que estão na lista de recurso (zhnames.go e as tabelas do OpenBar). */
const CN_CHINESE_NAMES: Record<string, string> = {
  'SSE:000001': '上证指数',
  'SSE:000016': '上证50',
  'SSE:000010': '上证180',
  'SSE:000300': '沪深300',
  'SSE:000688': '科创50',
  'SSE:000905': '中证500',
  'SSE:000852': '中证1000',
  'SZSE:399001': '深证成指',
  'SZSE:399006': '创业板指',
  'SZSE:399330': '深证100',
  'SZSE:399673': '创业板50',
  'SZSE:399005': '中小100',
  'HKEX:HSI': '恒生指数',
  'HKEX:HSTECH': '恒生科技指数',
  'HKEX:HSCEI': '国企指数',
};

/** Os índices principais (a lista completa do Eastmoney tem mais de mil; ficam estes). */
export const CN_MAIN_INDICES = [
  'SSE:000001',
  'SSE:000016',
  'SSE:000010',
  'SSE:000300',
  'SSE:000688',
  'SSE:000905',
  'SSE:000852',
  'SZSE:399001',
  'SZSE:399006',
  'SZSE:399330',
  'SZSE:399673',
  'SZSE:399005',
  'HKEX:HSI',
  'HKEX:HSTECH',
  'HKEX:HSCEI',
];

const TYPE_OVERRIDES: Record<string, CnKind> = { 'HKEX:02800': 'fund', 'HKEX:03033': 'fund' };

/** O símbolo para a app, com o nome em inglês se o houver (senão `chineseName`). */
export function cnSymbol(inst: CnInstrument, chineseName?: string, precision = inst.precision): MarketSymbol {
  const name = CN_ENGLISH_NAMES[inst.symbol] ?? cleanName(chineseName ?? CN_CHINESE_NAMES[inst.symbol] ?? inst.code);
  return {
    symbol: inst.symbol,
    name,
    exchange: inst.exchange,
    type: TYPE_OVERRIDES[inst.symbol] ?? inst.kind,
    precision,
    currency: inst.currency,
    timezone: inst.timezone,
    provider: 'eastmoney',
  };
}

/** Tira os espaços de enchimento dos nomes ("万  科Ａ" → "万科Ａ"). */
export const cleanName = (s: string): string => s.replace(/[\s\u3000]+/g, ' ').replace(/(?<=[^\x00-\x7f]) (?=[^\x00-\x7f])/g, '').trim();

/** A lista de recurso: os índices principais e os mais negociados, sem rede. */
export const EASTMONEY_SYMBOLS: MarketSymbol[] = [
  ...CN_MAIN_INDICES,
  ...Object.keys(CN_ENGLISH_NAMES).filter((s) => !CN_MAIN_INDICES.includes(s)),
].map((s) => cnSymbol(cnInstrument(s)!));

// ---------------------------------------------------------------- sessões e tempo

/** As partes do dia de negociação, em segundos desde a meia-noite local. */
export interface Session {
  open: number;
  close: number;
}

const hm = (h: number, m: number) => h * 3600 + m * 60;
/** Xangai e Shenzhen param para almoço das 11:30 às 13:00; Hong Kong do meio-dia às 13:00. */
const MAINLAND_SESSIONS: Session[] = [
  { open: hm(9, 30), close: hm(11, 30) },
  { open: hm(13, 0), close: hm(15, 0) },
];
const HK_SESSIONS: Session[] = [
  { open: hm(9, 30), close: hm(12, 0) },
  { open: hm(13, 0), close: hm(16, 0) },
];

export const sessionsOf = (inst: CnInstrument): Session[] => (inst.mainland ? MAINLAND_SESSIONS : HK_SESSIONS);

/** A meia-noite local do dia de `t`, em segundos UTC. */
export const localMidnight = (t: number): number => Math.floor((t + CN_OFFSET) / DAY) * DAY - CN_OFFSET;

/** "2026-12-18 09:31" ou "202612180931" em hora de Pequim → segundos UTC. */
export function parseLocalMinute(s: string): number {
  const d = s.replace(/[^0-9]/g, '');
  if (d.length < 12) return NaN;
  const ms = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(8, 10), +d.slice(10, 12));
  return ms / 1000 - CN_OFFSET;
}

/** "2026-12-18" ou "20261218" → a meia-noite UTC desse dia (a hora das velas diárias na app). */
export function parseDay(s: string): number {
  const d = s.replace(/[^0-9]/g, '');
  if (d.length < 8) return NaN;
  return Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 1000;
}

/** A data UTC de `t` (segundos) como "YYYYMMDD" (ou com `sep` entre as partes). */
export function formatDay(t: number, sep = ''): string {
  const iso = new Date(t * 1000).toISOString();
  return [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10)].join(sep);
}

/** A hora local de `t` como "YYYYMMDDHHmm" (o formato dos minutos do Tencent). */
export function formatLocalMinute(t: number): string {
  const iso = new Date((t + CN_OFFSET) * 1000).toISOString();
  return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) + iso.slice(11, 13) + iso.slice(14, 16);
}

/** A hora de uma vela diária ou semanal da fonte (datada pelo último dia de negociação). */
export const periodTime = (day: number, weekly: boolean): number => (weekly ? bucketStart(day, WEEK) : day);

/**
 * O mercado está a negociar (ou quase): um dia útil, de 5 min antes da abertura de cada parte do
 * dia até 15 min depois do fecho (os leilões e as últimas velas a assentar). Os feriados não se
 * sabem. Serve para a cadência das consultas.
 */
export function isTrading(inst: CnInstrument, t: number): boolean {
  const local = t + CN_OFFSET;
  const weekday = new Date(local * 1000).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const tod = ((local % DAY) + DAY) % DAY;
  return sessionsOf(inst).some((s) => tod >= s.open - 300 && tod < s.close + 900);
}

/**
 * As horas do dia em que começam as velas de `step` segundos: `step` a partir da abertura de cada
 * parte do dia, a última de cada parte mais curta (a hora das 11:30 em Hong Kong acaba ao
 * meio-dia); de `n` em `n` começa uma vela de n passos (4 h de horas), como no TradingView.
 */
export function sessionStarts(inst: CnInstrument, step: number, n = 1): number[] {
  const all: number[] = [];
  for (const s of sessionsOf(inst)) for (let t = s.open; t < s.close; t += step) all.push(t);
  return all.filter((_, i) => i % n === 0);
}

/** O início da vela de `starts` que contém `t`. */
function bucketOf(t: number, starts: number[]): number {
  const day = localMidnight(t);
  const tod = t - day;
  let s = starts[0];
  for (const x of starts) if (x <= tod) s = x;
  return day + s;
}

/** Junta `b` à última vela de `out` se começarem à mesma hora, senão acrescenta-a. */
export function mergeBar(out: Bar[], b: Bar): void {
  const last = out[out.length - 1];
  if (last && last.time === b.time) {
    if (b.high > last.high) last.high = b.high;
    if (b.low < last.low) last.low = b.low;
    last.close = b.close;
    last.volume += b.volume;
  } else out.push({ ...b });
}

/**
 * Junta velas intradiárias em velas maiores que começam em `starts` (ver `sessionStarts`). Um
 * grupo cujas primeiras velas não estão em `bars` (a página começou a meio) fica de fora.
 */
export function groupBars(inst: CnInstrument, bars: Bar[], step: number, n = 1): Bar[] {
  const starts = sessionStarts(inst, step, n);
  const out: Bar[] = [];
  let partial = NaN;
  bars.forEach((b, i) => {
    const key = bucketOf(b.time, starts);
    if (i === 0 && key < b.time) partial = key;
    if (key === partial) return;
    mergeBar(out, { ...b, time: key });
  });
  return out;
}

/** As velas sem as do primeiro dia, que uma página pode ter começado a meio. */
export function wholeDays(bars: Bar[]): Bar[] {
  if (!bars.length) return bars;
  const first = localMidnight(bars[0].time);
  const i = bars.findIndex((b) => localMidnight(b.time) !== first);
  return i < 0 ? bars : bars.slice(i);
}

/**
 * Quando abre a vela de `step` segundos que a fonte data pelo fim (`end`): `step` antes, menos a
 * do leilão de abertura, que acaba quando uma parte do dia abre (9:30, e 13:00 em Hong Kong) e
 * conta como o primeiro minuto.
 */
export function openingOf(inst: CnInstrument, end: number, step: number): number {
  const tod = end - localMidnight(end);
  return sessionsOf(inst).some((s) => s.open === tod) ? end : end - step;
}
