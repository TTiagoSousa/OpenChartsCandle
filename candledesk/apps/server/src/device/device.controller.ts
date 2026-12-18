import { Controller, Delete, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { AdminOnly } from 'src/auth/guards/admin.guard';
import { DeviceService } from './device.service';

/** As instalações da app ligadas ao servidor. Apagar uma termina a sessão dela. */
@AdminOnly()
@Controller('devices')
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  @Get()
  list() {
    return this.devices.list();
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.devices.remove(id);
  }
}
