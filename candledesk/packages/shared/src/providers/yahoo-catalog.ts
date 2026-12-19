/**
 * Baseado no OpenBar (MIT): os mercados que o Yahoo serve sem chave, com os nomes do TradingView.
 *
 * | Mercado                  | Id (TradingView)        | Yahoo         | Tipo     |
 * |--------------------------|-------------------------|---------------|----------|
 * | Ações/ETFs Nasdaq        | NASDAQ:AAPL, NASDAQ:QQQ | AAPL, QQQ     | stock/fund |
 * | Ações/ETFs NYSE          | NYSE:KO, NYSE:BRK.B     | KO, BRK-B     | stock/fund |
 * | NYSE Arca / American     | AMEX:SPY                | SPY           | fund     |
 * | Cboe BZX                 | CBOE:ARKK               | ARKK          | fund     |
 * | Futuros contínuos (CME)  | CME_MINI:NQ1!, CME:6E1! | NQ=F, 6E=F    | futures  |
 * | Futuros CBOT             | CBOT_MINI:YM1!, CBOT:ZC1! | YM=F, ZC=F  | futures  |
 * | Futuros COMEX / NYMEX    | COMEX:GC1!, NYMEX:CL1!  | GC=F, CL=F    | futures  |
 * | Forex                    | FX:EURUSD               | EURUSD=X      | forex    |
 * | Índices                  | SP:SPX, DJ:DJI, CBOE:VIX, TVC:NI225, XETR:DAX… | ^GSPC, ^DJI… | index |
 * | Coreia (KRX)             | KRX:005930              | 005930.KS     | stock    |
 * | Japão (TSE)              | TSE:7203                | 7203.T        | stock    |
 * | Índia (NSE)              | NSE:RELIANCE            | RELIANCE.NS   | stock    |
 * | Brasil (B3)              | BMFBOVESPA:PETR4        | PETR4.SA      | stock    |
 *
 * Os ids antigos do CandleDesk (AAPL, SPY, ^GSPC, EURUSD=X, GC=F…) eram os do Yahoo: continuam a
 * servir como sinónimos (`YAHOO_LEGACY`), para as áreas de trabalho guardadas.
 */
import type { MarketSymbol } from '../types';
import { usCode, usSymbol } from './us-directory';

/** De que família é um mercado: diz o sufixo do Yahoo, as sessões e a fonte de reserva. */
export type YahooKind = 'us' | 'future' | 'fx' | 'index' | 'krx' | 'tse' | 'nse' | 'b3';

/** Um mercado do Yahoo: o símbolo que vai para a app, o código do Yahoo e a família. */
export interface YahooInstrument {
  symbol: MarketSymbol;
  ticker: string;
  kind: YahooKind;
}

const NY = 'America/New_York';

const mk = (
  symbol: string,
  name: string,
  type: string,
  exchange: string,
  precision: number,
  timezone: string,
  currency: string,
): MarketSymbol => ({ symbol, name, type, exchange, precision, currency, timezone, provider: 'yahoo' });

const STATIC = new Map<string, YahooInstrument>();
const add = (symbol: MarketSymbol, ticker: string, kind: YahooKind) => {
  STATIC.set(symbol.symbol, { symbol, ticker, kind });
  return symbol;
};

/**
 * Os futuros contínuos (o contrato da frente, rolado como o Yahoo o rola), 10 min atrasados no
 * Yahoo. Os micro são outro produto com as negociações deles, não os preços do grande.
 */
