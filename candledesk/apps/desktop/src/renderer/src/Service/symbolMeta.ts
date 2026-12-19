import type { SymbolInfo } from '@candledesk/charts';

/** O ativo, a moeda de cotação e se é perpétuo, a partir do id e da informação do símbolo. */
export interface SymbolParts {
  base: string;
  quote: string;
  perp: boolean;
  exchange: string;
}

const QUOTES = ['FDUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD', 'EUR', 'GBP', 'TRY', 'BRL', 'JPY', 'BTC', 'ETH', 'BNB'];

/** Tira o prefixo da bolsa: CME_MINI:NQ1! → NQ1!, BYBIT:BTCUSDT.P → BTCUSDT.P. */
export const stripExchange = (symbol: string) => symbol.replace(/^(?:[A-Z0-9_]+:)+/i, '').toUpperCase();

/** Tipos que não são pares de moedas: o ativo é o próprio símbolo. */
const SINGLE = new Set(['stock', 'fund', 'index', 'commodity']);

export function symbolParts(symbol: string, info?: SymbolInfo): SymbolParts {
  const bare = stripExchange(symbol);
  const perp = /\.P$|-SWAP$/.test(bare);
  const core = bare.replace(/\.P$|-SWAP$/, '');
  const exchange = (info?.exchange ?? '').toUpperCase();
  // Forex do Yahoo (EURUSD=X), índices (^GSPC) e futuros (GC=F): sem par.
  if (core.includes('=') || core.startsWith('^')) return { base: core.replace(/=X$|=F$/, '').replace(/^\^/, ''), quote: '', perp, exchange };
  // Ações, fundos, índices, matérias-primas e futuros que não são perpétuos: NQ1!, AAPL, 600519.
  if (SINGLE.has(info?.type ?? '') || (info?.type === 'futures' && !perp)) return { base: core.replace(/\d*!$/, ''), quote: '', perp, exchange };
  if (info?.type === 'forex' && /^[A-Z]{6}$/.test(core)) return { base: core.slice(0, 3), quote: core.slice(3), perp, exchange };
  const dash = core.split(/[-/]/);
  if (dash.length === 2) return { base: dash[0], quote: dash[1], perp, exchange };
  const quote = (info?.currency ?? '').toUpperCase();
  if (quote && core.endsWith(quote) && core.length > quote.length) return { base: core.slice(0, -quote.length), quote, perp, exchange };
  const q = QUOTES.find((x) => core.endsWith(x) && core.length > x.length);
  return q ? { base: core.slice(0, -q.length), quote: q, perp, exchange } : { base: core, quote: '', perp, exchange };
}

// Os SVG das moedas, por símbolo em minúsculas (btc → url do ficheiro).
const files = import.meta.glob<string>('@coin-icons/*.svg', { eager: true, query: '?url', import: 'default' });
const COIN_ICONS = new Map<string, string>();
for (const [path, url] of Object.entries(files)) COIN_ICONS.set(path.slice(path.lastIndexOf('/') + 1, -4), url);

/** Moedas com outro nome no pacote de ícones (ou versões "1000x" das corretoras). */
const ALIASES: Record<string, string> = { WBTC: 'btc', '1000PEPE': 'pepe', '1000SHIB': 'shib', '1000BONK': 'bonk', '1000FLOKI': 'floki', MIOTA: 'iota', IOTA: 'miota', XBT: 'btc' };

export function coinIcon(base: string): string | undefined {
  const b = base.toUpperCase();
  const key = ALIASES[b] ?? b.toLowerCase();
  return COIN_ICONS.get(key) ?? COIN_ICONS.get(key.replace(/^1000+/, ''));
}

/**
 * O logótipo de uma ação ou fundo dos EUA, das imagens públicas da Financial Modeling Prep (como
 * o OpenBar). Só para as bolsas americanas: as outras não têm lá os códigos. Se a imagem falhar,
 * o Symbol_Logo mostra a inicial.
 */
