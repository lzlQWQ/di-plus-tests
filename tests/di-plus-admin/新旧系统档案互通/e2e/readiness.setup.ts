/** @author lzl */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { readFileSync } from 'node:fs';
import { checkDatabases, matchesTestCustomers } from './dbx';

test('核对配对库、开放应用、双向作业和迪加客户查询权限', async ({ baseURL, browser }) => {
  const log = (stepId: string, phase: 'before' | 'actual', value: object) =>
    console.info('[TEST_CONTEXT] ' + JSON.stringify({ caseId: 'SYNC-SETUP', stepId, phase,
      account: '迪加配置测试账号', [phase === 'before' ? 'input' : 'actual']: value }));

  log('环境', 'before', { diPlus: '迪加测试库/di_plus_coop_qa', yizhi: '衣智测试库/cy', tenant: 171 });
  const databases = await checkDatabases();
  const jobs = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'jobs.ps1')], { encoding: 'utf8', timeout: 30_000 }));
  const login = baseURL && URL.canParse(baseURL) ? new URL(baseURL) : null;
  const site = readFileSync(path.resolve(__dirname, '../../../../../di-plus-server/迪加系统测试环境.md'), 'utf8')
    .split('## 测试服')[1] ?? '';
  const configured = login?.href === 'http://192.168.1.243:30082/#/login' && site.includes('<' + login.origin + '/>');
  const account = site.match(/^- 账号：\x60([^\x60\r\n]+)\x60/m)?.[1];
  const password = site.match(/^- 密码：\x60([^\x60\r\n]+)\x60/m)?.[1];
  const accountReady = !!(account && password);
  log('环境', 'actual', { databases, jobs, configured, accountReady });
  expect.soft(databases.diPlusTables, '迪加同步表数量').toBe(3);
  expect.soft(databases.customerCodeColumns, '迪加客户编码及有效编码列须为 255 位').toBe(2);
  expect.soft(databases.yizhiTables, '衣智同步表数量').toBe(2);
  expect.soft(jobs.diPlus, '迪加→衣智增量作业数量').toBe(1);
  expect.soft(jobs.yizhi, '衣智→迪加增量作业数量').toBe(1);
  expect.soft(databases.authorizedApps, '同一可写应用须有接收变更、查询回执、新增客户、客户启停权限').toBeGreaterThan(0);
  expect(configured, 'ARCHIVE_TEST_URL 须与迪加测试服地址一致').toBe(true);
  if (!login || !account || !password) throw new Error('缺少迪加测试服地址或测试账号');

  log('登录', 'before', { page: '迪加测试登录页', permission: '客户档案查询' });
  const page = await browser.newPage();
  try {
    await page.goto(login.href);
    expect(new URL(page.url()).origin).toBe(login.origin);
    await page.getByPlaceholder('请输入用户名').fill(account);
    await page.locator('input[type=password]').fill(password);
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/admin/login' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /登\s*录/ }).click(),
    ]);
    const { code } = await response.json();
    log('登录', 'actual', { http: response.status(), code });
    expect([response.status(), code]).toEqual([200, 0]);
    await page.waitForURL('**/#/home');
    await expect(page.getByText('客户档案', { exact: true }).first()).toBeAttached();
    log('客户列表', 'before', { route: '/#/business/customer/list' });
    const [list] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/admin/customer/page'),
      page.goto(new URL('/#/business/customer/list', login).href),
    ]);
    const body = await list.json();
    log('客户列表', 'actual', { http: list.status(), code: body.code, total: body.data?.total });
    expect([list.status(), body.code]).toEqual([200, 0]);
    await expect(page.getByPlaceholder('客户编码', { exact: true })).toBeEditable();
    const ids = body.data.list.slice(0, 3).map((row: { id: string }) => row.id);
    log('核对迪加环境', 'before', { sampleCount: ids.length });
    const matched = await matchesTestCustomers(ids);
    log('核对迪加环境', 'actual', { matched });
    expect(matched, '未能从当前可见客户核实迪加测试库，请核对测试地址和账号范围').toBe(true);
    if (test.info().errors.length) return;
    await page.context().storageState({ path: path.join(scenarioRunDir(path.resolve(__dirname, '..')), 'auth.json') });
  } finally {
    await page.context().close();
  }
});
