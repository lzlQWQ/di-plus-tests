/** @author lzl */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { randomBytes, randomInt } from 'node:crypto';

function log(stepId: string, phase: 'before' | 'actual' | 'resource', value: unknown) {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: test.info().title.split(' ')[0],
        account: '配置测试账号',
        stepId,
        phase,
        [phase === 'before' ? 'input' : phase === 'resource' ? 'resources' : 'actual']: value,
      }),
  );
}

const tag = () => randomBytes(3).toString('hex').toUpperCase();

/** 生成服装生产域自然中文合成名称，避免多浏览器与多次重跑触发唯一名称冲突 */
const usedNames = new Set<string>();
function bizName(suffix: string): string {
  const regions = ['杭城', '甬城', '姑苏', '禾城', '越州', '湖州', '温陵', '金陵', '申城', '锡城', '常州', '扬州'];
  const adj1 = '青云素锦春禾晨晴清雅温润和风明月兰竹松梅桂桐棠枫';
  const adj2 = '澜溪羽绮宁华海洲岚泽林川泉谷庭轩阁坊舍堂里居';
  for (let i = 0; i < 64; i++) {
    const pick = (s: string) => s[randomInt(s.length)];
    const candidate = `${regions[randomInt(regions.length)]}${pick(adj1)}${pick(adj2)}${suffix}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  return `${regions[randomInt(regions.length)]}${adj1[randomInt(adj1.length)]}${suffix}`;
}

const btn = (scope: Page | Locator, text: string) =>
  scope
    .locator('button:visible')
    .filter({ hasText: new RegExp('^\\s*' + [...text].join('\\s*') + '\\s*$') });

const formField = (p: Page, name: string) => p.locator(`#form_item_${name}`);
const rowByKey = (scope: Page | Locator, id: string) => scope.locator(`tr[data-row-key="${id}"]`);

async function waitApi(
  p: Page,
  pathname: string,
  method = 'GET',
  queryMatch?: Record<string, string>,
) {
  const res = await p.waitForResponse(
    (r) => {
      const u = new URL(r.url());
      if (u.pathname !== pathname || r.request().method() !== method) return false;
      if (queryMatch) {
        for (const [k, v] of Object.entries(queryMatch)) {
          if (u.searchParams.get(k) !== v) return false;
        }
      }
      return true;
    },
    { timeout: 15000 },
  );
  const body = await res.json();
  return { http: res.status(), code: body.code as number, data: body.data, msg: body.msg as string | undefined };
}

async function selectDropdownOption(p: Page, fieldId: string, optionText?: string, searchable = false) {
  const input = formField(p, fieldId);
  const selectBox = input.locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
  await selectBox.click();
  if (searchable && optionText) {
    await input.fill(optionText);
  }
  const dropdown = p.locator('.ant-select-dropdown:visible').last();
  await dropdown.waitFor({ state: 'visible', timeout: 8000 });
  const opt = optionText
    ? dropdown.locator('.ant-select-item-option').filter({ hasText: optionText }).first()
    : dropdown.locator('.ant-select-item-option:not(.ant-select-item-option-disabled)').first();
  await opt.waitFor({ state: 'visible', timeout: 8000 });
  const picked = (await opt.innerText()).trim();
  await opt.click();
  return picked;
}

async function selectMultiOption(p: Page, fieldId: string, optionText: string) {
  const input = formField(p, fieldId);
  const selectBox = input.locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
  await selectBox.click();
  if ((await input.getAttribute('readonly')) === null) {
    await input.fill(optionText);
  }
  const dropdown = p.locator('.ant-select-dropdown:visible').last();
  await dropdown.waitFor({ state: 'visible', timeout: 8000 });
  const opt = dropdown.locator('.ant-select-item-option').filter({ hasText: optionText }).first();
  await opt.waitFor({ state: 'visible', timeout: 8000 });
  await opt.click();
  await p.keyboard.press('Escape');
}

async function confirmModal(p: Page, pathname: string, method: string) {
  const ok = p.locator('.ant-modal-confirm:visible .ant-modal-confirm-btns button:last-child').last();
  await ok.waitFor({ state: 'visible', timeout: 8000 });
  const [res] = await Promise.all([waitApi(p, pathname, method), ok.click()]);
  await expect(ok).toBeHidden();
  return res;
}

async function closeDirtyPanel(p: Page) {
  await btn(p, '取消').last().click();
  const discard = p.getByRole('button', { name: /^(不保存|放弃)并关闭$/ }).last();
  if (await discard.isVisible({ timeout: 2500 }).catch(() => false)) {
    await discard.click();
  }
  await expect(formField(p, 'name')).toBeHidden();
}

async function openGroupPage(p: Page) {
  const route = '/#/business/process/group/list';
  log('进入工序组页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/process/group/page'), p.goto(route)]);
  log('进入工序组页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.process-group-page:visible');
  await expect(btn(root, '新建').last()).toBeEnabled();
  return root;
}

