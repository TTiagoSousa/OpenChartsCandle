import { isSyncedKey, STORE_PREFIX } from '@candledesk/shared';

/**
 * A biblioteca de gráficos guarda o estado de cada gráfico (indicadores, tipo de gráfico,
 * desenhos…) no localStorage. Aqui o localStorage passa a ser só uma cópia: ao abrir é cheio
 * com o que está guardado (no ficheiro local ou no servidor) e cada alteração é mandada para lá.
 *
 * Os valores vão como JSON quando o texto é JSON (o servidor percebe a área de trabalho e o
 * admin mostra o resumo); um texto que não é JSON vai como texto.
 */

const toStored = (raw: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'string' ? raw : parsed;
  } catch {
    return raw;
  }
};

const toRaw = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

const pendingSet = new Map<string, string>();
const pendingRemove = new Set<string>();
let timer: number | null = null;
let started: Promise<void> | null = null;

function takeChanges() {
  const set = Object.fromEntries([...pendingSet].map(([k, v]) => [k, toStored(v)]));
  const remove = [...pendingRemove];
  pendingSet.clear();
  pendingRemove.clear();
  return { set, remove };
}

function flush(): void {
  timer = null;
  if (!pendingSet.size && !pendingRemove.size) return;
  void window.candledesk.store.apply(takeChanges());
}

function schedule(): void {
  if (timer === null) timer = window.setTimeout(flush, 400);
}

/** Enche o localStorage com o que está guardado e começa a mandar as alterações. */
export function startStorageSync(): Promise<void> {
  started ??= hydrate().catch((error: unknown) => {
    started = null;
    throw error;
  });
  return started;
}

async function hydrate(): Promise<void> {
  const entries = await window.candledesk.store.all();

  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith(STORE_PREFIX)) localStorage.removeItem(key);
  }
  for (const [key, value] of Object.entries(entries)) {
    if (isSyncedKey(key)) localStorage.setItem(key, toRaw(value));
  }

  const proto = Storage.prototype;
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;

  proto.setItem = function (this: Storage, key: string, value: string) {
    const previous = this === localStorage ? this.getItem(key) : null;
    setItem.call(this, key, value);
    if (this !== localStorage || !isSyncedKey(key) || previous === String(value)) return;
    pendingRemove.delete(key);
    pendingSet.set(key, String(value));
    schedule();
  };

  proto.removeItem = function (this: Storage, key: string) {
    const existed = this === localStorage && this.getItem(key) !== null;
    removeItem.call(this, key);
    if (this !== localStorage || !isSyncedKey(key) || !existed) return;
    pendingSet.delete(key);
    pendingRemove.add(key);
    schedule();
  };

  window.addEventListener('beforeunload', () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    if (pendingSet.size || pendingRemove.size) window.candledesk.store.applySync(takeChanges());
  });
}

/** Apaga todas as chaves que começam por `prefix` (os gráficos de um separador ou perfil apagado). */
export function removeKeysWithPrefix(prefixes: string[]): void {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && prefixes.some((p) => key === p || key.startsWith(`${p}.`))) keys.push(key);
  }
  keys.forEach((k) => localStorage.removeItem(k));
}
