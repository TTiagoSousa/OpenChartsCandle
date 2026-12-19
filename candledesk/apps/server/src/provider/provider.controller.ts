import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { AdminOnly, Authenticated } from 'src/auth/guards/admin.guard';
import { ProviderService } from './provider.service';
import { HealthService } from './health.service';
import { CredentialsDto, HistoryQueryDto, SetEnabledDto, SetSettingsDto } from './dto/provider.dto';

@Controller('providers')
export class ProviderController {
  constructor(
    private readonly providers: ProviderService,
    private readonly health: HealthService,
  ) {}

  /** O estado atual das APIs: o admin mostra tudo, a app mostra a bolinha verde/vermelha. */
  @Authenticated()
  @Get('health')
  current() {
    return this.health.current();
  }

  @AdminOnly()
  @Post('health/check')
  @HttpCode(200)
  async checkNow() {
    await this.health.check();
    return this.health.current();
  }

  @AdminOnly()
  @Get('health/history')
  history(@Query() query: HistoryQueryDto) {
    return this.health.history(query.hours ?? 24);
  }

  @AdminOnly()
  @Get()
  list() {
    return this.providers.list();
  }

  @AdminOnly()
  @Patch(':id')
  setEnabled(@Param('id') id: string, @Body() dto: SetEnabledDto) {
    return this.providers.setEnabled(id, dto.enabled);
  }

  @AdminOnly()
  @Patch(':id/settings')
  setSettings(@Param('id') id: string, @Body() dto: SetSettingsDto) {
    return this.providers.setSettings(id, dto.values);
  }

  @AdminOnly()
  @Put(':id/credentials')
  async setCredentials(@Param('id') id: string, @Body() dto: CredentialsDto) {
    const result = await this.providers.setCredentials(id, dto);
    void this.health.check();
    return result;
  }

  @AdminOnly()
  @Delete(':id/credentials')
  async removeCredentials(@Param('id') id: string) {
    const result = await this.providers.removeCredentials(id);
    void this.health.check();
    return result;
  }
}
