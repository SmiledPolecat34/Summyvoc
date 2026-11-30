import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { ZodError } from 'zod';
import { env, isProd, isTest } from './config/env.js';
import { HttpError, logger, prisma, sanitizeValue } from './shared/core.js';
import { extraSecurityHeaders, noStoreApi } from './shared/security.js';
import { QuotaDeferred } from './modules/ai/limiter.js';
import { aiRouter } from './modules/ai/routes.js';
import { jobsRouter } from './modules/jobs/routes.js';
import { adminRouter } from './modules/admin/admin.js';
import { authRouter, csrfGuard, loadUser, requireAuth } from './modules/auth/auth.js';
import { chatRouter } from './modules/chat/chat.js';
import { documentsRouter } from './modules/documents/documents.js';
import { exportsRouter } from './modules/exports/exports.js';
import { integrationsRouter } from './modules/integrations/notion.js';
import { quizzesRouter } from './modules/quizzes/quizzes.js';
import { dashboardRouter, foldersRouter, recordingsRouter } from './modules/recordings/recordings.js';
import { reportsRouter } from './modules/reports/reports.js';
import { searchRouter } from './modules/search/search.js';
import { storageRouter } from './modules/storage/storage.js';
import { openApiSpec } from './openapi.js';
import './modules/transcription/handler.js'; // registers the TRANSCRIBE job handler

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Render terminates TLS in front of us
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger, autoLogging: !isTest, serializers: { req: (r) => ({ method: r.method, url: String(r.url).split('?')[0] }), res: (r) => ({ statusCode: r.statusCode }) } }));

  app.get('/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const commit = process.env.RENDER_GIT_COMMIT?.slice(0, 7); // exposé pour que le CD vérifie que la NOUVELLE version est en ligne
      res.json({ status: 'ok', ...(commit ? { commit } : {}) });
    } catch {
      res.status(503).json({ status: 'degraded' });
    }
  });

  // gzip/brotli-less deflate for JSON and the compiled frontend (SSE chat streams opt out via Cache-Control: no-transform).
  app.use(compression({ threshold: 1024 }));
  app.use(cookieParser());
  app.use(extraSecurityHeaders);
  app.use('/api', noStoreApi);
  app.use('/api', loadUser);
  // Swagger UI needs inline scripts: relaxed CSP on this path only, behind authentication.
  app.use('/api/docs', requireAuth, helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          mediaSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          ...(isProd ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      hsts: isProd ? undefined : false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use('/api', rateLimit({ windowMs: 60_000, limit: isTest ? 100000 : 600, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Trop de requêtes' } } }));
  app.use('/api', express.json({ limit: '1mb' }));
  // Nettoie tout corps JSON (NUL, clés de pollution de prototype, imbrication excessive) avant qu'une route le lise.
  app.use('/api', (req, _res, next) => {
    try {
      if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = sanitizeValue(req.body);
      next();
    } catch (e) {
      next(e);
    }
  });
  app.use('/api', csrfGuard);

  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/recordings', recordingsRouter);
  app.use('/api/folders', foldersRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/storage', storageRouter);
  app.use('/api', aiRouter, jobsRouter, documentsRouter, quizzesRouter, chatRouter, searchRouter, exportsRouter, integrationsRouter, reportsRouter);
  app.use('/api', (_req, res) => void res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route inconnue' } }));

  // Compiled frontend, served by the same service (single Render web service).
  // Default is relative to this file (backend/src or backend/dist -> ../../frontend/dist), independent of the cwd.
  const dist = resolve(process.env.FRONTEND_DIST ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'dist'));
  const hasFrontend = existsSync(join(dist, 'index.html'));
  logger.info({ dist, hasFrontend }, 'frontend statique');
  if (hasFrontend) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => p.includes('/assets/') && res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') }));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
  }

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof QuotaDeferred) return void res.status(429).json({ error: { code: 'AI_QUOTA', message: err.message, details: { until: err.until } } });
    if (err instanceof HttpError) return void res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err instanceof ZodError) return void res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Données invalides' } });
    const code = (err as { code?: string }).code;
    if (code === 'LIMIT_FILE_SIZE') return void res.status(413).json({ error: { code: 'TOO_LARGE', message: `Fichier trop volumineux (max ${env.MAX_UPLOAD_SIZE_MB} Mo)` } });
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'Requête invalide' } });
    logger.error({ err: (err as Error).message, stack: isProd ? undefined : (err as Error).stack, url: String(req.url).split('?')[0] }, 'unhandled error');
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Erreur interne du serveur' } });
  };
  app.use(onError);
  return app;
}