async function createGroupViaUi(
  p: Page,
  root: Locator,
  opts: { code?: string; name: string; typeText?: string; expectDup?: boolean },
) {
  const step = opts.expectDup ? '工序组重复编码' : `新建工序组-${opts.name}`;
  log(step, 'before', opts);
  await btn(root, '新建').last().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  if (opts.code !== undefined) await formField(p, 'code').fill(opts.code);
  await formField(p, 'name').fill(opts.name);
  if (opts.typeText) await selectDropdownOption(p, 'type', opts.typeText);
  const [res] = await Promise.all([
    waitApi(p, '/admin/process/group', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  if (res.code === 0) {
    log(step, 'resource', {
      resource: 'process_group',
      id: res.data,
      name: opts.name,
      code: opts.code || '自动生成',
      status: '已创建',
    });
  }
  log(step, 'actual', {
    http: res.http,
    code: res.code,
    id: res.code === 0 ? res.data : undefined,
    msg: res.code ? res.msg : undefined,
  });
  expect(res.http).toBe(200);
  if (opts.expectDup) {
    expect(res.code).not.toBe(0);
    expect(res.msg || '').toMatch(/(编码|编号).*(重复|存在|占用)/);
    await expect(formField(p, 'name')).toBeVisible();
    await closeDirtyPanel(p);
    return { id: '', code: opts.code || '', name: opts.name };
  }
  expect(res.code).toBe(0);
  expect(String(res.data)).toMatch(/^\d+$/);
  await expect(formField(p, 'name')).toBeHidden();
  await expect(btn(root, '新建').last()).toBeEnabled();
  return { id: String(res.data), code: (opts.code || '').trim(), name: opts.name };
}

async function searchGroup(p: Page, root: Locator, step: string, code: string, name: string) {
  log(step, 'before', { code, name });
  await expect(btn(root, '查询').first()).toBeEnabled();
  await root.getByPlaceholder('工序组编码').fill(code);
  await root.getByPlaceholder('工序组名称').fill(name);
  const [res] = await Promise.all([waitApi(p, '/admin/process/group/page'), btn(root, '查询').first().click()]);
  const rows: Array<{ id: string; code: string; name: string }> = res.data?.list ?? [];
  log(step, 'actual', {
    http: res.http,
    code: res.code,
    total: Number(res.data?.total ?? 0),
    ids: rows.map((r) => r.id),
    codes: rows.map((r) => r.code),
  });
  expect(res.code).toBe(0);
  return { total: Number(res.data?.total ?? 0), rows };
}

async function openPartPage(p: Page) {
  const route = '/#/business/process/part/list';
  log('进入部位页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/process/part/tree'), p.goto(route)]);
  log('进入部位页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.process-part-page:visible');
  await expect(btn(root, '新建').last()).toBeEnabled();
  return root;
}

async function createPartViaUi(
  p: Page,
  root: Locator,
  opts: { code?: string; name: string; childOfId?: string; childOfCode?: string },
) {
  const step = opts.childOfId ? `新增下级部位-${opts.name}` : `新建部位-${opts.name}`;
  log(step, 'before', opts);
  if (opts.childOfId && opts.childOfCode) {
    await rowByKey(root, opts.childOfId).getByText(opts.childOfCode, { exact: true }).first().click();
    await btn(root, '新增下级').first().click();
  } else {
    await btn(root, '新建').first().click();
  }
  await formField(p, 'name').waitFor({ state: 'visible' });
  if (opts.code !== undefined) await formField(p, 'code').fill(opts.code);
  await formField(p, 'name').fill(opts.name);
  const [res, reloadRes] = await Promise.all([
    waitApi(p, '/admin/process/part', 'POST'),
    waitApi(p, '/admin/process/part/tree', 'GET'),
    btn(p, '保存').last().click(),
  ]);
  if (res.code === 0) {
    log(step, 'resource', {
      resource: 'process_part',
      id: res.data,
      name: opts.name,
      code: opts.code || '自动生成',
      status: '启用',
    });
  }
  log(step, 'actual', {
    http: res.http,
    code: res.code,
    reloadCode: reloadRes.code,
    id: res.code === 0 ? res.data : undefined,
    msg: res.code ? res.msg : undefined,
  });
  expect(res.code).toBe(0);
  expect(String(res.data)).toMatch(/^\d+$/);
  await expect(formField(p, 'name')).toBeHidden();
  await expect(btn(root, '新建').first()).toBeEnabled();
  return { id: String(res.data), code: (opts.code || '').trim(), name: opts.name };
}

function flattenTree<T extends { children?: T[] }>(nodes: T[]): T[] {
  const out: T[] = [];
  for (const n of nodes) {
    out.push(n);
    if (n.children?.length) out.push(...flattenTree(n.children));
  }
  return out;
}

async function searchPart(p: Page, root: Locator, step: string, code: string, name: string, expectPartType?: string) {
  log(step, 'before', { code, name, expectPartType });
  await expect(btn(root, '查询').first()).toBeEnabled();
  await root.getByPlaceholder('部位编码').fill(code);
  await root.getByPlaceholder('部位名称').fill(name);
  const [res] = await Promise.all([
    waitApi(p, '/admin/process/part/tree', 'GET', expectPartType ? { partType: expectPartType } : undefined),
    btn(root, '查询').first().click(),
  ]);
  const flat = flattenTree(
    (res.data ?? []) as Array<{ id: string; code: string; name: string; status: number; parentId: string; children?: [] }>,
  );
  log(step, 'actual', { http: res.http, code: res.code, count: flat.length, ids: flat.map((r) => r.id), codes: flat.map((r) => r.code) });
  expect(res.code).toBe(0);
  return flat;
}

async function openOperationPage(p: Page) {
  const route = '/#/business/process/operation/list';
  log('进入工序页', 'before', route);
  const [treeRes, pageRes] = await Promise.all([
    waitApi(p, '/admin/process/category/tree'),
    waitApi(p, '/admin/process/operation/page'),
    p.goto(route),
  ]);
  log('进入工序页', 'actual', { treeCode: treeRes.code, pageCode: pageRes.code });
  expect(treeRes.code).toBe(0);
  expect(pageRes.code).toBe(0);
  const root = p.locator('.process-operation-page:visible');
  await expect(btn(root.locator('.process-operation-main'), '新建').first()).toBeEnabled();
  return root;
}

async function openOutsourcePage(p: Page) {
  const route = '/#/business/process/outsource/list';
  log('进入外发工序页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/process/outsource/page'), p.goto(route)]);
  log('进入外发工序页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.process-outsource-page:visible');
  await expect(btn(root, '新建').first()).toBeEnabled();
  return root;
}