const FUTURES: [exchange: string, code: string, name: string, precision: number][] = [
  ['CME_MINI', 'NQ', 'E-mini Nasdaq-100 (futuros)', 2],
  ['CME_MINI', 'MNQ', 'Micro E-mini Nasdaq-100 (futuros)', 2],
  ['CME_MINI', 'ES', 'E-mini S&P 500 (futuros)', 2],
  ['CME_MINI', 'MES', 'Micro E-mini S&P 500 (futuros)', 2],
  ['CME_MINI', 'RTY', 'E-mini Russell 2000 (futuros)', 1],
  ['CME_MINI', 'M2K', 'Micro E-mini Russell 2000 (futuros)', 1],
  ['CBOT_MINI', 'YM', 'E-mini Dow (futuros)', 0],
  ['CBOT_MINI', 'MYM', 'Micro E-mini Dow (futuros)', 0],
  ['COMEX', 'GC', 'Ouro (futuros)', 1],
  ['COMEX', 'MGC', 'Micro Ouro (futuros)', 1],
  ['COMEX', 'SI', 'Prata (futuros)', 3],
  ['COMEX', 'HG', 'Cobre (futuros)', 4],
  ['NYMEX', 'CL', 'Petróleo WTI (futuros)', 2],
  ['NYMEX', 'MCL', 'Micro Petróleo WTI (futuros)', 2],
  ['NYMEX', 'NG', 'Gás natural (futuros)', 3],
  ['NYMEX', 'RB', 'Gasolina RBOB (futuros)', 4],
  ['NYMEX', 'HO', 'Gasóleo de aquecimento (futuros)', 4],
  ['NYMEX', 'PL', 'Platina (futuros)', 1],
  ['NYMEX', 'PA', 'Paládio (futuros)', 1],
  ['CBOT', 'ZC', 'Milho (futuros)', 2],
  ['CBOT', 'ZS', 'Soja (futuros)', 2],
  ['CBOT', 'ZW', 'Trigo (futuros)', 2],
  ['CBOT', 'ZL', 'Óleo de soja (futuros)', 2],
  ['CBOT', 'ZM', 'Farelo de soja (futuros)', 1],
  ['CBOT', 'ZN', 'T-Note 10 anos (futuros)', 5],
  ['CBOT', 'ZF', 'T-Note 5 anos (futuros)', 5],
  ['CBOT', 'ZB', 'T-Bond 30 anos (futuros)', 5],
  ['CME', '6E', 'Euro FX (futuros)', 5],
  ['CME', '6J', 'Iene japonês (futuros)', 7],
  ['CME', '6B', 'Libra esterlina (futuros)', 4],
  ['CME', '6A', 'Dólar australiano (futuros)', 5],
  ['CME', '6C', 'Dólar canadiano (futuros)', 5],
  ['CME', '6S', 'Franco suíço (futuros)', 4],
  ['CME', 'LE', 'Gado vivo (futuros)', 3],
  ['CME', 'HE', 'Porcos magros (futuros)', 3],
  ['CME', 'BTC', 'Bitcoin CME (futuros)', 0],
  ['CME', 'ETH', 'Ether CME (futuros)', 1],
];

/** O código do contrato num id de futuros (CME_MINI:NQ1! → NQ). */
export const futureCode = (id: string): string => id.slice(id.indexOf(':') + 1).replace(/1!$/, '');

const FX_NAMES: Record<string, string> = {
  EUR: 'Euro',
  USD: 'U.S. Dollar',
  GBP: 'British Pound',
  JPY: 'Japanese Yen',
  AUD: 'Australian Dollar',
  CAD: 'Canadian Dollar',
  CHF: 'Swiss Franc',
  NZD: 'New Zealand Dollar',
  CNH: 'Chinese Yuan (offshore)',
  CNY: 'Chinese Yuan',
  HKD: 'Hong Kong Dollar',
};

/** Os 18 pares do OpenBar: os principais, os cruzados mais comuns, o yuan e o dólar de Hong Kong. */
const FOREX = [
  'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'EURJPY', 'GBPJPY',
  'EURGBP', 'AUDJPY', 'EURCHF', 'EURAUD', 'CADJPY', 'CHFJPY', 'USDCNH', 'USDCNY', 'USDHKD',
];

