/**
 * Baseado no OpenBar (MIT): a lista das ações da NSE indiana (EQUITY_L.csv), cerca de 2600,
 * num ficheiro de 190 KB que sai todos os dias. Guarda-se uma semana, como a da Nasdaq.
 */
import type { MarketSymbol } from '../types';
import { BROWSER_UA, requestText, type FetchFn } from './http';
import { nseCode, nseSymbol } from './yahoo-catalog';

export const NSE_DIRECTORY_URL = 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv';

/** Os campos de uma linha de CSV (com aspas, que podem ter vírgulas lá dentro). */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Lê a lista da NSE. Dá erro se não for a lista ou se vier curta. */
export function parseNseDirectory(text: string): MarketSymbol[] {
  const body = text.replace(/^\uFEFF/, '');
  if (!body.startsWith('SYMBOL,NAME OF COMPANY,')) throw new Error('Não é a lista de ações da NSE');
  const seen = new Set<string>();
  const out: MarketSymbol[] = [];
  const lines = body.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const f = csvFields(lines[i].replace(/\r$/, ''));
    if (f.length < 2) continue;
    const code = f[0].trim();
    if (!nseCode(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(nseSymbol(code, f[1].trim() || code));
  }
  if (out.length < 1000) throw new Error(`A lista da NSE só tem ${out.length} ações`);
  return out;
}

/** Descarrega e lê a lista da NSE. */
export async function loadNseDirectory(signal: AbortSignal, fetchFn?: FetchFn): Promise<MarketSymbol[]> {
  const text = await requestText(NSE_DIRECTORY_URL, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/csv,*/*' }, signal, fetch: fetchFn });
  return parseNseDirectory(text);
}
