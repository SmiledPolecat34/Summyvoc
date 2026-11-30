import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReportsPanel } from '../src/features/admin/ReportsPanel';
import { ADMIN, mockApi, renderPage } from './harness';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ok = { configured: true, hasKey: true, hasRecipient: true, to: 'v••••••@gmail.com', from: 'Summyvoc <onboarding@resend.dev>', usesTestSender: true };
const none = { configured: false, hasKey: false, hasRecipient: false, to: null, from: 'Summyvoc <onboarding@resend.dev>', usesTestSender: true };

describe('administration : service e-mail', () => {
  it('non configuré : explique pas à pas quoi faire, test désactivé', async () => {
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [] }, 'GET /admin/email': none });
    renderPage(<ReportsPanel />);
    expect(await screen.findByText('Non configuré')).toBeInTheDocument();
    expect(screen.getByText(/resend\.com/)).toBeInTheDocument();
    expect(screen.getByText(/RESEND_API_KEY/)).toBeInTheDocument();
    expect(screen.getAllByText(/REPORT_TO_EMAIL/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Envoyer un e-mail de test' })).toBeDisabled();
  });

  it('configuré : montre l’adresse MASQUÉE et envoie un test', async () => {
    const calls = mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [] }, 'GET /admin/email': ok, 'POST /admin/email/test': { ok: true } });
    renderPage(<ReportsPanel />);
    expect(await screen.findByText('Configuré')).toBeInTheDocument();
    expect(screen.getByText(/v••••••@gmail\.com/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('versayo');
    expect(screen.getByText(/ne fonctionne que vers l’adresse du compte Resend/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer un e-mail de test' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/admin/email/test')).toBe(true));
    expect(await screen.findByText(/E-mail de test envoyé/)).toBeInTheDocument();
  });

  it('un refus du fournisseur est affiché tel quel', async () => {
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [] }, 'GET /admin/email': ok, 'POST /admin/email/test': { ok: false, error: 'Resend 422 : domaine non vérifié' } });
    renderPage(<ReportsPanel />);
    await userEvent.click(await screen.findByRole('button', { name: 'Envoyer un e-mail de test' }));
    expect(await screen.findByText('Resend 422 : domaine non vérifié')).toBeInTheDocument();
  });

  it('si l’état est indisponible, la liste des signalements reste affichée', async () => {
    mockApi({ 'GET /auth/me': ADMIN, 'GET /admin/reports': { reports: [] } }); // /admin/email → 404
    renderPage(<ReportsPanel />);
    expect(await screen.findByText('Aucun signalement pour le moment.')).toBeInTheDocument();
    expect(screen.queryByText('Service e-mail')).toBeNull();
  });
});
