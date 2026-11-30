import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_VERSION } from '@summyvoc/shared';
import { installNetworkStubs, login, makeUser, patch, post, prisma, resetDb, stopWorker } from './helpers.js';
import { seedRecording } from './seed.js';

beforeAll(async () => { installNetworkStubs(); await stopWorker(); });
beforeEach(resetDb);
afterAll(() => vi.unstubAllGlobals());

describe('préférences personnelles de génération', () => {
  it('persiste les choix validés et conserve consentement, tutoriel et isolation des comptes', async () => {
    await makeUser('prefs@a.test', 'USER', { preferences: { consent: { version: CONSENT_VERSION }, tutorialDone: true } });
    await makeUser('prefs@b.test');
    const a = await login('prefs@a.test');
    const b = await login('prefs@b.test');
    const saved = await patch(a, '/api/auth/preferences', { generation: {
      summary: { kind: 'lecture', length: 'long', tone: 'pedagogical', language: 'espagnol', instructions: 'Citer les définitions' },
      studySheet: { level: 'in-depth', language: 'anglais', instructions: 'Ajouter des exercices' },
    } });
    expect(saved.status).toBe(200);
    expect(saved.body.preferences).toMatchObject({ tutorialDone: true, consent: { version: CONSENT_VERSION }, generation: { summary: { kind: 'lecture', length: 'long' }, studySheet: { level: 'in-depth' } } });
    await patch(a, '/api/auth/preferences', { tutorialDone: false });
    expect((await a.get('/api/auth/me')).body.user.preferences.generation).toEqual(saved.body.preferences.generation);
    expect((await b.get('/api/auth/me')).body.user.preferences.generation).toBeUndefined();
    expect((await patch(a, '/api/auth/preferences', { generation: { summary: { tone: 'incorrect' } } })).status).toBe(400);
    expect((await patch(a, '/api/auth/preferences', { generation: { studySheet: { instructions: 'x'.repeat(2001) } } })).status).toBe(400);
  });

  it('applique les préférences côté serveur et donne priorité aux choix de la génération, y compris une consigne vide', async () => {
    const user = await makeUser('generate@prefs.test');
    const a = await login('generate@prefs.test');
    const recording = await seedRecording(user.id);
    await patch(a, '/api/auth/preferences', { generation: {
      summary: { kind: 'lecture', length: 'long', tone: 'pedagogical', language: 'espagnol', instructions: 'Consigne enregistrée' },
      studySheet: { level: 'in-depth', language: 'anglais', instructions: 'Exercices' },
    } });
    let response = await post(a, `/api/recordings/${recording.id}/documents/generate`, { type: 'SUMMARY' });
    expect(response.status).toBe(202);
    expect(response.body.job.payload).toMatchObject({ kind: 'lecture', length: 'long', tone: 'pedagogical', language: 'espagnol', instructions: 'Consigne enregistrée' });
    await prisma.processingJob.deleteMany();
    response = await post(a, `/api/recordings/${recording.id}/documents/generate`, { type: 'SUMMARY', length: 'short', instructions: '' });
    expect(response.body.job.payload).toMatchObject({ length: 'short', language: 'espagnol', instructions: '' });
    await prisma.processingJob.deleteMany();
    response = await post(a, `/api/recordings/${recording.id}/documents/generate`, { type: 'STUDY_SHEET' });
    expect(response.body.job.payload).toMatchObject({ level: 'in-depth', language: 'anglais', instructions: 'Exercices' });
  });
});
