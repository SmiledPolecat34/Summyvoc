import { describe, expect, it } from 'vitest';
import { QuotaDeferred } from '../src/modules/ai/limiter.js';

describe('message de pause quota', () => {
  it('affiche l’heure de reprise à l’heure de Paris, pas à l’heure (UTC) du serveur', () => {
    // 15:40 UTC = 16:40 à Paris en hiver, 17:40 en été.
    expect(new QuotaDeferred(new Date('2026-11-30T15:40:00Z'), 'Audio / heure (s)').message).toBe('Quota IA atteint (Audio / heure (s)) : reprise vers 16:40');
    expect(new QuotaDeferred(new Date('2026-07-15T15:40:00Z'), 'Audio / heure (s)').message).toContain('reprise vers 17:40');
  });
});
