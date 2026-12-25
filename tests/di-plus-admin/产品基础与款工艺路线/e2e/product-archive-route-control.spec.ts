/** @author lzl */
import { test, expect, type Page, type Locator, type Response } from '@playwright/test';
import { randomBytes, randomInt } from 'node:crypto';

const tag = () => randomBytes(3).toString('hex');
const pick = <T>(arr: readonly T[]) => arr[randomInt(arr.length)];

const SUIT_NAMES = ['经典平驳领上衣', '双排扣西装马甲', '高腰直筒西裤', '收腰修身半裙', '落肩休闲夹克'] as const;
const CRAFT_CAT_NAMES = ['针织车缝工艺', '梭织整烫工艺', '特种绣花工艺', '后道检验工艺'] as const;
const CRAFT_SUB_NAMES = ['领口包边工艺', '袖口打枣工艺', '下摆双针工艺', '口袋止口工艺'] as const;
const CRAFT_NAMES = ['双针罗纹包边工艺', '四针六线拼缝工艺', '链式暗线压明工艺', '蒸汽定型归拔工艺'] as const;
const SIZE_CAT_NAMES = ['上装基础尺寸', '外套标准尺寸', '卫衣常规尺寸', '衬衫版型尺寸'] as const;
const PATTERN_NAMES = ['双针拷边车花', '撞色链式压线', '立体提花装饰', '精工暗缝止口'] as const;

const btn = (area: Page | Locator, name: string) =>
  area.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });

const rowByKey = (area: Page | Locator, id: string) => area.locator(`tr[data-row-key="${id}"]`);

function log(stepId: string, phase: 'before' | 'resource' | 'actual', value: unknown) {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: test.info().title.split(' ')[0],
        account: '配置测试账号',
        stepId,
        phase,
        value,
      }),
  );
}

async function waitApi(
  page: Page,
  stepId: string,
  input: unknown,
  expected: string,
  run: () => Promise<unknown>,
  method: string,
  pathMatcher: string | RegExp,
  options: { allowNonZero?: boolean; matchUrl?: (url: URL) => boolean } = {},
) {
  log(stepId, 'before', { input, expected });
  const [res] = await Promise.all([
    page.waitForResponse((r: Response) => {
      if (r.request().method() !== method) return false;
      const u = new URL(r.url());
      const p = u.pathname;
      const pathOk = typeof pathMatcher === 'string' ? p === pathMatcher : pathMatcher.test(p);
      if (!pathOk) return false;
      return options.matchUrl ? options.matchUrl(u) : true;
    }, { timeout: 25000 }),
    run(),
  ]);
  const body = await res.json();
  const req = res.request();
  let params: unknown = null;
  try {
    params = method === 'GET' ? Object.fromEntries(new URL(req.url()).searchParams) : req.postDataJSON();
  } catch {
    params = null;
  }
  const data = body?.data;
  const resultSummary =
    data && typeof data === 'object' && 'total' in data && Array.isArray(data.list)
      ? {
          total: data.total,
          count: data.list.length,
          sampleIds: data.list.slice(0, 5).map((x: any) => x.id),
        }
      : Array.isArray(data)
      ? { count: data.length, sampleIds: data.slice(0, 5).map((x: any) => x.id) }
      : data && typeof data === 'object'
      ? {
          id: data.id,
          code: data.code,
          name: data.name,
          status: data.status,
          checkState: data.checkState ?? data.header?.checkState,
          version: data.version ?? data.header?.version,
          rowCount: Array.isArray(data.rows) ? data.rows.length : Array.isArray(data.routes) ? data.routes.length : undefined,
        }
      : data;
  log(stepId, 'actual', {
    method,
    path: new URL(res.url()).pathname,
    params,
    http: res.status(),
    code: body?.code,
    msg: body?.msg,
    result: resultSummary,
  });
  expect(res.ok()).toBeTruthy();
  if (options.allowNonZero) {
    expect(body?.code).not.toBe(0);
  } else {
    expect(body?.code, body?.msg).toBe(0);
  }
  return { body, data, res };
}

async function confirmPop(page: Page) {
  const modal = page.locator('.ant-modal-confirm:visible').last();
  await expect(modal).toBeVisible({ timeout: 10000 });
  const okBtn = modal.locator('.ant-modal-confirm-btns button:visible').last();
  await okBtn.click();
}

async function findRowIndexByInput(table: Locator, placeholder: string, expected: string): Promise<number> {
  const rows = table.locator('tbody tr[data-row-key]');
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    const inp = rows.nth(i).getByPlaceholder(placeholder);
    if ((await inp.count()) > 0 && (await inp.first().inputValue()) === expected) {
      return i;
    }
  }
  return -1;
}

async function closeDirtyPanel(page: Page) {
  await btn(page, '取消').last().click();
  const confirm = page.locator('.ant-modal-confirm:visible, .ant-modal-wrap:visible').filter({ hasText: /放弃|未保存|离开/ }).last();
  if (await confirm.isVisible({ timeout: 1500 }).catch(() => false)) {
    const discardBtn = confirm.locator('button:visible').filter({ hasText: /不保存|放弃|确定|离开/ }).first();
    await discardBtn.click();
  }
  await page.waitForTimeout(300);
}

async function selectVisibleOption(page: Page, index = 0) {
  const dropdown = page.locator('.ant-select-dropdown:visible:not(.ant-select-dropdown-hidden)').last();
  await expect(dropdown).toBeVisible({ timeout: 10000 });
  const options = dropdown.locator('.ant-select-item-option:not(.ant-select-item-option-disabled)');
  await expect(options.nth(index)).toBeVisible({ timeout: 10000 });
  const opt = options.nth(index);
  const text = (await opt.innerText()).trim();
  await opt.click({ force: true });
  await page.waitForTimeout(150);
  return text;
}

async function gotoHash(page: Page, hash: string, waitPath: string | RegExp) {
  const url = new URL(hash, process.env.BASE_URL).href;
  const [res] = await Promise.all([
    page.waitForResponse((r) => {
      if (r.request().method() !== 'GET') return false;
      const p = new URL(r.url()).pathname;
      return typeof waitPath === 'string' ? p === waitPath : waitPath.test(p);
    }, { timeout: 25000 }),
    page.goto(url, { waitUntil: 'domcontentloaded' }),
  ]);
  const body = await res.json();
  expect(res.ok()).toBeTruthy();
  expect(body?.code, body?.msg).toBe(0);
  return body?.data;
}

/* ============================================================================
 * 1. 套装部位档案
 * ============================================================================ */

test('E2E-SP-01 套装部位名称必填前端拦截', async ({ page }) => {
  await gotoHash(page, '/#/business/product/suit-part/list', '/admin/product/suit-part/page');
  let postCount = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/product/suit-part') postCount++;
  });
  log('SP01-1', 'before', { input: { code: '', name: '' }, expected: '表单提示名称必填，不发送创建请求' });
  await btn(page, '新建').first().click();
  const nameInput = page.getByPlaceholder('请输入套装部位名称');
  await expect(nameInput).toBeVisible();
  await btn(page, '保存').last().click();
  const errTip = page.locator('.ant-form-item-explain-error:visible').first();
  await expect(errTip).toBeVisible();
  const errText = (await errTip.innerText()).trim();
  log('SP01-1', 'actual', { errText, postCount });
  expect(errText).toContain('名称');
  expect(postCount).toBe(0);
});