const US_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'NYSE ARCA', 'ARCA', 'CBOE', 'BATS']);
export function stockLogo(symbol: string, info?: SymbolInfo): string | undefined {
  if (info?.type !== 'stock' && info?.type !== 'fund') return undefined;
  if (!US_EXCHANGES.has((info.exchange ?? '').toUpperCase())) return undefined;
  const code = stripExchange(symbol).replace(/\//g, '-');
  return /^[A-Z0-9.-]{1,10}$/.test(code) ? `https://financialmodelingprep.com/image-stock/${encodeURIComponent(code)}.png` : undefined;
}

/** Cor estável por ativo, para o círculo com a inicial quando não há logótipo. */
const COLORS = ['#f7931a', '#627eea', '#26a17b', '#2775ca', '#e84142', '#8247e5', '#0ea5e9', '#c2a633', '#00aae4', '#ff007a', '#2962ff', '#16a34a'];
export const monogramColor = (text: string) => COLORS[[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

/** Emblema de cada corretora: as cores da marca e a inicial (os logótipos são marcas registadas). */
export const EXCHANGE_BADGES: Record<string, { bg: string; fg: string; label: string }> = {
  BINANCE: { bg: '#f0b90b', fg: '#1e2026', label: 'B' },
  BYBIT: { bg: '#f7a600', fg: '#17181e', label: 'BY' },
  OKX: { bg: '#ffffff', fg: '#000000', label: 'OK' },
  COINBASE: { bg: '#0052ff', fg: '#ffffff', label: 'C' },
  NASDAQ: { bg: '#0996c7', fg: '#ffffff', label: 'N' },
  NYSE: { bg: '#1c3f94', fg: '#ffffff', label: 'N' },
  'NYSE ARCA': { bg: '#1c3f94', fg: '#ffffff', label: 'N' },
  MEXC: { bg: '#1972f5', fg: '#ffffff', label: 'M' },
  BITGET: { bg: '#00c5d3', fg: '#0b1016', label: 'BG' },
  BITSTAMP: { bg: '#16a34a', fg: '#ffffff', label: 'BS' },
  HYPERLIQUID: { bg: '#97fce4', fg: '#062b23', label: 'H' },
  AMEX: { bg: '#1c3f94', fg: '#ffffff', label: 'A' },
  CBOE: { bg: '#00703c', fg: '#ffffff', label: 'C' },
  CME: { bg: '#0a4a8f', fg: '#ffffff', label: 'CME' },
  CME_MINI: { bg: '#0a4a8f', fg: '#ffffff', label: 'CME' },
  CBOT: { bg: '#0a4a8f', fg: '#ffffff', label: 'CB' },
  NYMEX: { bg: '#0a4a8f', fg: '#ffffff', label: 'NY' },
  COMEX: { bg: '#5b6b7f', fg: '#ffffff', label: 'C' },
  FX: { bg: '#26a17b', fg: '#ffffff', label: 'FX' },
  OANDA: { bg: '#1b2b3a', fg: '#ffffff', label: 'O' },
  SP: { bg: '#d6002a', fg: '#ffffff', label: 'S' },
  DJ: { bg: '#2b2b2b', fg: '#ffffff', label: 'DJ' },
  TVC: { bg: '#2962ff', fg: '#ffffff', label: 'TV' },
  SSE: { bg: '#c8102e', fg: '#ffffff', label: '沪' },
  SZSE: { bg: '#c8102e', fg: '#ffffff', label: '深' },
  HKEX: { bg: '#1d3f8b', fg: '#ffffff', label: 'HK' },
  SHFE: { bg: '#b3261e', fg: '#ffffff', label: 'SH' },
  DCE: { bg: '#b3261e', fg: '#ffffff', label: 'DC' },
  CZCE: { bg: '#b3261e', fg: '#ffffff', label: 'ZC' },
  CFFEX: { bg: '#b3261e', fg: '#ffffff', label: 'CF' },
  INE: { bg: '#b3261e', fg: '#ffffff', label: 'IN' },
  GFEX: { bg: '#b3261e', fg: '#ffffff', label: 'GF' },
  KRX: { bg: '#0f4c9c', fg: '#ffffff', label: 'K' },
  TSE: { bg: '#bc002d', fg: '#ffffff', label: 'T' },
  NSE: { bg: '#1e3a8a', fg: '#ffffff', label: 'NS' },
  BSE: { bg: '#1e3a8a', fg: '#ffffff', label: 'BS' },
  LSE: { bg: '#0a2240', fg: '#ffffff', label: 'L' },
  XETR: { bg: '#00205b', fg: '#ffffff', label: 'X' },
  BMFBOVESPA: { bg: '#009c3b', fg: '#ffffff', label: 'B3' },
};

export function exchangeBadge(exchange: string): { bg: string; fg: string; label: string } {
  const ex = exchange.toUpperCase();
  if (EXCHANGE_BADGES[ex]) return EXCHANGE_BADGES[ex];
  if (ex.startsWith('SIM')) return { bg: '#2962ff', fg: '#ffffff', label: 'S' };
  return { bg: monogramColor(ex || '?'), fg: '#ffffff', label: (ex || '?').charAt(0) };
}