/* ==================== 页面 1：工序组档案 ==================== */

test('E2E-PG-01 工序组名称必填前端拦截', async ({ page: p }) => {
  let writes = 0;
  p.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/process/group') writes++;
  });
  const root = await openGroupPage(p);
  log('空名称提交', 'before', { code: '', name: '' });
  await btn(root, '新建').last().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await btn(p, '保存').last().click();
  const err = p.getByText('请输入工序组名称', { exact: true }).first();
  await err.waitFor({ state: 'visible' });
  log('空名称提交', 'actual', { message: await err.innerText(), writes });
  expect(writes).toBe(0);
  await expect(formField(p, 'name')).toBeVisible();
});

test('E2E-PG-02 工序组自动编号、详情改名、筛选排序与重复编码拦截', async ({ page: p }) => {
  const root = await openGroupPage(p);
  const batch = tag();
  const autoName = bizName('车缝组');
  const createdAuto = await createGroupViaUi(p, root, { name: autoName, typeText: '车缝' });

  const autoFound = await searchGroup(p, root, '回查自动编号', '', autoName);
  const autoRow = autoFound.rows.find((r) => r.id === createdAuto.id);
  expect(autoRow).toBeTruthy();
  expect(autoRow!.code).toMatch(/^PG.+/);

  // 打开详情修改名称与备注
  const renamed = bizName('车缝主组');
  log('详情改名', 'before', { id: createdAuto.id, code: autoRow!.code, newName: renamed });
  await rowByKey(root, createdAuto.id).getByText(autoRow!.code, { exact: true }).first().click();
  await Promise.all([waitApi(p, `/admin/process/group/${createdAuto.id}`), btn(root, '详情').first().click()]);
  await expect(formField(p, 'name')).toHaveValue(autoName);
  await formField(p, 'name').fill(renamed);
  await formField(p, 'remark').fill(`车缝主档说明-${batch}`);
  const [updRes] = await Promise.all([waitApi(p, '/admin/process/group', 'PUT'), btn(p, '保存').last().click()]);
  log('详情改名', 'actual', { http: updRes.http, code: updRes.code });
  expect(updRes.code).toBe(0);
  await expect(formField(p, 'name')).toBeHidden();
  const afterRename = await searchGroup(p, root, '改名后回查', autoRow!.code, '');
  expect(afterRename.rows.map((r) => r.name)).toEqual([renamed]);

  // 手工编码两条样本：查询（阳性+无匹配）+ 上移/下移 + 重复编码拒绝
  const prefix = `PG${batch}`;
  const g1Name = bizName('整烫组');
  const g2Name = bizName('裁剪组');
  const g1 = await createGroupViaUi(p, root, { code: `${prefix}-A`, name: g1Name, typeText: '尾部' });
  const g2 = await createGroupViaUi(p, root, { code: `${prefix}-B`, name: g2Name, typeText: '裁剪' });

  const both = await searchGroup(p, root, '前缀双条查询', prefix, '');
  expect(both.total).toBe(2);
  expect(both.rows.map((r) => r.id)).toEqual([g1.id, g2.id]);

  const hit1 = await searchGroup(p, root, '名称精确筛选', prefix, g1Name);
  expect(hit1.rows.map((r) => r.id)).toEqual([g1.id]);

  const miss = await searchGroup(p, root, '无匹配筛选', prefix, '未登记工艺组');
  expect(miss.total).toBe(0);
  expect(miss.rows).toEqual([]);

  await searchGroup(p, root, '恢复双条', prefix, '');
  for (const [label, expectedOrder] of [
    ['上移', [g2.id, g1.id]],
    ['下移', [g1.id, g2.id]],
  ] as const) {
    log(`工序组${label}`, 'before', { targetId: g2.id, direction: label });
    await rowByKey(root, g2.id).getByText(g2.code, { exact: true }).first().click();
    const [mvRes] = await Promise.all([
      waitApi(p, '/admin/process/group/move-order', 'PUT'),
      btn(root, label).first().click(),
    ]);
    log(`工序组${label}`, 'actual', { http: mvRes.http, code: mvRes.code });
    expect(mvRes.code).toBe(0);
    const recheck = await searchGroup(p, root, `${label}后回查`, prefix, '');
    expect(recheck.rows.map((r) => r.id)).toEqual([...expectedOrder]);
  }

  await createGroupViaUi(p, root, { code: g1.code, name: bizName('复验整烫组'), expectDup: true });
  const afterDup = await searchGroup(p, root, '重复拒绝后核查', prefix, '');
  expect(afterDup.total).toBe(2);
});

test('E2E-PG-03 工序组空闲删除', async ({ page: p }) => {
  const root = await openGroupPage(p);
  const delCode = `PGD${tag()}`;
  const created = await createGroupViaUi(p, root, { code: delCode, name: bizName('特种缝制组'), typeText: '车缝' });
  const found = await searchGroup(p, root, '删前查询', delCode, '');
  expect(found.total).toBe(1);
  log('执行删除', 'before', { id: created.id, code: delCode });
  await rowByKey(root, created.id).getByText(delCode, { exact: true }).first().click();
  await btn(root, '删除').first().click();
  const delRes = await confirmModal(p, '/admin/process/group', 'DELETE');
  log('执行删除', 'actual', { http: delRes.http, code: delRes.code });
  expect(delRes.code).toBe(0);
  const afterDel = await searchGroup(p, root, '删后回查', delCode, '');
  expect(afterDel.total).toBe(0);
});

/* ==================== 页面 2：部位档案 ==================== */

