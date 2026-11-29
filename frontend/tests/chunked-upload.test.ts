import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/api')>();
  return { ...real, api: vi.fn() };
});

import { api, ApiError } from '../src/services/api';
import { cancelUpload, uploadResumable } from '../src/features/recording/chunkedUpload';

const apiMock = vi.mocked(api);
const CHUNK = 4;
const SIZE = 10; // 4 + 4 + 2 octets
const file = () => new File([new Uint8Array(SIZE)], 'cours.wav', { lastModified: 1 });
const KEY = `sv-upload:cours.wav:${SIZE}:1`;

interface Fake { received: number; puts: { offset: number; size: number }[]; calls: string[] }

/** Faux serveur d'envoi par morceaux, fidèle au vrai : l'offset doit correspondre à ce qui a été reçu. */
function fakeServer(over: { startAt?: number; id?: string; onPut?: (n: number, f: Fake) => void | Promise<void> } = {}) {
  const f: Fake = { received: over.startAt ?? 0, puts: [], calls: [] };
  let putCount = 0;
  apiMock.mockImplementation((async (path: string, o: { method?: string; body?: unknown; raw?: Blob } = {}) => {
    const id = over.id ?? 'u1';
    f.calls.push(`${o.method ?? (o.body ? 'POST' : 'GET')} ${path}`);
    if (path === '/recordings/uploads') return { id, received: 0, size: SIZE, chunkBytes: CHUNK };
    if (path === `/recordings/uploads/${id}`) return { id, received: f.received, size: SIZE, chunkBytes: CHUNK };
    if (path.startsWith(`/recordings/uploads/${id}?offset=`)) {
      const offset = Number(path.split('=')[1]);
      putCount++;
      if (offset !== f.received) throw new ApiError(409, 'Décalage de l’envoi', 'OFFSET_MISMATCH', { received: f.received });
      f.received += o.raw!.size;
      f.puts.push({ offset, size: o.raw!.size });
      await over.onPut?.(putCount, f);
      return { received: f.received };
    }
    if (path === `/recordings/uploads/${id}/complete`) {
      if (f.received !== SIZE) throw new ApiError(409, 'Envoi incomplet', 'OFFSET_MISMATCH', { received: f.received });
      return { recording: { id: 'rec1' } };
    }
    if (path.endsWith('/cancel')) return undefined;
    throw new Error(`appel inattendu : ${path}`);
  }) as never);
  return f;
}

const opts = (extra: Record<string, unknown> = {}) => ({ onProgress: vi.fn(), ...extra });

beforeEach(() => { apiMock.mockReset(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); Object.defineProperty(navigator, 'onLine', { value: true, configurable: true }); });