test('E2E-SP-02 套装部位自动编码、详情编辑、筛选、重复编码拦截与空闲删除', async ({ page }) => {
  await gotoHash(page, '/#/business/product/suit-part/list', '/admin/product/suit-part/page');
  const batch = tag();
  const autoName = `${pick(SUIT_NAMES)}（秋季版）`;
  const updatedName = `${autoName}精修`;
  const prefix = `SPX${batch.toUpperCase()}`;
  const recA = { code: `${prefix}A`, name: `毛呢双面大衣上身` };
  const recB = { code: `${prefix}B`, name: `丝绒临时配饰挂片` };

  // 1. 自动编码新建
  await btn(page, '新建').first().click();
  await page.getByPlaceholder('请输入套装部位名称').fill(autoName);
  await page.getByPlaceholder('请输入备注').fill('秋季系列自动编号套装部位');
  const { data: createdId } = await waitApi(
    page,
    'SP02-1',
    { code: '', name: autoName, remark: '秋季系列自动编号套装部位' },
    '自动生成 SP 编码并落库',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/suit-part',
  );
  expect(typeof createdId).toBe('string');

  // 等待列表刷新后按名称查询核对自动编码
  await page.getByPlaceholder('套装部位名称', { exact: true }).fill(autoName);
  const { data: autoPage } = await waitApi(
    page,
    'SP02-2',
    { name: autoName },
    '列表命中刚建自动编码记录且编码以 SP 开头',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
  );
  const autoRow = autoPage.list.find((x: any) => x.id === createdId);
  expect(autoRow).toBeTruthy();
  expect(autoRow.code).toMatch(/^SP/);
  log('SP02-1', 'resource', { kind: '套装部位(自动编码)', id: createdId, code: autoRow.code, name: autoName, state: '保留' });

  // 2. 打开详情修改名称并查变更记录
  await rowByKey(page, createdId).click();
  await waitApi(
    page,
    'SP02-3',
    { id: createdId },
    '打开详情回显数据',
    () => btn(page, '详情').first().click(),
    'GET',
    `/admin/product/suit-part/${createdId}`,
  );
  await page.getByPlaceholder('请输入套装部位名称').fill(updatedName);
  await page.getByPlaceholder('请输入备注').fill('已完善版型备注');
  await waitApi(
    page,
    'SP02-4',
    { id: createdId, name: updatedName, remark: '已完善版型备注' },
    '详情修改保存成功',
    () => btn(page, '保存').last().click(),
    'PUT',
    '/admin/product/suit-part',
  );

  // 打开变更记录 Tab 验证日志
  await page.getByPlaceholder('套装部位名称', { exact: true }).fill(updatedName);
  await waitApi(
    page,
    'SP02-5',
    { name: updatedName },
    '修改后按新名称查询命中',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
  );
  await rowByKey(page, createdId).click();
  await waitApi(
    page,
    'SP02-5b',
    { id: createdId },
    '再次打开详情',
    () => btn(page, '详情').first().click(),
    'GET',
    `/admin/product/suit-part/${createdId}`,
  );
  const { data: logPage } = await waitApi(
    page,
    'SP02-6',
    { tab: '变更记录', id: createdId },
    '变更记录返回至少 1 条日志',
    () => page.getByText('变更记录', { exact: true }).last().click(),
    'GET',
    `/admin/product/suit-part/${createdId}/logs`,
  );
  expect(logPage.total).toBeGreaterThanOrEqual(1);
  await btn(page, '取消').last().click();

  // 3. 新建同前缀手工编码记录 A 和 B
  for (const [stepId, rec] of [
    ['SP02-7A', recA],
    ['SP02-7B', recB],
  ] as const) {
    await btn(page, '新建').first().click();
    await page.getByPlaceholder(/留空由系统自动生成 SP 编号/).fill(rec.code);
    await page.getByPlaceholder('请输入套装部位名称').fill(rec.name);
    const { data: rid } = await waitApi(
      page,
      stepId,
      rec,
      '手工编码创建成功',
      () => btn(page, '保存').last().click(),
      'POST',
      '/admin/product/suit-part',
    );
    (rec as any).id = rid;
    log(stepId, 'resource', { kind: '套装部位', id: rid, code: rec.code, name: rec.name, state: rec === recA ? '保留' : '待删验证' });
  }

  // 4. 精准筛选：前缀命中 2 条、A 名称命中 1 条、不存在名称命中 0 条
  await btn(page, '重置').first().click();
  await page.getByPlaceholder('套装部位编码', { exact: true }).fill(prefix);
  const { data: twoPage } = await waitApi(
    page,
    'SP02-8',
    { code: prefix },
    '按隔离前缀查询命中 2 条',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
    { matchUrl: (u) => u.searchParams.get('code') === prefix },
  );
  expect(twoPage.total).toBe(2);

  await page.getByPlaceholder('套装部位名称', { exact: true }).fill(recA.name);
  const { data: onePage } = await waitApi(
    page,
    'SP02-9',
    { code: prefix, name: recA.name },
    '组合编码与名称精确命中 A（1 条）',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
    { matchUrl: (u) => u.searchParams.get('code') === prefix && u.searchParams.get('name') === recA.name },
  );
  expect(onePage.total).toBe(1);
  expect(onePage.list[0].code).toBe(recA.code);

  await page.getByPlaceholder('套装部位名称', { exact: true }).fill('无匹配套装部位样本');
  const { data: zeroPage } = await waitApi(
    page,
    'SP02-10',
    { code: prefix, name: '无匹配套装部位样本' },
    '无匹配名称返回 0 条',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
    { matchUrl: (u) => u.searchParams.get('name') === '无匹配套装部位样本' },
  );
  expect(zeroPage.total).toBe(0);

  // 5. 负向：重复编码提交被后端拦截
  await btn(page, '新建').first().click();
  await page.getByPlaceholder(/留空由系统自动生成 SP 编号/).fill(recA.code);
  await page.getByPlaceholder('请输入套装部位名称').fill('重复编码校验样本');
  await waitApi(
    page,
    'SP02-11',
    { code: recA.code, name: '重复编码校验样本' },
    '后端返回非 0 业务码拒绝重复编码',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/suit-part',
    { allowNonZero: true },
  );
  await closeDirtyPanel(page);

  // 6. 空闲删除 B 并回查确认消失
  await page.getByPlaceholder('套装部位名称', { exact: true }).fill('');
  await page.getByPlaceholder('套装部位编码', { exact: true }).fill(recB.code);
  await waitApi(
    page,
    'SP02-12a',
    { code: recB.code },
    '定位待删除记录 B',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
    { matchUrl: (u) => u.searchParams.get('code') === recB.code },
  );
  await rowByKey(page, (recB as any).id).click();
  await btn(page, '删除').first().click();
  await waitApi(
    page,
    'SP02-12b',
    { id: (recB as any).id, code: recB.code },
    '空闲删除 B 成功',
    () => confirmPop(page),
    'DELETE',
    '/admin/product/suit-part',
  );
  const { data: afterDel } = await waitApi(
    page,
    'SP02-12c',
    { code: recB.code },
    '回查已删除编码返回 0 条',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/suit-part/page',
  );
  expect(afterDel.total).toBe(0);
  log('SP02-12c', 'resource', { kind: '套装部位', id: (recB as any).id, code: recB.code, state: '已删除' });
});

/* ============================================================================
 * 2. 工艺说明（分类树 + 主档）
 * ============================================================================ */

