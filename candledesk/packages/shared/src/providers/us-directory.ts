/**
 * Baseado no OpenBar (MIT): a lista de ações e ETFs dos EUA da Nasdaq (nasdaqtraded.txt), com
 * todos os títulos negociados na Nasdaq, na NYSE, na NYSE American, na NYSE Arca e na Cboe.
 * Tiram-se os warrants, as units, os direitos, as ações preferenciais e os títulos de teste:
 * ficam cerca de 11 000. O ficheiro tem 1 MB e sai todos os dias; guarda-se uma semana.
 */
import type { MarketSymbol } from '../types';
import { BROWSER_UA, requestText, type FetchFn } from './http';

export const US_DIRECTORY_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt';

/**
 * A bolsa de cotação na lista da Nasdaq → o prefixo do TradingView. A NYSE Arca e a NYSE
 * American ficam AMEX, como no TradingView (AMEX:SPY); a Cboe BZX fica CBOE.
 */
export const US_LISTING_PREFIX: Record<string, string> = {
  Q: 'NASDAQ',
  N: 'NYSE',
  A: 'AMEX',
  P: 'AMEX',
  Z: 'CBOE',
  V: 'IEX',
  M: 'NYSE',
  F: 'TXSE',
};

/** Um código de ação ou ETF (com a classe, BRK.B), não de uma preferencial (ABR$D). */
export function usCode(code: string): boolean {
  if (!code || (code.match(/\./g)?.length ?? 0) > 1) return false;
  return /^[A-Z.]+$/.test(code);
}

/** Um warrant, uma unit ou um direito, pelo código (ACME.W, ACME.U, ACME.RT) ou pelo nome. */
export function usOther(code: string, name: string): boolean {
  const dot = code.indexOf('.');
  if (dot >= 0 && /^[WUR]/.test(code.slice(dot + 1))) return true;
  const words = name
    .toLowerCase()
    .split(/[ ,-]+/)
    .filter(Boolean);
  if (words.some((w) => w === 'warrant' || w === 'warrants' || w === 'unit' || w === 'units')) return true;
  const last = words[words.length - 1] ?? '';
  return last === '' || last === 'right' || last === 'rights';
}

/** O nome sem o que vem depois da empresa: "Meta Platforms, Inc. - Class A Common Stock" → "Meta Platforms, Inc.". */
export function usShortName(name: string): string {
  let out = name;
  const dash = out.indexOf(' - ');
  if (dash > 0) out = out.slice(0, dash);
  for (const s of [' New Common', ' Common Stock', ' Common stock', ' Common Shares', ' Ordinary Shares', ' Ordinary Share', ' American Depositary', ' American depositary', ' Capital Stock']) {
    const i = out.indexOf(s);
    if (i > 0) out = out.slice(0, i);
  }
  return out.split(/\s+/).filter(Boolean).join(' ').replace(/[ ,]+$/, '');
}

/** Uma ação ou ETF dos EUA no formato das fontes (NASDAQ:AAPL, NYSE:BRK.B, AMEX:SPY). */
export function usSymbol(prefix: string, code: string, name: string, etf: boolean): MarketSymbol {
  return {
    symbol: `${prefix}:${code}`,
    name,
    type: etf ? 'fund' : 'stock',
    exchange: prefix,
    precision: 2,
    currency: 'USD',
    timezone: 'America/New_York',
    provider: 'yahoo',
  };
}

/** Lê a lista da Nasdaq. Dá erro se não for a lista (uma página de erro, por exemplo) ou se vier curta. */
export function parseUsDirectory(text: string): MarketSymbol[] {
  const lines = text.split('\n');
  if (!lines[0]?.startsWith('Nasdaq Traded|Symbol|Security Name|')) throw new Error('Não é a lista de símbolos da Nasdaq');
  const seen = new Set<string>();
  const out: MarketSymbol[] = [];
  for (let i = 1; i < lines.length; i++) {
    const f = lines[i].replace(/\r$/, '').split('|');
    if (f.length < 8 || f[7] === 'Y') continue; // título de teste
    const code = f[1];
    const name = f[2];
    if (!usCode(code) || usOther(code, name)) continue;
    const prefix = US_LISTING_PREFIX[f[3]];
    if (!prefix || seen.has(code)) continue;
    seen.add(code);
    out.push(usSymbol(prefix, code, usShortName(name), f[5] === 'Y'));
  }
  if (out.length < 1000) throw new Error(`A lista da Nasdaq só tem ${out.length} símbolos`);
  return out;
}

/** Descarrega e lê a lista da Nasdaq. */
export async function loadUsDirectory(signal: AbortSignal, fetchFn?: FetchFn): Promise<MarketSymbol[]> {
  const text = await requestText(US_DIRECTORY_URL, { headers: { 'User-Agent': BROWSER_UA }, signal, fetch: fetchFn });
  return parseUsDirectory(text);
}
