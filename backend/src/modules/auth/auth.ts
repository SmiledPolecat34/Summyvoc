import argon2 from 'argon2';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { CONSENT_VERSION, changePasswordSchema, generationPreferencesSchema, loginSchema, type Role } from '@summyvoc/shared';
import { env, isProd } from '../../config/env.js';
import {
  HttpError, badPassword, badRequest, forbidden, h, hashToken, logger, newToken, parse, prisma, resolveLimits, unauthorized, usageToday,
} from '../../shared/core.js';

export const COOKIE = 'sv_session';
const SESSION_DAYS = 7;
const MAX_SESSIONS = 10; // appareils connectés en même temps : les plus anciennes sessions sont fermées
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  mustChangePassword: boolean;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
    sessionId?: string;
  }
}

export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id });
let dummyHash: Promise<string> | undefined;

const cookieOpts = () => ({
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: SESSION_DAYS * 24 * 3600 * 1000,
});

async function createSession(res: Response, userId: string, userAgent?: string) {
  const token = newToken();
  await prisma.session.create({
    data: { id: hashToken(token), userId, userAgent: userAgent?.slice(0, 200), expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5) },
  });
  res.cookie(COOKIE, token, cookieOpts());
  // Borne le nombre de sessions par compte (un attaquant ou un bug ne peut pas remplir la table).
  const stale = await prisma.session.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, skip: MAX_SESSIONS, select: { id: true } });
  if (stale.length) await prisma.session.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
}

/** Loads the user from the session cookie (if any). Never throws for anonymous requests. */
export const loadUser: RequestHandler = async (req, _res, next) => {
  try {
    const token = req.cookies?.[COOKIE] as string | undefined;
    if (token) {
      const id = hashToken(token);
      const s = await prisma.session.findUnique({ where: { id }, include: { user: true } });
      if (s && s.expiresAt > new Date() && s.user.active) {
        req.user = { id: s.user.id, name: s.user.name, email: s.user.email, role: s.user.role, mustChangePassword: s.user.mustChangePassword };
        req.sessionId = id;
        // Sliding expiration (refresh at most once an hour).
        if (s.expiresAt.getTime() - Date.now() < (SESSION_DAYS * 24 - 1) * 3600e3) {
          await prisma.session.update({ where: { id }, data: { expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5) } });
        }
      }
    }
    next();
  } catch (e) {
    next(e);
  }
};

export const requireAuth: RequestHandler = (req, _res, next) => (req.user ? next() : next(unauthorized()));
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  return req.user.role === 'ADMIN' ? next() : next(forbidden());
};

/**
 * CSRF defence for cookie auth: SameSite=Lax + mandatory custom header on state-changing requests
 * (cross-site forms/fetches cannot set it without a CORS preflight, which we never allow) + Origin check.
 */
export const csrfGuard = (req: Request, _res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path.startsWith('/integrations/notion/callback')) return next();
  if (req.headers['x-requested-with'] !== 'summyvoc') return next(forbidden('En-tête CSRF manquant'));
  if (req.headers['sec-fetch-site'] === 'cross-site') return next(forbidden('Requête inter-sites refusée')); // défense en profondeur (navigateurs récents)
  const origin = req.headers.origin;
  if (origin) {
    const allowed = new URL(env.APP_URL).origin;
    const host = `${req.protocol}://${req.get('host')}`;
    if (origin !== allowed && origin !== host) return next(forbidden('Origine non autorisée'));
  }
  next();
};

/** Message unique pour tout blocage : ne révèle ni l'existence du compte ni la cause (limite IP, e-mail ou verrouillage). */
const TOO_MANY_MSG = 'Trop de tentatives. Réessayez dans quelques minutes.';
const limiterBase = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: 'draft-7' as const,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // seuls les ÉCHECS comptent : un utilisateur légitime n'est jamais bloqué par ses connexions réussies
  handler: (_req: Request, res: Response) => void res.status(429).json({ error: { code: 'TOO_MANY_ATTEMPTS', message: TOO_MANY_MSG } }),
};
const ipKey = (req: Request) => ipKeyGenerator(req.ip ?? '');
const loginIpLimiter = rateLimit({ ...limiterBase, limit: env.RATE_LOGIN_IP, keyGenerator: ipKey });
/** Par adresse e-mail visée (qu'elle existe ou non, depuis n'importe quelle IP) : bloque les attaques distribuées sur un compte. */
const loginEmailLimiter = rateLimit({
  ...limiterBase,
  limit: env.RATE_LOGIN_EMAIL,
  keyGenerator: (req) => {
    const e = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 200) : '';
    return e ? `email:${e}` : `ip:${ipKey(req)}`;
  },
});
/** Actions qui demandent le mot de passe (changement, effacement, suppression du compte) : limite par utilisateur connecté. */
export const sensitiveLimiter = rateLimit({ ...limiterBase, limit: env.RATE_SENSITIVE, keyGenerator: (req) => req.user?.id ?? ipKey(req) });

export const authRouter = Router();

