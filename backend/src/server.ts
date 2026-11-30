import { createApp } from './app.js';
import { env } from './config/env.js';
import { provisionFirstAdmin } from './modules/auth/auth.js';
import { startKeepAlive } from './modules/jobs/keepalive.js';
import { startCloudSweep } from './modules/storage/cloud.js';
import { startWorker, stopWorker } from './modules/jobs/queue.js';
import { cleanupTmp } from './modules/recordings/recordings.js';
import { logger, prisma } from './shared/core.js';

async function main() {
  await provisionFirstAdmin();
  await cleanupTmp();
  await startWorker();
  const app = createApp();
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'Summyvoc démarré'));

  // Expired sessions are purged hourly.
  const purge = setInterval(() => void prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => undefined), 3600_000);

  const stopKeepAlive = startKeepAlive();
  const stopCloudSweep = startCloudSweep();

  const shutdown = async () => {
    clearInterval(purge);
    stopKeepAlive();
    stopCloudSweep();
    server.close();
    await stopWorker();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((e) => {
  logger.error({ err: (e as Error).message }, 'fatal');
  process.exit(1);
});
