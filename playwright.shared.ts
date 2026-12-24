/** @author lzl */
import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '.env'), quiet: true });

export function scenarioRunDir(scenarioDir: string): string {
  const temp = path.resolve(scenarioDir, 'temp');
  const configured = process.env.TEST_RUN_DIR;
  if (configured && !path.isAbsolute(configured)) throw new Error('TEST_RUN_DIR 必须为本轮绝对路径。');
  const runDir = configured || path.join(temp, 'attempt-01');
  const relative = path.relative(temp, runDir);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('TEST_RUN_DIR 必须位于当前场景的 temp/ 子目录内。');
  }
  // 拒绝现有目录链接，防止临时输出落到场景之外。
  let current = temp;
  for (const part of ['', ...relative.split(path.sep)]) {
    if (part) current = path.join(current, part);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new Error('临时输出路径不能经过符号链接或 Junction。');
    }
  }
  return runDir;
}

const browsers = [
  ['chromium', 'Desktop Chrome'],
  ['firefox', 'Desktop Firefox'],
  ['webkit', 'Desktop Safari'],
] as const;

export function defineWebScenario(scenarioDir: string, options: { basic?: boolean } = {}) {
  const runDir = scenarioRunDir(scenarioDir);
  const authenticated = !options.basic && process.env.AUTH_ENABLED === 'true';
  const storageState = path.join(runDir, 'auth.json');
  return defineConfig({
    testDir: scenarioDir,
    testIgnore: path.join(scenarioDir, 'temp', '**').replaceAll(path.sep, '/'),
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 1 : undefined,
    reporter: [['list'], ['json', { outputFile: path.join(runDir, 'results.json') }]],
    outputDir: path.join(runDir, 'output'),
    use: {
      headless: true,
      baseURL: process.env.BASE_URL || undefined,
      trace: 'off',
      screenshot: 'off',
      video: 'off',
    },
    projects: [
      ...(authenticated ? [{
        name: 'di-plus-admin-auth',
        testMatch: '**/auth.setup.ts',
        use: { ...devices['Desktop Chrome'] },
      }] : []),
      ...browsers.map(([browser, device]) => ({
        name: options.basic ? browser : `di-plus-admin-${browser}`,
        testMatch: '**/e2e/**/*.spec.ts',
        dependencies: authenticated ? ['di-plus-admin-auth'] : [],
        use: { ...devices[device], ...(authenticated ? { storageState } : {}) },
      })),
    ],
  });
}
