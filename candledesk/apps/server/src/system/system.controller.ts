import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AdminOnly } from 'src/auth/guards/admin.guard';
import { PrismaService } from 'src/prisma/prisma.service';

/** A versão do package.json do servidor (dist/src/system → apps/server). */
function readVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

const VERSION = readVersion();
const STARTED_AT = new Date();

@Controller()
export class SystemController {
  constructor(private readonly prisma: PrismaService) {}

  /** Público: o servidor e a base de dados respondem? (O instalador e o update esperam por isto.) */
  @Get('healthz')
  async healthz() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({ ok: false, db: false });
    }
    return { ok: true, db: true, app: 'candledesk', version: VERSION };
  }

  @AdminOnly()
  @Get('system/info')
  async info() {
    const [users, devices, entries, size] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.device.count(),
      this.prisma.storeEntry.count(),
      this.prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`,
    ]);
    return {
      version: VERSION,
      node: process.version,
      startedAt: STARTED_AT.toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      users,
      devices,
      entries,
      databaseBytes: Number(size[0]?.size ?? 0),
    };
  }
}
