import { Module } from '@nestjs/common';
import { ProviderService } from './provider.service';
import { HealthService } from './health.service';
import { ProviderController } from './provider.controller';

@Module({
  providers: [ProviderService, HealthService],
  controllers: [ProviderController],
  exports: [ProviderService, HealthService],
})
export class ProviderModule {}
