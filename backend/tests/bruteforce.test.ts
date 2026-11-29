import { vi } from 'vitest';

// Limites volontairement basses pour ce fichier uniquement (le reste de la suite utilise des limites très hautes).
vi.hoisted(() => {
  process.env.RATE_LOGIN_IP = '8';
  process.env.RATE_LOGIN_EMAIL = '3';
  process.env.RATE_SENSITIVE = '3';
});

import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { H, app, installNetworkStubs, login, makeUser, PASSWORD, post, prisma, resetDb } from './helpers.js';

const attempt = (email: string, password: string, ip = '10.0.0.1') =>
  request(app).post('/api/auth/login').set(H).set('X-Forwarded-For', ip).send({ email, password });

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  await makeUser('victime@test.io');
  await makeUser('autre@test.io');
  await makeUser('sensible@test.io');
});

describe('anti brute force : connexion', () => {
  it('bloque une adresse e-mail après 3 échecs, même depuis des adresses IP différentes (attaque distribuée)', async () => {
    for (let i = 0; i < 3; i++) expect((await attempt('victime@test.io', 'mauvais-' + i, `10.1.0.${i}`)).status).toBe(401);
    const blocked = await attempt('victime@test.io', 'mauvais-4', '10.1.0.99');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
    expect(blocked.headers['retry-after']).toBeTruthy();
  });

  it('le bon mot de passe est lui aussi refusé pendant le blocage (pas de contournement)', async () => {
    const r = await attempt('victime@test.io', PASSWORD, '10.1.0.50');
    expect(r.status).toBe(429);
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('une adresse inexistante est bloquée de la même façon : impossible de deviner quels comptes existent', async () => {
    const results: number[] = [];
    for (let i = 0; i < 5; i++) results.push((await attempt('fantome@test.io', 'x' + i, `10.2.0.${i}`)).status);
    const real: number[] = [];
    await prisma.user.update({ where: { email: 'autre@test.io' }, data: { failedLogins: 0, lockedUntil: null } });
    for (let i = 0; i < 5; i++) real.push((await attempt('autre@test.io', 'x' + i, `10.3.0.${i}`)).status);
    expect(results).toEqual([401, 401, 401, 429, 429]);
    expect(real).toEqual(results); // mêmes codes, même séquence
    const a = await attempt('fantome@test.io', 'x', '10.2.0.77');
    const b = await attempt('autre@test.io', 'x', '10.3.0.77');
    expect(a.body.error).toEqual(b.body.error); // même message
  });

  it('bloque une adresse IP qui essaie beaucoup de comptes différents (credential stuffing)', async () => {
    const ip = '10.4.0.1';
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await attempt(`inconnu${i}@test.io`, 'x', ip)).status);
    expect(codes.slice(0, 8).every((c) => c === 401)).toBe(true);
    expect(codes.slice(8)).toEqual([429, 429]);
    // une autre IP n'est pas affectée
    expect((await attempt('inconnu99@test.io', 'x', '10.4.0.2')).status).toBe(401);
  });

  it('les connexions réussies ne comptent pas : un utilisateur légitime n’est jamais bloqué', async () => {
    for (let i = 0; i < 15; i++) expect((await attempt('sensible@test.io', PASSWORD, '10.5.0.1')).status).toBe(200);
  });

  it('le verrouillage du compte persiste en base et répond comme un blocage ordinaire', async () => {
    const u = await makeUser('verrou@test.io', 'USER', { lockedUntil: new Date(Date.now() + 600_000) });
    const r = await attempt('verrou@test.io', PASSWORD, '10.6.0.1');
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('TOO_MANY_ATTEMPTS');
    expect(r.headers['retry-after']).toBe('900');
    await prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await attempt('verrou@test.io', PASSWORD, '10.6.0.2')).status).toBe(200); // verrou expiré
  });

  it('la casse et les espaces de l’adresse ne permettent pas de contourner la limite par e-mail', async () => {
    await makeUser('casse@test.io');
    for (const v of ['casse@test.io', 'CASSE@test.io', ' Casse@Test.io ']) expect((await attempt(v, 'faux', `10.7.0.${v.length}`)).status).toBe(401);
    expect((await attempt('casse@TEST.io', 'faux', '10.7.0.200')).status).toBe(429);
  });

  it('mêmes messages d’erreur pour mauvais mot de passe, compte inconnu et compte désactivé', async () => {
    await makeUser('desactive@test.io', 'USER', { active: false });
    const a = await attempt('desactive@test.io', PASSWORD, '10.8.0.1');
    const b = await attempt('introuvable@test.io', PASSWORD, '10.8.0.2');
    const c = await attempt('sensible@test.io', 'faux-faux', '10.8.0.3');
    expect([a.status, b.status, c.status]).toEqual([401, 401, 401]);
    expect(a.body.error).toEqual(b.body.error);
    expect(b.body.error).toEqual(c.body.error);
  });
});

describe('anti brute force : actions qui demandent le mot de passe', () => {
  it('changement de mot de passe : 3 mauvais « mot de passe actuel » puis blocage', async () => {
    const a = await login('sensible@test.io');
    for (let i = 0; i < 3; i++) expect((await post(a, '/api/auth/change-password', { currentPassword: 'faux-' + i, newPassword: 'Nouveau-Pass-12x' })).status).toBe(401);
    const blocked = await post(a, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Nouveau-Pass-12x' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('effacement des données et suppression du compte sont soumis à la même limite', async () => {
    await makeUser('effacer@test.io');
    const a = await login('effacer@test.io');
    for (let i = 0; i < 3; i++) expect((await post(a, '/api/auth/me/purge-data', { password: 'faux' + i })).status).toBe(401);
    expect((await post(a, '/api/auth/me/purge-data', { password: PASSWORD })).status).toBe(429);
    expect((await a.delete('/api/auth/me').set(H).send({ password: PASSWORD })).status).toBe(429);
    expect(await prisma.user.count({ where: { email: 'effacer@test.io' } })).toBe(1); // le compte est intact
  });

  it('la limite est propre à chaque utilisateur', async () => {
    await makeUser('voisin@test.io');
    const v = await login('voisin@test.io');
    expect((await post(v, '/api/auth/change-password', { currentPassword: 'faux', newPassword: 'Nouveau-Pass-12x' })).status).toBe(401);
  });
});
