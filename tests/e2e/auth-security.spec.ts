import { expect, test } from '@playwright/test';
import { ADMIN, CSRF, login, newUser, openGlobalSearch, submitLogin } from './helpers';

test.describe('connexion', () => {
  test('mauvais mot de passe : message clair, on reste sur la page de connexion', async ({ page }) => {
    await submitLogin(page, ADMIN.email, 'Mauvais-Mot-De-Passe-1');
    await expect(page.getByRole('alert')).toContainText('Identifiants invalides');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('button', { name: 'Se connecter' })).toBeEnabled();
  });

  test('le bouton œil affiche puis masque le mot de passe sans le perdre', async ({ page }) => {
    await page.goto('/login');
    const pw = page.getByLabel('Mot de passe', { exact: true });
    await pw.fill('Vert-Lumineux-42');
    await expect(pw).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Afficher le mot de passe' }).click();
    await expect(pw).toHaveAttribute('type', 'text');
    await expect(pw).toHaveValue('Vert-Lumineux-42');
    await page.getByRole('button', { name: 'Masquer le mot de passe' }).click();
    await expect(pw).toHaveAttribute('type', 'password');
  });

  test('une page protégée renvoie vers la connexion quand on est anonyme', async ({ page }) => {
    for (const path of ['/recordings', '/storage', '/admin', '/report']) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login/);
    }
  });

  test('la session survit à un rechargement et se termine à la déconnexion', async ({ page }) => {
    await login(page, ADMIN.email, ADMIN.password);
    await page.reload();
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await page.getByRole('button', { name: /Se déconnecter|Déconnexion/ }).or(page.getByLabel(/Déconnexion|Se déconnecter/)).first().click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto('/recordings');
    await expect(page).toHaveURL(/\/login/); // la session est bien fermée côté serveur
  });

  test('si l’on est déjà connecté, la page de connexion renvoie à l’accueil', async ({ page }) => {
    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/login');
    await expect(page).not.toHaveURL(/\/login/);
  });
});

test.describe('anti brute force', () => {
  test('après 5 échecs sur un compte, même le bon mot de passe est refusé avec un message générique', async ({ browser }) => {
    const u = await newUser(browser, 'Brute');
    await u.ctx.close();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    for (let i = 1; i <= 5; i++) {
      await submitLogin(page, u.email, `Mauvais-Essai-${i}x`);
      await expect(page.getByRole('alert')).toContainText('Identifiants invalides');
    }
    await submitLogin(page, u.email, 'Mauvais-Essai-6x');
    await expect(page.getByRole('alert')).toContainText('Trop de tentatives');
    await submitLogin(page, u.email, u.password); // le BON mot de passe ne contourne pas le blocage
    await expect(page.getByRole('alert')).toContainText('Trop de tentatives');
    await expect(page).toHaveURL(/\/login/);
    await ctx.close();
  });

  test('une adresse inexistante est bloquée exactement de la même façon (rien ne révèle quels comptes existent)', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const ghost = `fantome-${Date.now()}@example.test`;
    const messages: string[] = [];
    for (let i = 1; i <= 6; i++) {
      await submitLogin(page, ghost, `Mauvais-Essai-${i}x`);
      messages.push((await page.getByRole('alert').textContent()) ?? '');
    }
    expect(messages.slice(0, 5).every((m) => m.includes('Identifiants invalides'))).toBe(true);
    expect(messages[5]).toContain('Trop de tentatives');
    await ctx.close();
  });
});

test.describe('en-têtes de sécurité et XSS', () => {
  test('la page est servie avec CSP stricte, nosniff, Permissions-Policy et sans x-powered-by', async ({ page }) => {
    const r = (await page.goto('/login'))!;
    const h = r.headers();
    expect(h['content-security-policy']).toContain("default-src 'self'");
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['content-security-policy']).toContain("object-src 'none'");
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['permissions-policy']).toContain('microphone=(self)');
    expect(h['permissions-policy']).toContain('camera=()');
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['x-powered-by']).toBeUndefined();
    expect(h['strict-transport-security']).toBeTruthy(); // le serveur de test tourne en production
  });

  test('les réponses de l’API ne sont jamais mises en cache', async ({ browser }) => {
    const u = await newUser(browser, 'Cache');
    const r = await u.page.request.get('/api/recordings');
    expect(r.headers()['cache-control']).toBe('no-store');
    await u.ctx.close();
  });

  test('XSS : titres et noms piégés sont affichés comme du texte, rien ne s’exécute', async ({ browser }) => {
    const u = await newUser(browser, 'Xss');
    const evil = [`<img src=x onerror="window.__xss=1">`, `<script>window.__xss=1</script>`, `"><svg onload=window.__xss=1>`];
    const dialogs: string[] = [];
    u.page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
    let recId = '';
    for (const [i, title] of evil.entries()) {
      const rec = await u.page.request.post('/api/recordings', { headers: CSRF, data: { title } });
      expect(rec.ok()).toBe(true);
      if (i === 0) recId = (await rec.json()).recording.id;
      expect((await u.page.request.post('/api/folders', { headers: CSRF, data: { name: title } })).ok()).toBe(true);
    }
    for (const path of ['/', '/recordings', '/folders', `/recordings/${recId}`, '/storage']) {
      await u.page.goto(path);
      await u.page.waitForLoadState('networkidle');
      expect(await u.page.evaluate(() => (window as unknown as { __xss?: number }).__xss), path).toBeUndefined();
    }
    await u.page.goto('/recordings');
    await expect(u.page.getByText(evil[0]!, { exact: false }).first()).toBeVisible(); // visible littéralement
    await u.page.goto('/folders');
    await expect(u.page.getByRole('link', { name: evil[1]!, exact: true })).toBeVisible();
    const search = await openGlobalSearch(u.page);
    await search.getByRole('combobox', { name: 'Rechercher', exact: true }).fill('img');
    await expect(search.getByRole('option').first()).toBeVisible();
    expect(await u.page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(dialogs).toEqual([]);
    expect(await u.page.locator('img[src="x"]').count()).toBe(0);
    expect(await u.page.locator('script', { hasText: '__xss' }).count()).toBe(0);
    await u.ctx.close();
  });
});
