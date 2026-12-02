import { defineConfig } from '@playwright/test';

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;

export default defineConfig({
  testDir: 'tests',
  testMatch: /e2e\.spec\.js/,
  timeout: 30_000,
  workers: 2,
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, proxy, trace: 'off' },
  webServer: { command: 'node tests/serve.mjs 4173', url: 'http://localhost:4173', reuseExistingServer: true },
});
