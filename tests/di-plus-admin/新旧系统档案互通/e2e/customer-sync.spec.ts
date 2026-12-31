/** @author lzl */
import { test, expect, errors, type Page, type Response } from '@playwright/test';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { customer, matchesTestCustomers } from './dbx';

const site = 'http://192.168.1.243:30085/smagar/mes/index.html';
const tenantCode = '8809b799-3c68-42d0-b689-471ab723da3a';
// 默认本人登录；仅在明确授权的测试进程中启用本机测试账号。
const automatic = process.env.ARCHIVE_YIZHI_AUTO_LOGIN === '1';
type Sample = { code: string; name: string };
type Side = 'diPlus' | 'yizhi';

function log(stepId: string, phase: 'before' | 'actual' | 'resource', data: object) {
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: test.info().title.split(' ')[0], stepId, phase,
    account: { diPlus: '配置测试账号', yizhiTenant: 171 },
    [phase === 'before' ? 'input' : phase === 'resource' ? 'resources' : 'actual']: data,
  }));
}

async function sample(source: Side) {
  const pick = (s: string) => s[randomInt(s.length)];
  const city = ['宁波', '苏州', '杭州', '绍兴', '嘉兴'][randomInt(5)];
  const name = city + pick('云青澜禾清锦素霁晨江松') + pick('岚溪桐羽绮雅和月宁兰栖') +
    pick('阁坊轩集堂庭') + '服饰有限公司';
  const code = (source === 'diPlus' ? '00Di' : '00Yi') + randomBytes(6).toString('hex');
  log('核对新样本', 'before', { source, code, name });
  const diPlus = await customer('diPlus', code, name);
  const yizhi = await customer('yizhi', code, name);
  log('核对新样本', 'actual', { diPlus: diPlus.length, yizhi: yizhi.length });
  expect([diPlus.length, yizhi.length], '有同码或同名客户，停止本例').toEqual([0, 0]);
  return { code, name };
}

async function saved(source: Side, r: Response, s: Sample) {
  const result = await r.json();
  const id = source === 'diPlus' ? result.data : result.data?.id;
  const success = r.status() === 200 && result.code === 0;
  if (success && id != null) log('新建', 'resource', { ...s, source, id, status: '保存成功' });
  log('新建', 'actual', { http: r.status(), code: result.code, source, id: success ? id : undefined });
  expect([r.status(), result.code]).toEqual([200, 0]);
  if (typeof id === 'number') expect(Number.isSafeInteger(id)).toBe(true);
  expect(String(id)).toMatch(/^[1-9]\d*$/);
  log('核对建档库', 'before', { source, ...s });
  const rows = await customer(source, s.code, s.name);
  log('核对建档库', 'actual', { count: rows.length, rows });
  expect(rows).toEqual([{ id: String(id), codeMatch: true, nameMatch: true, sourceId: null }]);
  return String(id);
}

async function received(target: Side, s: Sample, sourceId: string) {
  log('核对接收库', 'before', { target, ...s, sourceId, timeoutSeconds: 90 });
  let rows: Awaited<ReturnType<typeof customer>> = [];
  await expect.poll(async () => {
    rows = await customer(target, s.code, s.name);
    log('核对接收库', 'actual', { target, count: rows.length, rows });
    return rows.length;
  }, { timeout: 90_000, intervals: [1000, 2000, 5000], message: '未查到同步客户' }).toBeGreaterThan(0);
  expect(rows).toEqual([{ id: expect.stringMatching(/^[1-9]\d*$/), codeMatch: true, nameMatch: true, sourceId }]);
  log('核对接收库', 'resource', { ...s, target, id: rows[0].id, sourceId, status: '已接收' });
  return rows[0].id;
}

async function openDiPlus(p: Page) {
  const route = '/#/business/customer/list';
  log('进入迪加', 'before', { route });
  const [r] = await Promise.all([
    p.waitForResponse(r => new URL(r.url()).pathname === '/admin/customer/page'),
    p.goto(route),
  ]);
  const { code } = await r.json();
  log('进入迪加', 'actual', { http: r.status(), code });
  expect([r.status(), code]).toEqual([200, 0]);
  await expect(p.getByPlaceholder('客户编码', { exact: true })).toBeEditable();
}

