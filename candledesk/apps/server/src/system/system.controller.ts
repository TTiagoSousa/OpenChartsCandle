import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AdminOnly } from 'src/auth/guards/admin.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { RequestUpdateDto } from './dto/request-update.dto';
import { compareVersions, getReleases, readUpdateStatus, updatesDir, writeUpdateRequest } from './updates';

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

  /** As versões publicadas, qual está instalada e quais são mais recentes. */
  @AdminOnly()
  @Get('system/releases')
  async releases(@Query('refresh') refresh?: string) {
    const { releases, offline } = await getReleases(refresh === '1');
    return {
      installed: VERSION,
      updatesEnabled: !!updatesDir(),
      offline,
      releases: releases.map((r) => ({ ...r, installed: r.version === VERSION, newer: compareVersions(r.version, VERSION) > 0 })),
    };
  }

  /**
   * Pede a atualização para uma release. Só para a frente: voltar atrás não desfaz as
   * migrações da base de dados. Saltar versões não faz mal (as migrações correm todas).
   */
  @AdminOnly()
  @Post('system/update')
  @HttpCode(202)
  async update(@Body() dto: RequestUpdateDto) {
    if (!updatesDir()) throw new ServiceUnavailableException('As atualizações pelo admin só funcionam na instalação do servidor (Proxmox).');
    const status = await readUpdateStatus(0);
    if (status.state === 'queued' || status.state === 'running') throw new ConflictException('Já há uma atualização em curso.');
    const { releases } = await getReleases(true);
    const release = releases.find((r) => r.tag === dto.tag);
    if (!release) throw new BadRequestException(`A versão ${dto.tag} não existe.`);
    if (compareVersions(release.version, VERSION) <= 0) throw new BadRequestException(`A ${release.version} não é mais recente do que a instalada (${VERSION}).`);
    await writeUpdateRequest(release.tag);
    return readUpdateStatus(0);
  }

  @AdminOnly()
  @Get('system/update/status')
  updateStatus() {
    return readUpdateStatus();
  }
}
