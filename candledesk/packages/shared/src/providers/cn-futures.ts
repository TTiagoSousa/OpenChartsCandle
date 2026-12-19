/**
 * Os futuros da China, com os nomes do TradingView: SHFE:au, DCE:i, CZCE:SA, CFFEX:IF, INE:sc,
 * GFEX:si. Baseado no OpenBar (MIT), work/market/cnfutures.go.
 *
 * O id de um produto segue o contrato principal quando o mercado muda de mês (o KQ.m@SHFE.au do
 * TqSdk); o de um mês é o código do produto e o mês: SHFE:au2606, CZCE:SR605. Os meses não estão
 * na lista: resolvem-se pelo id (`cnFutureOf`) ou pela pesquisa (`cnContract`).
 *
 * As horas são as de Xangai, que não tem hora de verão desde 1991: UTC+8 fixo, sem Intl.
 */

import type { MarketSymbol } from '../types';
import { decimalsOf } from './provider';

export type CnExchange = 'SHFE' | 'INE' | 'DCE' | 'CZCE' | 'CFFEX' | 'GFEX';

/** Um produto: a bolsa, o código, o nome em chinês e em pinyin, o passo de preço e a sessão noturna. */
export interface CnFuture {
  exchange: CnExchange;
  code: string;
  zh: string;
  pinyin: string;
  tick: number;
  /**
   * Quando fecha a sessão noturna (que abre às 21:00 da véspera), em minutos a contar da
   * meia-noite dessa véspera: 23:00 = 1380, 1:00 = 1500, 2:30 = 1590. 0 = sem sessão noturna.
   */
  night: number;
}

const NIGHT_2300 = 23 * 60;
const NIGHT_0100 = 25 * 60;
const NIGHT_0230 = 26 * 60 + 30;

export const CN_VENUES: Record<CnExchange, string> = {
  SHFE: '上期所',
  INE: '上期能源',
  DCE: '大商所',
  CZCE: '郑商所',
  CFFEX: '中金所',
  GFEX: '广期所',
};

const f = (exchange: CnExchange, code: string, zh: string, pinyin: string, tick: number, night: number): CnFuture => ({
  exchange,
  code,
  zh,
  pinyin,
  tick,
  night,
});

