// Baseado no OpenBar (MIT): github.com/margbug01/OpenBar, work/market/deribit.go
import { requestJson, type FetchFn } from './http';
import { timeoutSignal } from './provider';

/**
 * As opções de BTC e ETH da Deribit pelos dados públicos, sem chave. Não é uma fonte de
 * gráficos: é análise. Um só pedido (`get_book_summary_by_currency?kind=option`) traz todas as
 * opções listadas de uma moeda, com o interesse aberto (em moedas: um contrato é 1 BTC ou 1 ETH)
 * e a volatilidade implícita de marcação. Daqui sai, por vencimento, o interesse aberto por
 * strike (calls e puts), o rácio put/call, a dor máxima e o sorriso da volatilidade.
 *
 * A resposta guarda-se 30 s: várias janelas (ou várias pessoas no servidor) no mesmo minuto
 * fazem um só pedido à Deribit.
 */

export type OptionsCurrency = 'BTC' | 'ETH';
export const OPTIONS_CURRENCIES: OptionsCurrency[] = ['BTC', 'ETH'];

const REST = 'https://www.deribit.com';
const CACHE_MS = 30_000;
const TIMEOUT_MS = 15_000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Uma opção como vem no nome da Deribit (BTC-27DEC26-90000-C). */
export interface DeribitInstrument {
  /** A parte do vencimento no nome (27DEC26). */
  expiryCode: string;
  /** O vencimento, ms UTC (as opções da Deribit vencem às 08:00 UTC). */
  expiry: number;
  strike: number;
  call: boolean;
}

/** Lê "BTC-27DEC26-90000-C": o vencimento, o strike (com "d" no lugar do ponto) e o lado. */
export function parseDeribitName(name: string): DeribitInstrument | null {
  const parts = name.split('-');
  if (parts.length !== 4) return null;
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(parts[1]);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]);
  const day = Number(m[1]);
  if (month < 0 || day < 1 || day > 31) return null;
  const expiry = Date.UTC(2000 + Number(m[3]), month, day, 8);
  if (new Date(expiry).getUTCDate() !== day) return null; // 31FEB e afins
  const strike = Number(parts[2].replace('d', '.'));
  if (!(strike > 0)) return null;
  if (parts[3] !== 'C' && parts[3] !== 'P') return null;
  return { expiryCode: parts[1], expiry, strike, call: parts[3] === 'C' };
}

/** Uma opção com os números do resumo do livro. */
export interface DeribitOption extends DeribitInstrument {
  /** Interesse aberto, em moedas. */
  oi: number;
  /** Volatilidade implícita de marcação, em % (52.3 = 52,3 %). */
  iv: number;
  /** O preço do futuro em que a opção liquida. */
  underlying: number;
  /** O índice da moeda (spot) no momento. */
  index: number | null;
}

interface BookSummary {
  instrument_name?: string;
  open_interest?: number | null;
  mark_iv?: number | null;
  underlying_price?: number | null;
  estimated_delivery_price?: number | null;
}

/** As opções de uma resposta de get_book_summary_by_currency (as que não se leem ficam de fora). */
export function deribitOptions(rows: BookSummary[]): DeribitOption[] {
  const out: DeribitOption[] = [];
  for (const r of rows) {
    const inst = r.instrument_name ? parseDeribitName(r.instrument_name) : null;
    const { open_interest: oi, mark_iv: iv, underlying_price: underlying } = r;
    if (!inst || typeof oi !== 'number' || typeof iv !== 'number' || typeof underlying !== 'number') continue;
    if (!(iv > 0) || !(underlying > 0) || oi < 0) continue;
    const index = typeof r.estimated_delivery_price === 'number' && r.estimated_delivery_price > 0 ? r.estimated_delivery_price : null;
    out.push({ ...inst, oi, iv, underlying, index });
  }
  return out;
}

/** Um strike de um vencimento. */
export interface OptionsStrike {
  strike: number;
  callOi: number;
  putOi: number;
  callIv: number | null;
  putIv: number | null;
  /** A volatilidade do sorriso: a da opção fora do dinheiro (put abaixo do preço, call acima). */
  iv: number | null;
}

export interface OptionsExpiry {
  /** 27DEC26 */
  code: string;
  /** ms UTC */
  expiry: number;
  /** O preço do futuro deste vencimento. */
  underlying: number;
  callOi: number;
  putOi: number;
  /** Interesse aberto das puts a dividir pelo das calls (null sem calls). */
  putCallRatio: number | null;
  /** O preço em que as opções deste vencimento pagam menos a quem as compra. */
  maxPain: number | null;
  strikes: OptionsStrike[];
}

export interface OptionsChain {
  currency: OptionsCurrency;
  /** O índice da moeda (spot). */
  index: number | null;
  /** Os vencimentos ainda por vencer, do mais próximo para o mais longe. */
  expiries: OptionsExpiry[];
  /** Quando a Deribit respondeu, ms UTC. */
  fetchedAt: number;
}