describe('envoi par morceaux', () => {
  it('envoie les morceaux dans l’ordre avec les bons décalages, signale la progression, puis finalise', async () => {
    const f = fakeServer();
    const o = opts();
    const r = await uploadResumable(file(), o);
    expect(r.recordingId).toBe('rec1');
    expect(f.puts).toEqual([{ offset: 0, size: 4 }, { offset: 4, size: 4 }, { offset: 8, size: 2 }]);
    const pcts = (o.onProgress as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(pcts).toEqual([0, 40, 80, 100]);
    expect(f.calls.at(-1)).toBe('POST /recordings/uploads/u1/complete');
    expect(localStorage.getItem(KEY)).toBeNull(); // terminé : plus rien à reprendre
  });

  it('transmet langue, dossier, glossaire et qualité à la création', async () => {
    fakeServer();
    await uploadResumable(file(), opts({ language: 'fr', folderId: 'f1', glossary: 'Alpha', highQuality: true }));
    const init = apiMock.mock.calls.find((c) => c[0] === '/recordings/uploads')![1] as { body: Record<string, unknown> };
    expect(init.body).toMatchObject({ name: 'cours.wav', size: SIZE, language: 'fr', folderId: 'f1', glossary: 'Alpha', highQuality: true });
    expect(Object.keys(init.body)).not.toContain('title');
  });

  it('omet les options vides (pas de valeurs parasites envoyées au serveur)', async () => {
    fakeServer();
    await uploadResumable(file(), opts({ language: '', folderId: '', glossary: '', highQuality: false }));
    const init = apiMock.mock.calls.find((c) => c[0] === '/recordings/uploads')![1] as { body: Record<string, unknown> };
    expect(init.body.language).toBeUndefined();
    expect(init.body.folderId).toBeUndefined();
    expect(init.body.glossary).toBeUndefined();
    expect(init.body.highQuality).toBeUndefined();
  });
});

describe('reprise après interruption', () => {
  it('reprend à l’octet où le serveur s’était arrêté (même fichier redonné après un rechargement)', async () => {
    localStorage.setItem(KEY, 'u1');
    const f = fakeServer({ startAt: 8 });
    await uploadResumable(file(), opts());
    expect(f.calls[0]).toBe('GET /recordings/uploads/u1'); // pas de nouvelle création
    expect(f.calls.some((c) => c === 'POST /recordings/uploads')).toBe(false);
    expect(f.puts).toEqual([{ offset: 8, size: 2 }]);
  });

  it('un envoi expiré côté serveur (404) repart de zéro avec un nouvel identifiant', async () => {
    localStorage.setItem(KEY, 'vieux');
    const f = fakeServer({ id: 'neuf' });
    apiMock.mockImplementationOnce(async () => { throw new ApiError(404, 'Introuvable', 'NOT_FOUND'); });
    await uploadResumable(file(), opts());
    expect(f.puts).toHaveLength(3);
    expect(f.calls).toContain('POST /recordings/uploads');
  });

  it('si le serveur a perdu le fichier partiel (redémarrage), on renvoie tout depuis 0', async () => {
    localStorage.setItem(KEY, 'u1');
    const f = fakeServer({ startAt: 0 }); // le serveur répond « 0 reçu »
    await uploadResumable(file(), opts());
    expect(f.puts[0]).toEqual({ offset: 0, size: 4 });
    expect(f.received).toBe(SIZE);
  });

  it('réponse perdue après réception : le client se recale sur le serveur, sans doublon ni trou', async () => {
    let failed = false;
    const f = fakeServer({
      onPut: async (n) => {
        if (n === 2 && !failed) { failed = true; throw new TypeError('Failed to fetch'); } // reçu côté serveur, mais la réponse n'arrive pas
      },
    });
    vi.useFakeTimers();
    const p = uploadResumable(file(), opts());
    await vi.advanceTimersByTimeAsync(60_000);
    await p;
    expect(f.received).toBe(SIZE);
    expect(f.puts.map((x) => x.offset)).toEqual([0, 4, 8]); // le morceau 4 n'est enregistré qu'une fois
  });

  it('finalisation trop tôt (décalage) : renvoie le reste puis finalise', async () => {
    let first = true;
    const f = fakeServer();
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, o: never) => {
      if (path.endsWith('/complete') && first) { first = false; throw new ApiError(409, 'Envoi incomplet', 'OFFSET_MISMATCH', { received: 8 }); }
      return real(path, o);
    }) as never);
    const r = await uploadResumable(file(), opts());
    expect(r.recordingId).toBe('rec1');
    expect(f.received).toBe(SIZE);
  });
});

