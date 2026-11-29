import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { H, login, makeMedia, makeUser, post, prisma, resetDb, scratchFiles } from './helpers.js';

let agent: Awaited<ReturnType<typeof login>>;
let other: Awaited<ReturnType<typeof login>>;
const data = readFileSync(makeMedia('wav', 3));
const put = (a: typeof agent, id: string, offset: number, buf: Buffer) =>
  a.put(`/api/recordings/uploads/${id}?offset=${offset}`).set(H).set('Content-Type', 'application/octet-stream').send(buf);

beforeAll(async () => {
  await resetDb();
  await makeUser('up@test.io');
  await makeUser('autre@test.io');
  agent = await login('up@test.io');
  other = await login('autre@test.io');
});

describe('envoi par morceaux reprenable', () => {
  it('refuse un format inconnu et un fichier trop gros', async () => {
    expect((await post(agent, '/api/recordings/uploads', { name: 'a.exe', size: 10 })).status).toBe(400);
    const big = await post(agent, '/api/recordings/uploads', { name: 'a.mp3', size: 10 ** 12 });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('TOO_LARGE');
  });

  it('parcours complet avec coupure : décalage, doublon, reprise, finalisation', async () => {
    const init = await post(agent, '/api/recordings/uploads', { name: 'cours.wav', size: data.length });
    expect(init.status).toBe(201);
    const id = init.body.id as string;
    const cut = Math.floor(data.length / 3);

    expect((await put(agent, id, 0, data.subarray(0, cut))).body.received).toBe(cut);

    // doublon (réponse perdue côté client) : le serveur indique où il en est
    const dup = await put(agent, id, 0, data.subarray(0, cut));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('OFFSET_MISMATCH');
    expect(dup.body.error.details.received).toBe(cut);

    // reprise après rechargement : GET donne l'offset
    expect((await agent.get(`/api/recordings/uploads/${id}`).set(H)).body.received).toBe(cut);

    // finaliser trop tôt est refusé
    const early = await post(agent, `/api/recordings/uploads/${id}/complete`);
    expect(early.status).toBe(409);
    expect(early.body.error.details.received).toBe(cut);

    expect((await put(agent, id, cut, data.subarray(cut))).body.received).toBe(data.length);
    // trop de données
    expect((await put(agent, id, data.length, Buffer.from('x'))).status).toBe(400);

    const done = await post(agent, `/api/recordings/uploads/${id}/complete`);
    expect(done.status).toBe(202);
    expect(done.body.recording.status).toBe('UPLOADED');
    expect(scratchFiles(id)).toContain('source.wav');
    expect(await prisma.processingJob.count({ where: { recordingId: id, type: 'TRANSCRIBE' } })).toBe(1);
    // clos : plus d'envoi possible
    expect((await put(agent, id, 0, Buffer.from('x'))).status).toBe(409);
  });

  it('un envoi en cours n’apparaît pas dans la liste et reste privé', async () => {
    const init = await post(agent, '/api/recordings/uploads', { name: 'en-cours.wav', size: data.length });
    const id = init.body.id as string;
    const list = await agent.get('/api/recordings').set(H);
    expect(list.body.items.some((r: { id: string }) => r.id === id)).toBe(false);
    expect((await put(other, id, 0, data.subarray(0, 10))).status).toBe(404);
    expect((await other.get(`/api/recordings/uploads/${id}`).set(H)).status).toBe(404);
    // annulation : libère tout
    expect((await post(agent, `/api/recordings/${id}/cancel`)).status).toBe(204);
    expect(await prisma.recording.count({ where: { id } })).toBe(0);
  });
});