test('E2E-CR-01 工艺说明分类与主档必填校验', async ({ page }) => {
  await gotoHash(page, '/#/business/product/craft/list', '/admin/product/craft/page');
  const sider = page.locator('.product-craft-sider');
  const main = page.locator('.product-craft-main');
  let catPosts = 0;
  let craftPosts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/product/craft-category') catPosts++;
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/product/craft') craftPosts++;
  });

  log('CR01-1', 'before', { input: '工艺说明分类空名称保存', expected: '前端拦截，不发 POST' });
  await btn(sider, '新建').first().click();
  await expect(page.getByPlaceholder('请输入分类名称')).toBeVisible();
  await btn(page, '保存').last().click();
  await expect(page.locator('.ant-form-item-explain-error:visible').first()).toBeVisible();
  log('CR01-1', 'actual', { catPosts });
  expect(catPosts).toBe(0);
  await btn(page, '取消').last().click();

  log('CR01-2', 'before', { input: '工艺说明主档空填保存', expected: '前端拦截提示分类和名称必填，不发 POST' });
  await btn(main, '新建').first().click();
  await expect(page.getByPlaceholder('请输入工艺说明名称')).toBeVisible();
  await btn(page, '保存').last().click();
  await expect(page.locator('.ant-form-item-explain-error:visible').first()).toBeVisible();
  log('CR01-2', 'actual', { craftPosts });
  expect(craftPosts).toBe(0);
});

test('E2E-CR-02 工艺说明多级分类树、建档改写、分类隔离、非空分类删拦与空闲删除', async ({ page }) => {
  await gotoHash(page, '/#/business/product/craft/list', '/admin/product/craft/page');
  const sider = page.locator('.product-craft-sider');
  const main = page.locator('.product-craft-main');
  const batch = tag();
  const parentName = `${pick(CRAFT_CAT_NAMES)}${batch}`;
  const childName = `${pick(CRAFT_SUB_NAMES)}${batch}`;
  const emptyCatName = `临时归档工艺类${batch}`;
  const craftName = `${pick(CRAFT_NAMES)}（精工）`;
  const tempCraftName = `临时待删试样工艺${batch}`;

  // 1. 新建顶级父分类
  await btn(sider, '新建').first().click();
  await page.getByPlaceholder('请输入分类名称').fill(parentName);
  const { data: parentId } = await waitApi(
    page,
    'CR02-1',
    { name: parentName },
    '创建顶级工艺说明分类并自动分配 CF 编号',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/craft-category',
  );
  log('CR02-1', 'resource', { kind: '工艺说明分类(父)', id: parentId, name: parentName, state: '保留' });

  // 选中父分类并加下级子分类
  const parentNode = sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: parentName }).first();
  await expect(parentNode).toBeVisible();
  await parentNode.click();
  await btn(sider, '加下级').first().click();
  await page.getByPlaceholder('请输入分类名称').fill(childName);
  const { data: childId } = await waitApi(
    page,
    'CR02-2',
    { parentId, name: childName },
    '创建下级工艺说明分类',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/craft-category',
  );
  log('CR02-2', 'resource', { kind: '工艺说明分类(子)', id: childId, parentId, name: childName, state: '保留' });

  // 新建空白同级分类（用于隔离验证与空闲删除）
  await btn(sider, '新建').first().click();
  await page.getByPlaceholder('请输入分类名称').fill(emptyCatName);
  const { data: emptyCatId } = await waitApi(
    page,
    'CR02-3',
    { name: emptyCatName },
    '创建空白工艺说明分类',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/craft-category',
  );
  log('CR02-3', 'resource', { kind: '工艺说明分类(临时)', id: emptyCatId, name: emptyCatName, state: '待删验证' });

  // 2. 选中子分类，右侧新建工艺说明（自动预填所属分类与 CR 编号）
  // Ant Design Vue a-tree 动态新增子节点后父节点可能折叠，先确认展开
  const childNode = sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: childName }).first();
  if (!(await childNode.isVisible().catch(() => false))) {
    const parentRow = sider.locator('.ant-tree-treenode').filter({ hasText: parentName }).first();
    const switcher = parentRow.locator('.ant-tree-switcher_close');
    if (await switcher.count()) {
      await switcher.first().click();
    }
  }
  await expect(childNode).toBeVisible({ timeout: 10000 });
  await waitApi(
    page,
    'CR02-4a',
    { categoryId: childId },
    '选中子分类刷新右侧工艺说明列表',
    () => childNode.click(),
    'GET',
    '/admin/product/craft/page',
    { matchUrl: (u) => u.searchParams.get('categoryId') === String(childId) },
  );
  await btn(main, '新建').first().click();
  await page.getByPlaceholder('请输入工艺说明名称').fill(craftName);
  await page.getByPlaceholder('请输入纯文本工艺描述（最多 2000 字）').fill('针距每寸12针，领口包边宽度1.2厘米，平服不起皱。');
  await page.getByPlaceholder('请输入备注').fill('针织类通用标准工艺');
  const { data: craftId } = await waitApi(
    page,
    'CR02-4b',
    { categoryId: childId, name: craftName },
    '子分类下创建工艺说明成功',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/craft',
  );
  await expect(rowByKey(main, craftId)).toBeVisible();
  log('CR02-4b', 'resource', { kind: '工艺说明', id: craftId, categoryId: childId, name: craftName, state: '保留' });

  // 3. 详情编辑并验证变更记录
  await rowByKey(main, craftId).click();
  await waitApi(
    page,
    'CR02-5a',
    { id: craftId },
    '打开工艺说明详情',
    () => btn(main, '详情').first().click(),
    'GET',
    `/admin/product/craft/${craftId}`,
  );
  await page.getByPlaceholder('请输入纯文本工艺描述（最多 2000 字）').fill('针距每寸13针，领口包边宽度1.2厘米，双针压线均匀。');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/product/craft/page'),
    waitApi(
      page,
      'CR02-5b',
      { id: craftId, description: '针距每寸13针，领口包边宽度1.2厘米，双针压线均匀。' },
      '修改工艺描述保存成功',
      () => btn(page, '保存').last().click(),
      'PUT',
      '/admin/product/craft',
    ),
  ]);
  await expect(page.getByPlaceholder('请输入工艺说明名称')).toBeHidden({ timeout: 10000 });
  await page.waitForTimeout(300);

  // 4. 分类过滤隔离：选中空白分类命中 0 条；切回子分类命中 1 条
  const emptyNode = sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: emptyCatName }).first();
  const { data: emptyCraftPage } = await waitApi(
    page,
    'CR02-6a',
    { categoryId: emptyCatId },
    '空白分类下工艺说明为 0 条',
    () => emptyNode.click(),
    'GET',
    '/admin/product/craft/page',
    { matchUrl: (u) => u.searchParams.get('categoryId') === String(emptyCatId) },
  );
  expect(emptyCraftPage.total).toBe(0);

  const { data: childCraftPage } = await waitApi(
    page,
    'CR02-6b',
    { categoryId: childId },
    '切回子分类精确命中 1 条工艺说明且编码以 CR 开头',
    () => childNode.click(),
    'GET',
    '/admin/product/craft/page',
    { matchUrl: (u) => u.searchParams.get('categoryId') === String(childId) },
  );
  expect(childCraftPage.total).toBe(1);
  expect(childCraftPage.list[0].code).toMatch(/^CR/);

  // 5. 负向：尝试删除已有工艺的子分类与已有下级的父分类均被拦截
  await btn(sider, '删除').first().click();
  await waitApi(
    page,
    'CR02-7a',
    { categoryId: childId },
    '含工艺说明的分类删除被后端拦截',
    () => confirmPop(page),
    'DELETE',
    '/admin/product/craft-category',
    { allowNonZero: true },
  );
  await parentNode.click();
  await btn(sider, '删除').first().click();
  await waitApi(
    page,
    'CR02-7b',
    { categoryId: parentId },
    '含下级子分类的父分类删除被后端拦截',
    () => confirmPop(page),
    'DELETE',
    '/admin/product/craft-category',
    { allowNonZero: true },
  );

  // 6. 新建临时工艺并空闲删除，随后删除空白分类
  await childNode.click();
  await btn(main, '新建').first().click();
  await page.getByPlaceholder('请输入工艺说明名称').fill(tempCraftName);
  const { data: tempCraftId } = await waitApi(
    page,
    'CR02-8a',
    { categoryId: childId, name: tempCraftName },
    '创建临时待删工艺说明',
    () => btn(page, '保存').last().click(),
    'POST',
    '/admin/product/craft',
  );
  await expect(rowByKey(main, tempCraftId)).toBeVisible();
  await rowByKey(main, tempCraftId).click();
  await btn(main, '删除').first().click();
  await waitApi(
    page,
    'CR02-8b',
    { id: tempCraftId },
    '空闲删除临时工艺说明成功',
    () => confirmPop(page),
    'DELETE',
    '/admin/product/craft',
  );
  await expect(rowByKey(main, tempCraftId)).toHaveCount(0);
  log('CR02-8b', 'resource', { kind: '工艺说明', id: tempCraftId, name: tempCraftName, state: '已删除' });

  await emptyNode.click();
  await btn(sider, '删除').first().click();
  await waitApi(
    page,
    'CR02-9',
    { id: emptyCatId },
    '空闲删除空白分类成功',
    () => confirmPop(page),
    'DELETE',
    '/admin/product/craft-category',
  );
  await expect(sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: emptyCatName })).toHaveCount(0);
  log('CR02-9', 'resource', { kind: '工艺说明分类', id: emptyCatId, name: emptyCatName, state: '已删除' });
});

