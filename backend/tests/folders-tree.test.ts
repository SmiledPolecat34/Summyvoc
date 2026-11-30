import { beforeAll, describe, expect, it } from 'vitest';
import { H, installNetworkStubs, login, makeUser, patch, post, prisma, resetDb } from './helpers.js';
import { seedFolder, seedRecording } from './seed.js';

type Agent = Awaited<ReturnType<typeof login>>;
let alice: Agent;
let bob: Agent;
let aliceId: string;
let bobId: string;
const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((i) => i.id).sort();

beforeAll(async () => {
  installNetworkStubs();
  await resetDb();
  aliceId = (await makeUser('alice@test.io')).id;
  bobId = (await makeUser('bob@test.io')).id;
  alice = await login('alice@test.io');
  bob = await login('bob@test.io');
});

describe('dossiers dans des dossiers', () => {
  it('crée des sous-dossiers à plusieurs niveaux', async () => {
    const a = (await post(alice, '/api/folders', { name: 'Cours' })).body.folder;
    const b = (await post(alice, '/api/folders', { name: 'Droit', parentId: a.id })).body.folder;
    const c = (await post(alice, '/api/folders', { name: 'Pénal', parentId: b.id })).body.folder;
    expect(c.parentId).toBe(b.id);
    expect(b.parentId).toBe(a.id);
  });

  it('refuse une profondeur supérieure à 8 niveaux', async () => {
    let parent: string | null = null;
    for (let i = 1; i <= 8; i++) {
      const r = await post(alice, '/api/folders', { name: `Niveau ${i}`, ...(parent ? { parentId: parent } : {}) });
      expect(r.status).toBe(201);
      parent = r.body.folder.id;
    }
    const tooDeep = await post(alice, '/api/folders', { name: 'Niveau 9', parentId: parent });
    expect(tooDeep.status).toBe(400);
    expect(tooDeep.body.error.message).toContain('8 niveaux');
  });

  it('refuse de déplacer un dossier dans l’un de ses propres sous-dossiers (pas de boucle)', async () => {
    const a = await seedFolder(aliceId, 'Boucle A');
    const b = await seedFolder(aliceId, 'Boucle B', a.id);
    const c = await seedFolder(aliceId, 'Boucle C', b.id);
    for (const target of [b.id, c.id]) {
      const r = await patch(alice, `/api/folders/${a.id}`, { parentId: target });
      expect(r.status).toBe(400);
    }
    expect((await prisma.folder.findUniqueOrThrow({ where: { id: a.id } })).parentId).toBeNull();
  });

  it('un déplacement qui ferait dépasser la profondeur maximale est refusé, sinon il est accepté', async () => {
    let deep: string | null = null;
    for (let i = 1; i <= 7; i++) deep = (await seedFolder(aliceId, `P${i}`, deep)).id; // 7 niveaux
    const tree = await seedFolder(aliceId, 'Arbre');
    await seedFolder(aliceId, 'Arbre enfant', tree.id); // sous-arbre de hauteur 2
    expect((await patch(alice, `/api/folders/${tree.id}`, { parentId: deep })).status).toBe(400); // 7 + 2 > 8
    const leaf = await seedFolder(aliceId, 'Feuille');
    expect((await patch(alice, `/api/folders/${leaf.id}`, { parentId: deep })).status).toBe(200); // 7 + 1 = 8
  });

  it('on peut remonter un sous-dossier à la racine avec parentId = null', async () => {
    const a = await seedFolder(aliceId, 'Mère');
    const b = await seedFolder(aliceId, 'Fille', a.id);
    const r = await patch(alice, `/api/folders/${b.id}`, { parentId: null });
    expect(r.status).toBe(200);
    expect(r.body.folder.parentId).toBeNull();
  });

  it('seul le propriétaire peut ranger dans ses dossiers : parent étranger = 404', async () => {
    const mine = await seedFolder(aliceId, 'Privé');
    expect((await post(bob, '/api/folders', { name: 'Intrus', parentId: mine.id })).status).toBe(404);
    const bobs = await seedFolder(bobId, 'Bob');
    expect((await patch(alice, `/api/folders/${bobs.id}`, { parentId: mine.id })).status).toBe(404);
    expect((await patch(bob, `/api/folders/${bobs.id}`, { parentId: mine.id })).status).toBe(404);
  });

  it('les noms sont nettoyés (espaces) et un nom vide est refusé', async () => {
    const r = await post(alice, '/api/folders', { name: '   Rangé   ' });
    expect(r.body.folder.name).toBe('Rangé');
    expect((await patch(alice, `/api/folders/${r.body.folder.id}`, { name: '  Renommé ' })).body.folder.name).toBe('Renommé');
    expect((await post(alice, '/api/folders', { name: '' })).status).toBe(400);
  });
});

