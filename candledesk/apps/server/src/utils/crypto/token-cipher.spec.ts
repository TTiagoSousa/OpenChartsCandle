import { randomBytes } from 'node:crypto';

describe('token-cipher', () => {
  beforeAll(() => {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  it('cifra e decifra, e cada cifra é diferente', async () => {
    const { encryptToken, decryptToken } = await import('./token-cipher');
    const a = encryptToken('segredo-da-api');
    const b = encryptToken('segredo-da-api');
    expect(a).not.toEqual(b);
    expect(a).not.toContain('segredo');
    expect(decryptToken(a)).toBe('segredo-da-api');
  });

  it('recusa um texto cifrado alterado', async () => {
    const { encryptToken, decryptToken } = await import('./token-cipher');
    const c = encryptToken('x');
    const tampered = c.slice(0, -2) + (c.endsWith('A') ? 'BB' : 'AA');
    expect(() => decryptToken(tampered)).toThrow();
  });
});
