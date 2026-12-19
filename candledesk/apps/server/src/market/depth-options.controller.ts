import { BadRequestException, Controller, Get, MessageEvent, Query, Sse } from '@nestjs/common';
import { Observable, interval, map, merge } from 'rxjs';
import { Authenticated } from 'src/auth/guards/admin.guard';
import { DepthOptionsService } from './depth-options.service';
import { DepthQueryDto, OptionsQueryDto } from './dto/depth-options.dto';

/** Um comentário a cada 15 s mantém a ligação viva no nginx e no Nginx Proxy Manager. */
const HEARTBEAT_MS = 15_000;

/** O livro de ordens em tempo real (Server-Sent Events) e as opções da Deribit. */
@Authenticated()
@Controller('market')
export class DepthOptionsController {
  constructor(private readonly service: DepthOptionsService) {}

  @Sse('depth')
  depth(@Query() q: DepthQueryDto): Observable<MessageEvent> {
    return merge(
      this.service.depth$(q.symbol, q.levels ?? 100).pipe(map((data) => ({ data }) as MessageEvent)),
      interval(HEARTBEAT_MS).pipe(map(() => ({ data: { type: 'ping' } }) as MessageEvent)),
    );
  }

  @Get('options')
  async options(@Query() q: OptionsQueryDto) {
    try {
      return await this.service.options(q.currency);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
  }
}