test('E2E-PT-01 部位名称必填与新建态部位类型锁定', async ({ page: p }) => {
  let writes = 0;
  p.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/process/part') writes++;
  });
  const root = await openPartPage(p);
  log('空名称提交', 'before', { partType: '裁床部位(锁定)', name: '' });
  await btn(root, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await expect(formField(p, 'partType')).toBeDisabled();
  await btn(p, '保存').last().click();
  const err = p.getByText('请输入部位名称', { exact: true }).first();
  await err.waitFor({ state: 'visible' });
  log('空名称提交', 'actual', { partTypeDisabled: true, message: await err.innerText(), writes });
  expect(writes).toBe(0);
});

test('E2E-PT-02 部位多级树新建、跨类型隔离、启停、同级排序与删除', async ({ page: p }) => {
  const root = await openPartPage(p);
  const batch = tag();
  const parentName = bizName('前衣片');

  // 裁床部位下自动编号新建父部位
  const parent = await createPartViaUi(p, root, { name: parentName });
  const initRows = await searchPart(p, root, '回查父部位', '', parentName, '1');
  const parentRow = initRows.find((r) => r.id === parent.id);
  expect(parentRow).toBeTruthy();
  expect(parentRow!.code).toMatch(/^PT.+/);

  // 通过“新增下级”创建两个同级子部位
  const c1 = await createPartViaUi(p, root, {
    code: `PT${batch}-L`,
    name: bizName('左前襟'),
    childOfId: parent.id,
    childOfCode: parentRow!.code,
  });
  const c2 = await createPartViaUi(p, root, {
    code: `PT${batch}-R`,
    name: bizName('右前襟'),
    childOfId: parent.id,
    childOfCode: parentRow!.code,
  });

  // 跨部位类型隔离：切至“工序部位”(partType=2)查询父部位编码应为空
  log('跨类型切换-工序部位', 'before', { partType: '工序部位', queryCode: parentRow!.code });
  const opPartTab = root.locator('.part-type-item').filter({ hasText: '工序部位' });
  await Promise.all([waitApi(p, '/admin/process/part/tree', 'GET', { partType: '2' }), opPartTab.click()]);
  await expect(opPartTab).toHaveClass(/is-active/);
  const otherTypeRows = await searchPart(p, root, '跨类型查询', parentRow!.code, '', '2');
  expect(otherTypeRows).toEqual([]);

  // 切回“裁床部位”(partType=1)并查询
  const cutPartTab = root.locator('.part-type-item').filter({ hasText: '裁床部位' });
  await Promise.all([waitApi(p, '/admin/process/part/tree', 'GET', { partType: '1' }), cutPartTab.click()]);
  await expect(cutPartTab).toHaveClass(/is-active/);
  const treeFlat = await searchPart(p, root, '切回裁床部位查询', `PT${batch}`, '', '1');
  expect(treeFlat.map((r) => r.id)).toEqual(expect.arrayContaining([c1.id, c2.id]));

  // 停用 → 启用 c1
  for (const [label, apiSuffix, expectedStatus, statusText] of [
    ['停用', 'disable', 0, '停用'],
    ['启用', 'enable', 1, '启用'],
  ] as const) {
    log(`部位${label}`, 'before', { id: c1.id, code: c1.code });
    await rowByKey(root, c1.id).getByText(c1.code, { exact: true }).first().click();
    await btn(root, label).first().click();
    const res = await confirmModal(p, `/admin/process/part/${apiSuffix}`, 'PUT');
    log(`部位${label}`, 'actual', { http: res.http, code: res.code });
    expect(res.code).toBe(0);
    const check = await searchPart(p, root, `${label}回查`, c1.code, '', '1');
    const hit = check.find((r) => r.id === c1.id);
    expect(hit?.status).toBe(expectedStatus);
    await expect(rowByKey(root, c1.id).getByText(statusText, { exact: true }).first()).toBeVisible();
  }

  // 清空筛选进入完整树，同级上移 c2，再删除临时子部位 c2
  const beforeMove = await searchPart(p, root, '排序前加载完整树', '', '', '1');
  const siblingIds = (rows: typeof beforeMove) => rows.filter((r) => r.parentId === parent.id).map((r) => r.id);
  const beforeIds = siblingIds(beforeMove);
  log('部位同级上移', 'before', { id: c2.id, code: c2.code, parentId: parent.id, beforeIds });
  expect(beforeIds).toEqual([c1.id, c2.id]);
  await rowByKey(root, c2.id).getByText(c2.code, { exact: true }).first().click();
  const [mvRes, refreshed] = await Promise.all([
    waitApi(p, '/admin/process/part/move-order', 'PUT'),
    waitApi(p, '/admin/process/part/tree', 'GET', { partType: '1' }),
    btn(root, '上移').first().click(),
  ]);
  const afterIds = siblingIds(flattenTree(refreshed.data ?? []));
  log('部位同级上移', 'actual', { http: mvRes.http, code: mvRes.code, reloadCode: refreshed.code, afterIds });
  expect(mvRes.code).toBe(0);
  expect(refreshed.code).toBe(0);
  expect(afterIds).toEqual([c2.id, c1.id]);

  log('删除临时子部位', 'before', { id: c2.id, code: c2.code });
  await rowByKey(root, c2.id).getByText(c2.code, { exact: true }).first().click();
  await btn(root, '删除').first().click();
  const delRes = await confirmModal(p, '/admin/process/part', 'DELETE');
  log('删除临时子部位', 'actual', { http: delRes.http, code: delRes.code });
  expect(delRes.code).toBe(0);
  const afterDel = await searchPart(p, root, '删后回查临时子部位', c2.code, '', '1');
  expect(afterDel.find((r) => r.id === c2.id)).toBeUndefined();
});

/* ==================== 页面 3：工序档案（含左侧工序分类树） ==================== */