async function searchDiPlus(p: Page, s: Sample, id?: string) {
  const step = id ? '迪加页面查收' : '迪加页面查重';
  log(step, 'before', { code: s.code });
  await p.getByPlaceholder('客户编码', { exact: true }).fill(s.code);
  const [r] = await Promise.all([
    p.waitForResponse(r => new URL(r.url()).pathname === '/admin/customer/page' &&
      new URL(r.url()).searchParams.get('code') === s.code),
    p.locator('.customer-archive-page .query-form button:visible').filter({ hasText: /^\s*查\s*询\s*$/ }).click(),
  ]);
  const result = await r.json();
  const data = result.data;
  const hits = data?.list?.map((row: Sample & { id: string }) => ({
    id: row.id, codeMatch: row.code === s.code, nameMatch: row.name === s.name,
  }));
  log(step, 'actual', { http: r.status(), code: result.code, total: data?.total, hits });
  expect([r.status(), result.code]).toEqual([200, 0]);
  expect(Number(data.total)).toBe(id ? 1 : 0);
  expect(hits).toEqual(id ? [{ id, codeMatch: true, nameMatch: true }] : []);
  const rows = p.locator('.customer-archive-page tr[data-row-key]');
  await expect(rows).toHaveCount(id ? 1 : 0);
  if (id) {
    const row = p.locator('tr[data-row-key="' + id + '"]');
    await expect(row.getByText(s.code, { exact: true }).first()).toBeVisible();
    await expect(row.getByText(s.name, { exact: true }).first()).toBeVisible();
    log(step, 'actual', { id, visible: [s.code, s.name] });
  }
}

test('E2E-001 迪加新建客户，衣智测试库收到同一份档案', async ({ page }) => {
  await openDiPlus(page);
  const s = await sample('diPlus');
  await searchDiPlus(page, s);
  log('新建', 'before', { ...s, source: 'diPlus', createWarehouse: false });
  await page.locator('.customer-archive-page .table-operate-block button:visible')
    .filter({ hasText: /^\s*新\s*建\s*$/ }).click();
  const form = page.locator('.customer-form:visible');
  await form.getByPlaceholder('留空由系统自动生成 CU 编号').fill(s.code);
  await form.getByPlaceholder('请输入客户名称（必填）').fill(s.name);
  const warehouse = form.getByRole('checkbox', { name: '本次保存时自动创建成品仓' });
  if (await warehouse.isVisible()) await expect(warehouse).not.toBeChecked();
  const [r] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/admin/customer' && r.request().method() === 'POST'),
    page.locator('.customer-form-footer button[data-design-button="保存"]:visible').click(),
  ]);
  const id = await saved('diPlus', r, s);
  await expect(form).toBeHidden();
  await received('yizhi', s, id);
});

async function verifyTenant(p: Page) {
  expect(new URL(p.url()).origin).toBe(new URL(site).origin);
  const tenant = await p.evaluate(() => localStorage.getItem('smagar-tenantId'));
  log('衣智登录', 'actual', { matchedTenant171: tenant === '171' });
  expect(tenant === '171', '仅可使用衣智测试租户 171').toBe(true);
}

