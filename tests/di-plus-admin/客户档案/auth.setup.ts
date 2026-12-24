/** @author lzl */
import { test, expect } from '@playwright/test';
import { scenarioRunDir } from '../../../playwright.shared';
import path from 'node:path';

test('登录并核对客户档案权限入口', async ({ page }) => {
  console.info('[TEST_CONTEXT] ' + JSON.stringify({ phase: 'before', account: '配置测试账号', input: '管理端登录' }));
  await page.goto(process.env.BASE_URL!);
  await page.getByPlaceholder('请输入用户名').fill(process.env.E2E_USERNAME!);
  await page.locator('input[type=password]').fill(process.env.E2E_PASSWORD!);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/admin/login') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /登\s*录/ }).click(),
  ]);
  const { code } = await res.json();
  console.info('[TEST_CONTEXT] ' + JSON.stringify({ phase: 'actual', actual: { http: res.status(), code } }));
  expect(code).toBe(0);
  await page.waitForURL('**/#/home');
  await expect(page.getByText('客户档案', { exact: true }).first()).toBeAttached();
  await page.context().storageState({ path: path.join(scenarioRunDir(__dirname), 'auth.json') });
});