test('E2E-PO-01 工序分类与工序主档必填校验', async ({ page: p }) => {
  let catWrites = 0;
  let opWrites = 0;
  p.on('request', (r) => {
    const pathname = new URL(r.url()).pathname;
    if (r.method() === 'POST' && pathname === '/admin/process/category') catWrites++;
    if (r.method() === 'POST' && pathname === '/admin/process/operation') opWrites++;
  });
  const root = await openOperationPage(p);
  const sider = root.locator('.process-operation-sider');
  const main = root.locator('.process-operation-main');

  // 1) 左侧工序分类必填
  log('分类空名称提交', 'before', { name: '' });
  await btn(sider, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await btn(p, '保存').last().click();
  const catErr = p.getByText('请输入分类名称', { exact: true }).first();
  await catErr.waitFor({ state: 'visible' });
  log('分类空名称提交', 'actual', { message: await catErr.innerText(), catWrites });
  expect(catWrites).toBe(0);
  await btn(p, '取消').last().click();
  await expect(formField(p, 'name')).toBeHidden();

  // 2) 右侧工序主档必填
  log('工序必填项空提交', 'before', { categoryId: null, groupId: null, name: '' });
  await btn(main, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await btn(p, '保存').last().click();
  for (const msg of ['请选择所属分类', '请选择所属工序组', '请输入工序名称']) {
    await expect(p.getByText(msg, { exact: true }).first()).toBeVisible();
  }
  log('工序必填项空提交', 'actual', {
    missingPrompts: ['请选择所属分类', '请选择所属工序组', '请输入工序名称'],
    opWrites,
  });
  expect(opWrites).toBe(0);
});

test('E2E-PO-02 工序分类建树、工序全链路、跨页部位只读关联与引用删除拦截', async ({ page: p }) => {
  const batch = tag();

  // 准备独立前置工序组与部位（每次均用自然唯一中文名）
  const groupRoot = await openGroupPage(p);
  const prepGroup = await createGroupViaUi(p, groupRoot, {
    code: `PG${batch}`,
    name: bizName('西装车缝组'),
    typeText: '车缝',
  });

  const partRoot = await openPartPage(p);
  const prepPart = await createPartViaUi(p, partRoot, {
    code: `PT${batch}`,
    name: bizName('驳领面片'),
  });

  // 进入工序档案，左侧新建工序分类
  const root = await openOperationPage(p);
  const sider = root.locator('.process-operation-sider');
  const main = root.locator('.process-operation-main');

  const catCode = `PC${batch}`;
  const catName = bizName('缝制工艺');
  log('新建工序分类', 'before', { code: catCode, name: catName });
  await btn(sider, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await formField(p, 'code').fill(catCode);
  await formField(p, 'name').fill(catName);
  const [catRes] = await Promise.all([
    waitApi(p, '/admin/process/category', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  expect(catRes.code).toBe(0);
  const catId = String(catRes.data);
  log('新建工序分类', 'resource', { resource: 'process_category', id: catId, code: catCode, name: catName, status: '已创建' });
  log('新建工序分类', 'actual', { http: catRes.http, code: catRes.code, id: catId });
  await expect(formField(p, 'name')).toBeHidden();

  // 选中新建分类节点
  const catNode = sider.locator('.ant-tree-node-content-wrapper').filter({ hasText: catCode }).first();
  await catNode.waitFor({ state: 'visible', timeout: 10000 });
  await Promise.all([waitApi(p, '/admin/process/operation/page'), catNode.click()]);

  // 新建工序 1：核验预填分类、基准单价*工时、工价*12建议打单价、四互斥标志拒绝保存后再正常保存
  const op1Name = bizName('合肩缝明线');
  let opPostCount = 0;
  const countOpPost = (r: { method(): string; url(): string }) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/process/operation') opPostCount++;
  };
  p.on('request', countOpPost);

  log('新建工序1', 'before', {
    categoryCode: catCode,
    categoryName: catName,
    groupCode: prepGroup.code,
    name: op1Name,
    benchmarkPrice: '2.5000',
    workHours: '1.200000',
    price: '1.5000',
    mutexCheck: '同时勾选裁剪工序与大包工序应拒绝保存，取消裁剪工序后保存成功',
    partCode: prepPart.code,
  });
  await btn(main, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  const catSelectBox = formField(p, 'categoryId').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
  await expect(catSelectBox).toContainText(catCode);

  await selectDropdownOption(p, 'groupId', prepGroup.code, true);
  await formField(p, 'name').fill(op1Name);
  await selectMultiOption(p, 'partIds', prepPart.code);

  // 基准单价 2.5 * 工时 1.2 => 工序单价 3.0000
  await formField(p, 'benchmarkPrice').fill('2.5000');
  await formField(p, 'workHours').fill('1.200000');
  await formField(p, 'workHours').press('Tab');
  const opPriceInput = p.locator('.ant-form-item').filter({ hasText: '工序单价（基准单价 × 工时，只读）' }).locator('input');
  await expect(opPriceInput).toHaveValue(/^3(\.0+)?$/);

  // 工价 1.5 => 建议打单价 18.00
  await formField(p, 'price').fill('1.5000');
  await formField(p, 'price').press('Tab');
  await expect(formField(p, 'dozenPrice')).toHaveValue(/^18(\.0+)?$/);

  // 四互斥标志位：同时勾选裁剪工序 + 大包工序 -> 保存时提示拒绝且不发请求
  const cutBox = p.locator('.flag-item-cell[data-change-field="isCut"] input[type="checkbox"]');
  const bigPkgBox = p.locator('.flag-item-cell[data-change-field="isBigPackage"] input[type="checkbox"]');
  await cutBox.check({ force: true });
  await bigPkgBox.check({ force: true });
  await btn(p, '保存').last().click();
  const mutexWarn = p.getByText('「整床完工」「整单完工」「大包工序」「裁剪工序」4 项标志最多勾选 1 项').first();
  await mutexWarn.waitFor({ state: 'visible', timeout: 5000 });
  log('四互斥拦截校验', 'actual', { warning: await mutexWarn.innerText(), opPostCount });
  expect(opPostCount).toBe(0);

  // 取消勾选裁剪工序，保留大包工序，重新保存成功
  await cutBox.uncheck({ force: true });
  p.off('request', countOpPost);
  const [op1Res] = await Promise.all([
    waitApi(p, '/admin/process/operation', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  expect(op1Res.code).toBe(0);
  const op1Id = String(op1Res.data);
  log('新建工序1', 'resource', { resource: 'process_operation', id: op1Id, name: op1Name, status: '启用/未审核' });
  log('新建工序1', 'actual', { http: op1Res.http, code: op1Res.code, id: op1Id });
  await expect(formField(p, 'name')).toBeHidden();
  await expect(btn(main, '查询').first()).toBeEnabled();

  // 回查工序 1 自动编码与计算字段
  const [op1Page] = await Promise.all([
    waitApi(p, '/admin/process/operation/page'),
    btn(main, '查询').first().click(),
  ]);
  const op1Row = (op1Page.data?.list ?? []).find((r: { id: string }) => r.id === op1Id);
  expect(op1Row).toBeTruthy();
  expect(op1Row.code).toMatch(/^PO.+/);
  expect(Number(op1Row.operationPrice)).toBeCloseTo(3, 4);
  expect(Number(op1Row.dozenPrice)).toBeCloseTo(18, 2);

  // 选中工序 1 点击“复制”生成工序 2
  const op2Name = bizName('压肩缝止口');
  log('复制新建工序2', 'before', { sourceId: op1Id, sourceCode: op1Row.code, newName: op2Name });
  await rowByKey(main, op1Id).getByText(op1Row.code, { exact: true }).first().click();
  await Promise.all([waitApi(p, `/admin/process/operation/${op1Id}`), btn(main, '复制').first().click()]);
  await expect(formField(p, 'name')).toHaveValue(op1Name);
  await expect(formField(p, 'code')).toHaveValue('');
  await formField(p, 'name').fill(op2Name);
  const [op2Res] = await Promise.all([
    waitApi(p, '/admin/process/operation', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  expect(op2Res.code).toBe(0);
  const op2Id = String(op2Res.data);
  log('复制新建工序2', 'resource', { resource: 'process_operation', id: op2Id, name: op2Name, status: '启用/未审核' });
  log('复制新建工序2', 'actual', { http: op2Res.http, code: op2Res.code, id: op2Id });
  await expect(formField(p, 'name')).toBeHidden();

  // 对工序 1 依次执行：停用 → 启用 → 审核 → 撤审
  for (const [label, apiPath, expectStatus, expectCheck] of [
    ['停用', '/admin/process/operation/disable', 0, 0],
    ['启用', '/admin/process/operation/enable', 1, 0],
    ['审核', '/admin/process/operation/audit', 1, 1],
    ['撤审', '/admin/process/operation/unaudit', 1, 0],
  ] as const) {
    log(`工序${label}`, 'before', { id: op1Id, code: op1Row.code });
    await rowByKey(main, op1Id).getByText(op1Row.code, { exact: true }).first().click();
    await btn(main, label).first().click();
    const res = await confirmModal(p, apiPath, 'PUT');
    log(`工序${label}`, 'actual', { http: res.http, code: res.code });
    expect(res.code).toBe(0);
    const [rePage] = await Promise.all([
      waitApi(p, '/admin/process/operation/page'),
      btn(main, '查询').first().click(),
    ]);
    const hit = (rePage.data?.list ?? []).find((r: { id: string }) => r.id === op1Id);
    expect(hit.status).toBe(expectStatus);
    expect(hit.checkState).toBe(expectCheck);
    if (label === '审核') {
      await rowByKey(main, op1Id).getByText(op1Row.code, { exact: true }).first().click();
      await expect(btn(main, '删除').first()).toBeDisabled();
    }
  }

  // 查询当前分类下两条工序，对工序 2 执行“上移” + “前置工序生成”
  const [listBeforeSort] = await Promise.all([
    waitApi(p, '/admin/process/operation/page'),
    btn(main, '查询').first().click(),
  ]);
  const op2Row = (listBeforeSort.data?.list ?? []).find((r: { id: string }) => r.id === op2Id);
  expect(op2Row).toBeTruthy();

  log('工序上移', 'before', { targetId: op2Id, code: op2Row.code });
  await rowByKey(main, op2Id).getByText(op2Row.code, { exact: true }).first().click();
  const [sortRes] = await Promise.all([
    waitApi(p, '/admin/process/operation/move-order', 'PUT'),
    btn(main, '上移').first().click(),
  ]);
  log('工序上移', 'actual', { http: sortRes.http, code: sortRes.code });
  expect(sortRes.code).toBe(0);

  log('前置工序生成', 'before', { categoryId: catId });
  await btn(main, '前置工序生成').first().click();
  const genRes = await confirmModal(p, '/admin/process/operation/generate-pre', 'POST');
  log('前置工序生成', 'actual', { http: genRes.http, code: genRes.code });
  expect(genRes.code).toBe(0);

  const [afterGen] = await Promise.all([
    waitApi(p, '/admin/process/operation/page'),
    btn(main, '查询').first().click(),
  ]);
  const orderedOps: Array<{ id: string; preOperationId: string | null }> = afterGen.data?.list ?? [];
  expect(orderedOps.length).toBe(2);
  expect(orderedOps[0].id).toBe(op2Id);
  expect(orderedOps[1].id).toBe(op1Id);
  expect(orderedOps[1].preOperationId).toBe(op2Id);

  // 跨页联动验证：进入部位档案，选中 prepPart，核验右侧关联工序分页表展示 2 条工序，且删除该部位被后端拦截
  const partRoot2 = await openPartPage(p);
  await searchPart(p, partRoot2, '跨页定位关联部位', prepPart.code, '', '1');
  log('部位右侧关联工序查验', 'before', { partId: prepPart.id, partCode: prepPart.code });
  const [relRes] = await Promise.all([
    waitApi(p, '/admin/process/operation/page'),
    rowByKey(partRoot2, prepPart.id).getByText(prepPart.code, { exact: true }).first().click(),
  ]);
  const relIds = (relRes.data?.list ?? []).map((r: { id: string }) => r.id);
  log('部位右侧关联工序查验', 'actual', { http: relRes.http, code: relRes.code, total: Number(relRes.data?.total ?? 0), relIds });
  expect(relRes.code).toBe(0);
  expect(Number(relRes.data?.total ?? 0)).toBe(2);
  expect(relIds).toEqual(expect.arrayContaining([op1Id, op2Id]));
  const relCard = partRoot2.locator('.process-part-relations');
  await expect(relCard).toContainText(op1Name);
  await expect(relCard).toContainText(op2Name);

  // 被工序引用的部位尝试删除应被拒绝
  log('被引用部位删除拦截', 'before', { partId: prepPart.id, partCode: prepPart.code });
  await btn(partRoot2, '删除').first().click();
  const blockDelRes = await confirmModal(p, '/admin/process/part', 'DELETE');
  log('被引用部位删除拦截', 'actual', { http: blockDelRes.http, code: blockDelRes.code, msg: blockDelRes.msg });
  expect(blockDelRes.code).not.toBe(0);
  const stillThere = await searchPart(p, partRoot2, '拦截后回查部位', prepPart.code, '', '1');
  expect(stillThere.some((r) => r.id === prepPart.id)).toBe(true);
});

/* ==================== 页面 4：外发工序 ==================== */

test('E2E-OW-01 外发工序名称必填校验', async ({ page: p }) => {
  let writes = 0;
  p.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/process/outsource') writes++;
  });
  const root = await openOutsourcePage(p);
  log('外发空名称提交', 'before', { name: '' });
  await btn(root, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await btn(p, '保存').last().click();
  const err = p.getByText('请输入外发工序名称', { exact: true }).first();
  await err.waitFor({ state: 'visible' });
  log('外发空名称提交', 'actual', { message: await err.innerText(), writes });
  expect(writes).toBe(0);
});

test('E2E-OW-02 外发工序类型隔离、行内开关、反向引用拦截与删除', async ({ page: p }) => {
  const batch = tag();

  // 先创建专用工序组用于外发关联和反向删除保护验证
  const groupRoot = await openGroupPage(p);
  const refGroup = await createGroupViaUi(p, groupRoot, {
    code: `PGO${batch}`,
    name: bizName('外协车缝组'),
    typeText: '车缝',
  });

  const root = await openOutsourcePage(p);
  // 切换左侧至“外发加工”(outsourceType=4)
  const outsourceTab = root.locator('.outsource-type-item').filter({ hasText: '外发加工' });
  await Promise.all([waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }), outsourceTab.click()]);
  await expect(outsourceTab).toHaveClass(/is-active/);

  const ow1Name = bizName('缩水定型');
  log('新建外发工序1', 'before', {
    outsourceType: '外发加工',
    name: ow1Name,
    sendType: '外发加工',
    price: '3.2500',
    refGroupCode: refGroup.code,
  });
  await btn(root, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await formField(p, 'name').fill(ow1Name);
  const pickedFactoryType = await selectDropdownOption(p, 'factoryTypeId');
  await selectDropdownOption(p, 'sendType', '外发加工');
  await formField(p, 'price').fill('3.2500');
  await selectMultiOption(p, 'groupIds', refGroup.code);
  const [ow1Res] = await Promise.all([
    waitApi(p, '/admin/process/outsource', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  expect(ow1Res.code).toBe(0);
  const ow1Id = String(ow1Res.data);
  log('新建外发工序1', 'resource', {
    resource: 'process_outsource',
    id: ow1Id,
    name: ow1Name,
    factoryType: pickedFactoryType,
    refGroupId: refGroup.id,
    status: '启用',
  });
  log('新建外发工序1', 'actual', { http: ow1Res.http, code: ow1Res.code, id: ow1Id, factoryType: pickedFactoryType });
  await expect(formField(p, 'name')).toBeHidden();
  await expect(btn(root, '新建').first()).toBeEnabled();

  // 查询刚建记录确认自动 OW 编号
  await root.getByPlaceholder('外发工序名称').fill(ow1Name);
  const [foundOw1] = await Promise.all([
    waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }),
    btn(root, '查询').first().click(),
  ]);
  const ow1Row = (foundOw1.data?.list ?? []).find((r: { id: string }) => r.id === ow1Id);
  expect(ow1Row).toBeTruthy();
  expect(ow1Row.code).toMatch(/^OW.+/);

  // 加工类型隔离：切至“裁片加工”(outsourceType=2)按 ow1 编码查应为 0 条
  log('切裁片加工隔离校验', 'before', { outsourceType: '裁片加工', code: ow1Row.code });
  const cutTab = root.locator('.outsource-type-item').filter({ hasText: '裁片加工' });
  await Promise.all([waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '2' }), cutTab.click()]);
  await expect(cutTab).toHaveClass(/is-active/);
  await root.getByPlaceholder('外发工序编码').fill(ow1Row.code);
  await root.getByPlaceholder('外发工序名称').fill('');
  const [cutSearch] = await Promise.all([
    waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '2' }),
    btn(root, '查询').first().click(),
  ]);
  log('切裁片加工隔离校验', 'actual', { total: Number(cutSearch.data?.total ?? 0) });
  expect(Number(cutSearch.data?.total ?? 0)).toBe(0);

  // 切回“外发加工”精确命中
  await Promise.all([waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }), outsourceTab.click()]);
  await expect(outsourceTab).toHaveClass(/is-active/);
  await root.getByPlaceholder('外发工序编码').fill(ow1Row.code);
  const [backSearch] = await Promise.all([
    waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }),
    btn(root, '查询').first().click(),
  ]);
  expect(Number(backSearch.data?.total ?? 0)).toBe(1);

  // 行内快捷开关连续切换（列序：0=isOutsourceCut, 1=isWholeSew, 2=status, 3=isScanInFilter）
  const tr = rowByKey(root, ow1Id);
  const switches = tr.locator('button[role="switch"]');
  for (const [stepName, idx, expectChecked] of [
    ['行内关闭是否启用', 2, false],
    ['行内重新开启是否启用', 2, true],
    ['行内开启是否整件缝制', 1, true],
  ] as const) {
    log(stepName, 'before', { id: ow1Id, switchIndex: idx, expectChecked });
    const sw = switches.nth(idx);
    await sw.scrollIntoViewIfNeeded();
    const [swRes] = await Promise.all([
      waitApi(p, '/admin/process/outsource/switch', 'PUT'),
      sw.click(),
    ]);
    log(stepName, 'actual', { http: swRes.http, code: swRes.code, version: swRes.data });
    expect(swRes.code).toBe(0);
    await expect(sw).toHaveAttribute('aria-checked', String(expectChecked));
  }

  // 重新查询确认行内开关持久化
  const [afterSwitch] = await Promise.all([
    waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }),
    btn(root, '查询').first().click(),
  ]);
  const persisted = (afterSwitch.data?.list ?? []).find((r: { id: string }) => r.id === ow1Id);
  expect(persisted.status).toBe(1);
  expect(persisted.isWholeSew).toBe(1);

  // 详情修改备注保存
  const newRemark = `外发定型工艺备注-${batch}`;
  log('外发详情编辑备注', 'before', { id: ow1Id, remark: newRemark });
  await tr.getByText(ow1Row.code, { exact: true }).first().click();
  await Promise.all([waitApi(p, `/admin/process/outsource/${ow1Id}`), btn(root, '详情').first().click()]);
  await formField(p, 'remark').fill(newRemark);
  const [owUpd] = await Promise.all([
    waitApi(p, '/admin/process/outsource', 'PUT'),
    btn(p, '保存').last().click(),
  ]);
  log('外发详情编辑备注', 'actual', { http: owUpd.http, code: owUpd.code });
  expect(owUpd.code).toBe(0);
  await expect(formField(p, 'remark')).toBeHidden();

  // 新建一条临时无引用外发工序并删除
  const delCode = `OWD${batch}`;
  const ow2Name = bizName('压褶外发');
  log('新建待删外发工序', 'before', { code: delCode, name: ow2Name, sendType: '外发加工' });
  await btn(root, '新建').first().click();
  await formField(p, 'name').waitFor({ state: 'visible' });
  await formField(p, 'code').fill(delCode);
  await formField(p, 'name').fill(ow2Name);
  await selectDropdownOption(p, 'sendType', '外发加工');
  const [ow2Res] = await Promise.all([
    waitApi(p, '/admin/process/outsource', 'POST'),
    btn(p, '保存').last().click(),
  ]);
  expect(ow2Res.code).toBe(0);
  const ow2Id = String(ow2Res.data);
  log('新建待删外发工序', 'resource', { resource: 'process_outsource', id: ow2Id, code: delCode, name: ow2Name, status: '待删除' });
  await expect(formField(p, 'name')).toBeHidden();

  await root.getByPlaceholder('外发工序编码').fill(delCode);
  await Promise.all([waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }), btn(root, '查询').first().click()]);
  await rowByKey(root, ow2Id).getByText(delCode, { exact: true }).first().click();
  await btn(root, '删除').first().click();
  const delOwRes = await confirmModal(p, '/admin/process/outsource', 'DELETE');
  log('删除外发工序2', 'actual', { http: delOwRes.http, code: delOwRes.code });
  expect(delOwRes.code).toBe(0);
  const [afterDelOw] = await Promise.all([
    waitApi(p, '/admin/process/outsource/page', 'GET', { outsourceType: '4' }),
    btn(root, '查询').first().click(),
  ]);
  expect(Number(afterDelOw.data?.total ?? 0)).toBe(0);

  // 跨页反向删除保护验证：回到工序组档案，尝试删除已被 ow1 关联的 refGroup 应被后端拒绝
  const groupRoot2 = await openGroupPage(p);
  await searchGroup(p, groupRoot2, '定位被外发引用的工序组', refGroup.code, '');
  log('被外发引用工序组删除拦截', 'before', { groupId: refGroup.id, groupCode: refGroup.code });
  await rowByKey(groupRoot2, refGroup.id).getByText(refGroup.code, { exact: true }).first().click();
  await btn(groupRoot2, '删除').first().click();
  const blockGroupDel = await confirmModal(p, '/admin/process/group', 'DELETE');
  log('被外发引用工序组删除拦截', 'actual', { http: blockGroupDel.http, code: blockGroupDel.code, msg: blockGroupDel.msg });
  expect(blockGroupDel.code).not.toBe(0);
  const groupStillExists = await searchGroup(p, groupRoot2, '拦截后回查工序组', refGroup.code, '');
  expect(groupStillExists.total).toBe(1);
});
