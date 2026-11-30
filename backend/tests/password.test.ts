import { beforeAll, describe, expect, it } from 'vitest';
import { login, makeUser, PASSWORD, post, resetDb } from './helpers.js';

let agent: Awaited<ReturnType<typeof login>>;
beforeAll(async () => {
  await resetDb();
  await makeUser('mdp@test.io', 'USER', { mustChangePassword: true });
  agent = await login('mdp@test.io');
});

describe('changement de mot de passe', () => {
  it('mot de passe actuel erroné : message clair et la session reste ouverte', async () => {
    const r = await post(agent, '/api/auth/change-password', { currentPassword: 'Faux-Mot-De-Passe-1', newPassword: 'Vert-Lumineux-42' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('BAD_PASSWORD'); // code distinct : le client ne le prend pas pour une session expirée
    expect(r.body.error.message).toContain('actuel incorrect');
    expect((await agent.get('/api/auth/me')).status).toBe(200); // toujours connecté
  });

  it('refuse un mot de passe sans majuscule en expliquant pourquoi', async () => {
    const r = await post(agent, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'qwertyuiop12w' });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body.error.details)).toContain('majuscule');
  });

  it('refuse un mot de passe identique à l’actuel avec un message clair', async () => {
    const r = await post(agent, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: PASSWORD });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('différent');
  });

  it('accepte un mot de passe valide et lève l’obligation de changer', async () => {
    const r = await post(agent, '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Vert-Lumineux-42' });
    expect(r.status).toBe(204);
    const me = await agent.get('/api/auth/me');
    expect(me.body.user.mustChangePassword).toBe(false);
  });
});
