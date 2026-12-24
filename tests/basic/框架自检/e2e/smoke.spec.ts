/** @author lzl */
import { test, expect } from '@playwright/test';

test('框架自检：浏览器显示页面并响应点击', async ({ page }) => {
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: '框架自检', phase: 'before', input: { button: '开始' }, resources: [],
  }));
  await page.setContent(`
    <html lang="zh-CN"><head><title>自动化测试自检</title></head>
    <body><button onclick="document.querySelector('[role=status]').textContent='已完成'">开始</button>
    <p role="status">等待操作</p></body></html>
  `);
  await expect(page).toHaveTitle('自动化测试自检');
  await page.getByRole('button', { name: '开始' }).click();
  const actual = await page.getByRole('status').textContent();
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: '框架自检', phase: 'actual', actual: { status: actual },
  }));
  await expect(page.getByRole('status')).toHaveText('已完成');
});
