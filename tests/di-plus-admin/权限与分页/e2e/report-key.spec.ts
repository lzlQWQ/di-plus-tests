import { test } from '@playwright/test';
import { checkReport } from './report-key-run';

test('RK-210 跟单配码或物料仓月结的原行键、汇总边界及空备注复查', async ({ browser }, info) => {
  await checkReport(browser, info, false);
});

test('RK-210C 成本盘点物料账簿、批次归属、来源投影与空备注复查', async ({ browser }, info) => {
  await checkReport(browser, info, true);
});
