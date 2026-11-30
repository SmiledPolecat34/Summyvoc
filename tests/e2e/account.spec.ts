import { expect, test } from '@playwright/test';
import { ADMIN, CSRF, acceptConfirm, login, newAdminPage, newUser, passGates, submitLogin } from './helpers';

test.describe('changement de mot de passe', () => {
  const temp = 'Temp-Phase-Zero-12';

  async function freshForcedUser(browser: import('@playwright/test').Browser) {
    const admin = await newAdminPage(browser);
    const email = `force-${Date.now()}@example.test`;
    const r = await admin.page.request.post('/api/admin/users', { headers: CSRF, data: { name: 'Forcé', email, password: temp } });
    expect(r.ok()).toBe(true);
    await admin.ctx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, email, temp);
    await expect(page).toHaveURL(/\/settings$/); // changement imposé avant tout le reste
    return { ctx, page, email };
  }

  test('les règles passent au vert, la confirmation est obligatoire, une suite évidente est refusée', async ({ browser }) => {
    const { ctx, page } = await freshForcedUser(browser);
    await expect(page.getByText(/défini par un administrateur/)).toBeVisible();
    const modify = page.getByRole('button', { name: 'Modifier', exact: true });
    await expect(modify).toBeDisabled();
    await page.getByLabel('Mot de passe actuel', { exact: true }).fill(temp);
    const next = page.getByLabel('Nouveau mot de passe', { exact: true });
    const again = page.getByLabel('Retapez le nouveau mot de passe', { exact: true });
    const rule = (name: string) => page.getByRole('list', { name: 'Règles du mot de passe' }).getByRole('listitem').filter({ hasText: name });

    await next.fill('abc');
    await expect(rule('Une minuscule')).toHaveClass(/text-ok/);
    await expect(rule('12 caractères minimum')).toHaveClass(/text-muted/);

    await next.fill('Qwertyuiop12w'); // longueur + majuscule + minuscule + chiffre OK, mais suite de clavier
    await again.fill('Qwertyuiop12w');
    await expect(rule('Pas de suite évidente (qwerty, 123456, password…)')).toHaveClass(/text-muted/);
    await expect(modify).toBeDisabled();

    await next.fill('Vert-Lumineux-42');
    await again.fill('Vert-Lumineux-4');
    await expect(page.getByRole('alert').filter({ hasText: 'pas identiques' })).toBeVisible();
    await expect(modify).toBeDisabled();
    await again.fill('Vert-Lumineux-42');
    await expect(page.getByRole('alert').filter({ hasText: 'pas identiques' })).toHaveCount(0);
    for (const r of ['12 caractères minimum', 'Une majuscule', 'Une minuscule', 'Un chiffre', 'Différent du mot de passe actuel', 'Les deux saisies sont identiques']) await expect(rule(r)).toHaveClass(/text-ok/);
    await expect(modify).toBeEnabled();
    await ctx.close();
  });

  test('REGRESSION : un mauvais mot de passe actuel affiche l’erreur sans jamais déconnecter', async ({ browser }) => {
    const { ctx, page } = await freshForcedUser(browser);
    await page.getByLabel('Mot de passe actuel', { exact: true }).fill('Faux-Faux-Faux-1');
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill('Vert-Lumineux-42');
    await page.getByLabel('Retapez le nouveau mot de passe', { exact: true }).fill('Vert-Lumineux-42');
    await page.getByRole('button', { name: 'Modifier', exact: true }).click();
    await expect(page.getByText('Mot de passe actuel incorrect')).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/); // pas renvoyé vers /login
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Paramètres' })).toBeVisible(); // la session est toujours valide
    await ctx.close();
  });

  test('anti brute force : après plusieurs mauvais « mot de passe actuel », l’action est bloquée', async ({ browser }) => {
    const u = await newUser(browser, 'Sensible');
    await u.page.goto('/settings');
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      const r = await u.page.request.post('/api/auth/change-password', { headers: CSRF, data: { currentPassword: `Faux-Faux-Faux-${i}`, newPassword: 'Vert-Lumineux-42' } });
      statuses.push(r.status());
    }
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[8]).toBe(429);
    const good = await u.page.request.post('/api/auth/change-password', { headers: CSRF, data: { currentPassword: u.password, newPassword: 'Vert-Lumineux-42' } });
    expect(good.status()).toBe(429);
    await u.ctx.close();
  });

  test('succès : le nouveau mot de passe permet de se reconnecter, l’ancien non', async ({ browser }) => {
    const { ctx, page, email } = await freshForcedUser(browser);
    await page.getByLabel('Mot de passe actuel', { exact: true }).fill(temp);
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill('Vert-Lumineux-42');
    await page.getByLabel('Retapez le nouveau mot de passe', { exact: true }).fill('Vert-Lumineux-42');
    await page.getByRole('button', { name: 'Modifier', exact: true }).click();
    await expect(page.getByText('Mot de passe modifié')).toBeVisible();
    await expect(page).toHaveURL(/\/consent$/);
    await passGates(page);
    await page.goto('/settings');
    await expect(page.getByLabel('Nouveau mot de passe', { exact: true })).toHaveValue('');
    const fresh = await browser.newContext();
    const p2 = await fresh.newPage();
    await submitLogin(p2, email, temp);
    await expect(p2.getByRole('alert')).toContainText('Identifiants invalides');
    await login(p2, email, 'Vert-Lumineux-42');
    await expect(p2.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await fresh.close();
    await ctx.close();
  });
});