/** Um par de moedas: décimas de pip (5 casas, 3 nos pares em iene, 4 no yuan continental). Os dias começam à meia-noite de Londres. */
export function fxSymbol(pair: string): MarketSymbol {
  const base = pair.slice(0, 3);
  const quote = pair.slice(3, 6);
  const precision = quote === 'JPY' ? 3 : quote === 'CNY' ? 4 : 5;
  return mk(`FX:${pair}`, `${FX_NAMES[base] ?? base} / ${FX_NAMES[quote] ?? quote}`, 'forex', 'FX', precision, 'Europe/London', quote);
}

/** Os índices (id, Yahoo, nome, bolsa, fuso, moeda, casas). */
const INDICES: [id: string, ticker: string, name: string, tz: string, currency: string, precision: number][] = [
  ['SP:SPX', '^GSPC', 'S&P 500', NY, 'USD', 2],
  ['NASDAQ:NDX', '^NDX', 'Nasdaq 100', NY, 'USD', 2],
  ['NASDAQ:IXIC', '^IXIC', 'Nasdaq Composite', NY, 'USD', 2],
  ['DJ:DJI', '^DJI', 'Dow Jones Industrial Average', NY, 'USD', 2],
  ['TVC:RUT', '^RUT', 'Russell 2000', NY, 'USD', 2],
  ['CBOE:VIX', '^VIX', 'CBOE Volatility Index', NY, 'USD', 2],
  ['TVC:DXY', 'DX-Y.NYB', 'U.S. Dollar Index', NY, 'USD', 3],
  ['TSX:TSX', '^GSPTSE', 'S&P/TSX Composite', 'America/Toronto', 'CAD', 2],
  ['BMFBOVESPA:IBOV', '^BVSP', 'Ibovespa', 'America/Sao_Paulo', 'BRL', 0],
  ['TVC:UKX', '^FTSE', 'FTSE 100', 'Europe/London', 'GBP', 2],
  ['XETR:DAX', '^GDAXI', 'DAX', 'Europe/Berlin', 'EUR', 2],
  ['EURONEXT:PX1', '^FCHI', 'CAC 40', 'Europe/Paris', 'EUR', 2],
  ['TVC:SX5E', '^STOXX50E', 'Euro Stoxx 50', 'Europe/Berlin', 'EUR', 2],
  ['TVC:NI225', '^N225', 'Nikkei 225', 'Asia/Tokyo', 'JPY', 2],
  ['KRX:KOSPI', '^KS11', 'KOSPI', 'Asia/Seoul', 'KRW', 2],
  ['NSE:NIFTY', '^NSEI', 'Nifty 50', 'Asia/Kolkata', 'INR', 2],
  ['NSE:BANKNIFTY', '^NSEBANK', 'Nifty Bank', 'Asia/Kolkata', 'INR', 2],
  ['BSE:SENSEX', '^BSESN', 'S&P BSE Sensex', 'Asia/Kolkata', 'INR', 2],
  ['ASX:XJO', '^AXJO', 'S&P/ASX 200', 'Australia/Sydney', 'AUD', 1],
];

