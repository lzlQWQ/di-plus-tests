/** @author lzl */
import { test, expect } from '@playwright/test';

test('E2E-001 业务入口返回成功并显示预期内容', async ({ page }) => {
  test.skip(!process.env.BASE_URL, '尚未配置 BASE_URL，当前仅完成框架初始化。');
  if (process.env.AUTH_ENABLED === 'true' && !process.env.APP_READY_SELECTOR) {
    throw new Error('认证业务测试必须配置 APP_READY_SELECTOR，以验证受保护页面。');
  }
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: 'E2E-001', phase: 'before',
    account: { alias: process.env.AUTH_ENABLED === 'true' ? '指定测试账号' : '匿名' },
    input: { path: process.env.APP_PATH || '/' }, resources: [],
  }));
  const response = await page.goto(process.env.APP_PATH || '/');
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: 'E2E-001', phase: 'actual', actual: { httpStatus: response?.status() ?? null },
  }));
  expect(response, '业务页面应返回导航响应').not.toBeNull();
  expect(response!.ok(), '业务页面应返回成功状态').toBeTruthy();
  await expect(page.locator(process.env.APP_READY_SELECTOR || 'body')).toBeVisible();
});
