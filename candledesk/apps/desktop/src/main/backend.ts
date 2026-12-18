import type { BarsBlock, BarsQuery, CheckResult, MarketSymbol, StreamEvent } from '@candledesk/shared';
import type { StoreChanges } from '../preload/api';

/**
 * De onde vêm os dados da app. Modo local: as fontes correm aqui, no processo principal, e tudo
 * fica num ficheiro do computador. Modo servidor: tudo passa pelo servidor CandleDesk (fontes,
 * chaves, área de trabalho, desenhos), e o computador guarda só uma cópia para funcionar offline.
 */
export interface Backend {
  readonly kind: 'local' | 'server';
  symbols(): Promise<MarketSymbol[]>;
  bars(query: BarsQuery): Promise<BarsBlock>;
  subscribeBars(symbol: string, tf: number, emit: (event: StreamEvent) => void): () => void;
  subscribeQuotes(symbols: string[], emit: (event: StreamEvent) => void): () => void;
  storeAll(): Promise<Record<string, unknown>>;
  storeApply(changes: StoreChanges): void;
  health(): Promise<CheckResult[]>;
  /** Grava o que falta e fecha as ligações. */
  close(): Promise<void>;
}
