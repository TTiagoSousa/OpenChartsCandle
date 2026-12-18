// Cria a base de dados do DATABASE_URL de apps/server/.env, se ainda não existir, ligando-se à
// base "postgres" do mesmo servidor com o mesmo utilizador (que tem de poder criar bases):
//   npm run db:create
// Depois: npx prisma migrate deploy (em apps/server).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(join(process.cwd(), 'apps', 'server', 'package.json'));
const { Client } = require('pg');

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = readFileSync(join('apps', 'server', '.env'), 'utf8');
  const line = env.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('Falta o DATABASE_URL em apps/server/.env');
  return line.slice('DATABASE_URL='.length).replace(/^"|"$/g, '');
}

const target = new URL(databaseUrl());
const name = decodeURIComponent(target.pathname.slice(1));
if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error(`Nome de base de dados inválido: ${name}`);

const admin = new URL(target);
admin.pathname = '/postgres';
const client = new Client({ connectionString: admin.toString() });
await client.connect();
try {
  const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (rowCount) {
    console.log(`A base de dados "${name}" já existe em ${target.host}.`);
  } else {
    await client.query(`CREATE DATABASE "${name}"`);
    console.log(`✓ Base de dados "${name}" criada em ${target.host}.`);
  }
} finally {
  await client.end();
}