/** As ações e ETFs dos EUA mais procurados (a lista do OpenBar), enquanto a da Nasdaq não chega. Pela ordem de relevância. */
export const US_POPULAR: [prefix: string, code: string, name: string, etf: boolean][] = [
  ['NASDAQ', 'NVDA', 'NVIDIA Corporation', false],
  ['NASDAQ', 'TSLA', 'Tesla, Inc.', false],
  ['NASDAQ', 'AAPL', 'Apple Inc.', false],
  ['AMEX', 'SPY', 'SPDR S&P 500 ETF Trust', true],
  ['NASDAQ', 'QQQ', 'Invesco QQQ Trust, Series 1', true],
  ['NASDAQ', 'MSFT', 'Microsoft Corporation', false],
  ['NASDAQ', 'AMZN', 'Amazon.com, Inc.', false],
  ['NASDAQ', 'META', 'Meta Platforms, Inc.', false],
  ['NASDAQ', 'GOOGL', 'Alphabet Inc.', false],
  ['NASDAQ', 'GOOG', 'Alphabet Inc.', false],
  ['NASDAQ', 'AMD', 'Advanced Micro Devices, Inc.', false],
  ['NASDAQ', 'AVGO', 'Broadcom Inc.', false],
  ['NYSE', 'TSM', 'Taiwan Semiconductor Manufacturing Company Ltd.', false],
  ['NASDAQ', 'PLTR', 'Palantir Technologies Inc.', false],
  ['NASDAQ', 'MSTR', 'Strategy Inc', false],
  ['NASDAQ', 'COIN', 'Coinbase Global, Inc.', false],
  ['NASDAQ', 'NFLX', 'Netflix, Inc.', false],
  ['NYSE', 'BABA', 'Alibaba Group Holding Limited', false],
  ['NASDAQ', 'PDD', 'PDD Holdings Inc.', false],
  ['NASDAQ', 'JD', 'JD.com, Inc.', false],
  ['NASDAQ', 'BIDU', 'Baidu, Inc.', false],
  ['NYSE', 'NIO', 'NIO Inc.', false],
  ['NASDAQ', 'LI', 'Li Auto Inc.', false],
  ['NYSE', 'XPEV', 'XPeng Inc.', false],
  ['NASDAQ', 'BILI', 'Bilibili Inc.', false],
  ['NASDAQ', 'NTES', 'NetEase, Inc.', false],
  ['NYSE', 'TME', 'Tencent Music Entertainment Group', false],
  ['NASDAQ', 'FUTU', 'Futu Holdings Limited', false],
  ['NASDAQ', 'TCOM', 'Trip.com Group Limited', false],
  ['NYSE', 'BEKE', 'KE Holdings Inc', false],
  ['NYSE', 'ZTO', 'ZTO Express (Cayman) Inc.', false],
  ['NYSE', 'YUMC', 'Yum China Holdings, Inc.', false],
  ['NYSE', 'BRK.B', 'Berkshire Hathaway Inc.', false],
  ['NYSE', 'JPM', 'JP Morgan Chase & Co.', false],
  ['NYSE', 'V', 'Visa Inc.', false],
  ['NYSE', 'MA', 'Mastercard Incorporated', false],
  ['NYSE', 'LLY', 'Eli Lilly and Company', false],
  ['NYSE', 'UNH', 'UnitedHealth Group Incorporated', false],
  ['NYSE', 'XOM', 'Exxon Mobil Corporation', false],
  ['NASDAQ', 'WMT', 'Walmart Inc.', false],
  ['NASDAQ', 'COST', 'Costco Wholesale Corporation', false],
  ['NASDAQ', 'INTC', 'Intel Corporation', false],
  ['NYSE', 'ORCL', 'Oracle Corporation', false],
  ['NASDAQ', 'QCOM', 'QUALCOMM Incorporated', false],
  ['NASDAQ', 'MU', 'Micron Technology, Inc.', false],
  ['NASDAQ', 'ARM', 'Arm Holdings plc', false],
  ['NASDAQ', 'SMCI', 'Super Micro Computer, Inc.', false],
  ['NASDAQ', 'ASML', 'ASML Holding N.V.', false],
  ['NYSE', 'CRM', 'Salesforce, Inc.', false],
  ['NASDAQ', 'ADBE', 'Adobe Inc.', false],
  ['NASDAQ', 'HOOD', 'Robinhood Markets, Inc.', false],
  ['NYSE', 'UBER', 'Uber Technologies, Inc.', false],
  ['NASDAQ', 'ABNB', 'Airbnb, Inc.', false],
  ['NYSE', 'DIS', 'Walt Disney Company (The)', false],
  ['NYSE', 'NKE', 'Nike, Inc.', false],
  ['NYSE', 'KO', 'Coca-Cola Company (The)', false],
  ['NASDAQ', 'PEP', 'PepsiCo, Inc.', false],
  ['NYSE', 'MCD', "McDonald's Corporation", false],
  ['NASDAQ', 'SBUX', 'Starbucks Corporation', false],
  ['NYSE', 'BA', 'Boeing Company (The)', false],
  ['NYSE', 'GS', 'Goldman Sachs Group, Inc. (The)', false],
  ['NYSE', 'MS', 'Morgan Stanley', false],
  ['NYSE', 'BAC', 'Bank of America Corporation', false],
  ['NYSE', 'C', 'Citigroup, Inc.', false],
  ['NASDAQ', 'PYPL', 'PayPal Holdings, Inc.', false],
  ['NYSE', 'F', 'Ford Motor Company', false],
  ['NASDAQ', 'GM', 'General Motors Company', false],
  ['NASDAQ', 'RIVN', 'Rivian Automotive, Inc.', false],
  ['NASDAQ', 'SOFI', 'SoFi Technologies, Inc.', false],
  ['NASDAQ', 'CRWD', 'CrowdStrike Holdings, Inc.', false],
  ['AMEX', 'VOO', 'Vanguard S&P 500 ETF', true],
  ['AMEX', 'IWM', 'iShares Russell 2000 ETF', true],
  ['AMEX', 'DIA', 'SPDR Dow Jones Industrial Average ETF Trust', true],
  ['NASDAQ', 'TQQQ', 'ProShares UltraPro QQQ', true],
  ['NASDAQ', 'SQQQ', 'ProShares UltraPro Short QQQ', true],
  ['AMEX', 'SOXL', 'Direxion Daily Semiconductor Bull 3X ETF', true],
  ['AMEX', 'SOXS', 'Direxion Daily Semiconductor Bear 3X ETF', true],
  ['NASDAQ', 'SMH', 'VanEck Semiconductor ETF', true],
  ['CBOE', 'ARKK', 'ARK Innovation ETF', true],
  ['AMEX', 'GLD', 'SPDR Gold Shares', true],
  ['AMEX', 'SLV', 'iShares Silver Trust', true],
  ['NASDAQ', 'TLT', 'iShares 20+ Year Treasury Bond ETF', true],
  ['CBOE', 'UVXY', 'ProShares Ultra VIX Short Term Futures ETF', true],
  ['AMEX', 'KWEB', 'KraneShares CSI China Internet ETF', true],
  ['AMEX', 'FXI', 'iShares China Large-Cap ETF', true],
  ['AMEX', 'YINN', 'Direxion Daily FTSE China Bull 3X ETF', true],
  ['NASDAQ', 'IBIT', 'iShares Bitcoin Trust ETF', true],
  ['NASDAQ', 'ETHA', 'iShares Ethereum Trust ETF', true],
  ['AMEX', 'XLK', 'Technology Select Sector SPDR ETF', true],
  ['AMEX', 'XLF', 'Financial Select Sector SPDR ETF', true],
  ['AMEX', 'XLE', 'Energy Select Sector SPDR ETF', true],
  ['NASDAQ', 'SNDK', 'Sandisk Corporation', false],
  ['NASDAQ', 'WDC', 'Western Digital Corporation', false],
  ['NASDAQ', 'STX', 'Seagate Technology Holdings PLC', false],
];

