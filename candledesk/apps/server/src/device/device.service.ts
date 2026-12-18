import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

/** A hora "visto" só se grava de minuto a minuto, não a cada pedido da app. */
const TOUCH_EVERY_MS = 60_000;

@Injectable()
export class DeviceService {
  private touched = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  create(data: { userId: string; name: string; platform: string; appVersion: string; lastIp: string | null }) {
    return this.prisma.device.create({ data });
  }

  async belongsTo(deviceId: string, userId: string): Promise<boolean> {
    const device = await this.prisma.device.findUnique({ where: { id: deviceId }, select: { userId: true } });
    return device?.userId === userId;
  }

  async touch(deviceId: string, ip: string | null) {
    const now = Date.now();
    if (now - (this.touched.get(deviceId) ?? 0) < TOUCH_EVERY_MS) return;
    this.touched.set(deviceId, now);
    await this.prisma.device.update({ where: { id: deviceId }, data: { lastSeenAt: new Date(now), lastIp: ip } }).catch(() => undefined);
  }

  list() {
    return this.prisma.device.findMany({
      orderBy: { lastSeenAt: 'desc' },
      include: { user: { select: { username: true } } },
    });
  }

  async remove(id: string) {
    const deleted = await this.prisma.device.deleteMany({ where: { id } });
    if (!deleted.count) throw new NotFoundException('Dispositivo não encontrado.');
    this.touched.delete(id);
    return { ok: true };
  }
}
