import { afterEach, describe, expect, it, vi } from 'vitest';
import { Failover, HttpError, requestJson, resetRests, restingFor, retryAfterMs } from './providers/http';

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

afterEach(() => {
  resetRests();
  vi.useRealTimers();
});

describe('requestJson', () => {
  it('lê JSON de uma resposta 200', async () => {
    const fetch = vi.fn(async () => reply(200, { ok: 1 }));
    await expect(requestJson('https://a.test/x', { fetch })).resolves.toEqual({ ok: 1 });
  });

  it('depois de um 429 deixa o servidor em descanso sem lhe voltar a perguntar', async () => {
    const fetch = vi.fn(async () => reply(429, 'slow down', { 'retry-after': '120' }));
    await expect(requestJson('https://b.test/x', { fetch })).rejects.toMatchObject({ status: 429 });
    expect(restingFor('b.test')).toBeGreaterThan(110_000);
    await expect(requestJson('https://b.test/y', { fetch })).rejects.toThrow(/descanso/);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Outro servidor não é afetado.
    const other = vi.fn(async () => reply(200, []));
    await expect(requestJson('https://c.test/x', { fetch: other })).resolves.toEqual([]);
  });

  it('o 403 "access too frequent" da Bybit dá 10 minutos; um 500 não põe em descanso', async () => {
    await expect(requestJson('https://d.test/x', { fetch: async () => reply(403, 'access too frequent') })).rejects.toBeInstanceOf(HttpError);
    expect(restingFor('d.test')).toBeGreaterThan(9 * 60_000);
    await expect(requestJson('https://e.test/x', { fetch: async () => reply(500, 'oops') })).rejects.toMatchObject({ status: 500 });
    expect(restingFor('e.test')).toBe(0);
  });

  it('lê o Retry-After em segundos e em data', () => {
    expect(retryAfterMs('30')).toBe(30_000);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(retryAfterMs('Thu, 01 Jan 2026 00:01:00 GMT', now)).toBe(60_000);
    expect(retryAfterMs(null)).toBe(0);
  });
});

describe('Failover', () => {
  it('passa para a reserva, deixa a principal de parte e volta a ela quando o tempo acaba', async () => {
    vi.useFakeTimers({ now: 0 });
    const f = new Failover(['main', 'backup'] as const, 60_000);
    let mainUp = false;
    const run = () => f.run(async (k) => {
      if (k === 'main' && !mainUp) throw new Error('main em baixo');
      return k;
    });
    await expect(run()).resolves.toBe('backup');
    expect(f.active()).toBe('backup');
    expect(f.errors().main).toMatch(/em baixo/);
    mainUp = true;
    await expect(run()).resolves.toBe('backup'); // ainda em descanso
    vi.setSystemTime(61_000);
    await expect(run()).resolves.toBe('main');
    expect(f.errors().main).toBeUndefined();
  });

  it('não passa para a reserva num 404 (a reserva diria o mesmo)', async () => {
    const f = new Failover(['main', 'backup'] as const);
    const fn = vi.fn(async (k: string) => {
      if (k === 'main') throw new HttpError(404, 'não existe');
      return k;
    });
    await expect(f.run(fn)).rejects.toMatchObject({ status: 404 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('quando todas falham devolve o erro da primeira', async () => {
    const f = new Failover(['a', 'b'] as const);
    await expect(f.run(async (k) => { throw new Error(`falhou ${k}`); })).rejects.toThrow('falhou a');
  });
});
