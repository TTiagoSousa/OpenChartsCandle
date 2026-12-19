import { app } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Um registo pequeno do processo principal, em %APPDATA%\CandleDesk\logs\main.log: quando a app
 * abre e fecha e porquê, e os erros que não foram apanhados. Serve para perceber depois o que
 * aconteceu (por exemplo, uma app que fecha sozinha). Nunca se escrevem chaves, tokens nem
 * endereços: só eventos. Passa de 1 MB, fica o anterior em main.old.log.
 */
const MAX_BYTES = 1024 * 1024;
let file: string | null = null;

function target(): string | null {
  if (file) return file;
  try {
    const dir = join(app.getPath('userData'), 'logs');
    mkdirSync(dir, { recursive: true });
    file = join(dir, 'main.log');
    return file;
  } catch {
    return null;
  }
}

export function log(event: string, detail?: unknown): void {
  const path = target();
  if (!path) return;
  try {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) renameSync(path, path.replace(/main\.log$/, 'main.old.log'));
    const extra = detail === undefined ? '' : ` ${detail instanceof Error ? (detail.stack ?? detail.message) : typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
    appendFileSync(path, `${new Date().toISOString()} [${process.pid}] ${event}${extra}\n`);
  } catch {
    // O registo nunca pode deitar a app abaixo.
  }
}
