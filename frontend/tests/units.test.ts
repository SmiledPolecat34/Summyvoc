import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasAnswers, hideAnswers } from '../src/features/documents/answers';
import { diffLines } from '../src/features/documents/VersionsTab';
import { fmtClock, fmtDuration } from '../src/hooks/core';
import { capabilities, CaptureError, openCapture, pickMime, readLevel } from '../src/features/recording/capture';

afterEach(() => vi.unstubAllGlobals());

describe('formatage', () => {
  it('horloge et durée', () => {
    expect(fmtClock(5)).toBe('0:05');
    expect(fmtClock(65)).toBe('1:05');
    expect(fmtClock(3725)).toBe('1:02:05');
    expect(fmtDuration(125)).toBe('2 min 05 s');
  });
});

describe('comparaison de versions', () => {
  it('marque les lignes ajoutées et supprimées', () => {
    const d = diffLines('a\nb\nc', 'a\nc\nd');
    expect(d.filter((l) => l.t === 'del').map((l) => l.s)).toEqual(['b']);
    expect(d.filter((l) => l.t === 'add').map((l) => l.s)).toEqual(['d']);
    expect(d.filter((l) => l.t === 'same').map((l) => l.s)).toEqual(['a', 'c']);
  });
});

describe('capture audio : vérification des capacités réelles', () => {
  it('refuse hors contexte sécurisé avec un message explicite', async () => {
    vi.stubGlobal('isSecureContext', false);
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    await expect(openCapture('MICROPHONE', undefined)).rejects.toThrow(/non sécurisé/i);
  });

  it('signale un navigateur sans getDisplayMedia pour le son système', async () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    vi.stubGlobal('navigator', { userAgent: 'Firefox', mediaDevices: { getUserMedia: vi.fn() } });
    expect(capabilities().display).toBe(false);
    await expect(openCapture('SYSTEM', undefined)).rejects.toBeInstanceOf(CaptureError);
  });

  it('explique l’absence de piste audio quand la source partagée n’en fournit pas', async () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
    const stop = vi.fn();
    const video = { stop, getSettings: () => ({ displaySurface: 'window' }) };
    const stream = { getVideoTracks: () => [video], getAudioTracks: () => [], getTracks: () => [video] };
    vi.stubGlobal('navigator', { userAgent: 'Chrome/130 Edg/130 Windows', mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(stream), getUserMedia: vi.fn() } });
    vi.stubGlobal('AudioContext', class { createMediaStreamDestination() { return { stream: {} }; } createAnalyser() { return { connect() {} }; } createGain() { return { connect() {} }; } close() { return Promise.resolve(); } });
    await expect(openCapture('SYSTEM', undefined)).rejects.toThrow(/Aucun son reçu.*fenêtre/);
    expect(stop).toHaveBeenCalled(); // the video track is released immediately: no image is ever kept
  });

  it('choisit un format d’enregistrement pris en charge', () => {
    vi.stubGlobal('MediaRecorder', class { static isTypeSupported(m: string) { return m === 'audio/webm'; } });
    expect(pickMime()).toBe('audio/webm');
  });

  it('calcule un niveau RMS nul pour le silence et positif pour un signal', () => {
    const silent = { getByteTimeDomainData: (b: Uint8Array) => b.fill(128) } as unknown as AnalyserNode;
    const loud = { getByteTimeDomainData: (b: Uint8Array) => b.forEach((_, i) => (b[i] = i % 2 ? 255 : 0)) } as unknown as AnalyserNode;
    const buf = new Uint8Array(new ArrayBuffer(256));
    expect(readLevel(silent, buf)).toBe(0);
    expect(readLevel(loud, buf)).toBeGreaterThan(0.9);
  });
});

describe('fiches : corrigés des questions', () => {
  const md = '## Questions d\'examen avec corrigés\n\n**Question 1.** Qu\'est-ce que la bêta ?\n\n> **Corrigé :** Une version de test lancée en mars [00:01:02].\n\n**Question 2.** Qui embauche-t-on ?\n\n> **Corrigé :** Un designer [00:02:10].\n\n## Suite\nTexte.';
  it('détecte et masque uniquement les corrigés, en gardant les questions et le reste', () => {
    expect(hasAnswers(md)).toBe(true);
    expect(hasAnswers('## Rien\nTexte')).toBe(false);
    const hidden = hideAnswers(md);
    expect(hidden).toContain('**Question 1.**');
    expect(hidden).toContain('**Question 2.**');
    expect(hidden).toContain('## Suite');
    expect(hidden).not.toContain('Une version de test');
    expect(hidden).not.toContain('Un designer');
    expect(hidden.match(/Corrigé masqué/g)).toHaveLength(2);
  });
});
