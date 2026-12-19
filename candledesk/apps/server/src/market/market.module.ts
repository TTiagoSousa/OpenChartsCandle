import { Module } from '@nestjs/common';
import { ProviderModule } from 'src/provider/provider.module';
import { MarketService } from './market.service';
import { MarketController } from './market.controller';
import { DerivativesService } from './derivatives.service';
import { DerivativesController } from './derivatives.controller';

@Module({
  imports: [ProviderModule],
  providers: [MarketService, DerivativesService],
  controllers: [MarketController, DerivativesController],
})
export class MarketModule {}
