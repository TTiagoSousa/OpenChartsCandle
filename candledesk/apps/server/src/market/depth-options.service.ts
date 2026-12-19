import { Injectable } from '@nestjs/common';
import { Observable, map, shareReplay } from 'rxjs';
import { DEPTH_MAX_LEVELS, DeribitOptions, type DepthEvent, type OptionsChain, type OptionsCurrency } from '@candledesk/shared';
import { ProviderService } from 'src/provider/provider.service';

/**
 * O livro de ordens e as opções da Deribit para a app. O livro de cada símbolo é uma só ligação
 * à bolsa, partilhada por todas as janelas (de várias pessoas) que o mostram, e fecha quando a
 * última sai; cada uma recebe só os níveis que pediu. As opções vêm da Deribit com a resposta
 * guardada 30 s, por isso várias pessoas no mesmo minuto fazem um só pedido.
 */
@Injectable()
export class DepthOptionsService {
  private books = new Map<string, Observable<DepthEvent>>();
  private readonly deribit = new DeribitOptions();

  constructor(private readonly providers: ProviderService) {}

  depth$(symbol: string, levels: number): Observable<DepthEvent> {
    return this.shared(symbol).pipe(
      map((e) => (e.type === 'depth' ? { type: 'depth' as const, depth: { ...e.depth, bids: e.depth.bids.slice(0, levels), asks: e.depth.asks.slice(0, levels) } } : e)),
    );
  }

  /** A ligação à bolsa de um símbolo; quem chega a meio recebe logo o último livro. */
  private shared(symbol: string): Observable<DepthEvent> {
    const existing = this.books.get(symbol);
    if (existing) return existing;
    const stream: Observable<DepthEvent> = new Observable<DepthEvent>((subscriber) => {
      const stop = this.providers.market.subscribeDepth(symbol, DEPTH_MAX_LEVELS, (e) => subscriber.next(e));
      return () => {
        stop();
        if (this.books.get(symbol) === stream) this.books.delete(symbol);
      };
    }).pipe(shareReplay({ bufferSize: 1, refCount: true }));
    this.books.set(symbol, stream);
    return stream;
  }

  options(currency: OptionsCurrency): Promise<OptionsChain> {
    return this.deribit.chain(currency);
  }
}
