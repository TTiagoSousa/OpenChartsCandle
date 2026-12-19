/**
 * Baseado no OpenBar (MIT): as reservas do Yahoo, sem chave. O Sina tem as ações e os ETFs dos
 * EUA, os futuros principais da CME e o forex; o Naver as ações coreanas e japonesas e os
 * índices (o VIX ainda com a Cboe). Só se pergunta a uma reserva quando o Yahoo falha: os
 * símbolos, as casas decimais e as sessões ficam os mesmos, venham as velas de onde vierem.
 *
 * As reservas não têm páginas de histórico: dão o que têm de uma vez (o Sina cerca de 1000
 * velas intradiárias e todos os dias; o Naver uns 6 dias de minutos e 3 anos de dias).
 */
import { sliceBefore } from '../time';
import type { BarsBlock, BarsQuery, Quote } from '../types';
import type { FetchFn } from './http';
import { NaverClient, naverBase, naverMarket } from './naver';
import { SinaClient, sinaBase, sinaMarket } from './sina';
import { shapeBars, type SessionShape } from './yahoo-bars';
import type { YahooInstrument } from './yahoo-catalog';

export type BackupSource = 'sina' | 'naver';

export interface YahooBackupOptions {
  fetch?: FetchFn;
  now?: () => number;
  /** Como se ajustam as ações do Sina: só desdobramentos (como o Yahoo) ou também dividendos. */
  adjustment?: 'splits' | 'all';
}

export class YahooBackup {
  readonly sina: SinaClient;
  readonly naver: NaverClient;

  constructor(options: YahooBackupOptions = {}) {
    this.sina = new SinaClient(options);
    this.naver = new NaverClient(options);
  }

  /** Muda o ajuste das ações do Sina (as definições do Yahoo mudaram). */
  setAdjustment(adjustment: 'splits' | 'all'): void {
    this.sina.adjustment = adjustment;
  }

  /** A reserva de um mercado, se houver. */
  source(inst: YahooInstrument): BackupSource | undefined {
    if (sinaMarket(inst)) return 'sina';
    if (naverMarket(inst)) return 'naver';
    return undefined;
  }

  /** A reserva tem velas deste intervalo? (O Naver só tem minutos das ações coreanas.) */
  supports(inst: YahooInstrument, tf: number): boolean {
    const s = sinaMarket(inst);
    if (s) return sinaBase(s.kind, tf) !== undefined;
    const n = naverMarket(inst);
    return !!n && naverBase(n, tf) !== undefined;
  }

  /** As velas antes de `query.to`, com as mesmas sessões das do Yahoo (`shape`). */
  async bars(query: BarsQuery, inst: YahooInstrument, shape: SessionShape, signal?: AbortSignal): Promise<BarsBlock> {
    const s = sinaMarket(inst);
    const n = s ? undefined : naverMarket(inst);
    let base: number | undefined;
    let raw;
    if (s) {
      base = sinaBase(s.kind, query.tf);
      if (base === undefined) throw new Error(`Sina: sem velas de ${query.tf} s`);
      raw = await this.sina.bars(s, base, signal);
    } else if (n) {
      base = naverBase(n, query.tf);
      if (base === undefined) throw new Error(`Naver: sem velas de ${query.tf} s`);
      try {
        raw = await this.naver.bars(n, base, signal);
        if (!raw.length && n.code === '.VIX') raw = await this.naver.cboeVixDays(signal);
      } catch (err) {
        // O VIX tem ainda o CSV da Cboe.
        if (n.code !== '.VIX' || signal?.aborted) throw err;
        raw = await this.naver.cboeVixDays(signal);
      }
    } else {
      throw new Error(`Sem reserva para ${inst.symbol.symbol}`);
    }
    const bars = shapeBars(raw, base, query.tf, shape);
    return sliceBefore(bars, query.to, query.countBack);
  }

  /** A cotação de um mercado pela reserva (com o símbolo `symbol`, o que a app pediu). */
  quote(inst: YahooInstrument, symbol: string, signal?: AbortSignal): Promise<Quote> {
    const s = sinaMarket(inst);
    if (s) return this.sina.quote(s, symbol, signal);
    const n = naverMarket(inst);
    if (n) return this.naver.quote(n, symbol, signal);
    return Promise.reject(new Error(`Sem reserva para ${inst.symbol.symbol}`));
  }
}