/** A posição de cada código dos EUA na lista dos mais procurados (para ordenar a lista da Nasdaq). */
export const US_RANK = new Map(US_POPULAR.map(([, code], i) => [code, i]));

/** Uma ação da bolsa coreana (KOSPI), em won: 20 min atrasada no Yahoo. */
export const krxSymbol = (code: string, name = code) => mk(`KRX:${code}`, name, 'stock', 'KRX', 0, 'Asia/Seoul', 'KRW');
/** Uma ação (ou fundo) da bolsa de Tóquio, ao 0,1 iene: 20 min atrasada no Yahoo. */
export const tseSymbol = (code: string, name = code) => mk(`TSE:${code}`, name, 'stock', 'TSE', 1, 'Asia/Tokyo', 'JPY');
/** Uma ação da NSE indiana, em tempo real no Yahoo. */
export const nseSymbol = (code: string, name = code) => mk(`NSE:${code}`, name, 'stock', 'NSE', 2, 'Asia/Kolkata', 'INR');
/** Uma ação, unit ou BDR da B3, 15 min atrasada no Yahoo. */
export const b3Symbol = (code: string, name = code) => mk(`BMFBOVESPA:${code}`, name, 'stock', 'BMFBOVESPA', 2, 'America/Sao_Paulo', 'BRL');

