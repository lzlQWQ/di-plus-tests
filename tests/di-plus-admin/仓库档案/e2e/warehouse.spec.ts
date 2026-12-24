/** @author lzl */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { randomBytes, randomInt } from 'node:crypto';

const button = (area: Page | Locator, name: string) =>
  area.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });
const row = (area: Locator, id: string) => area.locator('tr[data-row-key="' + id + '"]');
const left = (p: Page) => p.locator('.warehouse-list');
const right = (p: Page) => p.locator('section.locations');
const field = (p: Page, key: string) => p.locator('#form_item_' + key + ':visible');
const tag = () => randomBytes(4).toString('hex');
const pick = (s: string) => s[randomInt(s.length)];
function sample() {
  return {
    code: '00Wh-' + tag(),
    name:
      pick('杭甬嘉湖苏金越锦宁泉') +
      pick('东南西北中') +
      pick('春青星云和锦明桂竹松清新') +
      pick('澜溪羽宁华海洲岚泽林川泉谷庭轩阁') +
      '成品仓',
  };
}
function log(stepId: string, phase: string, value: unknown) {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({ caseId: test.info().title.split(' ')[0], account: '配置测试账号', stepId, phase, value }),
  );
}
async function action(
  p: Page,
  step: string,
  input: unknown,
  expected: string,
  run: () => Promise<unknown>,
  method: string,
  path: string,
  reject = false,
) {
  log(step, 'before', { input, expected });
  const [response] = await Promise.all([
    p.waitForResponse(
      (r) => r.request().method() === method && new URL(r.url()).pathname === '/admin/basic/' + path,
      { timeout: 18000 },
    ),
    run(),
  ]);
  const body = await response.json();
  const request = response.request();
  const params =
    method === 'GET' ? Object.fromEntries(new URL(request.url()).searchParams) : request.postDataJSON();
  const data = body.data;
  const summary =
    path === 'warehouse/tree'
      ? data?.map((v: any) => ({ id: v.id, matched: v.matched, enabled: v.enabled }))
      : path === 'location/page'
      ? {
          total: data?.total,
          rows: data?.list?.map((v: any) => ({
            id: v.id,
            code: v.code,
            name: v.name,
            enabled: v.enabled,
            isEmptyBox: v.isEmptyBox,
            capacityQty: v.capacityQty,
          })),
        }
      : method === 'GET'
      ? { id: data?.id, code: data?.code, name: data?.name, remark: data?.remark }
      : data;
  log(step, 'actual', {
    method,
    path,
    params,
    http: response.status(),
    code: body.code,
    msg: body.msg,
    result: summary,
  });
  expect(response.ok()).toBeTruthy();
  if (reject) {
    expect(body.code).not.toBe(0);
    expect(body.msg).toContain('库位');
  } else expect(body.code, body.msg).toBe(0);
  return data;
}
test.beforeEach(async ({ page: p }) => {
  const tree = await action(
    p,
    '打开仓库档案',
    '档案管理 → 仓库档案',
    '树中有根节点',
    () => p.goto(new URL('/#/business/basic/warehouse/list', process.env.BASE_URL).href),
    'GET',
    'warehouse/tree',
  );
  const root = tree.find((v: any) => v.root);
  expect(root.code).toBe('Warehouse');
  await row(left(p), root.id).getByText('仓库【Warehouse】').click();
  await expect(right(p)).toContainText('请选择一个业务仓库');
});
async function create(p: Page, values: ReturnType<typeof sample>, warehouseId?: string) {
  const area = warehouseId ? right(p) : left(p);
  const kind = warehouseId ? '库位' : '仓库';
  const step = '新建' + kind + values.code;
  log(step, 'form', { ...values, warehouseId });
  await button(area, '新建').click();
  await field(p, 'code').fill(values.code);
  await field(p, 'name').fill(values.name);
  if (warehouseId) await field(p, 'capacityQty').fill('0');
  const id = await action(
    p,
    step,
    { ...values, ...(warehouseId ? { warehouseId, capacityQty: 0 } : {}) },
    '保存成功，返回编号，列表显示名称、编码及启用状态',
    () => button(p, '保存').click(),
    'POST',
    warehouseId ? 'location' : 'warehouse',
  );
  log(step, 'resource', { id, kind, ...values, warehouseId, state: '新建' });
  expect(id).toEqual(expect.any(String));
  await expect(row(area, id)).toContainText(values.name);
  await expect(row(area, id)).toContainText(values.code);
  await expect(row(area, id)).toContainText('启用');
  if (!warehouseId) await expect(right(p).locator('h3')).toContainText(values.name);
  return id as string;
}
test('WH01 根节点保护与必填校验', async ({ page: p }) => {
  log('根节点', 'before', {
    input: '选中仓库【Warehouse】',
    expected: '详情、移动、上移、下移、删除和新建库位禁用',
  });
  for (const name of ['详情', '移动', '上移', '下移', '删除']) await expect(button(left(p), name)).toBeDisabled();
  await expect(button(right(p), '新建')).toBeDisabled();
  log('根节点', 'actual', '六项操作均禁用');
  log('空名称', 'before', { input: { name: '', code: '' }, expected: '提示请输入名称，未发送新建请求' });
  let writes = 0;
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/admin/basic/warehouse')) writes++;
  });
  await button(left(p), '新建').click();
  await expect(field(p, 'name')).toBeEditable();
  await button(p, '保存').click();
  await expect(p.getByText('请输入名称', { exact: true })).toBeVisible();
  log('空名称', 'actual', { 提示: '请输入名称', 新建请求数: writes });
  expect(writes).toBe(0);
});
test('WH02 仓库编辑、筛选与删除', async ({ page: p }) => {
  const a = sample(),
    b = sample();
  const id = await create(p, a);
  await left(p).getByText('仓库【Warehouse】', { exact: true }).click();
  const other = await create(p, b);
  const search = async (code: string, ids: string[]) => {
    await left(p).getByPlaceholder('编码 / 名称').fill(code);
    const tree = await action(
      p,
      '查询' + code,
      code,
      '匹配仓库：' + (ids.join('、') || '无'),
      () => button(left(p), '查询').click(),
      'GET',
      'warehouse/tree',
    );
    expect(tree.filter((v: any) => !v.root && v.matched !== false).map((v: any) => v.id)).toEqual(ids);
    await expect(left(p)).toContainText('共 ' + ids.length + ' 个仓库');
    await expect(row(left(p), other)).toHaveCount(ids.includes(other) ? 1 : 0);
  };
  await search(a.code, [id]);
  await row(left(p), id).click();
  const detail = await action(
    p,
    '查看详情',
    id,
    '编码及名称与创建一致',
    () => button(left(p), '详情').click(),
    'GET',
    'warehouse/' + id,
  );
  expect(detail).toMatchObject(a);
  await expect(field(p, 'code')).toHaveValue(a.code);
  const remark = '春季成衣集中存放';
  await field(p, 'remark').fill(remark);
  await action(
    p,
    '修改备注',
    { id, remark },
    '保存后树行显示新备注',
    () => button(p, '保存').click(),
    'PUT',
    'warehouse',
  );
  await expect(row(left(p), id)).toContainText(remark);
  await remove(p, left(p), id, a.name, false);
  await expect(row(left(p), id)).toHaveCount(0);
  await search(a.code, []);
  await search(b.code, [other]);
});
async function remove(p: Page, area: Locator, id: string, name: string, reject: boolean, location = false) {
  await button(area, '删除').click();
  const dialog = p.locator('.ant-modal:visible');
  await expect(dialog).toContainText(name);
  await action(
    p,
    (reject ? '拦截删除' : '删除') + name,
    id,
    reject ? '已有库位，拒绝删除并提示库位原因' : '确认后删除成功',
    () => button(dialog, '删除').click(),
    'DELETE',
    location ? 'location' : 'warehouse',
    reject,
  );
  await expect(dialog).toBeHidden();
}
test('WH03 直属库位、批量操作与有库位禁删', async ({ page: p }) => {
  const a = sample(),
    id = await create(p, a),
    area = right(p);
  const code = '00L-' + tag();
  const first = await create(p, { code: code + '-A2', name: '东区二号架' }, id);
  const second = await create(p, { code: code + '-A10', name: '西区十号架' }, id);
  async function check(step: string, enabled: boolean, empty: boolean, deleted = false) {
    const data = await action(
      p,
      step,
      id,
      '仅直属库位：' +
        (deleted
          ? '只剩西区十号架'
          : '东区二号架' +
            (enabled ? '启用' : '停用') +
            (empty ? '、空箱' : '、非空箱') +
            '；西区十号架启用、非空箱'),
      () => button(area, '查询').click(),
      'GET',
      'location/page',
    );
    expect(data.total).toBe(deleted ? 1 : 2);
    const peer = data.list.find((v: any) => v.id === second);
    expect(peer).toMatchObject({ enabled: true, isEmptyBox: false, warehouseId: id });
    if (!deleted) {
      const target = data.list.find((v: any) => v.id === first);
      expect(target).toMatchObject({ enabled, isEmptyBox: empty, warehouseId: id });
      expect([0, '0']).toContain(target.capacityQty);
      await expect(row(area, first)).toContainText(enabled ? '启用' : '停用');
    } else await expect(row(area, first)).toHaveCount(0);
    await expect(row(area, second)).toContainText('启用');
  }
  await check('初始状态', true, false);
  await remove(p, left(p), id, a.name, true);
  await expect(row(left(p), id)).toBeVisible();
  await check('禁删后复查', true, false);
  const select = async () => row(area, first).locator('input[type=checkbox]').check();
  for (const name of ['批量停用', '批量启用', '批量是否空箱']) {
    await select();
    await button(area, name).click();
    const dialog = p.locator('.ant-modal:visible');
    const empty = name === '批量是否空箱';
    if (empty) await dialog.getByText('是，设为空箱').click();
    await action(
      p,
      name,
      first,
      '只更新东区二号架',
      () => button(dialog, '确定').click(),
      'PUT',
      empty ? 'location/empty-box' : 'location/status',
    );
    await expect(dialog).toBeHidden();
    await check(name + '复查', name !== '批量停用', empty);
  }
  await select();
  await remove(p, area, first, '东区二号架', false, true);
  await check('删除后复查', true, true, true);
});

