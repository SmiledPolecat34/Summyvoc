import { expect, test } from '@playwright/test';
import { acceptConfirm, newUser } from './helpers';

// Micro simulé par le navigateur : il produit un signal sonore réel, sans matériel ni fenêtre d'autorisation.
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } });

const MIC = { permissions: ['microphone'] };
const consent = (page: import('@playwright/test').Page) => page.getByRole('checkbox', { name: /J’ai informé les participants/ }).check();

test.describe('enregistrement au micro', () => {
  test('le test audio détecte le signal et la source reste active', async ({ browser }) => {
    const u = await newUser(browser, 'Micro', MIC);
    await u.page.goto('/record');
    await u.page.getByRole('button', { name: 'Tester l’audio' }).click();
    await expect(u.page.getByText('Signal détecté — la source fonctionne.')).toBeVisible({ timeout: 15_000 });
    await expect(u.page.getByText(/Aucun signal audio détecté/)).toHaveCount(0);
    await u.page.getByRole('button', { name: 'Arrêter le test' }).click();
    await expect(u.page.getByRole('button', { name: 'Tester l’audio' })).toBeVisible();
    await u.ctx.close();
  });

  test('REGRESSION : enregistrer après un test audio ne coupe jamais la capture (sauvegarde progressive réelle, transcription finale)', async ({ browser }) => {
    const u = await newUser(browser, 'Capture', MIC);
    await u.page.goto('/record');
    await u.page.getByLabel('Titre (optionnel)').fill('Enregistrement e2e');
    await u.page.getByRole('button', { name: 'Tester l’audio' }).click();
    await expect(u.page.getByText('Signal détecté — la source fonctionne.')).toBeVisible({ timeout: 15_000 });
    await expect(u.page.getByRole('button', { name: 'Démarrer l’enregistrement' })).toBeDisabled(); // consentement requis
    await consent(u.page);
    await u.page.getByRole('button', { name: 'Démarrer l’enregistrement' }).click();
    await expect(u.page.getByRole('heading', { name: 'Enregistrement en cours' })).toBeVisible();
    await expect(u.page.getByText(/Sauvegarde progressive · [1-9]\d* segment/)).toBeVisible({ timeout: 20_000 }); // un morceau est réellement parti
    await u.page.getByRole('button', { name: 'Terminer et transcrire' }).click();
    await expect(u.page).toHaveURL(/\/recordings\/[a-z0-9]+/, { timeout: 30_000 });
    await expect(u.page.getByText('Terminé').first()).toBeVisible({ timeout: 60_000 });
    await u.page.getByRole('tab', { name: 'Transcription' }).click();
    await expect(u.page.getByText('Bonjour à tous.')).toBeVisible();
    await expect(u.page.getByLabel('Titre', { exact: true })).toHaveValue('Enregistrement e2e');
    await u.ctx.close();
  });

  test('pause et reprise : le chronomètre s’arrête puis repart', async ({ browser }) => {
    const u = await newUser(browser, 'Pause', MIC);
    await u.page.goto('/record');
    await consent(u.page);
    await u.page.getByRole('button', { name: /^Démarrer/ }).click();
    const clock = u.page.locator('span.font-mono').first();
    await expect(clock).not.toHaveText('0:00', { timeout: 10_000 });
    await u.page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(u.page.getByRole('heading', { name: 'En pause' })).toBeVisible();
    const frozen = await clock.textContent();
    await u.page.waitForTimeout(2000);
    expect(await clock.textContent()).toBe(frozen);
    await u.page.getByRole('button', { name: 'Reprendre' }).click();
    await expect(clock).not.toHaveText(frozen!, { timeout: 10_000 });
    await u.page.getByRole('button', { name: 'Annuler' }).click();
    await acceptConfirm(u.page, 'Annuler cet enregistrement ?');
    await u.ctx.close();
  });

  test('annuler supprime l’enregistrement en cours', async ({ browser }) => {
    const u = await newUser(browser, 'Annule', MIC);
    await u.page.goto('/record');
    await consent(u.page);
    await u.page.getByRole('button', { name: /^Démarrer/ }).click();
    await expect(u.page.getByRole('heading', { name: 'Enregistrement en cours' })).toBeVisible();
    await u.page.getByRole('button', { name: 'Annuler' }).click();
    await expect(u.page.getByRole('dialog', { name: 'Annuler cet enregistrement ?' })).toContainText('supprimé');
    await acceptConfirm(u.page, 'Annuler cet enregistrement ?');
    await expect(u.page.getByRole('heading', { name: 'Nouvel enregistrement' })).toBeVisible();
    expect((await (await u.page.request.get('/api/recordings')).json()).total).toBe(0);
    await u.ctx.close();
  });

  test('SI L’ENVOI FINAL ÉCHOUE : bandeau d’erreur, chrono figé, bouton « Relancer l’envoi » qui réussit', async ({ browser }) => {
    const u = await newUser(browser, 'Echec', MIC);
    let fail = true;
    await u.page.route('**/api/recordings/*/finalize', (route) => (fail ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Panne simulée' } }) }) : route.continue()));
    await u.page.goto('/record');
    await consent(u.page);
    await u.page.getByRole('button', { name: /^Démarrer/ }).click();
    await expect(u.page.getByText(/Sauvegarde progressive/)).toBeVisible();
    await u.page.waitForTimeout(6000); // laisse partir au moins un morceau
    await u.page.getByRole('button', { name: 'Terminer et transcrire' }).click();
    await expect(u.page.getByText(/L’envoi de l’enregistrement a échoué/)).toBeVisible({ timeout: 20_000 });
    await expect(u.page.getByText(/Panne simulée/).first()).toBeVisible();
    const retry = u.page.getByRole('button', { name: 'Relancer l’envoi' });
    await expect(retry).toBeVisible();
    await expect(u.page.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0); // plus de pause possible
    fail = false;
    await retry.click();
    await expect(u.page).toHaveURL(/\/recordings\/[a-z0-9]+/, { timeout: 30_000 });
    await expect(u.page.getByText('Terminé').first()).toBeVisible({ timeout: 60_000 });
    await u.ctx.close();
  });

  test('sans autorisation du micro : message clair et aucune capture démarrée', async ({ browser }) => {
    const u = await newUser(browser, 'Refus'); // pas de permission microphone
    await u.page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    await u.page.goto('/record');
    await u.page.getByRole('button', { name: 'Tester l’audio' }).click();
    await expect(u.page.getByRole('alert')).toContainText('Accès au microphone refusé');
    await expect(u.page.getByRole('alert')).toContainText('cadenas');
    await u.ctx.close();
  });
});