/** Os 77 produtos do OpenBar. */
export const CN_FUTURES: readonly CnFuture[] = [
  f('SHFE', 'au', '黄金', 'huang jin', 0.02, NIGHT_0230),
  f('SHFE', 'ag', '白银', 'bai yin', 1, NIGHT_0230),
  f('SHFE', 'cu', '铜', 'tong', 10, NIGHT_0100),
  f('SHFE', 'al', '铝', 'lv', 5, NIGHT_0100),
  f('SHFE', 'zn', '锌', 'xin', 5, NIGHT_0100),
  f('SHFE', 'pb', '铅', 'qian', 5, NIGHT_0100),
  f('SHFE', 'ni', '镍', 'nie', 10, NIGHT_0100),
  f('SHFE', 'sn', '锡', 'xi', 10, NIGHT_0100),
  f('SHFE', 'ss', '不锈钢', 'bu xiu gang', 5, NIGHT_0100),
  f('SHFE', 'ao', '氧化铝', 'yang hua lv', 1, NIGHT_0100),
  f('SHFE', 'ad', '铸造铝合金', 'zhu zao lv he jin', 5, NIGHT_0100),
  f('SHFE', 'rb', '螺纹钢', 'luo wen gang', 1, NIGHT_2300),
  f('SHFE', 'hc', '热轧卷板', 're zha juan ban', 1, NIGHT_2300),
  f('SHFE', 'bu', '沥青', 'li qing', 1, NIGHT_2300),
  f('SHFE', 'ru', '天然橡胶', 'tian ran xiang jiao', 5, NIGHT_2300),
  f('SHFE', 'br', '丁二烯橡胶', 'ding er xi xiang jiao', 5, NIGHT_2300),
  f('SHFE', 'fu', '燃料油', 'ran liao you', 1, NIGHT_2300),
  f('SHFE', 'sp', '纸浆', 'zhi jiang', 2, NIGHT_2300),
  f('SHFE', 'op', '胶版印刷纸', 'jiao ban yin shua zhi', 2, NIGHT_2300),

  f('INE', 'sc', '原油', 'yuan you', 0.1, NIGHT_0230),
  f('INE', 'bc', '国际铜', 'guo ji tong', 10, NIGHT_0100),
  f('INE', 'nr', '20号胶', 'hao jiao', 5, NIGHT_2300),
  f('INE', 'lu', '低硫燃料油', 'di liu ran liao you', 1, NIGHT_2300),
  f('INE', 'ec', '集运指数欧线', 'ji yun zhi shu ou xian', 0.1, 0),

  f('DCE', 'i', '铁矿石', 'tie kuang shi', 0.5, NIGHT_2300),
  f('DCE', 'j', '焦炭', 'jiao tan', 0.5, NIGHT_2300),
  f('DCE', 'jm', '焦煤', 'jiao mei', 0.5, NIGHT_2300),
  f('DCE', 'a', '豆一', 'dou yi', 1, NIGHT_2300),
  f('DCE', 'b', '豆二', 'dou er', 1, NIGHT_2300),
  f('DCE', 'm', '豆粕', 'dou po', 1, NIGHT_2300),
  f('DCE', 'y', '豆油', 'dou you', 2, NIGHT_2300),
  f('DCE', 'p', '棕榈油', 'zong lv you', 2, NIGHT_2300),
  f('DCE', 'c', '玉米', 'yu mi', 1, NIGHT_2300),
  f('DCE', 'cs', '玉米淀粉', 'yu mi dian fen', 1, NIGHT_2300),
  f('DCE', 'rr', '粳米', 'jing mi', 1, NIGHT_2300),
  f('DCE', 'l', '聚乙烯', 'ju yi xi', 1, NIGHT_2300),
  f('DCE', 'v', '聚氯乙烯', 'ju lv yi xi', 1, NIGHT_2300),
  f('DCE', 'pp', '聚丙烯', 'ju bing xi', 1, NIGHT_2300),
  f('DCE', 'eg', '乙二醇', 'yi er chun', 1, NIGHT_2300),
  f('DCE', 'eb', '苯乙烯', 'ben yi xi', 1, NIGHT_2300),
  f('DCE', 'pg', '液化石油气', 'ye hua shi you qi', 1, NIGHT_2300),
  f('DCE', 'bz', '纯苯', 'chun ben', 1, NIGHT_2300),
  f('DCE', 'jd', '鸡蛋', 'ji dan', 1, 0),
  f('DCE', 'lh', '生猪', 'sheng zhu', 5, 0),
  f('DCE', 'lg', '原木', 'yuan mu', 0.5, 0),

  f('CZCE', 'SR', '白糖', 'bai tang', 1, NIGHT_2300),
  f('CZCE', 'CF', '棉花', 'mian hua', 5, NIGHT_2300),
  f('CZCE', 'TA', '精对苯二甲酸', 'jing dui ben er jia suan', 2, NIGHT_2300),
  f('CZCE', 'MA', '甲醇', 'jia chun', 1, NIGHT_2300),
  f('CZCE', 'RM', '菜粕', 'cai po', 1, NIGHT_2300),
  f('CZCE', 'OI', '菜油', 'cai you', 1, NIGHT_2300),
  f('CZCE', 'FG', '玻璃', 'bo li', 1, NIGHT_2300),
  f('CZCE', 'SA', '纯碱', 'chun jian', 1, NIGHT_2300),
  f('CZCE', 'SH', '烧碱', 'shao jian', 1, NIGHT_2300),
  f('CZCE', 'PX', '对二甲苯', 'dui er jia ben', 2, NIGHT_2300),
  f('CZCE', 'PF', '短纤', 'duan xian', 2, NIGHT_2300),
  f('CZCE', 'PR', '瓶片', 'ping pian', 2, NIGHT_2300),
  f('CZCE', 'PL', '丙烯', 'bing xi', 1, NIGHT_2300),
  f('CZCE', 'UR', '尿素', 'niao su', 1, 0),
  f('CZCE', 'SF', '硅铁', 'gui tie', 2, 0),
  f('CZCE', 'SM', '锰硅', 'meng gui', 2, 0),
  f('CZCE', 'AP', '苹果', 'ping guo', 1, 0),
  f('CZCE', 'CJ', '红枣', 'hong zao', 5, 0),
  f('CZCE', 'PK', '花生', 'hua sheng', 2, 0),

  f('CFFEX', 'IF', '沪深300股指', 'hu shen gu zhi', 0.2, 0),
  f('CFFEX', 'IH', '上证50股指', 'shang zheng gu zhi', 0.2, 0),
  f('CFFEX', 'IC', '中证500股指', 'zhong zheng gu zhi', 0.2, 0),
  f('CFFEX', 'IM', '中证1000股指', 'zhong zheng gu zhi', 0.2, 0),
  f('CFFEX', 'TS', '2年期国债', 'nian qi guo zhai', 0.002, 0),
  f('CFFEX', 'TF', '5年期国债', 'nian qi guo zhai', 0.005, 0),
  f('CFFEX', 'T', '10年期国债', 'nian qi guo zhai', 0.005, 0),
  f('CFFEX', 'TL', '30年期国债', 'nian qi guo zhai', 0.01, 0),

  f('GFEX', 'si', '工业硅', 'gong ye gui', 5, 0),
  f('GFEX', 'ps', '多晶硅', 'duo jing gui', 5, 0),
  f('GFEX', 'lc', '碳酸锂', 'tan suan li', 50, 0),
  f('GFEX', 'pt', '铂', 'bo', 0.05, 0),
  f('GFEX', 'pd', '钯', 'ba', 0.05, 0),
];

