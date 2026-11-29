import type { RequestHandler } from 'express';

/**
 * En-têtes de sécurité complémentaires (helmet gère le reste : CSP, HSTS, nosniff, COOP/CORP...).
 * - Permissions-Policy : le site n'a besoin que du micro et du partage d'écran (enregistrement), jamais de caméra, géoloc, paiement...
 * - X-Permitted-Cross-Domain-Policies : interdit les politiques Flash/PDF inter-domaines.
 */
export const extraSecurityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), microphone=(self), display-capture=(self)');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  next();
};

/** Les réponses de l'API contiennent des données privées : jamais de cache navigateur ni proxy. */
export const noStoreApi: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
};
