#!/usr/bin/env node
// Muda a versão do CandleDesk (servidor, admin, app e pacote partilhado) de uma vez.
//
//   npm run version:set -- 0.2.0
//
// Depois: commit, merge até à main e a tag candledesk-v0.2.0. A tag atualiza o servidor
// (deploy/proxmox/update.sh) e gera o instalador com as atualizações automáticas
// (.github/workflows/candledesk-desktop.yml).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Uso: npm run version:set -- X.Y.Z');
  process.exit(1);
}

for (const file of ['package.json', 'apps/server/package.json', 'apps/admin/package.json', 'apps/desktop/package.json', 'packages/shared/package.json']) {
  const path = join(root, file);
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  console.log(`${file}: ${pkg.version} → ${version}`);
  pkg.version = version;
  writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
}
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
console.log(`\nPróximo passo: commit, merge até à main e a tag candledesk-v${version}.`);
