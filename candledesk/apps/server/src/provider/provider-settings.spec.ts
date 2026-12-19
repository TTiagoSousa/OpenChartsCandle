import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ProviderService as Service } from './provider.service';

/** Uma base de dados falsa só com o que o serviço usa para as definições. */
function fakePrisma(rows: { provider: string; enabled: boolean; settings: unknown }[] = []) {
  const upserts: unknown[] = [];
  return {
    upserts,
    prisma: {
      providerSetting: {
        findMany: async () => rows,
        upsert: async (args: unknown) => {
          upserts.push(args);
          return {};
        },
      },
      credential: { findUnique: async () => null, findMany: async () => [] },
    },
  };
}

describe('ProviderService: definições das fontes', () => {
  let ProviderService: typeof Service;
  const opened: Service[] = [];

  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    // As listas lentas numa pasta temporária, nunca na pasta pessoal.
    process.env.CANDLEDESK_CACHE_DIR = mkdtempSync(join(tmpdir(), 'candledesk-test-'));
    ({ ProviderService } = await import('./provider.service'));
  });

  afterEach(() => {
    for (const s of opened.splice(0)) s.onModuleDestroy();
  });

  const create = (db: ReturnType<typeof fakePrisma>) => {
    const service = new ProviderService(db.prisma as never);
    opened.push(service);
    return service;
  };

  it('lê as definições guardadas ao arrancar e passa-as às fontes', async () => {
    const db = fakePrisma([{ provider: 'yahoo', enabled: true, settings: { stockSession: 'eth', junk: 'x' } }]);
    const service = create(db);
    const spy = jest.spyOn(service.market, 'settingsChanged');
    await service.onModuleInit();
    expect(spy).toHaveBeenCalledWith('yahoo', { stockSession: 'eth', adjustment: 'splits', futuresSession: 'eth' });
    const list = await service.list();
    expect(list.find((p) => p.id === 'yahoo')?.settingValues).toEqual({ stockSession: 'eth', adjustment: 'splits', futuresSession: 'eth' });
    expect(list.find((p) => p.id === 'tqsdk')?.settingValues).toEqual({ nightSession: 'include' });
    expect(list.find((p) => p.id === 'binance')?.settingValues).toEqual({});
  });

  it('guarda uma alteração, junta-a às anteriores e aplica-a já', async () => {
    const db = fakePrisma();
    const service = create(db);
    await service.onModuleInit();
    const spy = jest.spyOn(service.market, 'settingsChanged');
    await service.setSettings('yahoo', { adjustment: 'all' });
    const result = await service.setSettings('yahoo', { stockSession: 'eth' });
    expect(result.settingValues).toEqual({ stockSession: 'eth', adjustment: 'all', futuresSession: 'eth' });
    expect(spy).toHaveBeenLastCalledWith('yahoo', { stockSession: 'eth', adjustment: 'all', futuresSession: 'eth' });
    expect(db.upserts.at(-1)).toMatchObject({
      where: { provider: 'yahoo' },
      update: { settings: { stockSession: 'eth', adjustment: 'all', futuresSession: 'eth' } },
    });
  });

  it('recusa fontes, definições e valores que não existem', async () => {
    const db = fakePrisma();
    const service = create(db);
    await expect(service.setSettings('nope', {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.setSettings('yahoo', { stockSession: 'night' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setSettings('binance', { stockSession: 'eth' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setSettings('tqsdk', { nightSession: 42 })).rejects.toBeInstanceOf(BadRequestException);
    expect(db.upserts).toHaveLength(0);
  });
});
