import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickTmpRoot } from '../src/modules/transcription/handler.js';

describe('dossier temporaire', () => {
  it('utilise TMP_DIR quand il est utilisable (chemin relatif résolu)', () => {
    const base = mkdtempSync(join(tmpdir(), 'sv-tmp-'));
    expect(pickTmpRoot(base)).toBe(join(base, 'summyvoc'));
    expect(pickTmpRoot('.pg-tmp-relatif-test')).toBe(join(resolve('.pg-tmp-relatif-test'), 'summyvoc'));
  });

  it('retombe sur le dossier temporaire du système quand TMP_DIR est inutilisable', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sv-tmp-')), 'fichier');
    writeFileSync(file, 'x'); // impossible de créer un dossier « sous » un fichier
    expect(pickTmpRoot(join(file, 'sous'))).toBe(join(tmpdir(), 'summyvoc'));
    expect(pickTmpRoot(undefined)).toBe(join(tmpdir(), 'summyvoc'));
  });
});
