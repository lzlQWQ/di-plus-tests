/** @author lzl */
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { scenarioRunDir } from '../../../playwright.shared';

const REQUIRED_MENUS = [
  'PRODUCT_SUIT_PART',
  'PRODUCT_CRAFT',
  'PRODUCT_SIZE_PART',
  'PRODUCT_ITEM_ROUTE',
  'MATERIAL_OVERAGE_CONTROL',
];

const REQUIRED_FIELD_RESOURCES = [
  'productSuitPart',
  'productCraftCategory',
  'productCraft',
  'productSizePartCategory',
  'productSizePart',
  'productItemRoute',
  'materialControl',
];

test('登录并核对产品基础与款工艺路线权限入口', async ({ page }) => {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'before',
        account: '配置测试账号',
        input: '管理端登录并校验 5 个目标页面菜单、51 项操作权限及 7 套业务资源字段权限',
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
  const menus: Array<{ menuNo?: string; path?: string; webPerms?: string }> = body?.data?.menuList ?? [];
  const presentMenus = REQUIRED_MENUS.filter((no) => menus.some((m) => m.menuNo === no));
  const permCount = menus.filter(
    (m) =>
      typeof m.webPerms === 'string' &&
      /^(product:(suitPart|craft|craftCategory|sizePart|sizePartCategory|route)|material:control):/.test(m.webPerms),
  ).length;

  const fps: Array<{ resourceCode?: string; canView?: boolean; canEdit?: boolean }> = body?.data?.fieldPermissions ?? [];
  const fieldSummary: Record<string, { view: number; edit: number }> = {};
  for (const r of REQUIRED_FIELD_RESOURCES) {
    fieldSummary[r] = { view: 0, edit: 0 };
  }
  for (const f of fps) {
    if (f.resourceCode && f.resourceCode in fieldSummary) {
      if (f.canView) fieldSummary[f.resourceCode].view++;
      if (f.canEdit) fieldSummary[f.resourceCode].edit++;
    }
  }
  const missingFieldResources = REQUIRED_FIELD_RESOURCES.filter(
    (r) => fieldSummary[r].view === 0 || fieldSummary[r].edit === 0,
  );

  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: 'AUTH-SETUP',
        phase: 'actual',
        actual: {
          http: res.status(),
          code: body.code,
          presentMenus,
          matchedPermCount: permCount,
          administrator: body.data?.administratorFlag,
          fieldSummary,
          missingFieldResources,
        },
      }),
  );

  expect(body.code).toBe(0);
  expect(presentMenus).toEqual(REQUIRED_MENUS);
  expect(permCount).toBeGreaterThanOrEqual(51);
  expect(
    missingFieldResources,
    `测试账号缺少以下业务资源的字段查看或修改授权，请先在系统管理中为对应角色/账号授权后再重跑：${missingFieldResources.join(', ')}`,
  ).toEqual([]);

  await page.waitForURL('**/#/home');
  await page.context().storageState({ path: path.join(scenarioRunDir(__dirname), 'auth.json') });
});
