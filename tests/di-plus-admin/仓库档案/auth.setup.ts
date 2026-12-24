/** @author lzl */
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { scenarioRunDir } from '../../../playwright.shared';

test('登录并核对仓库档案权限入口', async ({ page }) => {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'before',
        account: '配置测试账号',
        input: '管理端登录并校验仓库档案菜单权限',
      }),
  );
  await page.goto(process.env.BASE_URL!);
  await page.getByPlaceholder('请输入用户名').fill(process.env.E2E_USERNAME!);
  await page.locator('input[type=password]').fill(process.env.E2E_PASSWORD!);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/admin/login') && r.request().method() === 'POST', { timeout: 30000 }),
    page.getByRole('button', { name: /登\s*录/ }).click(),
  ]);
  const body = await res.json();
  const menus: Array<{ menuNo?: string; path?: string }> = body?.data?.menuList ?? [];
  const required = ['BASIC_WAREHOUSE'];
  const present = required.filter((no) => menus.some((m) => m.menuNo === no));
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'actual',
        actual: { http: res.status(), code: body.code, presentMenus: present, administrator: body.data?.administratorFlag },
      }),
  );
  expect(body.code).toBe(0);
  expect(present).toEqual(required);
  await page.waitForURL('**/#/home');
  await page.context().storageState({ path: path.join(scenarioRunDir(__dirname), 'auth.json') });
});