/** Os nomes em inglês (como os das outras bolsas), com o chinês ao lado: "Gold 黄金". */
const CN_FUTURE_EN: Record<string, string> = {
  'SHFE:au': 'Gold',
  'SHFE:ag': 'Silver',
  'SHFE:cu': 'Copper',
  'SHFE:al': 'Aluminium',
  'SHFE:zn': 'Zinc',
  'SHFE:pb': 'Lead',
  'SHFE:ni': 'Nickel',
  'SHFE:sn': 'Tin',
  'SHFE:ss': 'Stainless Steel',
  'SHFE:ao': 'Alumina',
  'SHFE:ad': 'Cast Aluminium Alloy',
  'SHFE:rb': 'Steel Rebar',
  'SHFE:hc': 'Hot-Rolled Coil',
  'SHFE:bu': 'Bitumen',
  'SHFE:ru': 'Natural Rubber',
  'SHFE:br': 'Butadiene Rubber',
  'SHFE:fu': 'Fuel Oil',
  'SHFE:sp': 'Bleached Softwood Pulp',
  'SHFE:op': 'Offset Printing Paper',
  'INE:sc': 'Crude Oil',
  'INE:bc': 'International Copper',
  'INE:nr': 'TSR 20 Rubber',
  'INE:lu': 'Low-Sulphur Fuel Oil',
  'INE:ec': 'Container Freight Index (Europe)',
  'DCE:i': 'Iron Ore',
  'DCE:j': 'Coke',
  'DCE:jm': 'Coking Coal',
  'DCE:a': 'Soybean No. 1',
  'DCE:b': 'Soybean No. 2',
  'DCE:m': 'Soybean Meal',
  'DCE:y': 'Soybean Oil',
  'DCE:p': 'Palm Oil',
  'DCE:c': 'Corn',
  'DCE:cs': 'Corn Starch',
  'DCE:rr': 'Japonica Rice',
  'DCE:l': 'Polyethylene (LLDPE)',
  'DCE:v': 'PVC',
  'DCE:pp': 'Polypropylene',
  'DCE:eg': 'Ethylene Glycol',
  'DCE:eb': 'Styrene',
  'DCE:pg': 'LPG',
  'DCE:bz': 'Pure Benzene',
  'DCE:jd': 'Eggs',
  'DCE:lh': 'Live Hogs',
  'DCE:lg': 'Logs',
  'CZCE:SR': 'White Sugar',
  'CZCE:CF': 'Cotton',
  'CZCE:TA': 'PTA',
  'CZCE:MA': 'Methanol',
  'CZCE:RM': 'Rapeseed Meal',
  'CZCE:OI': 'Rapeseed Oil',
  'CZCE:FG': 'Glass',
  'CZCE:SA': 'Soda Ash',
  'CZCE:SH': 'Caustic Soda',
  'CZCE:PX': 'Paraxylene',
  'CZCE:PF': 'Polyester Staple Fibre',
  'CZCE:PR': 'PET Bottle Chips',
  'CZCE:PL': 'Propylene',
  'CZCE:UR': 'Urea',
  'CZCE:SF': 'Ferrosilicon',
  'CZCE:SM': 'Silicomanganese',
  'CZCE:AP': 'Apples',
  'CZCE:CJ': 'Red Dates',
  'CZCE:PK': 'Peanuts',
  'CFFEX:IF': 'CSI 300 Index',
  'CFFEX:IH': 'SSE 50 Index',
  'CFFEX:IC': 'CSI 500 Index',
  'CFFEX:IM': 'CSI 1000 Index',
  'CFFEX:TS': '2-Year Treasury Bond',
  'CFFEX:TF': '5-Year Treasury Bond',
  'CFFEX:T': '10-Year Treasury Bond',
  'CFFEX:TL': '30-Year Treasury Bond',
  'GFEX:si': 'Industrial Silicon',
  'GFEX:ps': 'Polysilicon',
  'GFEX:lc': 'Lithium Carbonate',
  'GFEX:pt': 'Platinum',
  'GFEX:pd': 'Palladium',
};

