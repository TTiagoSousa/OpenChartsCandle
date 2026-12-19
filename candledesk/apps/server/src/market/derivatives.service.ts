import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Observable } from 'rxjs';
import {
  DerivativesHub,
  type DerivativesEvent,
  type DerivativesSnapshot,
  type FundingPoint,
  type OpenInterestPeriod,
  type OpenInterestPoint,
} from '@candledesk/shared';
import { ProviderService } from 'src/provider/provider.service';

/**
 * Funding, posições em aberto e liquidações dos perpétuos. O hub guarda as respostas uns
 * segundos e partilha as ligações de liquidações: muitas pessoas no mesmo perpétuo fazem os
 * pedidos de uma só.
 */
@Injectable()
export class DerivativesService implements OnModuleDestroy {
  private readonly hub: DerivativesHub;

  constructor(providers: ProviderService) {
    this.hub = new DerivativesHub(providers.market);
  }

  snapshot(symbol: string): Promise<DerivativesSnapshot> {
    return this.hub.snapshot(symbol);
  }

  fundingHistory(symbol: string, limit?: number): Promise<FundingPoint[]> {
    return this.hub.fundingHistory(symbol, limit);
  }

  openInterestHistory(symbol: string, period: OpenInterestPeriod, limit?: number): Promise<OpenInterestPoint[]> {
    return this.hub.openInterestHistory(symbol, period, limit);
  }

  liquidations$(symbol: string): Observable<DerivativesEvent> {
    return new Observable<DerivativesEvent>((subscriber) =>
      this.hub.subscribeLiquidations(symbol, (liquidation) => subscriber.next({ type: 'liquidation', liquidation })),
    );
  }

  onModuleDestroy(): void {
    this.hub.close();
  }
}