/* ============================================================================
 * 3. 尺寸部位档案（分类绑定尺码组 + 动态尺码矩阵 + 生成尺寸 + 双删除 + 汇总）
 * ============================================================================ */

test('E2E-ZP-01 尺寸部位分类绑定尺码组、动态尺码矩阵生成尺寸保存、启停、矩阵删除与汇总筛选', async ({ page }) => {
  await gotoHash(page, '/#/business/product/size-part/list', '/admin/product/size-part/page');
  const sider = page.locator('.product-size-part-sider');
  const batch = tag();
  const catName = `${pick(SIZE_CAT_NAMES)}${batch}`;
  const part1Name = `后中衣长`;
  const part2Name = `临时肩宽${batch}`;

  // 1. 左侧新建尺寸部位分类并绑定既有尺码组
  await btn(sider, '新建').first().click();
  await page.getByPlaceholder('请输入分类名称').fill(catName);
  const sizeGroupItem = page.locator('.ant-form-item').filter({ hasText: '尺码组' }).last();
  await sizeGroupItem.locator('.ant-select-selector').click();
  const pickedSizeGroup = await selectVisibleOption(page, 0);
  const [, { data: catId }] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/product/size-part-category/tree'),
    waitApi(
      page,
      'ZP01-1',
      { name: catName, sizeGroup: pickedSizeGroup },
      '新建尺寸部位分类绑定尺码组并分配 ZC 编号',
      () => btn(page, '保存').last().click(),
      'POST',
      '/admin/product/size-part-category',
    ),
  ]);
  log('ZP01-1', 'resource', { kind: '尺寸部位分类', id: catId, name: catName, sizeGroup: pickedSizeGroup, state: '保留' });

  // 2. 选中分类进入动态尺码矩阵（通过左侧定位框精准定位该节点，避免树滚动或动画遮挡）
  await expect(page.getByPlaceholder('请输入分类名称')).toBeHidden({ timeout: 10000 });
  await expect(sider.locator('.ant-spin-spinning')).toHaveCount(0, { timeout: 10000 });
  await sider.getByPlaceholder('定位尺寸部位分类').fill(catName);
  const catNode = sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: catName }).first();
  await expect(catNode).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(300);
  const { data: matrixData } = await waitApi(
    page,
    'ZP01-2',
    { categoryId: catId },
    '切换动态尺码矩阵并返回尺码列',
    () => catNode.click(),
    'GET',
    '/admin/product/size-part/matrix',
    { matchUrl: (u) => u.searchParams.get('categoryId') === String(catId) },
  );
  const sizeCols: Array<{ sizeId: string; code: string; name: string }> = matrixData?.sizes ?? [];
  expect(sizeCols.length).toBeGreaterThanOrEqual(2);
  const matrix = page.locator('.size-part-matrix');
  await expect(matrix).toBeVisible();
  // 验证表头包含尺码列
  for (const col of sizeCols.slice(0, 3)) {
    await expect(matrix.locator('th').filter({ hasText: col.name }).first()).toBeVisible();
  }

  // 选择基准尺码（选第 2 个尺码以测试左右双向跳码）
  const baseSizeBox = matrix.locator('.matrix-config-item').filter({ hasText: '基准尺码' });
  await baseSizeBox.locator('.ant-select-selector').click();
  const pickedBaseSize = await selectVisibleOption(page, sizeCols.length >= 2 ? 1 : 0);
  log('ZP01-3', 'actual', { pickedBaseSize, sizeColumns: sizeCols.map((c) => c.name) });

  // 3. 新增行 1：录入名称、前跳规则 2、后跳规则 2、基准尺码值 68，点击「生成尺寸」验证左右尺码自动推算
  await btn(matrix, '新增').first().click();
  const row1 = matrix.locator('tbody tr[data-row-key]').first();
  await row1.getByPlaceholder('部位名称（必填）').fill(part1Name);
  const headerTexts = (await matrix.locator('thead th').allInnerTexts()).map((s) => s.trim());
  const prevSkipIdx = headerTexts.findIndex((h) => h.startsWith('前跳规则'));
  const nextSkipIdx = headerTexts.findIndex((h) => h.startsWith('后跳规则'));
  const baseColIdx = headerTexts.findIndex((h) => h.includes('（基准）'));
  const firstSizeColIdx = headerTexts.findIndex((h) => h === sizeCols[0].name || h.startsWith(sizeCols[0].name + ' '));
  const thirdSizeColIdx = sizeCols.length >= 3 ? headerTexts.findIndex((h) => h === sizeCols[2].name || h.startsWith(sizeCols[2].name + ' ')) : -1;
  expect(prevSkipIdx).toBeGreaterThan(-1);
  expect(nextSkipIdx).toBeGreaterThan(-1);
  expect(baseColIdx).toBeGreaterThan(-1);
  expect(firstSizeColIdx).toBeGreaterThan(-1);

  await row1.locator('td').nth(prevSkipIdx).locator('input').fill('2');
  await row1.locator('td').nth(nextSkipIdx).locator('input').fill('2');
  await row1.locator('td').nth(baseColIdx).locator('input').fill('68');
  await row1.locator('td').nth(baseColIdx).locator('input').blur();

  log('ZP01-4', 'before', { input: { partName: part1Name, baseSize: pickedBaseSize, baseVal: '68', prevSkip: '2', nextSkip: '2' }, expected: '勾选行 1 点击生成尺寸自动填充左侧尺码 66 及右侧尺码 70' });
  await row1.locator('input[type="checkbox"]').first().check();
  await expect(btn(matrix, '生成尺寸').first()).toBeEnabled({ timeout: 5000 });
  await btn(matrix, '生成尺寸').first().click();
  await row1.locator('input[type="checkbox"]').first().uncheck();
  const generatedFirstVal = await row1.locator('td').nth(firstSizeColIdx).locator('input').inputValue();
  const generatedThirdVal = thirdSizeColIdx > -1 ? await row1.locator('td').nth(thirdSizeColIdx).locator('input').inputValue() : '';
  log('ZP01-4', 'actual', { firstSizeName: sizeCols[0].name, generatedFirstVal, thirdSizeName: sizeCols[2]?.name, generatedThirdVal });
  expect(Number(generatedFirstVal)).toBe(66);
  if (thirdSizeColIdx > -1) expect(Number(generatedThirdVal)).toBe(70);

  // 新增行 2（后续用于验证启停与矩阵删除）
  await btn(matrix, '新增').first().click();
  const row2 = matrix.locator('tbody tr[data-row-key]').nth(1);
  await row2.getByPlaceholder('部位名称（必填）').fill(part2Name);

  // 4. 整分类原子保存
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/product/size-part/matrix'),
    waitApi(
      page,
      'ZP01-5',
      { categoryId: catId, rows: [part1Name, part2Name], baseSize: pickedBaseSize },
      '矩阵批量保存成功并自动生成 ZP 编码',
      () => btn(matrix, '保存').first().click(),
      'PUT',
      '/admin/product/size-part/batch',
    ),
  ]);
  await page.waitForTimeout(300);
  const savedRow1 = matrix.locator('tbody tr[data-row-key]').first();
  const savedRow2 = matrix.locator('tbody tr[data-row-key]').nth(1);
  const codeColIdx = headerTexts.findIndex((h) => h === '编码' || h.startsWith('编码'));
  const part1Code = await savedRow1.locator('td').nth(codeColIdx).locator('input').inputValue();
  const part2Code = await savedRow2.locator('td').nth(codeColIdx).locator('input').inputValue();
  expect(part1Code).toMatch(/^ZP/);
  expect(part2Code).toMatch(/^ZP/);
  log('ZP01-5', 'resource', {
    kind: '尺寸部位',
    items: [
      { code: part1Code, name: part1Name, state: '保留' },
      { code: part2Code, name: part2Name, state: '待删验证' },
    ],
  });

  // 5. 勾选行 2 依次停用 -> 启用
  await savedRow2.locator('input[type="checkbox"]').first().check();
  await waitApi(
    page,
    'ZP01-6a',
    { code: part2Code, targetStatus: 0 },
    '矩阵内停用行 2 成功',
    () => btn(matrix, '停用').first().click(),
    'PUT',
    '/admin/product/size-part/status',
  );
  await expect(matrix.locator('tbody tr[data-row-key]').nth(1)).toContainText('停用');

  await matrix.locator('tbody tr[data-row-key]').nth(1).locator('input[type="checkbox"]').first().check();
  await waitApi(
    page,
    'ZP01-6b',
    { code: part2Code, targetStatus: 1 },
    '矩阵内重新启用行 2 成功',
    () => btn(matrix, '启用').first().click(),
    'PUT',
    '/admin/product/size-part/status',
  );
  await expect(matrix.locator('tbody tr[data-row-key]').nth(1)).toContainText('启用');

  // 6. 矩阵双删除语义：勾选行 2 点「删除」标为待删，点「保存」原子提交删除
  await matrix.locator('tbody tr[data-row-key]').nth(1).locator('input[type="checkbox"]').first().check();
  await btn(matrix, '删除').first().click();
  await expect(matrix.locator('tbody tr[data-row-key]').nth(1)).toContainText('待删');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/product/size-part/matrix'),
    waitApi(
      page,
      'ZP01-7',
      { deletedCode: part2Code },
      '矩阵标记待删随保存原子提交删除行 2',
      () => btn(matrix, '保存').first().click(),
      'PUT',
      '/admin/product/size-part/batch',
    ),
  ]);
  await page.waitForTimeout(300);
  await expect(matrix.locator('tbody tr[data-row-key]')).toHaveCount(1);
  log('ZP01-7', 'resource', { kind: '尺寸部位', code: part2Code, name: part2Name, state: '已删除' });

  // 7. 切回「全部」汇总视图并按行 1 编码筛选命中 1 条
  await waitApi(
    page,
    'ZP01-8a',
    { view: '全部汇总' },
    '切回全部分类汇总分页列表',
    () => btn(sider, '全部').first().click(),
    'GET',
    '/admin/product/size-part/page',
  );
  await page.getByPlaceholder('尺寸部位编码').fill(part1Code);
  const { data: sumPage } = await waitApi(
    page,
    'ZP01-8b',
    { code: part1Code },
    '汇总分页按行 1 编码精确命中 1 条',
    () => btn(page, '查询').first().click(),
    'GET',
    '/admin/product/size-part/page',
  );
  expect(sumPage.total).toBe(1);
  expect(sumPage.list[0].code).toBe(part1Code);
});

