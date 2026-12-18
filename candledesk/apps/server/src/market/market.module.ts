import { Module } from '@nestjs/common';
import { ProviderModule } from 'src/provider/provider.module';
import { MarketService } from './market.service';
import { MarketController } from './market.controller';

@Module({
  imports: [ProviderModule],
  providers: [MarketService],
  controllers: [MarketController],
})
export class MarketModule {}