const KRX_POPULAR: [string, string][] = [
  ['005930', 'Samsung Electronics'],
  ['000660', 'SK hynix'],
  ['373220', 'LG Energy Solution'],
  ['207940', 'Samsung Biologics'],
  ['005380', 'Hyundai Motor'],
  ['000270', 'Kia'],
  ['068270', 'Celltrion'],
  ['035420', 'NAVER'],
  ['035720', 'Kakao'],
  ['005490', 'POSCO Holdings'],
  ['105560', 'KB Financial Group'],
  ['012450', 'Hanwha Aerospace'],
];

const TSE_POPULAR: [string, string][] = [
  ['7203', 'Toyota Motor'],
  ['6758', 'Sony Group'],
  ['9984', 'SoftBank Group'],
  ['8306', 'Mitsubishi UFJ Financial Group'],
  ['6861', 'Keyence'],
  ['8035', 'Tokyo Electron'],
  ['7974', 'Nintendo'],
  ['9983', 'Fast Retailing'],
  ['7267', 'Honda Motor'],
  ['6501', 'Hitachi'],
  ['6098', 'Recruit Holdings'],
  ['4063', 'Shin-Etsu Chemical'],
];

/** As da NSE enquanto a lista dela não chega. */
export const NSE_POPULAR: [string, string][] = [
  ['RELIANCE', 'Reliance Industries Limited'],
  ['TCS', 'Tata Consultancy Services Limited'],
  ['HDFCBANK', 'HDFC Bank Limited'],
  ['INFY', 'Infosys Limited'],
  ['ICICIBANK', 'ICICI Bank Limited'],
  ['SBIN', 'State Bank of India'],
  ['BHARTIARTL', 'Bharti Airtel Limited'],
  ['ITC', 'ITC Limited'],
  ['LT', 'Larsen & Toubro Limited'],
  ['HINDUNILVR', 'Hindustan Unilever Limited'],
  ['TATAMOTORS', 'Tata Motors Limited'],
  ['M&M', 'Mahindra & Mahindra Limited'],
];

const B3_POPULAR: [string, string][] = [
  ['PETR4', 'Petrobras PN'],
  ['PETR3', 'Petrobras ON'],
  ['VALE3', 'Vale ON'],
  ['ITUB4', 'Itaú Unibanco PN'],
  ['BBDC4', 'Bradesco PN'],
  ['BBAS3', 'Banco do Brasil ON'],
  ['ABEV3', 'Ambev ON'],
  ['B3SA3', 'B3 ON'],
  ['WEGE3', 'WEG ON'],
  ['MGLU3', 'Magazine Luiza ON'],
];

/** Os índices, os futuros, o forex e as ações da Coreia, do Japão e do Brasil: a parte fixa da lista. */
export const YAHOO_STATIC: MarketSymbol[] = [
  ...INDICES.map(([id, ticker, name, tz, currency, precision]) =>
    add(mk(id, name, 'index', id.slice(0, id.indexOf(':')), precision, tz, currency), ticker, 'index'),
  ),
  ...FUTURES.map(([exchange, code, name, precision]) => add(mk(`${exchange}:${code}1!`, name, 'futures', exchange, precision, NY, 'USD'), `${code}=F`, 'future')),
  ...FOREX.map((pair) => add(fxSymbol(pair), `${pair}=X`, 'fx')),
  ...KRX_POPULAR.map(([code, name]) => add(krxSymbol(code, name), `${code}.KS`, 'krx')),
  ...TSE_POPULAR.map(([code, name]) => add(tseSymbol(code, name), `${code}.T`, 'tse')),
  ...B3_POPULAR.map(([code, name]) => add(b3Symbol(code, name), `${code}.SA`, 'b3')),
];

