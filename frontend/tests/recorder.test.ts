import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/api')>();
  return { ...real, api: vi.fn() };
});

import { api, ApiError } from '../src/services/api';
import { LiveRecorder, pickMime } from '../src/features/recording/capture';

const apiMock = vi.mocked(api);

class FakeRecorder {
  static types = ['audio/webm;codecs=opus', 'audio/webm'];
  static isTypeSupported(t: string) { return FakeRecorder.types.includes(t); }
  static last: FakeRecorder;
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(public stream: unknown, public options: Record<string, unknown>) { FakeRecorder.last = this; }
  start() { this.state = 'recording'; }
  pause() { this.state = 'paused'; }
  resume() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
  emit(text: string) { this.ondataavailable?.({ data: new Blob([text]) }); }
}

beforeEach(() => { apiMock.mockReset(); vi.stubGlobal('MediaRecorder', FakeRecorder); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const make = (statuses: unknown[] = []) => {
  const onStatus = vi.fn((...a: unknown[]) => statuses.push(a));
  const rec = new LiveRecorder({} as MediaStream, 'rec1', onStatus as never);
  return { rec, onStatus, fake: () => FakeRecorder.last };
};
const indexes = () => apiMock.mock.calls.map((c) => Number(String(c[0]).split('index=')[1]));

describe('choix du format', () => {
  it('préfère WebM/Opus, retombe sur le suivant, puis sur le défaut du navigateur', () => {
    expect(pickMime()).toBe('audio/webm;codecs=opus');
    FakeRecorder.types = ['audio/webm'];
    expect(pickMime()).toBe('audio/webm');
    FakeRecorder.types = [];
    expect(pickMime()).toBe('');
    FakeRecorder.types = ['audio/webm;codecs=opus', 'audio/webm'];
  });
});

describe('sauvegarde progressive pendant l’enregistrement', () => {
  it('envoie chaque morceau dans l’ordre avec son numéro et termine quand tout est reçu', async () => {
    apiMock.mockResolvedValue({ received: 1 } as never);
    const { rec, fake } = make();
    rec.start();
    fake().emit('aaa'); fake().emit('bbb'); fake().emit('ccc');
    const stop = rec.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stop;
    expect(indexes()).toEqual([0, 1, 2]);
    expect(rec.uploaded).toBe(3);
  });

  it('ignore les morceaux vides', async () => {
    apiMock.mockResolvedValue({ received: 1 } as never);
    const { rec, fake } = make();
    rec.start();
    fake().emit('');
    fake().emit('x');
    const stop = rec.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stop;
    expect(indexes()).toEqual([0]);
  });

  it('pause et reprise ne s’appliquent que dans le bon état', () => {
    const { rec, fake } = make();
    rec.pause(); // pas démarré : sans effet
    expect(fake().state).toBe('inactive');
    rec.start();
    rec.pause();
    expect(rec.state).toBe('paused');
    rec.resume();
    expect(rec.state).toBe('recording');
  });
});

describe('perte de connexion : aucun morceau n’est jamais perdu', () => {
  it('réessaie le morceau en échec avec une attente croissante, puis envoie la suite dans l’ordre', async () => {
    let fails = 2;
    apiMock.mockImplementation((async (path: string) => {
      if (String(path).includes('index=0') && fails-- > 0) throw new TypeError('Failed to fetch');
      return { received: 1 };
    }) as never);
    const statuses: unknown[] = [];
    const { rec, fake } = make(statuses);
    rec.start();
    fake().emit('a'); fake().emit('b');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rec.status).toBe('retrying');
    await vi.advanceTimersByTimeAsync(10_000);
    const stop = rec.stop();
    await vi.advanceTimersByTimeAsync(500);
    await stop;
    expect(indexes().filter((i, k, a) => k === 0 || i !== a[k - 1])).toEqual([0, 1]); // index 0 réessayé, puis 1
    expect(rec.uploaded).toBe(2);
    expect(statuses.some((s) => (s as unknown[])[0] === 'retrying')).toBe(true);
    expect(rec.status).toBe('connected');
  });

  it('REFUS DU SERVEUR : stop() échoue, le morceau reste en attente, et « Relancer l’envoi » (stop de nouveau) le renvoie', async () => {
    let refuse = true;
    apiMock.mockImplementation((async () => {
      if (refuse) throw new ApiError(409, 'Segment manquant', 'CHUNK_GAP');
      return { received: 1 };
    }) as never);
    const { rec, fake } = make();
    rec.start();
    fake().emit('precieux');
    const first = rec.stop();
    const rejected = expect(first).rejects.toThrow('Le serveur a refusé');
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
    expect(rec.status).toBe('offline');
    expect(rec.uploaded).toBe(0);

    refuse = false; // le problème est résolu : le bouton « Relancer l'envoi » rappelle stop()
    const second = rec.stop();
    await vi.advanceTimersByTimeAsync(500);
    await second;
    expect(rec.uploaded).toBe(1); // le morceau n'a jamais été perdu
    expect(rec.status).toBe('connected');
  });

  it('relancer plusieurs fois de suite reste sûr (pas de doublon d’envoi)', async () => {
    apiMock.mockResolvedValue({ received: 1 } as never);
    const { rec, fake } = make();
    rec.start();
    fake().emit('a');
    for (let i = 0; i < 3; i++) {
      const s = rec.stop();
      await vi.advanceTimersByTimeAsync(500);
      await s;
    }
    expect(indexes()).toEqual([0]);
  });
});