/* ============================================================================
 * 4. 款工艺路线与款号详情嵌入页签
 * ============================================================================ */

test('E2E-RT-01 款工艺路线多选新增、整款保存、审核锁定与撤审、变更记录及独立删除', async ({ page }) => {
  const itemPage = await gotoHash(page, '/#/business/product/item-route/list', '/admin/product/item-route/items/page');
  const items: Array<{ id: string; code: string; name: string; routeCheckState?: number }> = itemPage?.list ?? [];
  expect(items.length).toBeGreaterThanOrEqual(1);
  const targetItem = items.find((i) => (i.routeCheckState ?? 0) === 0) ?? items[0];

  const left = page.locator('.item-route-left');
  const right = page.locator('.item-route-right');
  const batch = tag();
  const patCode1 = `PTN-${batch.toUpperCase()}-1`;
  const patCode2 = `PTN-${batch.toUpperCase()}-2`;
  const patName1 = pick(PATTERN_NAMES);

  // 点击目标款号并等待右侧详情加载完成
  await rowByKey(left, targetItem.id).click();
  await expect(right.locator('.route-item-badge')).toContainText(targetItem.code, { timeout: 10000 });
  await page.waitForTimeout(300);
  // 若该款号此前处于已审核态，先撤审以进入测试前置
  if (await btn(right, '撤消审核').count()) {
    await waitApi(
      page,
      'RT01-0',
      { itemId: targetItem.id, action: '前置撤审' },
      '恢复未审核状态',
      () => btn(right, '撤消审核').first().click(),
      'PUT',
      '/admin/product/item-route/unaudit',
    );
    await expect(btn(right, '新增').first()).toBeEnabled({ timeout: 10000 });
  }

  // 1. 点击新增 -> 弹窗勾选第 1 条启用外发工序 -> 添加所选
  await btn(right, '新增').first().click();
  const pickerModal = page.locator('.ant-modal-wrap:visible').filter({ hasText: '选择外发工序' }).last();
  await expect(pickerModal).toBeVisible();
  const firstOutsourceCheck = pickerModal.locator('tbody tr[data-row-key] input[type="checkbox"]').first();
  await expect(firstOutsourceCheck).toBeVisible();
  await firstOutsourceCheck.check();
  await pickerModal.locator('button:visible').filter({ hasText: /添加所选/ }).click();
  await expect(pickerModal).toBeHidden();

  // 填写最后一行（新增行）的花型编码、花型名称与备注
  const newRow1 = right.locator('tbody tr[data-row-key]').last();
  await newRow1.getByPlaceholder('花型编码').fill(patCode1);
  await newRow1.getByPlaceholder('花型名称').fill(patName1);
  await newRow1.getByPlaceholder('备注').fill('车缝主工艺路线样本');

  // 2. 整款保存
  await waitApi(
    page,
    'RT01-1',
    { itemId: targetItem.id, itemCode: targetItem.code, patternCode: patCode1, patternName: patName1 },
    '整款工艺路线保存成功',
    () => btn(right, '保存').first().click(),
    'PUT',
    '/admin/product/item-route',
  );
  log('RT01-1', 'resource', { kind: '款工艺路线', itemId: targetItem.id, itemCode: targetItem.code, patternCode: patCode1, state: '保留' });
  await page.waitForTimeout(400);

  // 3. 审核锁定
  await waitApi(
    page,
    'RT01-2',
    { itemId: targetItem.id, action: '审核' },
    '整款审核成功并锁定全部编辑按钮',
    () => btn(right, '审核').first().click(),
    'PUT',
    '/admin/product/item-route/audit',
  );
  await expect(right).toContainText('已审核');
  await expect(btn(right, '新增').first()).toBeDisabled();
  await expect(btn(right, '复制工艺').first()).toBeDisabled();
  await expect(btn(right, '保存').first()).toBeDisabled();

  // 4. 撤消审核恢复可编辑
  await waitApi(
    page,
    'RT01-3',
    { itemId: targetItem.id, action: '撤消审核' },
    '撤消审核成功恢复未审核可编辑态',
    () => btn(right, '撤消审核').first().click(),
    'PUT',
    '/admin/product/item-route/unaudit',
  );
  await expect(btn(right, '新增').first()).toBeEnabled();

  // 5. 变更记录核验
  const { data: logsData } = await waitApi(
    page,
    'RT01-4',
    { itemId: targetItem.id },
    '变更记录返回至少 1 条日志',
    () => btn(right, '变更记录').first().click(),
    'GET',
    `/admin/product/item-route/${targetItem.id}/logs`,
  );
  expect(logsData.total).toBeGreaterThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // 6. 新增临时行 2 保存后勾选删除并保存确认消失
  await btn(right, '新增').first().click();
  await expect(pickerModal).toBeVisible();
  await pickerModal.locator('tbody tr[data-row-key] input[type="checkbox"]').first().check();
  await pickerModal.locator('button:visible').filter({ hasText: /添加所选/ }).click();
  const newRow2 = right.locator('tbody tr[data-row-key]').last();
  await newRow2.getByPlaceholder('花型编码').fill(patCode2);
  await newRow2.getByPlaceholder('花型名称').fill('临时待删工艺花型');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${targetItem.id}`),
    waitApi(
      page,
      'RT01-5a',
      { itemId: targetItem.id, patternCode: patCode2 },
      '保存临时路线行 2',
      () => btn(right, '保存').first().click(),
      'PUT',
      '/admin/product/item-route',
    ),
  ]);
  await page.waitForTimeout(300);

  // 找到含 patCode2 的行勾选并删除再保存（读取受控 inputValue 而非 HTML value 属性）
  const tempRowIdx = await findRowIndexByInput(right, '花型编码', patCode2);
  expect(tempRowIdx).toBeGreaterThan(-1);
  const tempTr = right.locator('tbody tr[data-row-key]').nth(tempRowIdx);
  await tempTr.locator('input[type="checkbox"]').first().check();
  await btn(right, '删除').first().click();
  await expect(right).toContainText('待提交删除 1 行');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${targetItem.id}`),
    waitApi(
      page,
      'RT01-5b',
      { itemId: targetItem.id, deletedPatternCode: patCode2 },
      '独立删除临时路线行随整款保存生效',
      () => btn(right, '保存').first().click(),
      'PUT',
      '/admin/product/item-route',
    ),
  ]);
  await page.waitForTimeout(300);
  expect(await findRowIndexByInput(right, '花型编码', patCode2)).toBe(-1);
  expect(await findRowIndexByInput(right, '花型编码', patCode1)).toBeGreaterThan(-1);
  log('RT01-5b', 'resource', { kind: '款工艺路线', itemId: targetItem.id, patternCode: patCode2, state: '已删除' });
});

