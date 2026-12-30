/** @author lzl */
import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { defineWebScenario, scenarioRunDir } from '../../../../playwright.shared';

const scene = path.resolve(__dirname, '..');
const shared = defineWebScenario(scene);
const chrome = { ...devices['Desktop Chrome'], channel: 'chrome' };

export default defineConfig({
  ...shared,
  workers: 1,
  // 保存超时后先按本轮编码查两库，不能让 CI 自动再建一份。
  retries: 0,
  fullyParallel: false,
  timeout: 300_000,
  use: {
    ...shared.use, baseURL: process.env.ARCHIVE_TEST_URL,
    actionTimeout: 15_000, navigationTimeout: 25_000,
  },
  projects: [
    { name: 'archive-readiness', testMatch: '**/e2e/readiness.setup.ts', use: chrome },
    {
      name: 'di-plus-admin-chromium',
      dependencies: ['archive-readiness'],
      testMatch: '**/e2e/customer-sync.spec.ts',
      use: { ...chrome, storageState: path.join(scenarioRunDir(scene), 'auth.json') },
    },
  ],
});
