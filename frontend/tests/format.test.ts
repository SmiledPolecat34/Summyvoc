import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatPosition, formatTimestamp, isPredictablePassword, normalizeForSearch, passwordSchema, createReportSchema, folderSchema } from '@summyvoc/shared';
import { ApiError } from '../src/services/api';
import { errMsg, fmtClock, fmtDate, fmtDuration, fmtIn, fmtLength, fmtPos } from '../src/hooks/core';
import { fmtBytes } from '../src/features/storage/storage';

afterEach(() => vi.useRealTimers());

describe('horloge et durées', () => {
  it.each([[0, '0:00'], [5, '0:05'], [59.9, '0:59'], [60, '1:00'], [3599, '59:59'], [3600, '1:00:00'], [3725, '1:02:05'], [-4, '0:00']])('fmtClock(%s) = %s', (s, out) => expect(fmtClock(s)).toBe(out));
  it.each([[0, '0 min 00 s'], [39, '0 min 39 s'], [125, '2 min 05 s'], [3600, '1 h 00'], [4080, '1 h 08']])('fmtDuration(%s) = %s', (s, out) => expect(fmtDuration(s)).toBe(out));
});

describe('repères dans la source (audio ou document)', () => {
  it('horloge pour un enregistrement, numéro de page pour un document', () => {
    expect(fmtPos(75, false)).toBe('1:15');
    expect(fmtPos(75)).toBe('1:15');
    expect(fmtPos(7, true)).toBe('p. 7');
    expect(fmtPos(0, true)).toBe('p. 1'); // jamais « p. 0 »
    expect(fmtPos(2.6, true)).toBe('p. 3');
    expect(formatPosition(7, true)).toBe('p. 7');
    expect(formatPosition(3725, false)).toBe(formatTimestamp(3725));
  });

  it('longueur : durée d’un enregistrement ou nombre de pages d’un document', () => {
    expect(fmtLength({ source: 'IMPORT', durationSec: 125 })).toBe('2 min 05 s');
    expect(fmtLength({ source: 'DOCUMENT', durationSec: 0, metadata: { pages: 1 } })).toBe('1 page');
    expect(fmtLength({ source: 'DOCUMENT', durationSec: 0, metadata: { pages: 12 } })).toBe('12 pages');
    expect(fmtLength({ source: 'DOCUMENT', durationSec: 0 })).toBe('? pages');
  });
});

describe('délais relatifs', () => {
  it('imminent, secondes, minutes, heures ; durée inconnue', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect(fmtIn(null)).toBe('durée indéterminée');
    expect(fmtIn(undefined)).toBe('durée indéterminée');
    expect(fmtIn(at(5_000))).toBe('imminente');
    expect(fmtIn(at(25_000))).toBe('dans 25 s');
    expect(fmtIn(at(45_000))).toBe('dans 1 min');
    expect(fmtIn(at(4 * 60_000))).toBe('dans 4 min');
    expect(fmtIn(at(65 * 60_000))).toBe('dans 1 h 05');
  });

  it('date en français', () => {
    expect(fmtDate('2026-11-29T12:00:00Z')).toMatch(/29 nov\.? 2026/);
  });
});

describe('tailles de stockage', () => {
  it.each([[0, '0 o'], [512, '512 o'], [1024, '1,00 Ko'], [1536, '1,50 Ko'], [260 * 1024, '260 Ko'], [1024 * 1024, '1,00 Mo'], [100 * 1024 * 1024, '100 Mo'], [1.5 * 1024 ** 3, '1,50 Go'], [10 * 1024 ** 4, '10240 Go']])('fmtBytes(%s) = %s', (n, out) => expect(fmtBytes(n)).toBe(out));
});

describe('messages d’erreur lisibles', () => {
  it('ajoute la raison précise d’une validation française', () => {
    const e = new ApiError(400, 'Données invalides', 'BAD_REQUEST', [{ path: 'newPassword', message: 'Doit contenir majuscule, minuscule et chiffre' }]);
    expect(errMsg(e)).toBe('Données invalides : Doit contenir majuscule, minuscule et chiffre');
  });

  it('ignore les messages techniques anglais de la bibliothèque de validation', () => {
    for (const m of ['Invalid input', 'Too small: expected string', 'Required', 'Expected string, received number', 'String must contain at least 1']) {
      expect(errMsg(new ApiError(400, 'Données invalides', 'BAD_REQUEST', [{ message: m }])), m).toBe('Données invalides');
    }
  });

  it('erreurs sans détails, erreurs JavaScript et valeurs inattendues', () => {
    expect(errMsg(new ApiError(401, 'Identifiants invalides'))).toBe('Identifiants invalides');
    expect(errMsg(new Error('boom'))).toBe('boom');
    expect(errMsg('texte')).toBe('Erreur inattendue');
    expect(errMsg(null)).toBe('Erreur inattendue');
    expect(errMsg(new ApiError(400, 'x', 'C', 'pas-un-tableau'))).toBe('x');
    expect(errMsg(new ApiError(400, 'x', 'C', [{ message: 42 }, null as never]))).toBe('x');
  });
});

describe('règles partagées client/serveur', () => {
  it('normalisation de recherche : accents et casse retirés, longueur conservée', () => {
    expect(normalizeForSearch('Éléphant Œuf À Noël')).toBe('elephant œuf a noel');
    expect(normalizeForSearch('Éléphant').length).toBe('Éléphant'.length);
    expect(normalizeForSearch('')).toBe('');
  });

  it('mot de passe : complexité, longueur et suites prévisibles', () => {
    const ok = (p: string) => passwordSchema.safeParse(p).success;
    expect(ok('Vert-Lumineux-42')).toBe(true);
    expect(ok('court1A')).toBe(false);
    expect(ok('sansmajuscule12345')).toBe(false);
    expect(ok('SANSMINUSCULE12345')).toBe(false);
    expect(ok('SansChiffreIci-Vraiment')).toBe(false);
    expect(ok('A1' + 'b'.repeat(250))).toBe(false); // trop long
    for (const weak of ['Qwertyuiop12w', 'Azertyuiop12W', 'MonPassword2026', 'Abcdefghij12', 'Bbbbbbbbbb1A']) expect(isPredictablePassword(weak), weak).toBe(true);
    expect(isPredictablePassword('Tr0ubadour&Pelican')).toBe(false);
  });

  it('signalement : type connu et message de 10 à 3000 caractères (espaces retirés)', () => {
    const r = (b: object) => createReportSchema.safeParse(b);
    expect(r({ type: 'BUG', message: '   Un message assez long.   ' }).success).toBe(true);
    expect(r({ type: 'BUG', message: '  court  ' }).success).toBe(false);
    expect(r({ type: 'BUG', message: 'x'.repeat(3001) }).success).toBe(false);
    expect(r({ type: 'PIRATAGE', message: 'Un message assez long.' }).success).toBe(false);
  });

  it('dossier : nom 1-80, couleur hexadécimale à 6 chiffres', () => {
    expect(folderSchema.safeParse({ name: 'Droit' }).data?.color).toBe('#64748b');
    for (const bad of [{ name: '' }, { name: 'x'.repeat(81) }, { name: 'a', color: 'red' }, { name: 'a', color: '#fff' }]) expect(folderSchema.safeParse(bad).success).toBe(false);
  });
});
