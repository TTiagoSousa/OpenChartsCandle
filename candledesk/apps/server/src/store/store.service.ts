import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MAX_VALUE_BYTES, WORKSPACE_KEY, SETTINGS_KEY, isSyncedKey, normalizeSettings, normalizeWorkspace } from '@candledesk/shared';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from 'src/generated/prisma/client/client';

/** Quantas chaves uma escrita pode mudar de uma vez. */
const MAX_BATCH = 500;
/** Quantas chaves um utilizador pode ter (cada símbolo com desenhos é uma). */
const MAX_KEYS_PER_USER = 20_000;

export interface StoreChanges {
  set?: Record<string, unknown>;
  remove?: string[];
}

@Injectable()
export class StoreService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tudo o que a app guardou, como `{ chave: valor }`. */
  async all(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.prisma.storeEntry.findMany({ where: { userId }, select: { key: true, value: true } });
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  /** Aplica as alterações da app numa transação: ou entram todas ou nenhuma. */
  async apply(userId: string, changes: StoreChanges) {
    const set = changes.set && typeof changes.set === 'object' && !Array.isArray(changes.set) ? changes.set : {};
    const remove = Array.isArray(changes.remove) ? changes.remove : [];
    const keys = Object.keys(set);
    if (keys.length + remove.length > MAX_BATCH) throw new BadRequestException(`No máximo ${MAX_BATCH} chaves de cada vez.`);

    for (const key of [...keys, ...remove]) {
      if (typeof key !== 'string' || !isSyncedKey(key)) throw new BadRequestException(`Chave inválida: ${String(key).slice(0, 60)}`);
    }
    for (const key of keys) {
      if (set[key] === undefined) throw new BadRequestException(`Valor em falta: ${key}`);
      if (Buffer.byteLength(JSON.stringify(set[key])) > MAX_VALUE_BYTES) throw new BadRequestException(`Valor demasiado grande: ${key}`);
    }

    if (keys.length) {
      const existing = await this.prisma.storeEntry.count({ where: { userId } });
      if (existing + keys.length > MAX_KEYS_PER_USER) {
        const already = await this.prisma.storeEntry.count({ where: { userId, key: { in: keys } } });
        if (existing + keys.length - already > MAX_KEYS_PER_USER) throw new BadRequestException('Limite de dados guardados atingido.');
      }
    }

    await this.prisma.$transaction([
      ...keys.map((key) =>
        this.prisma.storeEntry.upsert({
          where: { userId_key: { userId, key } },
          create: { userId, key, value: set[key] as Prisma.InputJsonValue },
          update: { value: set[key] as Prisma.InputJsonValue },
        }),
      ),
      ...(remove.length ? [this.prisma.storeEntry.deleteMany({ where: { userId, key: { in: remove } } })] : []),
    ]);
    return { ok: true, set: keys.length, removed: remove.length };
  }

  /** O resumo para o admin: perfis, separadores e quantas chaves e bytes ocupa. */
  async summary(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
    if (!user) throw new NotFoundException('Utilizador não encontrado.');
    const [workspace, settings, stats] = await Promise.all([
      this.prisma.storeEntry.findUnique({ where: { userId_key: { userId, key: WORKSPACE_KEY } } }),
      this.prisma.storeEntry.findUnique({ where: { userId_key: { userId, key: SETTINGS_KEY } } }),
      this.prisma.$queryRaw<{ count: bigint; bytes: bigint | null; updated: Date | null }[]>`
        SELECT count(*) AS count, sum(pg_column_size(value)) AS bytes, max("updatedAt") AS updated
        FROM "StoreEntry" WHERE "userId" = ${userId}`,
    ]);
    const ws = workspace ? normalizeWorkspace(workspace.value) : null;
    const [drawings, tools] = await Promise.all([
      this.prisma.storeEntry.count({ where: { userId, key: { contains: '.drawings.' } } }),
      this.prisma.storeEntry.findMany({ where: { userId, key: { in: ['candledesk.watchlists', 'candledesk.alerts', 'candledesk.notes'] } } }),
    ]);
    const tool = (key: string) => tools.find((t) => t.key === key)?.value as unknown;
    const lists = tool('candledesk.watchlists') as { lists?: unknown[] } | undefined;
    const alerts = tool('candledesk.alerts');
    const notes = tool('candledesk.notes');
    return {
      user,
      keys: Number(stats[0]?.count ?? 0),
      bytes: Number(stats[0]?.bytes ?? 0),
      updatedAt: stats[0]?.updated ?? null,
      drawingSymbols: drawings,
      watchlists: Array.isArray(lists?.lists) ? lists.lists.length : 0,
      alerts: Array.isArray(alerts) ? alerts.length : 0,
      activeAlerts: Array.isArray(alerts) ? alerts.filter((a) => (a as { active?: unknown })?.active !== false).length : 0,
      notes: Array.isArray(notes) ? notes.length : 0,
      settings: settings ? normalizeSettings(settings.value) : null,
      profiles:
        ws?.profiles.map((p) => ({
          id: p.id,
          name: p.name,
          active: p.id === ws.activeProfile,
          tabs: p.tabs.map((t) => ({ id: t.id, name: t.name, layout: t.layout, charts: t.panes.length })),
        })) ?? [],
    };
  }

  /** Apaga tudo o que a app deste utilizador guardou (volta ao início na próxima abertura). */
  async reset(userId: string) {
    const { count } = await this.prisma.storeEntry.deleteMany({ where: { userId } });
    return { ok: true, removed: count };
  }
}
