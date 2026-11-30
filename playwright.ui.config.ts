import { defineConfig } from '@playwright/test';

// Visual/layout checks use the real frontend with intercepted API responses, without a database or production access.
export default defineConfig({
  testDir: './tests/ui', workers: 1, retries: 0,
  use: { baseURL: 'http://127.0.0.1:5179', channel: 'msedge', locale: 'fr-FR', trace: 'retain-on-failure' },
  webServer: { command: 'npm run dev -w frontend -- --host 127.0.0.1 --port 5179 --strictPort', url: 'http://127.0.0.1:5179', reuseExistingServer: false, timeout: 60_000 },
});
