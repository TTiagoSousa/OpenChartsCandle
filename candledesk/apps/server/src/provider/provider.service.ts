import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHmac } from 'crypto';
import { homedir } from 'os';
import { join } from 'path';
import {
  Market,
  PROVIDERS,
  createProviders,
  isProviderId,
  providerInfo,
  type CredentialInfo,
  type Credentials,
  type ProviderId,
} from '@candledesk/shared';
import { PrismaService } from 'src/prisma/prisma.service';
import { decryptToken, encryptToken } from 'src/utils/crypto/token-cipher';
import { CredentialsDto } from './dto/provider.dto';
import { fileListCache } from './list-cache';

const hint = (key: string) => (key.length <= 4 ? '••••' : `••••${key.slice(-4)}`);

/**
 * As fontes de mercado do servidor: uma instância de cada (partilhada por todos os pedidos e
 * streams), se estão ligadas, e as chaves de API cifradas na base de dados.
 */
@Injectable()
export class ProviderService implements OnModuleInit, OnModuleDestroy {
  private enabled = new Map<ProviderId, boolean>();
  /** As credenciais decifradas das fontes que precisam delas para os dados (OANDA, Shinnytech), em memória. */
  private keyed = new Map<ProviderId, Credentials>();
  readonly market: Market;

  constructor(private readonly prisma: PrismaService) {
    this.market = new Market(
      createProviders({
        binance: { sign: async (secret, payload) => createHmac('sha256', secret).update(payload).digest('hex') },
        credentials: (id) => this.keyed.get(id) ?? null,
        // As listas lentas (Eastmoney) entre arranques: na instalação, em /var/lib/candledesk/.cache.
        listCache: fileListCache(process.env.CANDLEDESK_CACHE_DIR || join(homedir(), '.cache', 'candledesk')),
      }),
      (id) => this.isEnabled(id),
    );
  }

  async onModuleInit() {
    const rows = await this.prisma.providerSetting.findMany();
    for (const row of rows) if (isProviderId(row.provider)) this.enabled.set(row.provider, row.enabled);
    for (const p of PROVIDERS) if (p.needsKey) await this.loadKeyed(p.id);
  }

  /** Lê para memória as credenciais de uma fonte que precisa delas e avisa-a. */
  private async loadKeyed(id: ProviderId) {
    if (!providerInfo(id)?.needsKey) return;
    const c = await this.credentials(id).catch(() => null);
    if (c) this.keyed.set(id, c);
    else this.keyed.delete(id);
    this.market.credentialsChanged(id);
  }

  onModuleDestroy() {
    this.market.close();
  }

  isEnabled(id: ProviderId): boolean {
    return this.enabled.get(id) ?? true;
  }

  private assertProvider(id: string): ProviderId {
    if (!isProviderId(id)) throw new NotFoundException(`Fonte desconhecida: ${id}`);
    return id;
  }

  async list() {
    const creds = await this.prisma.credential.findMany();
    return PROVIDERS.map((p) => {
      const c = creds.find((x) => x.provider === p.id);
      const credential: CredentialInfo | null = c
        ? {
            provider: p.id,
            label: p.name,
            keyHint: c.keyHint,
            hasSecret: Boolean(c.secretEnc),
            hasPassphrase: Boolean(c.passphraseEnc),
            updatedAt: c.updatedAt.toISOString(),
          }
        : null;
      return { ...p, enabled: this.isEnabled(p.id), credential };
    });
  }

  async setEnabled(rawId: string, enabled: boolean) {
    const id = this.assertProvider(rawId);
    await this.prisma.providerSetting.upsert({ where: { provider: id }, create: { provider: id, enabled }, update: { enabled } });
    this.enabled.set(id, enabled);
    return { id, enabled };
  }

  async setCredentials(rawId: string, dto: CredentialsDto) {
    const id = this.assertProvider(rawId);
    const info = providerInfo(id)!;
    if (!info.credentialFields.length) throw new BadRequestException(`${info.name} não usa chaves de API.`);
    if (dto.secret && !info.credentialFields.includes('secret')) throw new BadRequestException(`${info.name} não usa segredo.`);
    if (dto.passphrase && !info.credentialFields.includes('passphrase')) throw new BadRequestException(`${info.name} não usa frase.`);
    const data = {
      keyEnc: encryptToken(dto.key.trim()),
      secretEnc: dto.secret ? encryptToken(dto.secret.trim()) : null,
      passphraseEnc: dto.passphrase ? encryptToken(dto.passphrase.trim()) : null,
      keyHint: hint(dto.key.trim()),
    };
    await this.prisma.credential.upsert({ where: { provider: id }, create: { provider: id, ...data }, update: data });
    await this.loadKeyed(id);
    return { ok: true };
  }

  async removeCredentials(rawId: string) {
    const id = this.assertProvider(rawId);
    await this.prisma.credential.deleteMany({ where: { provider: id } });
    await this.loadKeyed(id);
    return { ok: true };
  }

  /** As credenciais decifradas de uma fonte (só para uso interno: nunca saem pela API). */
  async credentials(id: ProviderId): Promise<Credentials | null> {
    const row = await this.prisma.credential.findUnique({ where: { provider: id } });
    if (!row) return null;
    return {
      key: decryptToken(row.keyEnc),
      secret: row.secretEnc ? decryptToken(row.secretEnc) : undefined,
      passphrase: row.passphraseEnc ? decryptToken(row.passphraseEnc) : undefined,
    };
  }
}
