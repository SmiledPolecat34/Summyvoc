// Local PostgreSQL without Docker (uses the embedded-postgres dev dependency).
// Usage: node scripts/dev-db.mjs [port]   -> postgresql://postgres:postgres@localhost:<port>/summyvoc
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const port = Number(process.argv[2] ?? 54329);
const dataDir = resolve(process.cwd(), `.pg-dev-${port}`);
const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] });

if (!existsSync(resolve(dataDir, 'PG_VERSION'))) await pg.initialise();
await pg.start();
try {
  await pg.createDatabase('summyvoc');
} catch {
  /* already exists */
}
console.log(`PostgreSQL prêt : postgresql://postgres:postgres@localhost:${port}/summyvoc`);
const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