test('E2E-RT-02 款工艺路线跨款追加复制与款号详情嵌入页签联动', async ({ page }) => {
  const itemPage = await gotoHash(page, '/#/business/product/item-route/list', '/admin/product/item-route/items/page');
  const items: Array<{ id: string; code: string; name: string; routeCount?: number; routeCheckState?: number }> = itemPage?.list ?? [];
  expect(items.length).toBeGreaterThanOrEqual(2);
  const srcItem = items.find((i) => (i.routeCount ?? 0) > 0) ?? items[0];
  const dstItem = items.find((i) => i.id !== srcItem.id) ?? items[1];
  const left = page.locator('.item-route-left');
  const right = page.locator('.item-route-right');
  const batch = tag();
  const uniquePat = `CPY-${batch.toUpperCase()}`;

  // 先确保源款号有一条本轮唯一花型编码的路线（确保跨款复制后可精准断言）
  await rowByKey(left, srcItem.id).click();
  await expect(right.locator('.route-item-badge')).toContainText(srcItem.code, { timeout: 10000 });
  await page.waitForTimeout(300);
  if (await btn(right, '撤消审核').count()) {
    await waitApi(
      page,
      'RT02-0a',
      { itemId: srcItem.id },
      '源款号前置撤审',
      () => btn(right, '撤消审核').first().click(),
      'PUT',
      '/admin/product/item-route/unaudit',
    );
    await expect(btn(right, '新增').first()).toBeEnabled({ timeout: 10000 });
  }
  await btn(right, '新增').first().click();
  const pickerModal = page.locator('.ant-modal-wrap:visible').filter({ hasText: '选择外发工序' }).last();
  await expect(pickerModal).toBeVisible();
  await pickerModal.locator('tbody tr[data-row-key] input[type="checkbox"]').first().check();
  await pickerModal.locator('button:visible').filter({ hasText: /添加所选/ }).click();
  const srcNewRow = right.locator('tbody tr[data-row-key]').last();
  await srcNewRow.getByPlaceholder('花型编码').fill(uniquePat);
  await srcNewRow.getByPlaceholder('花型名称').fill('跨款复制源花型');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${srcItem.id}`),
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/product/item-route/items/page'),
    waitApi(
      page,
      'RT02-1',
      { srcItemId: srcItem.id, patternCode: uniquePat },
      '在源款号新增唯一路线供复制验证',
      () => btn(right, '保存').first().click(),
      'PUT',
      '/admin/product/item-route',
    ),
  ]);
  await page.waitForTimeout(300);

  // 选中目标款号并执行「覆盖」复制（避免目标款已有历史路线时同键冲突，顺带验证覆盖二次确认弹窗！）
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${dstItem.id}`),
    rowByKey(left, dstItem.id).click(),
  ]);
  await expect(right.locator('.route-item-badge')).toContainText(dstItem.code, { timeout: 10000 });
  await page.waitForTimeout(300);
  if (await btn(right, '撤消审核').count()) {
    await waitApi(
      page,
      'RT02-0b',
      { itemId: dstItem.id },
      '目标款号前置撤审',
      () => btn(right, '撤消审核').first().click(),
      'PUT',
      '/admin/product/item-route/unaudit',
    );
    await expect(btn(right, '复制工艺').first()).toBeEnabled({ timeout: 10000 });
  }
  const hadExistingRoutes = (await right.locator('tbody tr[data-row-key]').count()) > 0;
  await btn(right, '复制工艺').first().click();
  const copyModal = page.locator('.ant-modal-wrap:visible').filter({ hasText: '复制工艺路线' }).last();
  await expect(copyModal).toBeVisible();
  await copyModal.getByPlaceholder('输入源款号编码').fill(srcItem.code);
  await waitApi(
    page,
    'RT02-2a',
    { code: srcItem.code },
    '复制弹窗检索源款号',
    () => btn(copyModal, '查询').first().click(),
    'GET',
    '/admin/product/item-route/items/page',
    { matchUrl: (u) => u.searchParams.get('code') === srcItem.code },
  );
  await copyModal.locator('.ant-form-item').filter({ hasText: '选择源款号' }).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0);
  await copyModal.getByText(/覆盖（清空目标款现有路线后写入）/).click();

  if (hadExistingRoutes) {
    await btn(copyModal, '确定复制').first().click();
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${dstItem.id}`),
      waitApi(
        page,
        'RT02-2b',
        { sourceItemId: srcItem.id, targetItemId: dstItem.id, overwrite: true },
        '二次确认后覆盖复制工艺路线成功',
        () => confirmPop(page),
        'POST',
        '/admin/product/item-route/copy',
      ),
    ]);
  } else {
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === `/admin/product/item-route/${dstItem.id}`),
      waitApi(
        page,
        'RT02-2b',
        { sourceItemId: srcItem.id, targetItemId: dstItem.id, overwrite: true },
        '复制工艺路线到空目标款成功',
        () => btn(copyModal, '确定复制').first().click(),
        'POST',
        '/admin/product/item-route/copy',
      ),
    ]);
  }
  await expect(btn(right, '新增').first()).toBeEnabled({ timeout: 10000 });
  await page.waitForTimeout(300);
  expect(await findRowIndexByInput(right, '花型编码', uniquePat)).toBeGreaterThan(-1);
  log('RT02-2b', 'resource', { kind: '款工艺路线(复制)', sourceItemCode: srcItem.code, targetItemCode: dstItem.code, patternCode: uniquePat, state: '保留' });

  // 3. 跳转款号档案打开目标款号详情，切换「款工艺路线」嵌入页签验证一致（避开顶部全局路由页签）
  await gotoHash(page, '/#/business/product/item/list', '/admin/product/item/page');
  await rowByKey(page, dstItem.id).click();
  await btn(page, '详情').first().click();
  const routeTab = page.locator('main .ant-tabs-tab:visible, .ant-modal .ant-tabs-tab:visible, .ant-drawer .ant-tabs-tab:visible').filter({ hasText: '款工艺路线' }).last();
  await expect(routeTab).toBeVisible({ timeout: 15000 });
  await waitApi(
    page,
    'RT02-3',
    { itemId: dstItem.id, tab: '款工艺路线' },
    '款号详情嵌入页签加载出目标款工艺路线',
    () => routeTab.click(),
    'GET',
    `/admin/product/item-route/${dstItem.id}`,
  );
  await page.waitForTimeout(300);
  expect(await findRowIndexByInput(page.locator('.item-route-panel').last(), '花型编码', uniquePat)).toBeGreaterThan(-1);
});

/* ============================================================================
 * 5. 物料超数控制
 * ============================================================================ */

test('E2E-MC-01 物料超数控制批量保存、区间重叠拦截、审核撤审、变更记录与独立删除', async ({ page }) => {
  const supPage = await gotoHash(
    page,
    '/#/business/material/overage-control/list',
    '/admin/material/overage-control/suppliers/page',
  );
  const suppliers: Array<{ id: string; code: string; name: string }> = supPage?.list ?? [];
  expect(suppliers.length).toBeGreaterThanOrEqual(1);
  const sup = suppliers[0];

  const left = page.locator('.overage-left');
  const main = page.locator('.overage-main');

  // 选中第一家供应商
  await waitApi(
    page,
    'MC01-0',
    { supplierId: sup.id, supplierName: sup.name },
    '选中供应商加载超数控制规则列表',
    () => rowByKey(left, sup.id).click(),
    'GET',
    '/admin/material/overage-control/page',
  );

  // 生成高位随机不重叠区间段（避免跨浏览器/历次运行碰撞）
  const base = (120 + randomInt(780)) * 1000;
  const min1 = String(base);
  const max1 = String(base + 100);
  const overlapMin = String(base + 50);
  const overlapMax = String(base + 150);
  const min2 = String(base + 200);
  const max2 = String(base + 300);
  const remark1 = `全物料兜底规则${base}`;
  const remark2 = `临时待删规则${base}`;

  const headerTexts = (await main.locator('thead th').allInnerTexts()).map((s) => s.trim());
  const dataTypeIdx = headerTexts.findIndex((h) => h.includes('单据类别'));
  const minQtyIdx = headerTexts.findIndex((h) => h.includes('最小数量'));
  const maxQtyIdx = headerTexts.findIndex((h) => h.includes('最大数量'));
  const controlTypeIdx = headerTexts.findIndex((h) => h.includes('控制方式'));
  const overRateIdx = headerTexts.findIndex((h) => h.includes('超数率'));
  const remarkIdx = headerTexts.findIndex((h) => h === '备注');
  expect(dataTypeIdx).toBeGreaterThan(-1);
  expect(controlTypeIdx).toBeGreaterThan(-1);

  // 1. 新增行 1（全物料兜底）并保存
  await btn(main, '新增行').first().click();
  const row1 = main.locator('tbody tr[data-row-key]').first();
  await row1.locator('td').nth(dataTypeIdx).locator('.ant-select-selector').click();
  const pickedDataType = await selectVisibleOption(page, 0);
  await row1.locator('td').nth(minQtyIdx).locator('input').fill(min1);
  await row1.locator('td').nth(maxQtyIdx).locator('input').fill(max1);
  await row1.locator('td').nth(controlTypeIdx).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0); // 第 1 项通常为按百分比/比例；若输入框禁用则切第 2 项
  const rateInput1 = row1.locator('td').nth(overRateIdx).locator('input');
  if (await rateInput1.isVisible()) {
    await rateInput1.fill('5');
  } else {
    const overQtyIdx = headerTexts.findIndex((h) => h.includes('超数值'));
    await row1.locator('td').nth(overQtyIdx).locator('input').fill('5');
  }
  await row1.locator('td').nth(remarkIdx).locator('input').fill(remark1);

  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/material/overage-control/page'),
    waitApi(
      page,
      'MC01-1',
      { supplierId: sup.id, dataType: pickedDataType, minQty: min1, maxQty: max1, remark: remark1 },
      '保存全物料兜底规则成功',
      () => btn(main, '保存').first().click(),
      'PUT',
      '/admin/material/overage-control/batch',
    ),
  ]);
  await page.waitForTimeout(300);

  // 按备注关键字查询定位规则 1 并获取 ID
  await main.getByPlaceholder('物料/分类编码、名称或备注').fill(remark1);
  const { data: q1 } = await waitApi(
    page,
    'MC01-1b',
    { keyword: remark1 },
    '回查刚保存规则命中 1 条且为待审核',
    () => btn(main, '查询').first().click(),
    'GET',
    '/admin/material/overage-control/page',
    { matchUrl: (u) => u.searchParams.get('keyword') === remark1 },
  );
  expect(q1.total).toBe(1);
  const rule1Id = q1.list[0].id as string;
  log('MC01-1b', 'resource', { kind: '物料超数控制规则', id: rule1Id, supplierId: sup.id, range: `(${min1}, ${max1}]`, remark: remark1, state: '保留' });

  // 2. 负向：同维度新增重叠区间 (base+50, base+150]，断言保存被拦截（前端拦截或后端非 0）
  await btn(main, '新增行').first().click();
  const overlapRow = main.locator('tbody tr[data-row-key]').first();
  await overlapRow.locator('td').nth(dataTypeIdx).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0);
  await overlapRow.locator('td').nth(minQtyIdx).locator('input').fill(overlapMin);
  await overlapRow.locator('td').nth(maxQtyIdx).locator('input').fill(overlapMax);
  await overlapRow.locator('td').nth(controlTypeIdx).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0);
  const rateOverlap = overlapRow.locator('td').nth(overRateIdx).locator('input');
  if (await rateOverlap.isVisible()) {
    await rateOverlap.fill('6');
  } else {
    const overQtyIdx = headerTexts.findIndex((h) => h.includes('超数值'));
    await overlapRow.locator('td').nth(overQtyIdx).locator('input').fill('6');
  }

  let overlapSaveOk = false;
  const overlapListener = async (r: Response) => {
    if (r.request().method() === 'PUT' && new URL(r.url()).pathname === '/admin/material/overage-control/batch') {
      try {
        const j = await r.json();
        if (j?.code === 0) overlapSaveOk = true;
      } catch {}
    }
  };
  page.on('response', overlapListener);
  log('MC01-2', 'before', { input: { overlapRange: `(${overlapMin}, ${overlapMax}]`, dataType: pickedDataType }, expected: '区间重叠拦截提示，不成功保存' });
  await btn(main, '保存').first().click();
  const warnMsg = page.locator('.ant-message-notice:visible').last();
  await expect(warnMsg).toBeVisible({ timeout: 8000 });
  const warnText = (await warnMsg.innerText()).trim();
  page.off('response', overlapListener);
  log('MC01-2', 'actual', { warnText, overlapSaveOk });
  expect(warnText).toMatch(/重叠|冲突|交集/);
  expect(overlapSaveOk).toBe(false);

  // 移除未保存的非法草稿行
  await overlapRow.locator('input[type="checkbox"]').first().check();
  await btn(main, '删除').first().click();
  await page.waitForTimeout(300);

  // 3. 勾选规则 1 审核 -> 撤消审核 -> 变更记录
  const savedRule1Tr = main.locator('tbody tr[data-row-key]').first();
  await savedRule1Tr.locator('input[type="checkbox"]').first().check();
  await btn(main, '审核').first().click();
  await waitApi(
    page,
    'MC01-3',
    { id: rule1Id, action: '审核' },
    '审核成功变为已审核',
    () => confirmPop(page),
    'PUT',
    '/admin/material/overage-control/audit',
  );
  await expect(main.locator('tbody tr[data-row-key]').first()).toContainText('已审核');

  await main.locator('tbody tr[data-row-key]').first().locator('input[type="checkbox"]').first().check();
  await btn(main, '撤消审核').first().click();
  await waitApi(
    page,
    'MC01-4',
    { id: rule1Id, action: '撤消审核' },
    '撤消审核成功恢复待审核',
    () => confirmPop(page),
    'PUT',
    '/admin/material/overage-control/unaudit',
  );
  await expect(main.locator('tbody tr[data-row-key]').first()).toContainText('待审核');

  await main.locator('tbody tr[data-row-key]').first().locator('input[type="checkbox"]').first().check();
  const { data: mcLogs } = await waitApi(
    page,
    'MC01-5',
    { id: rule1Id },
    '变更记录返回至少 1 条审计日志',
    () => btn(main, '变更记录').first().click(),
    'GET',
    `/admin/material/overage-control/${rule1Id}/logs`,
  );
  expect(mcLogs.total).toBeGreaterThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // 4. 新增不重叠临时规则 2 保存并独立删除
  await btn(main, '新增行').first().click();
  const tempRow = main.locator('tbody tr[data-row-key]').first();
  await tempRow.locator('td').nth(dataTypeIdx).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0);
  await tempRow.locator('td').nth(minQtyIdx).locator('input').fill(min2);
  await tempRow.locator('td').nth(maxQtyIdx).locator('input').fill(max2);
  await tempRow.locator('td').nth(controlTypeIdx).locator('.ant-select-selector').click();
  await selectVisibleOption(page, 0);
  const rate2 = tempRow.locator('td').nth(overRateIdx).locator('input');
  if (await rate2.isVisible()) {
    await rate2.fill('8');
  } else {
    const overQtyIdx = headerTexts.findIndex((h) => h.includes('超数值'));
    await tempRow.locator('td').nth(overQtyIdx).locator('input').fill('8');
  }
  await tempRow.locator('td').nth(remarkIdx).locator('input').fill(remark2);
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/admin/material/overage-control/page'),
    waitApi(
      page,
      'MC01-6a',
      { range: `(${min2}, ${max2}]`, remark: remark2 },
      '保存临时不重叠规则 2',
      () => btn(main, '保存').first().click(),
      'PUT',
      '/admin/material/overage-control/batch',
    ),
  ]);
  await page.waitForTimeout(300);

  await main.getByPlaceholder('物料/分类编码、名称或备注').fill(remark2);
  const { data: q2 } = await waitApi(
    page,
    'MC01-6b',
    { keyword: remark2 },
    '定位待删除临时规则 2',
    () => btn(main, '查询').first().click(),
    'GET',
    '/admin/material/overage-control/page',
    { matchUrl: (u) => u.searchParams.get('keyword') === remark2 },
  );
  expect(q2.total).toBe(1);
  const rule2Id = q2.list[0].id as string;

  await main.locator('tbody tr[data-row-key]').first().locator('input[type="checkbox"]').first().check();
  await btn(main, '删除').first().click();
  await waitApi(
    page,
    'MC01-6c',
    { id: rule2Id, remark: remark2 },
    '独立删除临时规则 2 成功',
    () => confirmPop(page),
    'DELETE',
    '/admin/material/overage-control',
  );
  const { data: q2After } = await waitApi(
    page,
    'MC01-6d',
    { keyword: remark2 },
    '回查临时规则 2 返回 0 条',
    () => btn(main, '查询').first().click(),
    'GET',
    '/admin/material/overage-control/page',
  );
  expect(q2After.total).toBe(0);
  log('MC01-6d', 'resource', { kind: '物料超数控制规则', id: rule2Id, remark: remark2, state: '已删除' });
});

test('E2E-MC-02 物料超数控制控制主体、物料维度与审核状态切换', async ({ page }) => {
  await gotoHash(
    page,
    '/#/business/material/overage-control/list',
    '/admin/material/overage-control/suppliers/page',
  );
  const bar = page.locator('.overage-dimension-bar');
  const main = page.locator('.overage-main');

  // 切换控制主体为「物料」
  await page.waitForTimeout(400);
  await waitApi(
    page,
    'MC02-1',
    { billType: '物料' },
    '切换控制主体至物料，隐藏供应商列表并返回规则页',
    () => bar.locator('.dimension-group').nth(0).getByText('物料', { exact: true }).click(),
    'GET',
    '/admin/material/overage-control/page',
    { matchUrl: (u) => u.searchParams.get('billType') === '2' },
  );
  await expect(page.locator('.overage-left')).toHaveCount(0);

  // 切换物料维度为「按物料分类」
  await waitApi(
    page,
    'MC02-2',
    { mateType: '按物料分类' },
    '切换按物料分类维度，隐藏新增行按钮并显示物料分类与超数类型列',
    () => bar.locator('.dimension-group').nth(1).getByText('按物料分类', { exact: true }).click(),
    'GET',
    '/admin/material/overage-control/page',
    { matchUrl: (u) => u.searchParams.get('mateType') === '2' },
  );
  await expect(btn(main, '新增行')).toHaveCount(0);
  await expect(main.locator('thead')).toContainText('超数类型');

  // 切换审核状态：待审核 -> 已审核 -> 全部
  for (const [stepId, label, expectedState] of [
    ['MC02-3a', '待审核', '0'],
    ['MC02-3b', '已审核', '1'],
    ['MC02-3c', '全部', null],
  ] as const) {
    await waitApi(
      page,
      stepId,
      { checkState: label },
      `按审核状态「${label}」查询成功`,
      () => bar.locator('.dimension-group').nth(2).getByText(label, { exact: true }).click(),
      'GET',
      '/admin/material/overage-control/page',
      { matchUrl: (u) => (expectedState === null ? !u.searchParams.has('checkState') : u.searchParams.get('checkState') === expectedState) },
    );
  }
});