test('WH04 操作手册', async ({ page: p }) => {
  log('操作手册', 'before', {
    input: '库位区 → 操作手册',
    expected: '当前菜单有关联文档，展示仓库、库位、导入及批量操作说明',
  });
  const [r] = await Promise.all([
    p.waitForResponse((r) => r.url().includes('/admin/support/helpDoc/list/')),
    button(right(p), '操作手册').click(),
  ]);
  const b = await r.json();
  log('操作手册', 'actual', {
    path: new URL(r.url()).pathname,
    http: r.status(),
    code: b.code,
    关联数: b.data?.length,
    文档编号: b.data?.[0]?.id,
  });
  expect(b.code).toBe(0);
  expect(b.data.length).toBeGreaterThan(0);
  const frame = p.frameLocator('iframe.manual').locator('body');
  await expect(frame).toBeVisible();
  const content = await frame.innerText();
  const topics = ['仓库', '库位', '导入', '批量'];
  log('手册正文', 'actual', { 可见主题: topics.filter((t) => content.includes(t)) });
  for (const t of topics) expect(content).toContain(t);
});
for (const [id, label, scope, path] of [
  ['WH05', '仓库', left, 'warehouse'],
  ['WH06', '库位', right, 'location'],
] as const) {
  test(id + ' ' + label + '导入模板', async ({ page: p }) => {
    log('下载模板', 'before', {
      input: label + ' → 导入 → 下载模板',
      expected: '未选文件禁止提交，下载非空 Excel 工作簿',
    });
    await button(scope(p), '导入').click();
    await expect(button(p, '上传并导入')).toBeDisabled();
    const [r, download] = await Promise.all([
      p.waitForResponse((r) => r.url().endsWith('/' + path + '/import-template')),
      p.waitForEvent('download'),
      button(p, '下载模板').click(),
    ]);
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const file = Buffer.concat(chunks);
    const workbook = file.includes(Buffer.from('xl/workbook.xml'));
    log('下载模板', 'actual', {
      path: new URL(r.url()).pathname,
      http: r.status(),
      未选文件提交: '禁用',
      文件: download.suggestedFilename(),
      字节: file.length,
      工作簿: workbook,
    });
    expect(r.ok()).toBeTruthy();
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
    expect(workbook).toBe(true);
  });
}