/** O nome de um produto: em inglês com o chinês ao lado. */
export const cnFutureName = (p: CnFuture): string => {
  const en = CN_FUTURE_EN[`${p.exchange}:${p.code}`];
  return en ? `${en} ${p.zh}` : p.zh;
};

const byId = new Map(CN_FUTURES.map((p) => [`${p.exchange}:${p.code}`, p]));

/** Um produto ou um dos seus meses, como o TqSdk o conhece. */
export interface CnContract {
  /** O id como foi pedido (SHFE:au, SHFE:au2606, CZCE:SR2605). */
  id: string;
  product: CnFuture;
  /** O mês (2606, 605), ou null para o contrato principal. */
  month: string | null;
  /** O símbolo do TqSdk: KQ.m@SHFE.au, SHFE.au2606, CZCE.SR605. */
  tq: string;
}

/** É um id de um futuro da China (o prefixo de uma das seis bolsas)? */
export function isCnFuture(id: string): boolean {
  const ex = id.split(':', 1)[0];
  return Object.prototype.hasOwnProperty.call(CN_VENUES, ex) && id.includes(':');
}

/**
 * O produto (SHFE:au) ou um dos seus meses (SHFE:au2606, CZCE:SR605). Zhengzhou escreve o mês só
 * com o último algarismo do ano: CZCE:SR2605 é o CZCE:SR605. O código respeita maiúsculas como
 * as bolsas o escrevem (SHFE:AU não existe).
 */
export function cnFutureOf(id: string): CnContract | null {
  const colon = id.indexOf(':');
  if (colon < 0) return null;
  const ex = id.slice(0, colon);
  const code = id.slice(colon + 1);
  const m = /^([A-Za-z]+)(\d*)$/.exec(code);
  if (!m) return null;
  const product = byId.get(`${ex}:${m[1]}`);
  if (!product) return null;
  let month = m[2];
  if (!month) return { id, product, month: null, tq: `KQ.m@${ex}.${product.code}` };
  if (ex === 'CZCE' && month.length === 4) month = month.slice(1);
  else if (!(month.length === 4 || (ex === 'CZCE' && month.length === 3))) return null;
  return { id, product, month, tq: `${ex}.${product.code}${month}` };
}

/** O símbolo do TqSdk de um id (KQ.m@SHFE.au, SHFE.au2606), ou null se não for um futuro da China. */
export function tqSymbol(id: string): string | null {
  return cnFutureOf(id)?.tq ?? null;
}

/**
 * O mês que uma pesquisa nomeia, em maiúsculas ou minúsculas, com ou sem a bolsa: au2606,
 * SHFE:au2606, SR605 ou SR2605. Devolve o id canónico (SHFE:au2606, CZCE:SR605).
 */
export function cnContract(q: string): CnContract | null {
  const colon = q.indexOf(':');
  const ex = colon < 0 ? '' : q.slice(0, colon).toUpperCase();
  const code = colon < 0 ? q : q.slice(colon + 1);
  const m = /^([A-Za-z]+)(\d+)$/.exec(code.trim());
  if (!m) return null;
  const product = CN_FUTURES.find((p) => p.code.toLowerCase() === m[1].toLowerCase() && (!ex || ex === p.exchange));
  if (!product) return null;
  let month = m[2];
  if (product.exchange === 'CZCE' && month.length === 4) month = month.slice(1);
  return cnFutureOf(`${product.exchange}:${product.code}${month}`);
}

/** Minutos desde a meia-noite: [início, fim) de cada parte do dia de negociação. */
export type CnSession = [number, number];

const hm = (h: number, m = 0) => h * 60 + m;

/**
 * As partes do dia de negociação: a noite, desde a véspera, e depois as três do dia. Os
 * financeiros abrem às 9:30, as obrigações fecham às 15:15. Uma noite que passa da meia-noite
 * fica em duas partes (21:00–24:00 e 0:00–fecho).
 */