async function createInYizhi(p: Page, s: Sample) {
  log('衣智登录', 'before', { tenant: 171, login: automatic ? '授权的衣智测试账号' : '本人在衣智测试站登录，等待三分钟' });
  const login = site + '#/login?tenantCode=' + tenantCode;
  await p.goto(login);
  if (automatic) {
    await expect(p).toHaveURL(login);
    const env = dotenv.parse(readFileSync(path.resolve(__dirname, '../../../../../.env')));
    if (!env.YIZHI_TEST_USERNAME || !env.YIZHI_TEST_PASSWORD) throw new Error('未配置衣智测试账号');
    const form = p.locator('.login-form:visible');
    await form.locator('input[type=text]').fill(env.YIZHI_TEST_USERNAME);
    await form.locator('input[type=password]').fill(env.YIZHI_TEST_PASSWORD);
    await form.locator('button.login-button').click();
  }
  await p.waitForURL(u => u.origin === new URL(site).origin && u.hash.startsWith('#/main'),
    { timeout: automatic ? 30_000 : 180_000 });
  await verifyTenant(p);

  // 只在进入客户列表时处理自定义报表的无权提示，客户保存仍须正常返回成功。
  let deniedReports = 0;
  const onReport = (response: Response) => {
    if (response.status() === 403 && new URL(response.url()).pathname.endsWith('/smCustReport/getCustReport')) {
      deniedReports++;
      log('衣智报表', 'actual', { route: '/smCustReport/getCustReport', http: 403 });
    }
  };
  p.on('response', onReport);
  const notice = p.locator('.el-message-box__wrapper:not(.msgbox-fade-leave-active):visible .el-message-box')
    .filter({ hasText: '当前账号没有此操作权限' });
  await p.addLocatorHandler(notice, async () => {
    expect(deniedReports, '未确认是报表提示，停止操作').toBeGreaterThan(0);
    deniedReports--;
    await notice.getByRole('button', { name: '确定' }).click();
  }, { noWaitAfter: true, times: 2 });
  log('衣智列表', 'before', { menu: '档案 → 客户档案', tenant: 171 });
  const group = p.locator('.el-menu-vertical .el-submenu__title:visible').filter({ hasText: '档案' });
  await group.hover();
  const menu = p.getByText('客户档案', { exact: true }).filter({ visible: true });
  // 平铺菜单需要点击分组；折叠菜单悬停后自动展开。
  try {
    await menu.waitFor({ timeout: 2200 });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    await group.click();
  }
  const [response] = await Promise.all([
    p.waitForResponse(r => new URL(r.url()).pathname.endsWith('/baCustomer/listPage')),
    menu.click(),
  ]);
  const result = await response.json();
  log('衣智列表', 'actual', { http: response.status(), code: result.code });
  expect([response.status(), result.code]).toEqual([200, 0]);
  // 测试站和测试库可能是同一份历史数据的不同副本，核对整页，不能只抽最早的几条。
  const ids = result.data.rows.map((row: { id: number | string; tenantId: number }) => {
    expect(String(row.tenantId)).toBe('171');
    return String(row.id);
  });
  log('核对衣智环境', 'before', { tenant: 171, sampleCount: ids.length });
  const matched = await matchesTestCustomers(ids, 'yizhi');
  log('核对衣智环境', 'actual', { matched });
  expect(matched, '衣智页面客户与指定测试库不一致，停止新增，请核对测试站数据源').toBe(true);
  log('衣智表单', 'before', { menu: '档案 → 客户档案 → 新增' });
  const list = p.locator('.bill-main .list-header:visible, .baCustomerProfile .head-right:visible');
  await list.locator('button:visible').filter({ hasText: /^\s*新增\s*$/ }).click();
  await p.removeLocatorHandler(notice);
  p.off('response', onReport);
  const dialog = p.locator('.edit-dialog:visible, .edit-dialog-big2:visible');
  await expect(dialog.getByText('新增【客户档案】', { exact: true })).toBeVisible();
  const code = dialog.getByPlaceholder('请输入编码', { exact: true });
  const name = dialog.getByPlaceholder('请输入名称', { exact: true });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await expect(code).toBeEditable();
  await expect(name).toBeEditable();
  await expect(code).toHaveValue('');
  await expect(name).toHaveValue('');
  await expect(save).toBeEnabled();
  log('衣智表单', 'actual', { emptyForm: true, editable: ['编码', '名称'], saveEnabled: true });

  log('新建', 'before', { ...s, source: 'yizhi', tenant: 171, createWarehouse: false });
  await code.fill(s.code);
  await name.fill(s.name);
  const warehouse = dialog.locator('.el-form-item:visible').filter({ hasText: '自动创建成品仓' });
  await expect(warehouse).toHaveCount(1);
  const checkbox = warehouse.locator('input[type=checkbox]');
  if (await checkbox.count()) {
    if (await checkbox.isChecked()) await warehouse.locator('label.el-checkbox').click();
    await expect(checkbox).not.toBeChecked();
  } else {
    const no = warehouse.locator('label.el-radio').filter({ hasText: '否' });
    await no.click();
    await expect(no.locator('input')).toBeChecked();
  }
  await verifyTenant(p);
  await expect(code).toHaveValue(s.code);
  await expect(name).toHaveValue(s.name);
  const [r] = await Promise.all([
    p.waitForResponse(r => new URL(r.url()).pathname.endsWith('/baCustomer/save') && r.request().method() === 'POST'),
    save.click(),
  ]);
  return saved('yizhi', r, s);
}

test('E2E-002 衣智测试服新建客户，迪加页面能查到同一份档案', async ({ browser, page }) => {
  test.setTimeout(420_000);
  if (!automatic && test.info().project.use.headless !== false) {
    throw new Error('衣智测试站需要本人登录；请用 npm run test:archive-sync:headed 启动');
  }
  await openDiPlus(page);
  const s = await sample('yizhi');
  await searchDiPlus(page, s);
  const legacy = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const id = await createInYizhi(await legacy.newPage(), s);
    const localId = await received('diPlus', s, id);
    await searchDiPlus(page, s, localId);
  } finally {
    await legacy.close();
  }
});
