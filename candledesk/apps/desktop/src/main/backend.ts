import type {
  BarsBlock,
  BarsQuery,
  CheckResult,
  DepthEvent,
  DerivativesEvent,
  DerivativesSnapshot,
  FundingPoint,
  MarketSymbol,
  OpenInterestPeriod,
  OpenInterestPoint,
  OptionsChain,
  OptionsCurrency,
  StreamEvent,
} from '@candledesk/shared';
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
  /** Funding e posições em aberto de um perpétuo (painel Derivados). */
  derivatives(symbol: string): Promise<DerivativesSnapshot>;
  fundingHistory(symbol: string, limit: number): Promise<FundingPoint[]>;
  openInterestHistory(symbol: string, period: OpenInterestPeriod, limit: number): Promise<OpenInterestPoint[]>;
  subscribeLiquidations(symbol: string, emit: (event: DerivativesEvent) => void): () => void;
  /** O livro de ordens (L2) de um símbolo: os `levels` melhores de cada lado, até 4 vezes por segundo. */
  subscribeDepth(symbol: string, levels: number, emit: (event: DepthEvent) => void): () => void;
  /** As opções de BTC ou ETH da Deribit, por vencimento. */
  options(currency: OptionsCurrency): Promise<OptionsChain>;
  storeAll(): Promise<Record<string, unknown>>;
  storeApply(changes: StoreChanges): void;
  health(): Promise<CheckResult[]>;
  /** Grava o que falta e fecha as ligações. */
  close(): Promise<void>;
}