describe('robustesse réseau', () => {
  it('réessaie automatiquement avec une attente croissante (2 s, 4 s) et prévient l’utilisateur', async () => {
    let attempts = 0;
    fakeServer({ onPut: () => undefined });
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, o: never) => {
      if (path.includes('?offset=0') && attempts++ < 2) throw new TypeError('Failed to fetch');
      return real(path, o);
    }) as never);
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const p = uploadResumable(file(), opts({ onRetry }));
    await vi.advanceTimersByTimeAsync(30_000);
    await p;
    expect(onRetry.mock.calls.map((c) => [c[0], c[1]])).toEqual([[1, 2], [2, 4]]);
  });

  it('les erreurs serveur 5xx, 408 et 429 sont réessayées', async () => {
    for (const status of [500, 502, 503, 408, 429]) {
      apiMock.mockReset();
      let once = true;
      fakeServer();
      const real = apiMock.getMockImplementation()!;
      apiMock.mockImplementation((async (path: string, o: never) => {
        if (path.includes('?offset=0') && once) { once = false; throw new ApiError(status, 'Erreur'); }
        return real(path, o);
      }) as never);
      localStorage.clear();
      vi.useFakeTimers();
      const p = uploadResumable(file(), opts());
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(p, String(status)).resolves.toMatchObject({ recordingId: 'rec1' });
      vi.useRealTimers();
    }
  });

  it('les erreurs définitives (400, 401, 403, 413) ne sont jamais réessayées', async () => {
    for (const status of [400, 401, 403, 413]) {
      apiMock.mockReset();
      localStorage.clear();
      fakeServer();
      const real = apiMock.getMockImplementation()!;
      let puts = 0;
      apiMock.mockImplementation((async (path: string, o: never) => {
        if (path.includes('?offset=')) { puts++; throw new ApiError(status, 'Refusé'); }
        return real(path, o);
      }) as never);
      await expect(uploadResumable(file(), opts()), String(status)).rejects.toMatchObject({ status });
      expect(puts, String(status)).toBe(1);
      expect(localStorage.getItem(KEY), 'la progression reste reprenable').toBe('u1');
    }
  });

  it('abandonne après 10 échecs consécutifs, en gardant la reprise possible', async () => {
    fakeServer();
    const real = apiMock.getMockImplementation()!;
    let puts = 0;
    apiMock.mockImplementation((async (path: string, o: never) => {
      if (path.includes('?offset=')) { puts++; throw new TypeError('Failed to fetch'); }
      return real(path, o);
    }) as never);
    vi.useFakeTimers();
    const p = uploadResumable(file(), opts());
    const settled = expect(p).rejects.toBeInstanceOf(TypeError);
    await vi.advanceTimersByTimeAsync(600_000);
    await settled;
    expect(puts).toBe(11); // 1 essai + 10 nouvelles tentatives
    expect(localStorage.getItem(KEY)).toBe('u1');
  });

  it('attend le retour du réseau avant d’envoyer quoi que ce soit', async () => {
    const f = fakeServer();
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    vi.useFakeTimers();
    const p = uploadResumable(file(), opts());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.calls).toEqual([]); // hors ligne : aucun appel
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(f.received).toBe(SIZE);
  });

  it('l’annulation interrompt l’attente entre deux tentatives', async () => {
    fakeServer();
    const real = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((async (path: string, o: never) => {
      if (path.includes('?offset=')) throw new TypeError('Failed to fetch');
      return real(path, o);
    }) as never);
    vi.useFakeTimers();
    const ctl = new AbortController();
    const p = uploadResumable(file(), opts({ signal: ctl.signal }));
    const rejected = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1_000);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
  });
});

describe('annuler un envoi', () => {
  it('supprime l’envoi côté serveur et oublie la reprise', async () => {
    localStorage.setItem(KEY, 'u1');
    fakeServer();
    await cancelUpload(file());
    expect(apiMock).toHaveBeenCalledWith('/recordings/u1/cancel', expect.objectContaining({ method: 'POST' }));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('ne fait rien s’il n’y a pas d’envoi en cours, et ignore une erreur du serveur', async () => {
    fakeServer();
    await cancelUpload(file());
    expect(apiMock).not.toHaveBeenCalled();
    localStorage.setItem(KEY, 'u1');
    apiMock.mockRejectedValueOnce(new Error('réseau'));
    await expect(cancelUpload(file())).resolves.toBeUndefined();
  });
});
