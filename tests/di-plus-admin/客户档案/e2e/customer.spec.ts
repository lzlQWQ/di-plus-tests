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
  const batch = process.env.E2E_CUSTOMER_BATCH || '';
  if (batch && !/^DEMO-[A-Z0-9-]{4,24}$/.test(batch)) throw new Error('客户演示批号格式不符');
  const pick = (chars: string) => chars[randomInt(chars.length)];
  return (batch ? batch + ' ' : '') + ['杭州','宁波','湖州','苏州','嘉兴','绍兴'][randomInt(6)] +
    pick('青澜云初锦素霁溪春禾晨明南东晴') + pick('岚溪桐羽绮棠雅和月宁竹兰栖华海') +
    pick('织锦雅诗棉纺兰春语和尚歌衣绣') + pick('阁坊舍轩堂集里庭') + '服饰有限公司';
}

const root = '/admin/customer';
const panel = (p: Page) => p.locator('section.record-panel:visible').filter({ has: p.locator('.customer-form-footer') });
const editorCode = (p: Page) => panel(p).getByPlaceholder('请输入客户编码', { exact: true });
const historyName = (p: Page) => panel(p).locator('.ant-form-item').filter({ hasText: '历史客户全称' }).locator('input');
const prompt = (p: Page) => p.locator('.ant-modal-confirm:visible').filter({ hasText: '是否保存修改后关闭' });
const validId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const validVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
type Payload = Record<string, unknown>;
type Sample = { id: string; name: string; code: string; shortName: string; historicalName: string; version: number };
type Allowed = { method: 'POST' | 'PUT'; path: string; accepts: (data: Payload) => boolean };
type Fence = { next?: Allowed; sent: number; blocked: number; created: Set<string> };
const traffic = new WeakMap<Page, Fence>();
const zeroDefaults = new Set(['isParentCompany', 'delayDays', 'isSingleCode', 'isSubGenMps', 'isFactoryAudit', 'isUseRfid',
  'isSelfFactory', 'workshopOffline']);

function fence(p: Page) {
  const current = traffic.get(p);
  if (!current) throw new Error('当前页面未建立客户样本范围');
  return current;
}

