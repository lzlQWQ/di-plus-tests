/** @author lzl */
import { test, expect, type Page } from '@playwright/test';
import { randomInt, randomBytes } from 'node:crypto';

function log(stepId: string, phase: 'before' | 'actual' | 'resource', value: unknown) {
  console.info('[TEST_CONTEXT] ' + JSON.stringify({
    caseId: test.info().title.split(' ')[0], account: '配置测试账号', stepId, phase,
    [phase === 'before' ? 'input' : phase === 'resource' ? 'resources' : 'actual']: value,
  }));
}

const button = (p: Page, title: string) => p.locator('button:visible').filter({
  hasText: new RegExp('^\\s*' + [...title].join('\\s*') + '\\s*$'),
}).last();
const nameField = (p: Page) => p.getByPlaceholder('请输入客户名称（必填）');
const row = (p: Page, id: string) => p.locator('tr[data-row-key="' + id + '"]');
const prefix = () => '00Yf-' + randomBytes(5).toString('hex');
function company() {
  const pick = (chars: string) => chars[randomInt(chars.length)];
  return ['杭州','宁波','湖州','苏州','嘉兴','绍兴'][randomInt(6)] +
    pick('青澜云初锦素霁溪春禾晨明南东晴') + pick('岚溪桐羽绮棠雅和月宁竹兰栖华海') +
    pick('阁坊舍轩堂集里庭') + '服饰有限公司';
}

async function response(p: Page, path: string, method = 'GET') {
  const r = await p.waitForResponse(r => new URL(r.url()).pathname === '/admin/customer' + path &&
    r.request().method() === method);
  const body = await r.json();
  return { http: r.status(), code: body.code, data: body.data, msg: body.msg };
}

test.beforeEach(async ({ page }) => {
  const route = '/#/business/customer/list';
  log('进入', 'before', route);
  const [r] = await Promise.all([response(page, '/page'), page.goto(route)]);
  log('进入', 'actual', { http: r.http, code: r.code });
  expect(r.code).toBe(0);
  await expect(button(page, '新建')).toBeEnabled();
});

type Sample = { id: string; name: string; code: string; shortName: string };
async function add(p: Page, code = '', shortName = '', name = company(), duplicate = false) {
  const step = duplicate ? '重复提交' : '新建' + shortName;
  log(step, 'before', { code, name, shortName });
  await button(p, '新建').click();
  await nameField(p).fill(name);
  if (code) await p.getByPlaceholder('留空由系统自动生成 CU 编号').fill(code);
  if (shortName) await p.locator('.customer-form input[placeholder="选填"]').first().fill(shortName);
  const [r] = await Promise.all([response(p, '', 'POST'), button(p, '保存').click()]);
  if (r.code === 0) log(step, 'resource', { id: r.data, name, owner: '当前企业', status: '创建成功' });
  log(step, 'actual', { http: r.http, code: r.code, msg: r.code ? r.msg : undefined, id: r.code ? undefined : r.data });
  expect(r.http).toBe(200);
  if (duplicate) {
    expect(r.code).not.toBe(0);
    expect(r.msg).toMatch(/(编码|编号).*(重复|存在|占用)/);
    await expect(nameField(p)).toBeVisible();
    await p.reload();
  } else {
    expect(r.code).toBe(0);
    expect(r.data).toMatch(/^\d+$/);
    await expect(nameField(p)).toBeHidden();
  }
  return { id: r.data as string, code: code.trim(), name, shortName };
}

async function search(p: Page, step: string, code: string, name: string, expected: Sample[]) {
  log(step, 'before', { code, name });
  await p.getByPlaceholder('客户编码', { exact: true }).fill(code);
  await p.getByPlaceholder('客户名称或简称').fill(name);
  const [r] = await Promise.all([response(p, '/page'), button(p, '查询').click()]);
  const ids = expected.map(s => s.id);
  const rows = r.data?.list ?? [];
  log(step, 'actual', { http: r.http, code: r.code, total: r.data?.total,
    ids: rows.map((x: Sample) => x.id) });
  expect(r.code).toBe(0);
  expect(Number(r.data.total)).toBe(ids.length);
  expect(rows.map((x: Sample) => x.id)).toEqual(ids);
  await expect(p.locator('tr[data-row-key]')).toHaveCount(ids.length);
  for (const s of expected) {
    await expect(row(p, s.id)).toContainText(s.name);
    if (s.code) await expect(row(p, s.id)).toContainText(s.code);
  }
  return rows;
}