/** As ações e ETFs dos EUA mais procurados, no formato das fontes. */
export const US_FALLBACK: MarketSymbol[] = US_POPULAR.map(([prefix, code, name, etf]) => usSymbol(prefix, code, name, etf));
/** As ações indianas mais procuradas, no formato das fontes. */
export const NSE_FALLBACK: MarketSymbol[] = NSE_POPULAR.map(([code, name]) => nseSymbol(code, name));

/** Os ids antigos (os do Yahoo) → os novos. As áreas de trabalho guardadas usam estes. */
export const YAHOO_LEGACY: Record<string, string> = {
  AAPL: 'NASDAQ:AAPL',
  MSFT: 'NASDAQ:MSFT',
  NVDA: 'NASDAQ:NVDA',
  TSLA: 'NASDAQ:TSLA',
  SPY: 'AMEX:SPY',
  QQQ: 'NASDAQ:QQQ',
  '^GSPC': 'SP:SPX',
  '^IXIC': 'NASDAQ:IXIC',
  'EURUSD=X': 'FX:EURUSD',
  'GC=F': 'COMEX:GC1!',
};

/** O id atual de um símbolo (os antigos passam aos novos; os outros ficam como estão). */
export const yahooCanonical = (symbol: string): string => YAHOO_LEGACY[symbol] ?? symbol;

/** Os prefixos das bolsas dos EUA nos ids das ações e dos ETFs. */
const US_PREFIXES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'CBOE', 'IEX', 'TXSE']);

/** Um código de ação indiana: maiúsculas e algarismos, com & e - pelo meio (M&M, BAJAJ-AUTO). */
export const nseCode = (code: string): boolean => code.length > 0 && code.length <= 20 && /^[A-Z0-9][A-Z0-9&-]*$/.test(code);

/** Um código da B3: 4 letras ou algarismos (a primeira letra) e a classe (3, 4 a 8, 11, 31 a 39). */
export function b3Code(code: string): boolean {
  if (code.length < 5 || code.length > 6 || !/^[A-Z][A-Z0-9]{3}/.test(code)) return false;
  return ['3', '4', '5', '6', '7', '8', '11', '31', '32', '33', '34', '35', '39'].includes(code.slice(4));
}

/**
 * O mercado de um id: os da tabela fixa e, pelos padrões de cada bolsa, os que não estão em
 * lista nenhuma (NYSE:XYZ, KRX:035720, TSE:130A, NSE:TATASTEEL, BMFBOVESPA:ITSA4, FX:EURSEK).
 * Os ids antigos (AAPL, GC=F) dão o mercado novo. Sem mercado: undefined.
 */
export function yahooInstrument(id: string): YahooInstrument | undefined {
  const known = STATIC.get(id);
  if (known) return known;
  const legacy = YAHOO_LEGACY[id];
  if (legacy) return yahooInstrument(legacy);
  const colon = id.indexOf(':');
  if (colon < 0) return undefined;
  const prefix = id.slice(0, colon);
  const code = id.slice(colon + 1);
  if (US_PREFIXES.has(prefix) && usCode(code)) return { symbol: usSymbol(prefix, code, code, false), ticker: code.replace('.', '-'), kind: 'us' };
  if (prefix === 'KRX' && /^\d{6}$/.test(code)) return { symbol: krxSymbol(code), ticker: `${code}.KS`, kind: 'krx' };
  if (prefix === 'TSE' && /^[1-9][0-9A-Z]{3}$/.test(code)) return { symbol: tseSymbol(code), ticker: `${code}.T`, kind: 'tse' };
  if (prefix === 'NSE' && nseCode(code)) return { symbol: nseSymbol(code), ticker: `${code}.NS`, kind: 'nse' };
  if (prefix === 'BMFBOVESPA' && b3Code(code)) return { symbol: b3Symbol(code), ticker: `${code}.SA`, kind: 'b3' };
  if (prefix === 'FX' && /^[A-Z]{6}$/.test(code)) return { symbol: fxSymbol(code), ticker: `${code}=X`, kind: 'fx' };
  return undefined;
}
