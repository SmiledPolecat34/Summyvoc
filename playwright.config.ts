import { defineConfig } from '@playwright/test';

export const E2E = {
  port: 3100,
  dbPort: Number(process.env.E2E_DB_PORT ?? 54332),
  adminEmail: 'e2e-admin@example.test',
  adminPassword: 'E2e-Admin-Passw0rd!',
};
const db = `postgresql://postgres:postgres@localhost:${E2E.dbPort}/summyvoc`;

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${E2E.port}`,
    // Uses the installed Edge by default (no browser download); CI sets E2E_CHANNEL=chromium after `playwright install`.
    channel: process.env.E2E_CHANNEL === 'chromium' ? undefined : (process.env.E2E_CHANNEL ?? 'msedge'),
    acceptDownloads: true,
    locale: 'fr-FR',
    trace: 'retain-on-failure',
  },
  webServer: [
    { command: `node -e "require('fs').rmSync('.pg-dev-${E2E.dbPort}',{recursive:true,force:true})" && node backend/scripts/dev-db.mjs ${E2E.dbPort}`, port: E2E.dbPort, timeout: 120_000, reuseExistingServer: false },
    { command: 'node tests/e2e/fake-groq.mjs', port: 3199, reuseExistingServer: false },
    {
      command: 'npx prisma migrate deploy --schema backend/prisma/schema.prisma && npx tsx backend/src/server.ts',
      url: `http://localhost:${E2E.port}/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: 'pipe',
      env: {
        NODE_ENV: 'production', PORT: String(E2E.port), APP_URL: `http://localhost:${E2E.port}`,
        DATABASE_URL: db, DIRECT_URL: db,
        SESSION_SECRET: 'e2e-session-secret-e2e-session-secret-1234', ENCRYPTION_KEY: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        ADMIN_EMAIL: E2E.adminEmail, ADMIN_PASSWORD: E2E.adminPassword,
        GROQ_API_KEY: 'gsk_fake_for_e2e', GROQ_BASE_URL: 'http://localhost:3199/openai/v1',
        TMP_DIR: '.tmp-e2e',
      },
    },
  ],
});
