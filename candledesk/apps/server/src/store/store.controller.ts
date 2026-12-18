import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { AdminOnly, Authenticated } from 'src/auth/guards/admin.guard';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { JwtPayload } from 'src/auth/jwt-payload.interface';
import { StoreChanges, StoreService } from './store.service';

/**
 * O armazenamento da app: a área de trabalho, as definições e o estado de cada gráfico
 * (indicadores, desenhos…), por utilizador. A app lê tudo ao abrir e manda as alterações.
 */
@Controller('store')
export class StoreController {
  constructor(private readonly store: StoreService) {}

  @Authenticated()
  @Get()
  all(@CurrentUser() user: JwtPayload) {
    return this.store.all(user.id);
  }

  @Authenticated()
  @Put()
  apply(@CurrentUser() user: JwtPayload, @Body() body: StoreChanges) {
    return this.store.apply(user.id, body ?? {});
  }

  @AdminOnly()
  @Get('users/:id')
  summary(@Param('id', ParseUUIDPipe) id: string) {
    return this.store.summary(id);
  }

  @AdminOnly()
  @Delete('users/:id')
  reset(@Param('id', ParseUUIDPipe) id: string) {
    return this.store.reset(id);
  }
}
