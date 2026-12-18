import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './user/user.module';
import { StoreModule } from './store/store.module';
import { ProviderModule } from './provider/provider.module';
import { MarketModule } from './market/market.module';
import { DeviceModule } from './device/device.module';
import { SystemModule } from './system/system.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    UserModule,
    DeviceModule,
    AuthModule,
    StoreModule,
    ProviderModule,
    MarketModule,
    SystemModule,
  ],
})
export class AppModule {}