authRouter.post(
  '/login',
  loginIpLimiter,
  loginEmailLimiter,
  h(async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    dummyHash ??= argon2.hash('dummy-password-for-timing', { type: argon2.argon2id });

    if (user?.lockedUntil && user.lockedUntil > new Date()) {
      await argon2.verify(await dummyHash, password).catch(() => false);
      res.setHeader('Retry-After', String(LOCK_MINUTES * 60));
      throw new HttpError(429, TOO_MANY_MSG, 'TOO_MANY_ATTEMPTS'); // même réponse qu'un blocage par limite : ne révèle pas que le compte existe
    }
    // Always run one verification so response time does not reveal whether the email exists.
    const verified = await argon2.verify(user?.passwordHash ?? (await dummyHash), password).catch(() => false);
    const ok = Boolean(user) && verified;
    if (!user || !ok || !user.active) {
      if (user && !ok) {
        const fails = user.failedLogins + 1;
        await prisma.user.update({
          where: { id: user.id },
          data: fails >= MAX_FAILS
            ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) }
            : { failedLogins: fails },
        });
      }
      throw unauthorized('Identifiants invalides ou compte désactivé');
    }
    await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    await createSession(res, user.id, req.headers['user-agent']);
    logger.info({ userId: user.id }, 'login');
    res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword } });
  }),
);

authRouter.post(
  '/logout',
  h(async (req, res) => {
    if (req.sessionId) await prisma.session.deleteMany({ where: { id: req.sessionId } });
    res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
    res.status(204).end();
  }),
);

/** « Se déconnecter partout » : ferme toutes les sessions du compte, y compris celle-ci. */
authRouter.post(
  '/logout-all',
  requireAuth,
  h(async (req, res) => {
    await prisma.session.deleteMany({ where: { userId: req.user!.id } });
    res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
    res.status(204).end();
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  h(async (req, res) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    const [used] = await Promise.all([usageToday(u.id)]);
    res.json({
      user: { id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: u.mustChangePassword, preferences: u.preferences },
      quota: { limits: resolveLimits(u.limits), used },
    });
  }),
);

authRouter.post(
  '/change-password',
  requireAuth,
  sensitiveLimiter,
  h(async (req, res) => {
    const { currentPassword, newPassword } = parse(changePasswordSchema, req.body);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!(await argon2.verify(u.passwordHash, currentPassword).catch(() => false))) throw badPassword('Mot de passe actuel incorrect');
    if (currentPassword === newPassword) throw badRequest('Le nouveau mot de passe doit être différent de l’actuel.');
    await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false } });
    // Invalidate every other session, keep the current one.
    await prisma.session.deleteMany({ where: { userId: u.id, NOT: { id: req.sessionId } } });
    res.status(204).end();
  }),
);

const confirmSchema = z.object({ password: z.string().min(1).max(200) });

async function assertPassword(userId: string, password: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await argon2.verify(u.passwordHash, password).catch(() => false))) throw badPassword('Mot de passe incorrect');
}

/** Right to erasure (content only): wipes everything the user created but keeps the account. */
authRouter.post(
  '/me/purge-data',
  requireAuth,
  sensitiveLimiter,
  h(async (req, res) => {
    const { password } = parse(confirmSchema, req.body);
    await assertPassword(req.user!.id, password);
    const userId = req.user!.id;
    await prisma.$transaction([
      prisma.recording.deleteMany({ where: { userId } }),
      prisma.folder.deleteMany({ where: { userId } }),
      prisma.quiz.deleteMany({ where: { userId } }),
      prisma.flashcard.deleteMany({ where: { userId } }),
      prisma.chatConversation.deleteMany({ where: { userId } }),
      prisma.processingJob.deleteMany({ where: { userId } }),
      prisma.integration.deleteMany({ where: { userId } }),
      prisma.usageLog.deleteMany({ where: { userId } }),
    ]);
    res.status(204).end();
  }),
);

authRouter.delete(
  '/me',
  requireAuth,
  sensitiveLimiter,
  h(async (req, res) => {
    const { password } = parse(confirmSchema, req.body);
    await assertPassword(req.user!.id, password);
    if (req.user!.role === 'ADMIN' && (await prisma.user.count({ where: { role: 'ADMIN', active: true, NOT: { id: req.user!.id } } })) === 0) {
      throw forbidden('Vous êtes le dernier administrateur : désignez-en un autre avant de supprimer ce compte');
    }
    await prisma.user.delete({ where: { id: req.user!.id } });
    res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
    res.status(204).end();
  }),
);

/** Records that the user accepted the current version of the terms / privacy notice / recording duties. */
authRouter.post(
  '/consent',
  requireAuth,
  h(async (req, res) => {
    parse(z.object({ version: z.literal(CONSENT_VERSION) }), req.body);
    const cur = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { preferences: true } });
    const consent = { version: CONSENT_VERSION, at: new Date().toISOString() };
    await prisma.user.update({ where: { id: req.user!.id }, data: { preferences: { ...(cur.preferences as object), consent } } });
    res.json({ consent });
  }),
);

authRouter.patch(
  '/preferences',
  requireAuth,
  h(async (req, res) => {
    // Only these keys can be set by the client; consent has its own endpoint. Values are merged, never replaced.
    const patch = parse(z.object({ tutorialDone: z.boolean().optional(), generation: generationPreferencesSchema.optional() }), req.body);
    const cur = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { preferences: true } });
    const u = await prisma.user.update({ where: { id: req.user!.id }, data: { preferences: { ...(cur.preferences as object), ...patch } } });
    res.json({ preferences: u.preferences });
  }),
);

/** Create the first admin from env if (and only if) no admin exists. Never uses a default password. */
export async function provisionFirstAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  if ((await prisma.user.count({ where: { role: 'ADMIN' } })) > 0) return;
  if (ADMIN_PASSWORD.length < 12) {
    logger.error('ADMIN_PASSWORD trop court (12 caractères minimum) : administrateur non créé');
    return;
  }
  await prisma.user.create({
    data: { name: 'Administrateur', email: ADMIN_EMAIL.toLowerCase(), passwordHash: await hashPassword(ADMIN_PASSWORD), role: 'ADMIN' },
  });
  logger.info('Premier administrateur créé');
}
