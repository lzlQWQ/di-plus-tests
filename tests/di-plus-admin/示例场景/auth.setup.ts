/** @author lzl */
import { test as setup, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { scenarioRunDir } from '../../../playwright.shared';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`启用认证前必须配置 ${name}。`);
  return value;
}

setup('登录并保存本轮浏览器状态', async ({ page, context }) => {
  const baseURL = required('BASE_URL');
  const username = required('E2E_USERNAME');
  const password = required('E2E_PASSWORD');
  const usernameSelector = required('USERNAME_SELECTOR');
  const passwordSelector = required('PASSWORD_SELECTOR');
  const submitSelector = required('SUBMIT_SELECTOR');
  const successSelector = required('AUTH_SUCCESS_SELECTOR');
  await page.goto(new URL(process.env.LOGIN_PATH || '/login', baseURL).href);
  await page.locator(usernameSelector).fill(username);
  await page.locator(passwordSelector).fill(password);
  await page.locator(submitSelector).click();
  await expect(page.locator(successSelector)).toBeVisible({ timeout: 30_000 });
  const state = path.join(scenarioRunDir(__dirname), 'auth.json');
  await mkdir(path.dirname(state), { recursive: true });
  await context.storageState({ path: state });
});
