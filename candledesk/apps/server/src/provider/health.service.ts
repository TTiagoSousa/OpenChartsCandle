import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PROVIDERS, type CheckResult, type CheckStatus } from '@candledesk/shared';
import { PrismaService } from 'src/prisma/prisma.service';
import { ProviderService } from './provider.service';

export interface HistoryBucket {
  from: string;
  /** Fração das verificações em `online` (null = sem verificações neste bocado). */
  uptime: number | null;
  avgLatencyMs: number | null;
  worst: CheckStatus | null;
}

/** Da pior para a melhor: um bocado do histórico mostra a pior que teve. */
const SEVERITY: CheckStatus[] = ['offline', 'key_rejected', 'degraded', 'unconfigured', 'disabled', 'online'];

/**
 * Verifica as APIs de minuto a minuto (o pedido mais pequeno de cada uma, com tempo limite),
 * guarda cada resultado para o histórico e mantém o último em memória para a página de estado.
 */
@Injectable()
export class HealthService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(HealthService.name);
  private latest: CheckResult[] = [];
  private running: Promise<CheckResult[]> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly startedAt = Date.now();

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: ProviderService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    const seconds = Math.max(15, Number(this.config.get('HEALTH_INTERVAL_SECONDS') ?? 60));
    void this.check();
    this.timer = setInterval(() => void this.check(), seconds * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  current() {
    return { checks: this.latest, serverStartedAt: new Date(this.startedAt).toISOString() };
  }

  /** Corre todas as verificações (uma de cada vez no máximo: pedidos repetidos esperam pela mesma). */
  check(): Promise<CheckResult[]> {
    if (!this.running) {
      this.running = this.runChecks().finally(() => (this.running = null));
    }
    return this.running;
  }

  private async runChecks(): Promise<CheckResult[]> {
    const results = await Promise.all([
      this.checkDatabase(),
      ...PROVIDERS.map(async (info): Promise<CheckResult[]> => {
        if (!this.providers.isEnabled(info.id)) {
          return [
            {
              id: info.id,
              provider: info.id,
              label: info.name,
              status: 'disabled',
              latencyMs: null,
              checkedAt: new Date().toISOString(),
            },
          ];
        }
        const provider = this.providers.market.provider(info.id);
        if (!provider) return [];
        try {
          const creds = info.credentialFields.length ? await this.providers.credentials(info.id) : null;
          return await provider.probe(creds);
        } catch (error) {
          return [
            {
              id: info.id,
              provider: info.id,
              label: info.name,
              status: 'offline',
              latencyMs: null,
              error: error instanceof Error ? error.message : String(error),
              checkedAt: new Date().toISOString(),
            },
          ];
        }
      }),
    ]);
    const checks = results.flat();
    this.latest = checks;
    await this.prisma.providerCheck
      .createMany({
        data: checks.map((c) => ({
          checkId: c.id,
          provider: c.provider,
          label: c.label,
          status: c.status,
          latencyMs: c.latencyMs,
          httpStatus: c.httpStatus ?? null,
          error: c.error?.slice(0, 500) ?? null,
          checkedAt: new Date(c.checkedAt),
        })),
      })
      .catch((error: unknown) => this.logger.warn(`Não consegui guardar as verificações: ${String(error)}`));
    return checks;
  }

  private async checkDatabase(): Promise<CheckResult[]> {
    const started = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return [
        { id: 'database', provider: 'database', label: 'Base de dados', status: 'online', latencyMs: Date.now() - started, checkedAt: new Date().toISOString() },
      ];
    } catch (error) {
      return [
        {
          id: 'database',
          provider: 'database',
          label: 'Base de dados',
          status: 'offline',
          latencyMs: null,
          error: error instanceof Error ? error.message : String(error),
          checkedAt: new Date().toISOString(),
        },
      ];
    }
  }

  /** O histórico de cada verificação em `buckets` bocados iguais das últimas `hours` horas. */
  async history(hours = 24, buckets = 48) {
    const now = Date.now();
    const from = new Date(now - hours * 3600_000);
    const size = (hours * 3600_000) / buckets;
    const rows = await this.prisma.providerCheck.findMany({
      where: { checkedAt: { gte: from } },
      orderBy: { checkedAt: 'asc' },
      select: { checkId: true, label: true, status: true, latencyMs: true, checkedAt: true },
    });
    const byCheck = new Map<string, { label: string; buckets: { total: number; online: number; latency: number; latencyN: number; worst: number }[] }>();
    for (const row of rows) {
      let entry = byCheck.get(row.checkId);
      if (!entry) {
        entry = {
          label: row.label,
          buckets: Array.from({ length: buckets }, () => ({ total: 0, online: 0, latency: 0, latencyN: 0, worst: SEVERITY.length })),
        };
        byCheck.set(row.checkId, entry);
      }
      entry.label = row.label;
      const i = Math.min(buckets - 1, Math.floor((row.checkedAt.getTime() - from.getTime()) / size));
      const b = entry.buckets[i];
      b.total++;
      if (row.status === 'online') b.online++;
      if (row.latencyMs !== null) {
        b.latency += row.latencyMs;
        b.latencyN++;
      }
      b.worst = Math.min(b.worst, Math.max(0, SEVERITY.indexOf(row.status as CheckStatus)));
    }
    return {
      hours,
      from: from.toISOString(),
      checks: [...byCheck].map(([id, e]) => {
        const total = e.buckets.reduce((s, b) => s + b.total, 0);
        const online = e.buckets.reduce((s, b) => s + b.online, 0);
        return {
          id,
          label: e.label,
          uptime: total ? online / total : null,
          buckets: e.buckets.map(
            (b, i): HistoryBucket => ({
              from: new Date(from.getTime() + i * size).toISOString(),
              uptime: b.total ? b.online / b.total : null,
              avgLatencyMs: b.latencyN ? Math.round(b.latency / b.latencyN) : null,
              worst: b.total ? SEVERITY[b.worst] : null,
            }),
          ),
        };
      }),
    };
  }

  /** Apaga as verificações mais antigas do que HEALTH_HISTORY_DAYS, uma vez por dia. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purge() {
    const days = Math.max(1, Number(this.config.get('HEALTH_HISTORY_DAYS') ?? 7));
    const { count } = await this.prisma.providerCheck.deleteMany({ where: { checkedAt: { lt: new Date(Date.now() - days * 86400_000) } } });
    if (count) this.logger.log(`Apaguei ${count} verificações antigas.`);
  }
}
