// `npm run dev` : base PostgreSQL locale (embarquée, sans Docker) + migrations + API + site, en une commande.
// Utiliser `npm run dev:app` pour lancer uniquement l'API et le site (base fournie par Docker ou Neon).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 54330;
const url = `postgresql://postgres:postgres@localhost:${port}/summyvoc`;
const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url };

const listening = () =>
  new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
  });

let pg;
if (await listening()) {
  console.log(`[db] PostgreSQL déjà actif sur le port ${port}, réutilisé.`);
} else {
  const dataDir = resolve(root, `.pg-dev-${port}`);
  pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => undefined });
  if (!existsSync(resolve(dataDir, 'PG_VERSION'))) {
    console.log('[db] Première initialisation de la base locale…');
    await pg.initialise();
  }
  await pg.start();
  try { await pg.createDatabase('summyvoc'); } catch { /* existe déjà */ }
  console.log(`[db] PostgreSQL prêt sur le port ${port}`);
}

const run = (cmd, args) => new Promise((ok, ko) => {
  const p = spawn(cmd, args, { cwd: root, env, stdio: 'inherit', shell: true });
  p.on('exit', (c) => (c === 0 ? ok() : ko(new Error(`${cmd} ${args.join(' ')} -> ${c}`))));
});

let app;
const stop = async () => {
  app?.kill();
  if (pg) await pg.stop().catch(() => undefined);
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

try {
  console.log('[db] Client Prisma et migrations…');
  await run('npx', ['prisma', 'generate', '--schema', 'backend/prisma/schema.prisma']);
  await run('npx', ['prisma', 'migrate', 'deploy', '--schema', 'backend/prisma/schema.prisma']);
  app = spawn('npm', ['run', 'dev:app'], { cwd: root, env, stdio: 'inherit', shell: true });
  app.on('exit', () => void stop());
} catch (e) {
  console.error(e.message);
  await stop();
}
