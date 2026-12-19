import { Module } from '@nestjs/common';
import { ProviderModule } from 'src/provider/provider.module';
import { MarketService } from './market.service';
import { MarketController } from './market.controller';
import { DerivativesService } from './derivatives.service';
import { DerivativesController } from './derivatives.controller';
import { DepthOptionsService } from './depth-options.service';
import { DepthOptionsController } from './depth-options.controller';

@Module({
  imports: [ProviderModule],
  providers: [MarketService, DerivativesService, DepthOptionsService],
  controllers: [MarketController, DerivativesController, DepthOptionsController],
})
export class MarketModule {}
