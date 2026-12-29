/** @author lzl */
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { scenarioRunDir } from '../../../playwright.shared';

test('登录并核对排产档案全链路权限入口', async ({ page }) => {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'before',
        account: '配置测试账号',
        input: '管理端登录并校验排产档案三页、加工厂档案与生产订单菜单及关键操作权限',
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
  const menus: Array<{ menuNo?: string; webPerms?: string | null }> = body?.data?.menuList ?? [];
  const requiredMenus = ['APS_NODE', 'APS_WORKFLOW', 'APS_PERIOD', 'PARTNER_FACTORY', 'PRODUCTION_ORDER'];
  const presentMenus = requiredMenus.filter((no) => menus.some((m) => m.menuNo === no));
  const perms = new Set(
    menus
      .flatMap((m) => String(m.webPerms ?? '').split(','))
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const requiredPerms = [
    'aps:node:query',
    'aps:node:add',
    'aps:node:update',
    'aps:node:delete',
    'aps:node:sort',
    'aps:workflow:query',
    'aps:workflow:add',
    'aps:workflow:rowAdd',
    'aps:workflow:calcDefault',
    'aps:period:query',
    'aps:period:add',
    'aps:period:enable',
    'aps:period:disable',
    'partner:factory:query',
    'partner:factory:create',
    'order:productionorder:query',
    'order:productionorder:apsSelect',
    'order:productionorder:milestonePreview',
  ];
  const missingPerms = requiredPerms.filter((p) => !perms.has(p));
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'actual',
        actual: {
          http: res.status(),
          code: body.code,
          presentMenus,
          missingPerms,
        },
      }),
  );
  expect(body.code).toBe(0);
  expect(presentMenus).toEqual(requiredMenus);
  expect(missingPerms).toEqual([]);
  await page.waitForURL('**/#/home', { timeout: 20000 });
  await page.context().storageState({ path: path.join(scenarioRunDir(__dirname), 'auth.json') });
});
