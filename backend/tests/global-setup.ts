import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const PORT = Number(process.env.TEST_PG_PORT ?? 54331);
const ROOT = resolve(process.cwd(), process.env.TEST_PG_DIR ?? '.pg-test');
const dir = resolve(ROOT, 'data');
let pg: EmbeddedPostgres | undefined;

export async function setup() {
  rmSync(ROOT, { recursive: true, force: true });
  pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: PORT, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => undefined, onError: () => undefined });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('summyvoc_test');
  const url = `postgresql://postgres:postgres@localhost:${PORT}/summyvoc_test`;
  // Also verifies that the committed migrations apply cleanly on an empty database.
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
}

export async function teardown() {
  await pg?.stop();
}
