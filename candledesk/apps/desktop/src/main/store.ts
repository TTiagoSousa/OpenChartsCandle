import { join } from 'node:path';
import { isSyncedKey, MAX_VALUE_BYTES } from '@candledesk/shared';
import type { StoreChanges } from '../preload/api';
import { dataDir, readJson, writeJsonAtomic } from './config';

type Entries = Record<string, unknown>;

/** Confirma as alterações vindas da janela antes de as guardar (as mesmas regras do servidor). */
export function checkChanges(changes: StoreChanges): StoreChanges {
  const set: Entries = {};
  for (const [key, value] of Object.entries(changes?.set ?? {})) {
    if (!isSyncedKey(key)) continue;
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > MAX_VALUE_BYTES) continue;
    set[key] = value;
  }
  const remove = (Array.isArray(changes?.remove) ? changes.remove : []).filter((k) => typeof k === 'string' && isSyncedKey(k));
  return { set, remove };
}

/** Um ficheiro JSON com todas as chaves, gravado pouco depois de cada alteração. */
export class FileStore {
  private entries: Entries;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly file: string) {
    this.entries = readJson<Entries>(file, {});
  }

  all(): Entries {
    return { ...this.entries };
  }

  replace(entries: Entries): void {
    this.entries = { ...entries };
    this.schedule();
  }

  apply({ set, remove }: StoreChanges): void {
    for (const key of remove) delete this.entries[key];
    Object.assign(this.entries, set);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    writeJsonAtomic(this.file, this.entries);
  }
}

export const storeFile = (name: string): string => join(dataDir(), name);
