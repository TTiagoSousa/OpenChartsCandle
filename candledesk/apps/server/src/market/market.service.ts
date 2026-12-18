import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Observable, share } from 'rxjs';
import type { BarsBlock, BarsQuery, MarketSymbol, StreamEvent } from '@candledesk/shared';
import { ProviderService } from 'src/provider/provider.service';

export type { StreamEvent };

/**
 * Os dados de mercado para a app. Os streams são partilhados: dez gráficos no mesmo símbolo e
 * intervalo (de várias pessoas) usam uma só ligação à bolsa, que fecha quando o último sai.
 */
@Injectable()
export class MarketService implements OnApplicationBootstrap {
  private streams = new Map<string, Observable<StreamEvent>>();

  constructor(private readonly providers: ProviderService) {}

  /** Carrega já as listas das corretoras (milhares de pares): o primeiro pedido da app não espera. */
  onApplicationBootstrap(): void {
    void this.symbols().catch(() => undefined);
  }

  symbols(): Promise<MarketSymbol[]> {
    return this.providers.market.symbols();
  }

  async bars(query: BarsQuery): Promise<BarsBlock> {
    const provider = await this.providers.market.providerFor(query.symbol);
    return provider.bars(query);
  }

  private shared(key: string, start: (emit: (e: StreamEvent) => void) => Promise<() => void>): Observable<StreamEvent> {
    const existing = this.streams.get(key);
    if (existing) return existing;
    const stream: Observable<StreamEvent> = new Observable<StreamEvent>((subscriber) => {
      let stop: (() => void) | null = null;
      let closed = false;
      start((e) => subscriber.next(e))
        .then((unsubscribe) => {
          if (closed) unsubscribe();
          else stop = unsubscribe;
        })
        .catch((error: unknown) => subscriber.error(error));
      return () => {
        closed = true;
        stop?.();
        if (this.streams.get(key) === stream) this.streams.delete(key);
      };
    }).pipe(share());
    this.streams.set(key, stream);
    return stream;
  }

  bars$(symbol: string, tf: number): Observable<StreamEvent> {
    return this.shared(`bars|${symbol}|${tf}`, async (emit) => {
      const provider = await this.providers.market.providerFor(symbol);
      return provider.subscribeBars(
        symbol,
        tf,
        (bar) => emit({ type: 'bar', bar }),
        () => emit({ type: 'resync' }),
      );
    });
  }

  quotes$(symbols: string[]): Observable<StreamEvent> {
    const sorted = [...new Set(symbols)].sort();
    return this.shared(`quotes|${sorted.join(',')}`, async (emit) => {
      const groups = new Map<string, string[]>();
      for (const s of sorted) {
        try {
          const provider = await this.providers.market.providerFor(s);
          groups.set(provider.id, [...(groups.get(provider.id) ?? []), s]);
        } catch {
          /* símbolo desconhecido ou fonte desligada: fica sem cotação */
        }
      }
      const stops = [...groups].map(([id, list]) =>
        this.providers.market.provider(id as never)!.subscribeQuotes(list, (quote) => emit({ type: 'quote', quote })),
      );
      return () => stops.forEach((stop) => stop());
    });
  }
}
