import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, expect } from 'vitest';
import { cleanup } from '@testing-library/react';

expect.extend(matchers);

// jsdom n'implémente pas matchMedia (thème sombre, animations réduites) : simulation minimale.
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  }) as MediaQueryList;
}

// Nettoie le DOM et le stockage local entre deux tests (jsdom est partagé dans un même fichier).
afterEach(() => {
  cleanup();
  try { localStorage.clear(); sessionStorage.clear(); } catch { /* indisponible */ }
});
