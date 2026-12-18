import { UnauthorizedException } from '@nestjs/common';
import { validateToken, type TokenLookups } from './validateToken';

const user = { id: 'u1', username: 'ana', role: 'USER' as const, tokenVersion: 3 };

const lookups = (devices: Record<string, string> = {}): TokenLookups => ({
  findUser: async (id) => (id === user.id ? user : null),
  deviceBelongsTo: async (deviceId, userId) => devices[deviceId] === userId,
});

describe('validateToken', () => {
  it('aceita uma sessão do admin válida', async () => {
    const now = Date.now();
    await expect(validateToken({ sub: 'u1', role: 'USER', ver: 3, aud: 'session', at: now / 1000 }, lookups(), now)).resolves.toEqual({
      id: 'u1',
      username: 'ana',
      role: 'USER',
    });
  });

  it('recusa um token com outra versão (password ou papel mudou)', async () => {
    await expect(validateToken({ sub: 'u1', role: 'USER', ver: 2, aud: 'session' }, lookups())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('recusa uma sessão do admin velha demais', async () => {
    const now = Date.now();
    const old = now / 1000 - 400 * 24 * 3600;
    await expect(validateToken({ sub: 'u1', role: 'USER', ver: 3, aud: 'session', at: old }, lookups(), now)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('aceita o token da app só com o dispositivo deste utilizador', async () => {
    const payload = { sub: 'u1', role: 'USER', ver: 3, aud: 'desktop', dev: 'd1' };
    await expect(validateToken(payload, lookups({ d1: 'u1' }))).resolves.toMatchObject({ deviceId: 'd1' });
    await expect(validateToken(payload, lookups({ d1: 'outro' }))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(validateToken(payload, lookups())).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('recusa audiências desconhecidas e papéis inventados', async () => {
    await expect(validateToken({ sub: 'u1', role: 'USER', ver: 3, aud: 'outra' }, lookups())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(validateToken({ sub: 'u1', role: 'ROOT', ver: 3, aud: 'session' }, lookups())).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
