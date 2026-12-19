import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ListCache } from '@candledesk/shared';

/**
 * As listas lentas das fontes (a do Eastmoney leva minutos) guardadas em JSON numa pasta, para o
 * arranque seguinte começar com a última boa. Escrita atómica: um ficheiro a meio nunca é lido.
 */
export function fileListCache(dir: string): ListCache {
  const file = (key: string) => join(dir, `${key.replace(/[^a-z0-9_-]/gi, '_')}.json`);
  return {
    async read(key) {
      try {
        const raw = JSON.parse(await fs.readFile(file(key), 'utf8')) as { at?: unknown; data?: unknown };
        return typeof raw.at === 'number' ? { at: raw.at, data: raw.data } : null;
      } catch {
        return null;
      }
    },
    async write(key, data, at) {
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${file(key)}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ at, data }));
      await fs.rename(tmp, file(key));
    },
  };
}