// 只放行当前动作的一次请求。拒绝其他主键、版本、关联仓库或无关字段，不输出请求正文和其他客户资料。
async function restrictWrites(p: Page) {
  const current: Fence = { sent: 0, blocked: 0, created: new Set() };
  traffic.set(p, current);
  await p.route(/\/admin\/customer(?:\/[^?#]*)?(?:\?.*)?$/, async (route) => {
    const request = route.request();
    if (['GET', 'OPTIONS', 'HEAD'].includes(request.method())) return route.fallback();
    const next = current.next;
    current.next = undefined;
    const url = new URL(request.url());
    let accepted = false;
    if (next && url.origin === new URL(p.url()).origin && !url.search && !url.hash && !request.redirectedFrom() &&
        url.pathname === root + next.path && request.method() === next.method && request.frame() === p.mainFrame()) {
      try {
        const data = request.postDataJSON();
        accepted = !!data && typeof data === 'object' && !Array.isArray(data) && next.accepts(data);
      } catch { /* 解析失败时保持拒绝 */ }
    }
    if (!accepted) {
      current.blocked++;
      log('写入保护', 'actual', { permitted: false, blocked: current.blocked });
      return route.abort('blockedbyclient');
    }
    current.sent++;
    return route.fallback();
  });
}

async function response(p: Page, path: string | RegExp, method = 'GET') {
  const r = await p.waitForResponse((reply) => {
    const url = new URL(reply.url());
    return reply.request().method() === method && url.origin === new URL(p.url()).origin &&
      (typeof path === 'string' ? url.pathname === root + path : path.test(url.pathname));
  });
  const body = await r.json();
  return { http: r.status(), code: Number.isInteger(body?.code) ? body.code : null, data: body?.data,
    conflict: typeof body?.msg === 'string' && /(编码|编号).*(重复|存在|占用)/.test(body.msg),
    detailId: new URL(r.url()).pathname.slice(root.length + 1) };
}

async function writeOnce(p: Page, step: string, next: Allowed, action: () => Promise<void>) {
  const current = fence(p);
  expect(current.next).toBeUndefined();
  const before = current.sent;
  current.next = next;
  try {
    const [result] = await Promise.all([response(p, next.path, next.method), action()]);
    log(step, 'actual', { http: result.http, code: result.code, writes: current.sent - before, blocked: current.blocked });
    expect(result.http).toBe(200);
    expect(result.code).not.toBeNull();
    expect(current.blocked).toBe(0);
    expect(current.sent - before).toBe(1);
    return result;
  } finally {
    current.next = undefined;
  }
}

test.beforeEach(async ({ page, baseURL }) => {
  await restrictWrites(page);
  if (!baseURL) throw new Error('请配置管理端地址');
  const route = '/#/business/customer/list';
  log('进入', 'before', { route, scope: '当前授权测试企业，仅本例新建客户', capture: '不记录凭据、人员或其他客户资料' });
  const [r] = await Promise.all([response(page, '/page'), page.goto(new URL(route, baseURL).href)]);
  log('进入', 'actual', { http: r.http, code: r.code });
  expect(r.http).toBe(200);
  expect(r.code).toBe(0);
  await expect(button(page, '新建')).toBeEnabled();
});

test.afterEach(async ({ page }) => {
  const current = traffic.get(page);
  if (!current) return;
  log('本例写入核对', 'actual', { writes: current.sent, blocked: current.blocked, ids: [...current.created] });
  expect(current.blocked).toBe(0);
  traffic.delete(page);
});

function own(p: Page, s: Sample) {
  expect(fence(p).created.has(s.id), '只允许操作本例创建并回读的客户').toBe(true);
  return { id: s.id, version: s.version };
}

function matchesTarget(data: unknown, target: { id: string; version: number }) {
  const x = data as Payload | null;
  return x?.id === target.id && x.version === target.version;
}

function createRequest(name: string, code: string, shortName: string): Allowed {
  return { method: 'POST', path: '', accepts: (data) =>
    data.name === name && (data.code ?? '') === code && (data.shortName ?? '') === shortName &&
    Object.keys(data).every((key) => ['name', 'code', 'shortName'].includes(key) || (zeroDefaults.has(key) && data[key] === 0)) };
}

function renameRequest(p: Page, s: Sample, name: string): Allowed {
  const target = own(p, s);
  return { method: 'PUT', path: '', accepts: (data) =>
    matchesTarget(data, target) && data.name === name && Object.keys(data).length === 3 };
}

type Result = Awaited<ReturnType<typeof response>>;
function detailResult(step: string, r: Result, s: Sample, mode: 'created' | 'saved' | 'opened'): Sample {
  const item = r.data;
  const version = item?.version;
  const code = item?.code;
  const valid = r.http === 200 && r.code === 0 && r.detailId === s.id && item?.id === s.id &&
    validVersion(version) && (mode === 'created' || (mode === 'saved' ? version > s.version : version === s.version)) &&
    (s.code ? code === s.code : typeof code === 'string' && /^CU[A-Za-z0-9_-]+$/.test(code)) &&
    item.name === s.name && item.historicalName === s.historicalName && (item.shortName ?? '') === s.shortName;
  log(step, 'actual', { detail: mode, http: r.http, code: r.code, matches: valid });
  expect(valid, '回读应命中本次主键，核对客户编码、名称、简称、历史名称及版本').toBe(true);
  const sample = { ...s, version, code };
  log(step, 'actual', { detail: mode, ...sample });
  return sample;
}

async function checkPanel(p: Page, step: string, s: Sample) {
  await expect(panel(p)).toHaveAttribute('aria-label', '编辑客户档案 · ' + s.name);
  await expect(panel(p)).not.toHaveAttribute('aria-busy', 'true');
  await expect(editorCode(p)).toHaveValue(s.code);
  await expect(editorCode(p)).toBeEditable();
  await expect(nameField(p)).toHaveValue(s.name);
  await expect(nameField(p)).toBeEditable();
  await expect(historyName(p)).toHaveValue(s.historicalName);
  await expect(historyName(p)).toBeDisabled();
  await expect(button(p, '保存')).toBeEnabled();
  log(step, 'actual', { visible: true, editable: true, id: s.id, version: s.version, historicalName: s.historicalName });
}

async function save(p: Page, step: string, s: Sample, exit = false) {
  const create = !s.id;
  const next = create ? createRequest(s.name, s.code, s.shortName) : renameRequest(p, s, s.name);
  const handle = await panel(p).elementHandle();
  const [result, refreshed, readback] = await Promise.all([
    writeOnce(p, step, next, () => button(p, exit ? '保存并关闭' : '保存').click()).then((receipt) => {
      // 先登记主键。即使随后的列表或详情回读失败，也能精确追查已写入的本例资源。
      if (create && receipt.code === 0 && validId(receipt.data)) {
        log(step, 'resource', { id: receipt.data, name: s.name, owner: '当前测试企业', status: '创建成功' });
      }
      return receipt;
    }),
    response(p, '/page'),
    response(p, /^\/admin\/customer\/[1-9]\d*$/),
  ]);
  expect(result.code).toBe(0);
  if (create) {
    expect(validId(result.data), '创建应返回字符串客户主键').toBe(true);
    s = { ...s, id: result.data };
  }
  log(step, 'actual', { refreshHttp: refreshed.http, refreshCode: refreshed.code, id: s.id });
  expect(refreshed.http).toBe(200);
  expect(refreshed.code).toBe(0);
  const saved = detailResult(step, readback, s, create ? 'created' : 'saved');
  if (create) fence(p).created.add(saved.id);
  if (exit) {
    await expect(panel(p)).toHaveCount(0);
    await expect(prompt(p)).toHaveCount(0);
    log(step, 'actual', { savedAndClosed: true, id: s.id });
  } else {
    await checkPanel(p, step, saved);
    expect(await handle?.evaluate((element) => element.isConnected), '普通保存保留原记录窗口').toBe(true);
  }
  await handle?.dispose();
  return saved;
}

async function closeClean(p: Page, step: string, mode: '按钮' | 'Esc' | '取消') {
  const current = fence(p);
  const before = current.sent;
  log(step, 'before', { close: mode, pendingChanges: false });
  if (mode === 'Esc') await nameField(p).press('Escape');
  else if (mode === '取消') await button(p, '取消').click();
  else await panel(p).getByRole('button', { name: '关闭窗口', exact: true }).click();
  await expect(panel(p)).toHaveCount(0);
  await expect(p.locator('.ant-modal-confirm:visible')).toHaveCount(0);
  await expect(button(p, '新建')).toBeEnabled();
  log(step, 'actual', { closed: true, extraWrites: current.sent - before, blocked: current.blocked });
  expect(current.sent).toBe(before);
  expect(current.blocked).toBe(0);
}

async function leaveDirty(p: Page, step: string, decision: '继续编辑' | '不保存并关闭' | '保存并关闭') {
  const before = fence(p).sent;
  log(step, 'before', { key: 'Esc', pendingChanges: true, decision });
  await nameField(p).press('Escape');
  await expect(prompt(p)).toBeVisible();
  await expect(prompt(p).locator('.record-change-list')).toContainText('客户名称');
  if (decision === '保存并关闭') return;
  if (decision === '继续编辑') await prompt(p).locator('.ant-modal-close').click();
  else await button(p, decision).click();
  await expect(prompt(p)).toHaveCount(0);
  if (decision === '继续编辑') await expect(panel(p)).toBeVisible();
  else await expect(panel(p)).toHaveCount(0);
  log(step, 'actual', { decision, extraWrites: fence(p).sent - before });
  expect(fence(p).sent).toBe(before);
  expect(fence(p).blocked).toBe(0);
}

async function add(p: Page, code = '', shortName = '', name = company()) {
  const step = '新建' + (shortName || '客户');
  log(step, 'before', { code, name, shortName });
  await button(p, '新建').click();
  await nameField(p).fill(name);
  if (code) await p.getByPlaceholder('留空由系统自动生成 CU 编号').fill(code);
  if (shortName) await panel(p).getByPlaceholder('选填', { exact: true }).fill(shortName);
  const saved = await save(p, step, { id: '', name, code: code.trim(), shortName, historicalName: name, version: -1 });
  await closeClean(p, step + '关闭', '按钮');
  return saved;
}

async function reopen(p: Page, step: string, s: Sample) {
  log(step, 'before', own(p, s));
  await row(p, s.id).getByText(s.code, { exact: true }).first().click();
  const [readback] = await Promise.all([response(p, '/' + s.id), button(p, '详情').click()]);
  detailResult(step, readback, s, 'opened');
  await checkPanel(p, step, s);
}

async function search(p: Page, step: string, code: string, name: string, expected: Sample[]) {
  const ids = expected.map((s) => own(p, s).id);
  log(step, 'before', { code, name, ids });
  await p.getByPlaceholder('客户编码', { exact: true }).fill(code);
  await p.getByPlaceholder('客户名称或简称').fill(name);
  const [r] = await Promise.all([response(p, '/page'), button(p, '查询').click()]);
  const rows = r.data?.list;
  const exact = Array.isArray(rows) && rows.length === ids.length && Number(r.data.total) === ids.length &&
    rows.every((item, i) => item.id === ids[i] && item.code === expected[i].code && item.name === expected[i].name &&
      (item.shortName ?? '') === expected[i].shortName && item.historicalName === expected[i].historicalName && validVersion(item.version) &&
      [item.status, item.checkState, item.financeState].every((v) => v === 0 || v === 1));
  log(step, 'actual', { http: r.http, code: r.code, matched: exact, ids: exact ? ids : undefined });
  expect(r.http).toBe(200);
  expect(r.code).toBe(0);
  expect(exact, '查询结果必须恰好为本例样本，按指定顺序返回，保留初始全称与简称').toBe(true);
  await expect(p.locator('tr[data-row-key]')).toHaveCount(ids.length);
  for (const s of expected) {
    await expect(row(p, s.id)).toContainText(s.name);
    await expect(row(p, s.id)).toContainText(s.code);
  }
  return expected.map((sample, i) => {
    const x = rows[i];
    return { ...sample, version: x.version as number, sortOrder: validVersion(x.sortOrder) ? x.sortOrder : null,
      status: x.status, check: x.checkState, finance: x.financeState,
      audit: [!!x.checkByName, !!x.checkTime, !!x.financeName, !!x.financeTime] };
  });
}

async function state(p: Page, s: Sample, step: string, status = 1, check = 0, finance = 0) {
  const [x] = await search(p, step + '回查', s.code, '', [s]);
  const actual = { id: x.id, version: x.version, status: x.status, check: x.check, finance: x.finance, audit: x.audit };
  log(step + '状态', 'actual', actual);
  expect(actual).toMatchObject({ status, check, finance, audit: [!!check, !!check, !!finance, !!finance] });
  for (const label of [status ? '启用' : '停用', check ? '已审核' : '未审核', finance ? '已财审' : '未财审']) {
    await expect(row(p, s.id).getByText(label, { exact: true }).first()).toBeVisible();
  }
  return x;
}

test('E2E-001 名称必填', async ({ page: p }) => {
  log('空名称', 'before', { name: '', code: '' });
  await button(p, '新建').click();
  await button(p, '保存').click();
  await expect(panel(p).getByText('请输入客户名称', { exact: true }).first()).toBeVisible();
  log('空名称', 'actual', { msg: '请输入客户名称', writes: fence(p).sent });
  expect(fence(p).sent).toBe(0);
  await expect(nameField(p)).toBeVisible();
  await closeClean(p, '空白表单退出', '取消');
});

test('E2E-002 自动编号与改名后原窗保留、关闭和重开', async ({ page: p }) => {
  const s = await add(p);
  const initial = await state(p, s, '新建');
  expect(initial.version).toBe(s.version);
  await reopen(p, '重开新建客户', s);
  const changed = { ...s, name: s.name.replace('服饰', '服装') };
  log('改名', 'before', { ...own(p, s), code: s.code, name: changed.name, historicalName: s.historicalName });
  await nameField(p).fill(changed.name);
  const saved = await save(p, '改名', changed);
  await closeClean(p, '改名后退出', 'Esc');
  const reread = await state(p, saved, '改名');
  expect(reread.version).toBe(saved.version);
  await reopen(p, '重开改名客户', saved);
  await closeClean(p, '重开后退出', '取消');
  expect(fence(p).sent).toBe(2);
});

test('E2E-003 手工编码、简称筛选和相邻调序', async ({ page: p }) => {
  const key = prefix();
  const a = await add(p, '  ' + key + '-A  ', '云锦');
  const b = await add(p, key + '-B', '竹影');
  await search(p, '两条', key, '', [a, b]);
  await search(p, '简称', key, a.shortName, [a]);
  await search(p, '无匹配', key, '松林', []);
  let rows = await search(p, '清除简称', key, '', [a, b]);
  for (const [label, direction, order] of [['上移', 'UP', [b, a]], ['下移', 'DOWN', [a, b]]] as const) {
    // 新建两行应采用系统顺延的相邻序号。缺序号、同序号或有插行时停止，避免进入后端连续段重排。
    const [first, second] = rows;
    expect(first.sortOrder !== null && second.sortOrder === first.sortOrder + 1, '仅调序本例相邻的两个默认序号').toBe(true);
    const currentTarget = own(p, rows.find((item) => item.id === b.id)!);
    const adjacentTarget = own(p, rows.find((item) => item.id === a.id)!);
    log(label, 'before', { currentTarget, adjacentTarget, direction, code: key, sort: [first.sortOrder, second.sortOrder] });
    await row(p, b.id).getByText(b.code, { exact: true }).first().click();
    const [r, refresh] = await Promise.all([
      writeOnce(p, label, { path: '/order', method: 'PUT', accepts: (data) =>
        matchesTarget(data.currentTarget, currentTarget) && matchesTarget(data.adjacentTarget, adjacentTarget) &&
        data.direction === direction && (data.query as Payload)?.code === key }, () => button(p, label).click()),
      response(p, '/page'),
    ]);
    expect(r.code).toBe(0);
    expect(refresh.http).toBe(200);
    expect(refresh.code).toBe(0);
    rows = await search(p, label + '回查', key, '', [...order]);
    expect(rows.map((item) => item.sortOrder)).toEqual([first.sortOrder, second.sortOrder]);
    log(label, 'actual', { rows: rows.map(({ id, sortOrder, version }) => ({ id, sortOrder, version })) });
    expect(rows.find((item) => item.id === b.id)!.version).toBeGreaterThan(currentTarget.version);
    expect(rows.find((item) => item.id === a.id)!.version).toBeGreaterThan(adjacentTarget.version);
  }
  expect(fence(p).sent).toBe(4);
});

test('E2E-004 两级审核、启停与逐级撤销', async ({ page: p }) => {
  const s = await add(p, prefix());
  let current = await state(p, s, '新建');
  for (const [label, path, enabled, checked, financed] of [
    ['批量审核', 'approval', 1, 1, 0], ['批量财审', 'finance-approval', 1, 1, 1],
    ['停用', 'status', 0, 1, 1], ['启用', 'status', 1, 1, 1],
    ['批量撤财审', 'finance-approval', 1, 1, 0], ['批量撤审', 'approval', 1, 0, 0],
  ] as const) {
    const target = own(p, current);
    const value = path === 'status' ? enabled : !!(path === 'approval' ? checked : financed);
    log(label, 'before', { target, path, value });
    await row(p, s.id).getByText(s.code, { exact: true }).first().click();
    if (label === '批量审核') await expect(button(p, '批量财审')).toBeDisabled();
    if ((financed && label !== '批量财审') || label === '批量撤财审') await expect(button(p, '批量撤审')).toBeDisabled();
    await button(p, label).click();
    const modal = p.locator('.ant-modal-confirm:visible');
    await expect(modal).toContainText('确认对选中的 1 条客户档案执行');
    const [r, refresh] = await Promise.all([
      writeOnce(p, label, { path: '/' + path, method: 'PUT', accepts: (data) =>
        Array.isArray(data.targets) && data.targets.length === 1 && matchesTarget(data.targets[0], target) &&
        (path === 'status' ? data.status : data.approved) === value }, () => modal.locator('.ant-btn-primary').click()),
      response(p, '/page'),
    ]);
    expect(r.code).toBe(0);
    expect(refresh.http).toBe(200);
    expect(refresh.code).toBe(0);
    await expect(modal).toHaveCount(0);
    current = await state(p, s, label, enabled, checked, financed);
    expect(current.version).toBeGreaterThan(target.version);
  }
  expect(fence(p).sent).toBe(7);
});

test('E2E-005 编码重复不得新增', async ({ page: p }) => {
  const s = await add(p, prefix());
  const initial = await state(p, s, '原记录');
  const name = s.name.replace('服饰', '制衣');
  log('重复提交', 'before', { code: s.code, name });
  await button(p, '新建').click();
  await nameField(p).fill(name);
  await p.getByPlaceholder('留空由系统自动生成 CU 编号').fill(s.code);
  const result = await writeOnce(p, '重复提交', createRequest(name, s.code, ''), () => button(p, '保存').click());
  if (result.code === 0 && validId(result.data)) log('重复提交', 'resource', { id: result.data, status: '异常新增，待核查' });
  log('重复提交', 'actual', { conflict: result.conflict, retained: await nameField(p).isVisible() });
  expect(result.code).toBe(30003);
  expect(result.conflict).toBe(true);
  await expect(p.locator('.ant-message-notice:visible').filter({ hasText: /(编码|编号).*(重复|存在|占用)/ }).first()).toBeVisible();
  await expect(nameField(p)).toHaveValue(name);
  await expect(p.getByPlaceholder('留空由系统自动生成 CU 编号')).toHaveValue(s.code);
  await expect(panel(p)).not.toHaveAttribute('aria-busy', 'true');
  await leaveDirty(p, '冲突后退出', '不保存并关闭');
  const final = await state(p, s, '拒绝后');
  expect(final.version).toBe(initial.version);
  expect(fence(p).sent).toBe(2);
});

test('E2E-006 未保存退出可继续编辑、放弃或明确保存并关闭', async ({ page: p }) => {
  const s = await add(p, prefix());
  await state(p, s, '新建');
  await reopen(p, '重开离开测试客户', s);
  const abandoned = s.name.replace('服饰', '织造');
  log('临时改名', 'before', { ...own(p, s), name: abandoned });
  await nameField(p).fill(abandoned);
  await leaveDirty(p, '撤回离开', '继续编辑');
  await expect(nameField(p)).toHaveValue(abandoned);
  await leaveDirty(p, '放弃改名', '不保存并关闭');
  const original = await state(p, s, '放弃后');
  expect(original.version).toBe(s.version);
  await reopen(p, '放弃后重开', s);
  const changed = { ...s, name: s.name.replace('服饰', '成衣') };
  log('明确保存', 'before', { ...own(p, s), name: changed.name });
  await nameField(p).fill(changed.name);
  await leaveDirty(p, '明确保存', '保存并关闭');
  const saved = await save(p, '明确保存', changed, true);
  const actual = await state(p, saved, '明确保存后');
  expect(actual.version).toBe(saved.version);
  await reopen(p, '明确保存后重开', saved);
  await closeClean(p, '未修改退出', 'Esc');
  expect(fence(p).sent).toBe(2);
});