test.describe('sessions', () => {
  test('« se déconnecter partout » ferme la session de tous les appareils', async ({ browser }) => {
    const a = await newUser(browser, 'Partout');
    const ctxB = await browser.newContext();
    const b = await ctxB.newPage();
    await login(b, a.email, a.password);
    await b.goto('/recordings');
    await expect(b.getByRole('heading', { name: 'Mes transcriptions' })).toBeVisible();

    await a.page.goto('/settings');
    await a.page.getByRole('button', { name: 'Se déconnecter partout' }).click();
    await acceptConfirm(a.page, 'Se déconnecter partout ?');
    await expect(a.page).toHaveURL(/\/login/);
    await b.reload();
    await expect(b).toHaveURL(/\/login/);
    await ctxB.close();
    await a.ctx.close();
  });
});

test.describe('administration des comptes', () => {
  test('REGRESSION : taper dans « Créer un compte » ne fait jamais perdre le focus', async ({ browser }) => {
    const { ctx, page } = await newAdminPage(browser);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Créer un compte' }).click();
    const dialog = page.getByRole('dialog', { name: 'Créer un compte' });
    const name = dialog.getByLabel('Nom');
    await name.click();
    await page.keyboard.type('Franklin Versayo');
    await expect(name).toHaveValue('Franklin Versayo');
    await expect(name).toBeFocused();
    const email = dialog.getByLabel('E-mail');
    await email.click();
    await page.keyboard.type('franklin@example.test');
    await expect(email).toHaveValue('franklin@example.test');
    await expect(email).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await ctx.close();
  });

  test('créer, limiter, désactiver puis supprimer un compte ; l’e-mail se copie en entier au clic', async ({ browser, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const adminCtx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await adminCtx.newPage();
    await login(page, ADMIN.email, ADMIN.password);
    const email = `cycle-${Date.now()}@example.test`;
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Créer un compte' }).click();
    const dialog = page.getByRole('dialog', { name: 'Créer un compte' });
    await dialog.getByLabel('Nom').fill('Cycle de vie');
    await dialog.getByLabel('E-mail').fill(email);
    await dialog.getByRole('button', { name: 'Créer', exact: true }).click();
    await page.getByRole('dialog', { name: 'Identifiants à transmettre' }).getByRole('button', { name: 'Fermer' }).click();

    const row = page.getByRole('row').filter({ hasText: email });
    await row.getByRole('button', { name: `Copier ${email}` }).click(); // un clic = adresse copiée en entier
    await expect(page.getByText('Adresse copiée')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(email);

    await row.getByRole('button', { name: 'Limites' }).click();
    const limits = page.getByRole('dialog', { name: /Limites/ });
    await limits.getByLabel('Stockage (Mo)').fill('7');
    await limits.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('7 Mo');

    await page.getByRole('row').filter({ hasText: email }).getByRole('button', { name: 'Désactiver' }).click();
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Désactivé');
    await page.getByRole('row').filter({ hasText: email }).getByRole('button', { name: 'Supprimer' }).click();
    await acceptConfirm(page, 'Supprimer ce compte ?');
    await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
    await adminCtx.close();
  });
});