async function state(p: Page, s: Sample, step: string, status = 1, check = 0, finance = 0) {
  const [x] = await search(p, step + '回查', s.code, s.code ? '' : s.name, [s]);
  const actual = { code: x.code, status: x.status, check: x.checkState, finance: x.financeState,
    historicalName: x.historicalName, audit: [!!x.checkByName, !!x.checkTime, !!x.financeName, !!x.financeTime] };
  log(step + '状态', 'actual', actual);
  expect(actual).toMatchObject({ status, check, finance, audit: [!!check, !!check, !!finance, !!finance] });
  for (const label of [status ? '启用' : '停用', check ? '已审核' : '未审核', finance ? '已财审' : '未财审']) {
    await expect(row(p, s.id).getByText(label, { exact: true }).first()).toBeVisible();
  }
  return x;
}

test('E2E-001 名称必填', async ({ page: p }) => {
  let writes = 0;
  p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/admin/customer')) writes++; });
  log('空名称', 'before', { name: '', code: '' });
  await button(p, '新建').click();
  await button(p, '保存').click();
  const error = p.getByText('请输入客户名称', { exact: true }).first();
  await error.waitFor();
  log('空名称', 'actual', { msg: await error.innerText(), writes });
  expect(writes).toBe(0);
  await expect(nameField(p)).toBeVisible();
});

test('E2E-002 自动编号与改名', async ({ page: p }) => {
  const s = await add(p);
  const x = await state(p, s, '新建');
  expect(x.code).toMatch(/^CU.+/);
  expect(x.historicalName).toBe(s.name);
  const name = s.name.replace('服饰', '服装');
  log('改名', 'before', { id: s.id, name });
  await row(p, s.id).getByText(x.code, { exact: true }).first().click();
  await button(p, '详情').click();
  await expect(nameField(p)).toHaveValue(s.name);
  await expect(p.getByPlaceholder('请输入客户编码')).toBeDisabled();
  await nameField(p).fill(name);
  const [r] = await Promise.all([response(p, '', 'PUT'), button(p, '保存').click()]);
  log('改名', 'actual', { http: r.http, code: r.code });
  expect(r.code).toBe(0);
  await expect(nameField(p)).toBeHidden();
  const y = await state(p, { ...s, code: x.code, name }, '改名');
  expect(y.historicalName).toBe(s.name);
  expect(y.code).toBe(x.code);
});

test('E2E-003 手工编码、简称筛选和相邻调序', async ({ page: p }) => {
  const key = prefix();
  const a = await add(p, '  ' + key + '-A  ', '云锦');
  const b = await add(p, key + '-B', '竹影');
  const rows = await search(p, '两条', key, '', [a,b]);
  expect(rows.map((x: Sample) => x.code)).toEqual([a.code,b.code]);
  await search(p, '简称', key, a.shortName, [a]);
  await search(p, '无匹配', key, '松林', []);
  await search(p, '清除简称', key, '', [a,b]);
  for (const [label, order] of [['上移',[b,a]],['下移',[a,b]]] as const) {
    log(label, 'before', { id: b.id, adjacent: a.id });
    await row(p,b.id).getByText(b.code,{exact:true}).first().click();
    const [r] = await Promise.all([response(p, '/order', 'PUT'), button(p,label).click()]);
    log(label, 'actual', { http: r.http, code: r.code });
    expect(r.code).toBe(0);
    await search(p, label + '回查', key, '', [...order]);
  }
});

test('E2E-004 两级审核、启停与逐级撤销', async ({ page: p }) => {
  const s = await add(p, prefix());
  await state(p,s,'新建');
  for (const [label, path, enabled, checked, financed] of [
    ['批量审核','approval',1,1,0], ['批量财审','finance-approval',1,1,1],
    ['停用','status',0,1,1], ['启用','status',1,1,1],
    ['批量撤财审','finance-approval',1,1,0], ['批量撤审','approval',1,0,0],
  ] as const) {
    log(label, 'before', { id: s.id });
    await row(p,s.id).getByText(s.code,{exact:true}).first().click();
    if (label === '批量审核') await expect(button(p,'批量财审')).toBeDisabled();
    if (financed || label === '批量撤财审') {
      if (label !== '批量财审') await expect(button(p,'批量撤审')).toBeDisabled();
    }
    await button(p,label).click();
    const ok = p.locator('.ant-modal-confirm:visible .ant-btn-primary');
    const [r] = await Promise.all([response(p, '/' + path, 'PUT'), ok.click()]);
    log(label,'actual',{ http: r.http, code: r.code });
    expect(r.code).toBe(0);
    await expect(ok).toBeHidden();
    await state(p,s,label,enabled,checked,financed);
  }
});

test('E2E-005 编码重复不得新增', async ({ page: p }) => {
  const s = await add(p, prefix());
  await state(p,s,'原记录');
  await add(p,s.code,'',s.name.replace('服饰','制衣'),true);
  await state(p,s,'拒绝后');
});