describe('contenu d’un dossier et de ses sous-dossiers', () => {
  it('lister un dossier inclut les sous-dossiers ; subfolders=false se limite au dossier', async () => {
    const root = await seedFolder(aliceId, 'Liste racine');
    const mid = await seedFolder(aliceId, 'Liste milieu', root.id);
    const leaf = await seedFolder(aliceId, 'Liste feuille', mid.id);
    const other = await seedFolder(aliceId, 'Liste autre');
    const r1 = await seedRecording(aliceId, { folderId: root.id, title: 'Racine' });
    const r2 = await seedRecording(aliceId, { folderId: mid.id, title: 'Milieu' });
    const r3 = await seedRecording(aliceId, { folderId: leaf.id, title: 'Feuille' });
    const r4 = await seedRecording(aliceId, { folderId: other.id, title: 'Ailleurs' });
    expect(ids(await alice.get(`/api/recordings?folderId=${root.id}`))).toEqual([r1.id, r2.id, r3.id].sort());
    expect(ids(await alice.get(`/api/recordings?folderId=${mid.id}`))).toEqual([r2.id, r3.id].sort());
    expect(ids(await alice.get(`/api/recordings?folderId=${leaf.id}`))).toEqual([r3.id]);
    expect(ids(await alice.get(`/api/recordings?folderId=${root.id}&subfolders=false`))).toEqual([r1.id]);
    expect(ids(await alice.get(`/api/recordings?folderId=${other.id}`))).toEqual([r4.id]);
  });

  it('demander le dossier d’un autre utilisateur ne révèle rien', async () => {
    const mine = await seedFolder(aliceId, 'Secret liste');
    await seedRecording(aliceId, { folderId: mine.id, title: 'Confidentiel' });
    expect((await bob.get(`/api/recordings?folderId=${mine.id}`)).body.items).toEqual([]);
  });

  it('supprimer un dossier fait remonter sous-dossiers ET enregistrements d’un niveau (rien n’est supprimé)', async () => {
    const top = await seedFolder(aliceId, 'Haut');
    const mid = await seedFolder(aliceId, 'Milieu à supprimer', top.id);
    const low = await seedFolder(aliceId, 'Bas', mid.id);
    const rec = await seedRecording(aliceId, { folderId: mid.id, title: 'Remonte' });
    const recLow = await seedRecording(aliceId, { folderId: low.id, title: 'Reste en bas' });
    expect((await alice.delete(`/api/folders/${mid.id}`).set(H)).status).toBe(204);
    expect((await prisma.folder.findUniqueOrThrow({ where: { id: low.id } })).parentId).toBe(top.id);
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: rec.id } })).folderId).toBe(top.id);
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: recLow.id } })).folderId).toBe(low.id);
  });

  it('supprimer un dossier racine fait sortir son contenu des dossiers', async () => {
    const root = await seedFolder(aliceId, 'Racine à supprimer');
    const kid = await seedFolder(aliceId, 'Enfant orphelin', root.id);
    const rec = await seedRecording(aliceId, { folderId: root.id, title: 'Orpheline' });
    await alice.delete(`/api/folders/${root.id}`).set(H);
    expect((await prisma.folder.findUniqueOrThrow({ where: { id: kid.id } })).parentId).toBeNull();
    expect((await prisma.recording.findUniqueOrThrow({ where: { id: rec.id } })).folderId).toBeNull();
  });
});

describe('sources du chat IA : dossiers et fichiers', () => {
  it('liste les dossiers (arborescence) et seulement les enregistrements terminés de l’utilisateur', async () => {
    const f = await seedFolder(aliceId, 'Sources');
    const sub = await seedFolder(aliceId, 'Sources sous', f.id);
    const ok = await seedRecording(aliceId, { folderId: sub.id, title: 'Prêt', status: 'COMPLETED' });
    const loose = await seedRecording(aliceId, { title: 'Sans dossier', status: 'COMPLETED' });
    const failed = await seedRecording(aliceId, { title: 'Échoué', status: 'FAILED' });
    await seedRecording(bobId, { title: 'À Bob', status: 'COMPLETED' });
    const r = await alice.get('/api/chat/sources');
    expect(r.status).toBe(200);
    const recIds = r.body.recordings.map((x: { id: string }) => x.id);
    expect(recIds).toEqual(expect.arrayContaining([ok.id, loose.id]));
    expect(recIds).not.toContain(failed.id);
    expect(r.body.recordings.some((x: { title: string }) => x.title === 'À Bob')).toBe(false);
    expect(r.body.folders.find((x: { id: string }) => x.id === sub.id).parentId).toBe(f.id);
    expect(r.body.max).toBe(50);
    expect(JSON.stringify(r.body)).not.toContain('bob@');
  });

  it('exige d’être connecté', async () => {
    const anon = (await import('supertest')).default((await import('./helpers.js')).app);
    expect((await anon.get('/api/chat/sources')).status).toBe(401);
  });

  it('une conversation peut porter sur plusieurs enregistrements (jusqu’à 50) mais pas 51', async () => {
    const many = [];
    for (let i = 0; i < 12; i++) many.push((await seedRecording(aliceId, { title: `Multi ${i}`, status: 'COMPLETED' })).id);
    const tooMany = Array.from({ length: 51 }, (_, i) => `x${i}`);
    const r = await post(alice, '/api/chat/send', { message: 'Bonjour', recordingIds: tooMany });
    expect(r.status).toBe(400);
    const ok = await post(alice, '/api/chat/send', { message: 'Que contiennent ces sources ?', recordingIds: many });
    expect(ok.status).toBe(200); // flux SSE : plus de 10 sources acceptées
    const conv = await prisma.chatConversation.findFirstOrThrow({ where: { userId: aliceId }, orderBy: { createdAt: 'desc' } });
    expect(conv.recordingIds).toHaveLength(12);
  });

  it('refuse une source qui appartient à quelqu’un d’autre', async () => {
    const theirs = await seedRecording(bobId, { title: 'Privée', status: 'COMPLETED' });
    const r = await post(alice, '/api/chat/send', { message: 'Montre-moi', recordingIds: [theirs.id] });
    expect(r.status).toBe(404);
  });
});