/** Rácio put/call (do interesse aberto). */
export function putCallRatio(callOi: number, putOi: number): number | null {
  return callOi > 0 ? putOi / callOi : null;
}

/**
 * A dor máxima: entre os strikes, o preço de liquidação em que o valor de todas as opções é o
 * mais baixo (calls pagam o que o preço passa do strike, puts o que fica abaixo).
 */
export function maxPain(strikes: Pick<OptionsStrike, 'strike' | 'callOi' | 'putOi'>[]): number | null {
  let best: number | null = null;
  let bestPain = Infinity;
  for (const { strike: k } of strikes) {
    let pain = 0;
    for (const s of strikes) {
      if (k > s.strike) pain += s.callOi * (k - s.strike);
      else if (k < s.strike) pain += s.putOi * (s.strike - k);
    }
    if (pain < bestPain) {
      bestPain = pain;
      best = k;
    }
  }
  return best;
}

/** Junta as opções por vencimento e por strike (sem os já vencidos). */
export function buildOptionsChain(currency: OptionsCurrency, options: DeribitOption[], now = Date.now()): OptionsChain {
  const byExpiry = new Map<number, DeribitOption[]>();
  for (const o of options) {
    if (o.expiry <= now) continue;
    const list = byExpiry.get(o.expiry);
    if (list) list.push(o);
    else byExpiry.set(o.expiry, [o]);
  }
  const expiries: OptionsExpiry[] = [...byExpiry]
    .sort((a, b) => a[0] - b[0])
    .map(([expiry, list]) => {
      const byStrike = new Map<number, OptionsStrike>();
      for (const o of list) {
        let s = byStrike.get(o.strike);
        if (!s) byStrike.set(o.strike, (s = { strike: o.strike, callOi: 0, putOi: 0, callIv: null, putIv: null, iv: null }));
        if (o.call) {
          s.callOi += o.oi;
          s.callIv = o.iv;
        } else {
          s.putOi += o.oi;
          s.putIv = o.iv;
        }
      }
      const underlying = list.reduce((sum, o) => sum + o.underlying, 0) / list.length;
      const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
      for (const s of strikes) s.iv = s.strike < underlying ? (s.putIv ?? s.callIv) : (s.callIv ?? s.putIv);
      const callOi = strikes.reduce((sum, s) => sum + s.callOi, 0);
      const putOi = strikes.reduce((sum, s) => sum + s.putOi, 0);
      return {
        code: list[0].expiryCode,
        expiry,
        underlying,
        callOi,
        putOi,
        putCallRatio: putCallRatio(callOi, putOi),
        maxPain: callOi + putOi > 0 ? maxPain(strikes) : null,
        strikes,
      };
    });
  return { currency, index: options.find((o) => o.index !== null)?.index ?? null, expiries, fetchedAt: now };
}

export interface DeribitOptionsSettings {
  /** Para os testes: outro `fetch` e outro relógio. */
  fetch?: FetchFn;
  now?: () => number;
  /** Quanto tempo se guarda a resposta, em ms. */
  cacheMs?: number;
}

/** As opções da Deribit, com a resposta guardada 30 s por moeda (e um só pedido de cada vez). */
export class DeribitOptions {
  private readonly cache = new Map<OptionsCurrency, { at: number; chain: Promise<OptionsChain> }>();
  private readonly now: () => number;
  private readonly cacheMs: number;

  constructor(private readonly settings: DeribitOptionsSettings = {}) {
    this.now = settings.now ?? Date.now;
    this.cacheMs = settings.cacheMs ?? CACHE_MS;
  }

  chain(currency: OptionsCurrency): Promise<OptionsChain> {
    if (!OPTIONS_CURRENCIES.includes(currency)) return Promise.reject(new Error(`Moeda sem opções: ${currency}`));
    const at = this.now();
    const hit = this.cache.get(currency);
    if (hit && at - hit.at < this.cacheMs) return hit.chain;
    const chain = this.load(currency);
    this.cache.set(currency, { at, chain });
    // Um erro não fica guardado: o pedido seguinte tenta outra vez.
    chain.catch(() => {
      if (this.cache.get(currency)?.chain === chain) this.cache.delete(currency);
    });
    return chain;
  }

  private async load(currency: OptionsCurrency): Promise<OptionsChain> {
    const body = await requestJson<{ result?: BookSummary[]; error?: { message?: string } }>(
      `${REST}/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`,
      { fetch: this.settings.fetch, signal: timeoutSignal(TIMEOUT_MS), headers: { accept: 'application/json' } },
    );
    if (body.error) throw new Error(`Deribit: ${body.error.message ?? 'erro'}`);
    if (!Array.isArray(body.result)) throw new Error('Deribit: resposta sem opções');
    return buildOptionsChain(currency, deribitOptions(body.result), this.now());
  }
}