export function cnSessions(product: CnFuture): CnSession[] {
  if (product.exchange === 'CFFEX') {
    const closes = product.code.startsWith('T') ? hm(15, 15) : hm(15);
    return [
      [hm(9, 30), hm(11, 30)],
      [hm(13), closes],
    ];
  }
  const day: CnSession[] = [
    [hm(9), hm(10, 15)],
    [hm(10, 30), hm(11, 30)],
    [hm(13, 30), hm(15)],
  ];
  if (!product.night) return day;
  if (product.night <= 24 * 60) return [[hm(21), product.night], ...day];
  return [[hm(21), 24 * 60], [0, product.night - 24 * 60], ...day];
}

/** Quantos minutos de negociação tem um dia. */
export function cnMinutes(product: CnFuture): number {
  return cnSessions(product).reduce((n, [a, b]) => n + b - a, 0);
}

const CN_OFFSET = 8 * 3600; // Xangai: UTC+8
const DAY = 86400;

/** O dia da semana (0 = domingo) de um dia contado desde 1970-01-01 (uma quinta). */
const weekday = (dayNumber: number) => (((dayNumber + 4) % 7) + 7) % 7;

/**
 * Quando começa o dia de negociação que contém `t` (segundos UTC, a hora de uma vela): às 21:00
 * da véspera útil para um produto com sessão noturna (o de segunda começa sexta à noite), senão
 * à abertura do dia. Os minutos da noite são do dia seguinte, por isso todos os minutos de um dia
 * começam às mesmas 21:00. Uma véspera de feriado não tem noite (a bolsa cancela-a), mas isso
 * não se sabe aqui nem é preciso: o dia começa às 21:00 na mesma.
 */
export function cnSessionStart(product: CnFuture, t: number): number {
  const local = t + CN_OFFSET;
  let day = Math.floor(local / DAY);
  if (!product.night) {
    const opens = product.exchange === 'CFFEX' ? hm(9, 30) : hm(9);
    return day * DAY + opens * 60 - CN_OFFSET;
  }
  if (local - day * DAY < hm(21) * 60) day--; // antes das 21:00: o dia começou na véspera
  while (weekday(day) === 0 || weekday(day) === 6) day--;
  return day * DAY + hm(21) * 60 - CN_OFFSET;
}

/**
 * O dia de negociação de `t` (segundos UTC), como meia-noite UTC desse dia (é assim que as
 * outras fontes dão as velas diárias). Das 18:00 em diante, e ao fim de semana, conta o dia útil
 * seguinte: serve tanto para as velas diárias do TqSdk (marcadas à meia-noite do próprio dia)
 * como para minutos da sessão noturna.
 */
export function cnTradingDay(t: number): number {
  const local = t + CN_OFFSET;
  let day = Math.floor(local / DAY);
  if (local - day * DAY >= hm(18) * 60) day++;
  while (weekday(day) === 0 || weekday(day) === 6) day++;
  return day * DAY;
}

/**
 * A vela de `t` (segundos UTC, a hora de abertura) é da sessão noturna? Entre as 18:00 e as
 * 8:00 de Xangai: a noite abre às 21:00 e fecha o mais tardar às 2:30, o dia abre às 9:00 e
 * fecha o mais tardar às 15:15, por isso não há dúvidas pelo meio.
 */
export function isCnNight(t: number): boolean {
  const s = ((((t + CN_OFFSET) % DAY) + DAY) % DAY) / 60;
  return s >= hm(18) || s < hm(8);
}

const symbolOf = (id: string, product: CnFuture, name: string): MarketSymbol => ({
  symbol: id,
  name,
  exchange: product.exchange,
  type: 'futures',
  precision: decimalsOf(String(product.tick), 0),
  currency: 'CNY',
  timezone: 'Asia/Shanghai',
  provider: 'tqsdk',
});

/** A lista de produtos (o contrato principal de cada um), sem rede. */
export const CN_FUTURE_SYMBOLS: MarketSymbol[] = CN_FUTURES.map((p) => symbolOf(`${p.exchange}:${p.code}`, p, cnFutureName(p)));

/** O símbolo de um produto ou de um mês (o nome do mês leva o mês: Gold 黄金 2606). */
export function cnFutureSymbol(id: string): MarketSymbol | null {
  const c = cnFutureOf(id);
  if (!c) return null;
  return symbolOf(id, c.product, c.month ? `${cnFutureName(c.product)} ${c.month}` : cnFutureName(c.product));
}
