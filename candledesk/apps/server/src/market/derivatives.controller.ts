import { BadRequestException, Controller, Get, MessageEvent, Query, Sse } from '@nestjs/common';
import { Observable, interval, map, merge } from 'rxjs';
import { Authenticated } from 'src/auth/guards/admin.guard';
import { DerivativesService } from './derivatives.service';
import { DerivativesQueryDto, FundingHistoryQueryDto, OpenInterestHistoryQueryDto } from './dto/derivatives.dto';

/** Um comentário a cada 15 s mantém a ligação viva no nginx (como em /market/stream). */
const HEARTBEAT_MS = 15_000;

const badRequest = (error: unknown) => new BadRequestException(error instanceof Error ? error.message : String(error));

/** Os dados dos perpétuos para o painel Derivados da app. */
@Authenticated()
@Controller('market/derivatives')
export class DerivativesController {
  constructor(private readonly derivatives: DerivativesService) {}

  /** Funding e posições em aberto agora (com `supported: false` para o que não é um perpétuo). */
  @Get()
  snapshot(@Query() q: DerivativesQueryDto) {
    return this.derivatives.snapshot(q.symbol);
  }

  @Get('funding-history')
  async fundingHistory(@Query() q: FundingHistoryQueryDto) {
    try {
      return await this.derivatives.fundingHistory(q.symbol, q.limit);
    } catch (error) {
      throw badRequest(error);
    }
  }

  @Get('open-interest-history')
  async openInterestHistory(@Query() q: OpenInterestHistoryQueryDto) {
    try {
      return await this.derivatives.openInterestHistory(q.symbol, q.period, q.limit);
    } catch (error) {
      throw badRequest(error);
    }
  }

  @Sse('liquidations')
  liquidations(@Query() q: DerivativesQueryDto): Observable<MessageEvent> {
    return merge(
      this.derivatives.liquidations$(q.symbol).pipe(map((data) => ({ data }) as MessageEvent)),
      interval(HEARTBEAT_MS).pipe(map(() => ({ data: { type: 'ping' } }) as MessageEvent)),
    );
  }
}
