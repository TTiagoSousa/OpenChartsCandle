import { BadRequestException, Controller, Get, MessageEvent, Query, Sse } from '@nestjs/common';
import { Observable, catchError, interval, map, merge, of } from 'rxjs';
import { Authenticated } from 'src/auth/guards/admin.guard';
import { MarketService } from './market.service';
import { BarsQueryDto, QuotesQueryDto, StreamQueryDto } from './dto/market.dto';

/** Um comentário a cada 15 s mantém a ligação viva no nginx e no Nginx Proxy Manager. */
const HEARTBEAT_MS = 15_000;

/**
 * Os dados de mercado da app: símbolos, histórico aos blocos (como o `getBars` da biblioteca)
 * e velas e cotações em tempo real por Server-Sent Events.
 */
@Authenticated()
@Controller('market')
export class MarketController {
  constructor(private readonly market: MarketService) {}

  @Get('symbols')
  symbols() {
    return this.market.symbols();
  }

  @Get('bars')
  async bars(@Query() q: BarsQueryDto) {
    try {
      return await this.market.bars({ symbol: q.symbol, tf: q.tf, to: q.to, countBack: q.countBack });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
  }

  @Sse('stream')
  stream(@Query() q: StreamQueryDto): Observable<MessageEvent> {
    return this.withHeartbeat(this.market.bars$(q.symbol, q.tf));
  }

  @Sse('quotes')
  quotes(@Query() q: QuotesQueryDto): Observable<MessageEvent> {
    const symbols = q.symbols.split(',').filter(Boolean).slice(0, 200);
    return this.withHeartbeat(this.market.quotes$(symbols));
  }

  private withHeartbeat(source: Observable<unknown>): Observable<MessageEvent> {
    return merge(
      source.pipe(
        map((data) => ({ data }) as MessageEvent),
        catchError((error: unknown) => of({ data: { type: 'error', message: error instanceof Error ? error.message : String(error) } } as MessageEvent)),
      ),
      interval(HEARTBEAT_MS).pipe(map(() => ({ data: { type: 'ping' } }) as MessageEvent)),
    );
  }
}
