import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { defineWebScenario } from '../../../../playwright.shared';

const shared = defineWebScenario(path.resolve(__dirname, '..'), { basic: true });
export default defineConfig({
  ...shared,
  workers: 1,
  retries: 0,
  fullyParallel: false,
  timeout: 120_000,
  projects: [{ name: 'di-plus-admin-chromium', testMatch: '**/e2e/*.spec.ts' }],
  use: {
    ...shared.use, channel: 'msedge', actionTimeout: 12_000, navigationTimeout: 30_000,
    launchOptions: { args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server'] },
  },
});
