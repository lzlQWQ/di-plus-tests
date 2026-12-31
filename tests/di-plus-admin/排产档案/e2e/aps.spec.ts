/** @author lzl */
import { test, expect, type Page, type Locator, type Response } from '@playwright/test';
import { randomInt } from 'node:crypto';

function log(stepId: string, phase: 'before' | 'actual' | 'resource', value: unknown) {
  console.info(
    '[TEST_CONTEXT] ' +
      JSON.stringify({
        caseId: test.info().title.split(' ')[0],
        project: test.info().project.name,
        account: '配置测试账号',
        stepId,
        phase,
        [phase === 'before' ? 'input' : phase === 'resource' ? 'resources' : 'actual']: value,
      }),
  );
}

/** 生成服装排产域自然中文合成名称，避免跨浏览器与多次重跑重名 */
const usedNames = new Set<string>();
function bizName(suffix: string): string {
  const regions = ['杭城', '甬城', '姑苏', '禾城', '越州', '湖州', '温陵', '金陵', '申城', '锡城', '常州', '扬州', '闽州', '岭南'];
  const c1 = '青云素锦春禾晨晴清雅温润和风明月兰竹松梅桂桐棠枫锦绣';
  const c2 = '澜溪羽绮宁华海洲岚泽林川泉谷庭轩阁坊舍堂里居织染缝裁';
  for (let i = 0; i < 128; i++) {
    const p1 = c1[randomInt(c1.length)];
    const p2 = c2[randomInt(c2.length)];
    const p3 = c2[randomInt(c2.length)];
    const candidate = `${regions[randomInt(regions.length)]}${p1}${p2}${p3}${suffix}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  return `${regions[randomInt(regions.length)]}${c1[randomInt(c1.length)]}${c2[randomInt(c2.length)]}${suffix}`;
}

const btn = (scope: Page | Locator, text: string) =>
  scope
    .locator('button:visible')
    .filter({ hasText: new RegExp('^\\s*' + [...text].join('\\s*') + '\\s*$') });

const formField = (scope: Page | Locator, name: string) => scope.locator(`#form_item_${name}`);
const rowByKey = (scope: Page | Locator, id: string) => scope.locator(`tr[data-row-key="${id}"]`);

interface ApiResult {
  http: number;
  code: number;
  data: unknown;
  msg?: string;
  url: string;
}

async function waitApi(
  p: Page,
  pathname: string,
  method = 'GET',
  queryMatch?: Record<string, string>,
  timeout = 18000,
): Promise<ApiResult> {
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
    { timeout },
  );
  const body = (await res.json().catch(() => ({}))) as { code?: number; data?: unknown; msg?: string };
  return {
    http: res.status(),
    code: typeof body.code === 'number' ? body.code : -1,
    data: body.data,
    msg: body.msg,
    url: new URL(res.url()).pathname + new URL(res.url()).search,
  };
}

function collectApiErrors(p: Page) {
  const errors: Array<{ method: string; url: string; http: number; code?: number; msg?: string }> = [];
  const handler = async (res: Response) => {
    if (!res.url().includes('/admin/')) return;
    const u = new URL(res.url());
    if (res.status() >= 400) {
      errors.push({ method: res.request().method(), url: u.pathname + u.search, http: res.status() });
      return;
    }
    if (res.headers()['content-type']?.includes('json')) {
      const b = (await res.json().catch(() => null)) as { code?: number; msg?: string } | null;
      if (b && typeof b.code === 'number' && b.code !== 0) {
        errors.push({
          method: res.request().method(),
          url: u.pathname + u.search,
          http: res.status(),
          code: b.code,
          msg: b.msg,
        });
      }
    }
  };
  p.on('response', handler);
  return {
    errors,
    stop: () => p.off('response', handler),
  };
}

async function pickOptionFromVisibleDropdown(p: Page, optionText?: string): Promise<string> {
  const dropdown = p.locator('.ant-select-dropdown:visible').last();
  await dropdown.waitFor({ state: 'visible', timeout: 8000 });
  if (!optionText) {
    const firstOpt = dropdown.locator('.ant-select-item-option:not(.ant-select-item-option-disabled)').first();
    await firstOpt.waitFor({ state: 'visible', timeout: 8000 });
    const picked = (await firstOpt.innerText()).trim();
    await firstOpt.click();
    return picked;
  }
  const exactRe = new RegExp('^\\s*' + optionText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
  const exactOpt = dropdown.locator('.ant-select-item-option').filter({ hasText: exactRe }).first();
  const fuzzyOpt = dropdown.locator('.ant-select-item-option').filter({ hasText: optionText }).first();
  const holder = dropdown.locator('.rc-virtual-list-holder').first();
  for (let step = 0; step < 30; step++) {
    if (await exactOpt.isVisible().catch(() => false)) {
      const picked = (await exactOpt.innerText()).trim();
      await exactOpt.click();
      return picked;
    }
    const scrolled = await holder
      .evaluate((el, idx) => {
        const prev = el.scrollTop;
        el.scrollTop = idx === 0 ? 0 : prev + 180;
        return idx === 0 || el.scrollTop !== prev;
      }, step)
      .catch(() => false);
    await p.waitForTimeout(80);
    if (!scrolled && step > 0) break;
  }
  await fuzzyOpt.waitFor({ state: 'visible', timeout: 5000 });
  const picked = (await fuzzyOpt.innerText()).trim();
  await fuzzyOpt.click();
  return picked;
}

async function selectDropdownInScope(p: Page, scope: Page | Locator, fieldId: string, optionText: string, typeSearch = false) {
  const input = formField(scope, fieldId);
  const selectBox = input.locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
  await selectBox.click();
  if (typeSearch && (await input.getAttribute('readonly')) === null) {
    await input.fill(optionText);
  }
  return pickOptionFromVisibleDropdown(p, optionText);
}

async function selectByBox(p: Page, selectBox: Locator, optionText?: string, typeSearch = false) {
  await selectBox.click();
  const input = selectBox.locator('input').first();
  if (typeSearch && optionText && (await input.count()) > 0 && (await input.getAttribute('readonly')) === null) {
    await input.fill(optionText);
  }
  return pickOptionFromVisibleDropdown(p, optionText);
}

async function selectMultiByBox(p: Page, selectBox: Locator, optionTexts: string[]) {
  await selectBox.click();
  const input = selectBox.locator('input').first();
  for (const text of optionTexts) {
    if ((await input.count()) > 0 && (await input.getAttribute('readonly')) === null) {
      await input.fill(text);
      await p.waitForTimeout(150);
    }
    await pickOptionFromVisibleDropdown(p, text);
  }
  await p.keyboard.press('Escape');
}

async function closeDirtyPanel(p: Page, formSelector: string) {
  const panel = p.locator('section.record-panel:visible').last();
  if (await panel.isVisible({ timeout: 2000 }).catch(() => false)) {
    const iconClose = panel.locator('button[aria-label="关闭窗口"]').first();
    const cancelBtn = btn(panel, '取消').last();
    const closeBtn = btn(panel, '关闭').last();
    if (await iconClose.isVisible({ timeout: 1000 }).catch(() => false)) {
      await expect(iconClose).toBeEnabled({ timeout: 6000 });
      await iconClose.click();
    } else if (await cancelBtn.isVisible({ timeout: 800 }).catch(() => false)) {
      await cancelBtn.click();
    } else if (await closeBtn.isVisible({ timeout: 800 }).catch(() => false)) {
      await closeBtn.click();
    }
    const discard = p.getByRole('button', { name: /^(不保存|放弃)并关闭$/ }).last();
    if (await discard.isVisible({ timeout: 1500 }).catch(() => false)) {
      await discard.click();
    }
  }
  await expect(p.locator(formSelector)).toBeHidden({ timeout: 8000 });
}

async function confirmModalApi(p: Page, pathname: string, method = 'DELETE') {
  const modal = p.locator('.ant-modal-confirm:visible').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });
  const okBtn = modal.locator('.ant-modal-confirm-btns button:last-child');
  const [res] = await Promise.all([waitApi(p, pathname, method), okBtn.click()]);
  await expect(modal).toBeHidden({ timeout: 8000 });
  return res;
}

async function openNodePage(p: Page) {
  const route = '/#/business/aps/node/list';
  log('进入生产节点页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/aps/node/page', 'GET'), p.goto(route)]);
  log('进入生产节点页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.aps-node-page:visible');
  await expect(btn(root, '新建').first()).toBeEnabled();
  return root;
}

async function createNodeViaUi(
  p: Page,
  root: Locator,
  opts: {
    stepId: string;
    name: string;
    shortName?: string;
    externalId?: string;
    nodeType?: string;
    orderType?: string;
    sortOrder?: string;
    remark?: string;
    sourceType?: string;
    dateSource?: string;
    reachRate?: string;
    expectReject?: boolean;
  },
) {
  log(opts.stepId, 'before', opts);
  await btn(root, '新建').first().click();
  const form = p.locator('.aps-node-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await formField(form, 'name').fill(opts.name);
  if (opts.shortName !== undefined) await formField(form, 'shortName').fill(opts.shortName);
  if (opts.externalId !== undefined) await formField(form, 'externalId').fill(opts.externalId);
  if (opts.nodeType) await selectDropdownInScope(p, form, 'nodeType', opts.nodeType);
  if (opts.orderType) await selectDropdownInScope(p, form, 'orderType', opts.orderType);
  if (opts.sortOrder !== undefined) await formField(form, 'sortOrder').fill(opts.sortOrder);
  if (opts.remark !== undefined) await formField(form, 'remark').fill(opts.remark);
  if (opts.sourceType) {
    await selectDropdownInScope(p, form, 'sourceType', opts.sourceType, false);
    if (opts.dateSource) {
      await formField(form, 'dateSource').waitFor({ state: 'visible', timeout: 6000 });
      await selectDropdownInScope(p, form, 'dateSource', opts.dateSource, false);
    }
  }
  if (opts.reachRate !== undefined) await formField(form, 'reachRate').fill(opts.reachRate);

  const panel = p.locator('section.record-panel:visible').last();
  const [res] = await Promise.all([waitApi(p, '/admin/aps/node', 'POST'), btn(panel, '保存').last().click()]);
  if (res.code === 0) {
    const id = String(res.data);
    log(opts.stepId, 'resource', {
      resource: 'aps_node',
      id,
      name: opts.name.trim(),
      orderType: opts.orderType ?? '通用',
      nodeType: opts.nodeType ?? '未指定',
      status: '已创建',
    });
    await expect(form).toBeHidden({ timeout: 10000 });
    return { id, name: opts.name.trim(), res };
  }
  log(opts.stepId, 'actual', { http: res.http, code: res.code, msg: res.msg });
  if (!opts.expectReject) {
    expect(res.code, `创建节点失败: ${res.msg}`).toBe(0);
  }
  return { id: '', name: opts.name.trim(), res };
}

async function openWorkflowPage(p: Page) {
  const route = '/#/business/aps/workflow/list';
  log('进入生产流程页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/aps/workflow/page', 'GET'), p.goto(route)]);
  log('进入生产流程页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.aps-workflow-page:visible');
  await expect(btn(root.locator('.aps-workflow-left'), '新建').first()).toBeEnabled();
  return root;
}

async function createWorkflowViaUi(
  p: Page,
  root: Locator,
  opts: { stepId: string; name: string; orderType?: string; reverseDateType?: string; expectReject?: boolean },
) {
  log(opts.stepId, 'before', opts);
  await btn(root.locator('.aps-workflow-left'), '新建').first().click();
  const form = p.locator('.aps-workflow-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await formField(form, 'name').fill(opts.name);
  if (opts.orderType) await selectDropdownInScope(p, form, 'orderType', opts.orderType);
  if (opts.reverseDateType) await selectDropdownInScope(p, form, 'reverseDateType', opts.reverseDateType);
  const panel = p.locator('section.record-panel:visible').last();
  const [res] = await Promise.all([waitApi(p, '/admin/aps/workflow', 'POST'), btn(panel, '保存').last().click()]);
  if (res.code === 0) {
    const id = String(res.data);
    log(opts.stepId, 'resource', {
      resource: 'aps_workflow',
      id,
      name: opts.name.trim(),
      orderType: opts.orderType ?? '订单流程',
      status: '已创建',
    });
    await expect(form).toBeHidden({ timeout: 10000 });
    return { id, name: opts.name.trim(), res };
  }
  log(opts.stepId, 'actual', { http: res.http, code: res.code, msg: res.msg });
  if (!opts.expectReject) {
    expect(res.code, `创建流程失败: ${res.msg}`).toBe(0);
  }
  return { id: '', name: opts.name.trim(), res };
}

async function openPeriodPage(p: Page) {
  const route = '/#/business/aps/period/list';
  log('进入生产周期页', 'before', route);
  const [res] = await Promise.all([waitApi(p, '/admin/aps/period/page', 'GET'), p.goto(route)]);
  log('进入生产周期页', 'actual', { http: res.http, code: res.code });
  expect(res.code).toBe(0);
  const root = p.locator('.aps-period-page:visible');
  await expect(btn(root.locator('.aps-period-left'), '新建').first()).toBeEnabled();
  return root;
}

/** 选定流程行弹窗并添加单条流程节点（严格校验 /admin/aps/node/options 返回 code === 0） */
async function addWorkflowRowViaUi(
  p: Page,
  rightPane: Locator,
  opts: {
    stepId: string;
    workflowId?: string;
    nodeName: string;
    scheduleType?: '主排产' | '次要排产' | '不排产';
    previousName?: string;
    nextName?: string;
    endFlag?: boolean;
  },
) {
  log(opts.stepId, 'before', opts);
  const optionsPromise = waitApi(p, '/admin/aps/node/options', 'GET').catch(() => null);
  await btn(rightPane, '新建节点').first().click();
  const modal = p.locator('.ant-modal:visible').filter({ hasText: '新增流程节点' }).last();
  await modal.waitFor({ state: 'visible', timeout: 10000 });
  const optRes = await optionsPromise;
  if (optRes) {
    log(`${opts.stepId}-节点候选接口`, 'actual', {
      url: optRes.url,
      http: optRes.http,
      code: optRes.code,
      msg: optRes.msg,
      optionCount: Array.isArray(optRes.data) ? optRes.data.length : 0,
    });
    expect(optRes.code, `生产节点候选接口失败(${optRes.url}): ${optRes.msg}`).toBe(0);
  }
  const nodeBox = modal.locator('.ant-form-item').filter({ hasText: '生产节点' }).first().locator('.ant-select');
  await selectByBox(p, nodeBox, opts.nodeName, true);

  if (opts.scheduleType) {
    const schedBox = modal.locator('.ant-form-item').filter({ hasText: '排产类型' }).first().locator('.ant-select');
    await selectByBox(p, schedBox, opts.scheduleType);
  }
  if (opts.previousName) {
    const prevBox = modal.locator('.ant-form-item').filter({ hasText: '前置节点' }).first().locator('.ant-select');
    await selectByBox(p, prevBox, opts.previousName);
  }
  if (opts.nextName) {
    const nextBox = modal.locator('.ant-form-item').filter({ hasText: '后续节点' }).first().locator('.ant-select');
    await selectByBox(p, nextBox, opts.nextName);
  }
  if (opts.endFlag) {
    await modal.locator('.ant-form-item').filter({ hasText: '最末节点' }).first().locator('button[role="switch"]').click();
  }
  const [saveRes, rowsRefreshRes] = await Promise.all([
    waitApi(p, '/admin/aps/workflow/rows', 'PUT'),
    opts.workflowId ? waitApi(p, `/admin/aps/workflow/${opts.workflowId}/rows`, 'GET') : Promise.resolve(null),
    btn(modal, '保存').last().click(),
  ]);
  log(opts.stepId, 'actual', { http: saveRes.http, code: saveRes.code, msg: saveRes.msg });
  expect(saveRes.code, `新增流程节点失败: ${saveRes.msg}`).toBe(0);
  await expect(modal).toBeHidden({ timeout: 8000 });
  return rowsRefreshRes;
}

/** 构造标准 5 行（含 1 子流程行 + 2 子节点）的完整大货流程 */
async function buildStandardFiveRowWorkflow(p: Page, prefix: string) {
  const nodeRoot = await openNodePage(p);
  const nFabric = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建面料齐料`, name: bizName('面料齐料'), orderType: '订单' });
  const nCut = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建裁剪上线`, name: bizName('裁剪上线'), orderType: '订单' });
  const nSew = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建车缝主排产`, name: bizName('车缝主排产'), orderType: '订单' });
  const nFinishSub = await createNodeViaUi(p, nodeRoot, {
    stepId: `${prefix}-建后整子流程`,
    name: bizName('后整子流程'),
    nodeType: '子流程',
    orderType: '订单',
  });
  const nDeliver = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建交货节点`, name: bizName('交货'), orderType: '订单' });
  const nSub1 = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建尾查子项`, name: bizName('尾查检验'), orderType: '订单' });
  const nSub2 = await createNodeViaUi(p, nodeRoot, { stepId: `${prefix}-建整烫子项`, name: bizName('成品整烫'), orderType: '订单' });

  const wfRoot = await openWorkflowPage(p);
  const left = wfRoot.locator('.aps-workflow-left');
  const right = wfRoot.locator('.aps-workflow-right');
  const wf = await createWorkflowViaUi(p, wfRoot, { stepId: `${prefix}-建大货流程`, name: bizName('标准大货流程') });
  await left.locator('.query-form').getByPlaceholder('流程名称').fill(wf.name);
  await Promise.all([waitApi(p, '/admin/aps/workflow/page', 'GET'), btn(left.locator('.query-form'), '查询').click()]);
  const rowsPromise = waitApi(p, `/admin/aps/workflow/${wf.id}/rows`, 'GET');
  await rowByKey(left, wf.id).locator('td').nth(1).click();
  const rowsRes = await rowsPromise;
  log(`${prefix}-加载流程右侧明细`, 'actual', { url: rowsRes.url, http: rowsRes.http, code: rowsRes.code, msg: rowsRes.msg });
  expect(rowsRes.code, `流程明细接口失败(${rowsRes.url}): ${rowsRes.msg}`).toBe(0);
  await expect(btn(right, '新建节点').first()).toBeEnabled({ timeout: 10000 });

  await addWorkflowRowViaUi(p, right, { stepId: `${prefix}-加主排产`, workflowId: wf.id, nodeName: nSew.name, scheduleType: '主排产' });
  await addWorkflowRowViaUi(p, right, { stepId: `${prefix}-加裁剪前驱`, workflowId: wf.id, nodeName: nCut.name, scheduleType: '次要排产', nextName: nSew.name });
  await addWorkflowRowViaUi(p, right, { stepId: `${prefix}-加面料前驱`, workflowId: wf.id, nodeName: nFabric.name, scheduleType: '次要排产', nextName: nCut.name });
  await addWorkflowRowViaUi(p, right, { stepId: `${prefix}-加后整后继`, workflowId: wf.id, nodeName: nFinishSub.name, scheduleType: '次要排产', previousName: nSew.name });
  const finalRowsRes = await addWorkflowRowViaUi(p, right, {
    stepId: `${prefix}-加交货最末`,
    workflowId: wf.id,
    nodeName: nDeliver.name,
    scheduleType: '不排产',
    previousName: nFinishSub.name,
    endFlag: true,
  });

  // 直接从第 5 次新增后的流程明细接口响应解析全部 5 条真实 workflowRowId，避免 DOM 刷新竞争
  const wfPayload = finalRowsRes?.data as { rows?: Array<{ id?: string; nodeId?: string; nodeName?: string }> } | undefined;
  const apiRows = Array.isArray(wfPayload?.rows) ? wfPayload.rows : [];
  const findRowId = (nodeId: string, nodeName: string) =>
    String(apiRows.find((r) => String(r.nodeId ?? '') === nodeId || r.nodeName === nodeName)?.id ?? '');
  const rowFabric = findRowId(nFabric.id, nFabric.name);
  const rowCut = findRowId(nCut.id, nCut.name);
  const rowSew = findRowId(nSew.id, nSew.name);
  const rowSub = findRowId(nFinishSub.id, nFinishSub.name);
  const rowDeliver = findRowId(nDeliver.id, nDeliver.name);
  log(`${prefix}-解析5条流程行主键`, 'actual', { rowCount: apiRows.length, rowFabric, rowCut, rowSew, rowSub, rowDeliver });
  expect(rowFabric, '应成功定位面料齐料流程行主键').not.toBe('');
  expect(rowCut, '应成功定位裁剪上线流程行主键').not.toBe('');
  expect(rowSew, '应成功定位主排产流程行主键').not.toBe('');
  expect(rowSub, '应成功定位后整子流程行主键').not.toBe('');
  expect(rowDeliver, '应成功定位交货最末流程行主键').not.toBe('');

  // 挂接后整子流程 2 个普通子项（限定在当前激活的「子流程节点」页签内操作多选）
  await right.locator('.ant-tabs-tab').filter({ hasText: '子流程节点' }).click();
  const subPane = right.locator('.ant-tabs-tabpane-active:visible').first();
  const childSelect = subPane.locator('.ant-select').nth(1);
  await childSelect.waitFor({ state: 'visible', timeout: 8000 });
  await selectMultiByBox(p, childSelect, [nSub1.name, nSub2.name]);
  await btn(subPane, '添加子节点').first().click();
  const [childRes] = await Promise.all([
    waitApi(p, '/admin/aps/workflow/rows', 'PUT'),
    btn(subPane, '保存子流程').first().click(),
  ]);
  expect(childRes.code).toBe(0);

  return {
    wf,
    wfRoot,
    right,
    nodes: { nFabric, nCut, nSew, nFinishSub, nDeliver, nSub1, nSub2 },
    rows: { rowFabric, rowCut, rowSew, rowSub, rowDeliver },
  };
}

test('E2E-AN-01 生产节点必填校验、达成率越界拦截与数据来源联动', async ({ page }) => {
  const root = await openNodePage(page);
  let postCount = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/admin/aps/node' && r.method() === 'POST') postCount++;
  });

  log('AN01-1', 'before', { name: '', action: '点击保存' });
  await btn(root, '新建').first().click();
  const form = page.locator('.aps-node-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  const panel = page.locator('section.record-panel:visible').last();
  await btn(panel, '保存').last().click();
  const nameErr = form.locator('.ant-form-item-explain-error').filter({ hasText: '请输入生产节点名称' }).first();
  await expect(nameErr).toBeVisible();
  log('AN01-1', 'actual', { validationMsg: (await nameErr.innerText()).trim(), postCount });
  expect(postCount).toBe(0);

  const tempName = bizName('校验节点');
  log('AN01-2', 'before', { name: tempName, reachRate: '99.123' });
  await formField(form, 'name').fill(tempName);
  await formField(form, 'reachRate').fill('99.123');
  await btn(panel, '保存').last().click();
  const rateErr = form.locator('.ant-form-item-explain-error').filter({ hasText: '达成率须为 0～100 且最多保留 2 位小数' }).first();
  await expect(rateErr).toBeVisible();
  log('AN01-2', 'actual', { validationMsg: (await rateErr.innerText()).trim(), postCount });
  expect(postCount).toBe(0);

  log('AN01-3', 'before', { sourceType: '产量录入单' });
  await selectDropdownInScope(page, form, 'sourceType', '产量录入单', false);
  await expect(formField(form, 'processGroupType')).toBeVisible();
  await expect(formField(form, 'processGroupId')).toBeVisible();
  await expect(formField(form, 'onlineFlag')).toBeVisible();
  await expect(formField(form, 'processId')).toBeVisible();
  await expect(formField(form, 'externalProcessId')).toBeVisible();
  log('AN01-3', 'actual', {
    linkedFieldsVisible: ['processGroupType', 'processGroupId', 'onlineFlag', 'processId', 'externalProcessId'],
    postCount,
  });

  await closeDirtyPanel(page, '.aps-node-form');
  expect(postCount).toBe(0);
});

test('E2E-AN-02 生产节点建档、筛选查询、同级上下移、详情改名、重名拦截与空闲删除', async ({ page }) => {
  const root = await openNodePage(page);
  const nameGen = bizName('齐料');
  const nameBulk = bizName('车缝');
  const nameSample = bizName('打版');

  const gen = await createNodeViaUi(page, root, {
    stepId: 'AN02-1-新建通用节点',
    name: nameGen,
    shortName: '齐料',
    sortOrder: '10',
    reachRate: '95.50',
    sourceType: '生产订单',
    dateSource: '交货日期',
    remark: '大货面料齐料节点',
  });
  const bulk = await createNodeViaUi(page, root, {
    stepId: 'AN02-2-新建大货节点',
    name: nameBulk,
    shortName: '车缝',
    externalId: '-101',
    nodeType: '关键事项',
    orderType: '订单',
    sortOrder: '20',
  });
  const sample = await createNodeViaUi(page, root, {
    stepId: 'AN02-3-新建板单节点',
    name: nameSample,
    orderType: '板单',
    sortOrder: '30',
  });

  const nameInput = root.locator('.query-form').getByPlaceholder('请输入节点名称');
  log('AN02-4-精确名称查询', 'before', { name: nameGen });
  await nameInput.fill(nameGen);
  const [q1] = await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  const q1Data = q1.data as { total: number; list: Array<{ id: string; name: string }> };
  log('AN02-4-精确名称查询', 'actual', { total: q1Data.total, ids: q1Data.list.map((x) => x.id) });
  expect(q1.code).toBe(0);
  expect(q1Data.total).toBe(1);
  expect(q1Data.list[0].id).toBe(gen.id);

  const missingName = bizName('不存在节点');
  log('AN02-5-无匹配名称查询', 'before', { name: missingName });
  await nameInput.fill(missingName);
  const [q2] = await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  const q2Data = q2.data as { total: number };
  log('AN02-5-无匹配名称查询', 'actual', { total: q2Data.total });
  expect(q2Data.total).toBe(0);

  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '重置').click()]);
  log('AN02-6-按订单类型筛选', 'before', { orderType: '订单', positiveName: nameBulk, negativeName: nameSample });
  const orderSelect = root.locator('.query-form .ant-select').first();
  await selectByBox(page, orderSelect, '订单');
  await nameInput.fill(nameBulk);
  const [q3Pos] = await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  const q3PosIds = ((q3Pos.data as { list: Array<{ id: string }> }).list ?? []).map((x) => x.id);
  await nameInput.fill(nameSample);
  const [q3Neg] = await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  const q3NegTotal = (q3Neg.data as { total: number }).total;
  log('AN02-6-按订单类型筛选', 'actual', { hitBulk: q3PosIds.includes(bulk.id), excludedSample: q3NegTotal === 0, negTotal: q3NegTotal });
  expect(q3PosIds).toContain(bulk.id);
  expect(q3NegTotal).toBe(0);

  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '重置').click()]);
  // 在保留历史数据的共享列表中，逐页定位本轮新建的 bulk 行（避免总数超过单页 20 条时漏检）
  for (let pageTry = 0; pageTry < 10; pageTry++) {
    if (await rowByKey(root, bulk.id).isVisible().catch(() => false)) break;
    const nextBtn = root.locator('.ant-pagination-next button:not([disabled])').first();
    if (!(await nextBtn.isVisible().catch(() => false))) break;
    await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), nextBtn.click()]);
    await page.waitForTimeout(200);
  }
  await rowByKey(root, bulk.id).waitFor({ state: 'visible', timeout: 10000 });
  const beforeOrder = await root.locator('tbody tr[data-row-key]').evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-row-key')));
  const idxBefore = beforeOrder.indexOf(bulk.id);
  const moveFirst = idxBefore > 0 ? 'UP' : 'DOWN';
  const moveBack = idxBefore > 0 ? 'DOWN' : 'UP';

  log('AN02-7-相邻调序', 'before', { id: bulk.id, name: nameBulk, indexBefore: idxBefore, direction: moveFirst });
  await rowByKey(root, bulk.id).locator('td').nth(1).click();
  const [upRes] = await Promise.all([
    waitApi(page, '/admin/aps/node/sequence', 'PUT'),
    btn(root, moveFirst === 'UP' ? '上移' : '下移').first().click(),
  ]);
  await waitApi(page, '/admin/aps/node/page', 'GET').catch(() => {});
  await page.waitForTimeout(300);
  const afterUpOrder = await root.locator('tbody tr[data-row-key]').evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-row-key')));
  const idxAfter = afterUpOrder.indexOf(bulk.id);
  log('AN02-7-相邻调序', 'actual', { code: upRes.code, indexBefore: idxBefore, indexAfter: idxAfter, direction: moveFirst });
  expect(upRes.code).toBe(0);
  if (moveFirst === 'UP') expect(idxAfter).toBeLessThan(idxBefore);
  else expect(idxAfter).toBeGreaterThan(idxBefore);

  log('AN02-8-调序复位', 'before', { id: bulk.id, direction: moveBack });
  await rowByKey(root, bulk.id).locator('td').nth(1).click();
  const [downRes] = await Promise.all([
    waitApi(page, '/admin/aps/node/sequence', 'PUT'),
    btn(root, moveBack === 'UP' ? '上移' : '下移').first().click(),
  ]);
  await waitApi(page, '/admin/aps/node/page', 'GET').catch(() => {});
  log('AN02-8-调序复位', 'actual', { code: downRes.code });
  expect(downRes.code).toBe(0);

  log('AN02-9-详情修改持久化', 'before', { id: gen.id, shortName: '齐料核对', remark: '更新后齐料取数说明' });
  await nameInput.fill(nameGen);
  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  await rowByKey(root, gen.id).locator('td').nth(1).click();
  const [detailRes] = await Promise.all([
    waitApi(page, `/admin/aps/node/${gen.id}`, 'GET'),
    btn(root, '详情').first().click(),
  ]);
  expect(detailRes.code).toBe(0);
  const form = page.locator('.aps-node-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await formField(form, 'shortName').fill('齐料核对');
  await formField(form, 'remark').fill('更新后齐料取数说明');
  const panel = page.locator('section.record-panel:visible').last();
  const [updRes] = await Promise.all([waitApi(page, '/admin/aps/node', 'PUT'), btn(panel, '保存').last().click()]);
  log('AN02-9-详情修改持久化', 'actual', { code: updRes.code });
  expect(updRes.code).toBe(0);
  await expect(form).toBeHidden({ timeout: 10000 });

  await rowByKey(root, gen.id).locator('td').nth(1).click();
  const [reDetail] = await Promise.all([
    waitApi(page, `/admin/aps/node/${gen.id}`, 'GET'),
    btn(root, '详情').first().click(),
  ]);
  const reObj = reDetail.data as { shortName?: string; remark?: string; reachRate?: string };
  log('AN02-10-重开核对', 'actual', { shortName: reObj.shortName, remark: reObj.remark, reachRate: reObj.reachRate });
  expect(reObj.shortName).toBe('齐料核对');
  expect(reObj.remark).toBe('更新后齐料取数说明');
  expect(String(reObj.reachRate)).toBe('95.50');
  await closeDirtyPanel(page, '.aps-node-form');

  const dup = await createNodeViaUi(page, root, {
    stepId: 'AN02-11-重名拦截',
    name: `  ${nameGen}  `,
    expectReject: true,
  });
  expect(dup.res.code).not.toBe(0);
  await closeDirtyPanel(page, '.aps-node-form');

  await nameInput.fill(nameSample);
  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  await rowByKey(root, sample.id).locator('td').nth(1).click();
  log('AN02-12-空闲删除', 'before', { id: sample.id, name: nameSample });
  await btn(root, '删除').first().click();
  const delRes = await confirmModalApi(page, '/admin/aps/node', 'DELETE');
  log('AN02-12-空闲删除', 'actual', { code: delRes.code, msg: delRes.msg });
  expect(delRes.code).toBe(0);

  const [afterDel] = await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(root.locator('.query-form'), '查询').click()]);
  const totalAfterDel = (afterDel.data as { total: number }).total;
  log('AN02-13-删后回查', 'actual', { name: nameSample, total: totalAfterDel });
  expect(totalAfterDel).toBe(0);
});

test('E2E-AW-01 生产流程名称必填拦截、空主档新建、重名拦截、详情编辑与空闲删除', async ({ page }) => {
  const root = await openWorkflowPage(page);
  const left = root.locator('.aps-workflow-left');
  let postCount = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/admin/aps/workflow' && r.method() === 'POST') postCount++;
  });

  log('AW01-1-必填拦截', 'before', { name: '' });
  await btn(left, '新建').first().click();
  const form = page.locator('.aps-workflow-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  const panel = page.locator('section.record-panel:visible').last();
  await btn(panel, '保存').last().click();
  const errTip = form.locator('.ant-form-item-explain-error').filter({ hasText: '请输入生产流程名称' }).first();
  await expect(errTip).toBeVisible();
  log('AW01-1-必填拦截', 'actual', { validationMsg: (await errTip.innerText()).trim(), postCount });
  expect(postCount).toBe(0);
  await closeDirtyPanel(page, '.aps-workflow-form');

  const nameW1 = bizName('大货流程');
  const w1 = await createWorkflowViaUi(page, root, {
    stepId: 'AW01-2-空主档新建',
    name: nameW1,
    orderType: '订单流程',
    reverseDateType: '出厂日期',
  });
  const searchInput = left.locator('.query-form').getByPlaceholder('流程名称');
  await searchInput.fill(nameW1);
  const [q1] = await Promise.all([waitApi(page, '/admin/aps/workflow/page', 'GET'), btn(left.locator('.query-form'), '查询').click()]);
  const q1Data = q1.data as { total: number; list: Array<{ id: string }> };
  log('AW01-3-名称精确查询', 'actual', { name: nameW1, total: q1Data.total, ids: q1Data.list.map((x) => x.id) });
  expect(q1Data.total).toBe(1);
  expect(q1Data.list[0].id).toBe(w1.id);

  await rowByKey(left, w1.id).locator('td').nth(1).click();
  const [d1] = await Promise.all([waitApi(page, `/admin/aps/workflow/${w1.id}`, 'GET'), btn(left, '详情').first().click()]);
  expect(d1.code).toBe(0);
  await form.waitFor({ state: 'visible', timeout: 10000 });
  log('AW01-4-编辑倒排依据', 'before', { id: w1.id, reverseDateType: '交货日期' });
  await selectDropdownInScope(page, form, 'reverseDateType', '交货日期');
  const [u1] = await Promise.all([waitApi(page, '/admin/aps/workflow', 'PUT'), btn(panel, '保存').last().click()]);
  log('AW01-4-编辑倒排依据', 'actual', { code: u1.code });
  expect(u1.code).toBe(0);
  await expect(form).toBeHidden({ timeout: 10000 });

  await rowByKey(left, w1.id).locator('td').nth(1).click();
  const [d2] = await Promise.all([waitApi(page, `/admin/aps/workflow/${w1.id}`, 'GET'), btn(left, '详情').first().click()]);
  const d2Obj = d2.data as { reverseDateType?: number };
  log('AW01-5-重开核对', 'actual', { reverseDateType: d2Obj.reverseDateType });
  expect(d2Obj.reverseDateType).toBe(1);
  await closeDirtyPanel(page, '.aps-workflow-form');

  const dup = await createWorkflowViaUi(page, root, {
    stepId: 'AW01-6-重名拦截',
    name: ` ${nameW1} `,
    expectReject: true,
  });
  expect(dup.res.code).not.toBe(0);
  await closeDirtyPanel(page, '.aps-workflow-form');

  const nameW2 = bizName('临时流程');
  const w2 = await createWorkflowViaUi(page, root, { stepId: 'AW01-7-新建临时流程', name: nameW2 });
  await searchInput.fill(nameW2);
  await Promise.all([waitApi(page, '/admin/aps/workflow/page', 'GET'), btn(left.locator('.query-form'), '查询').click()]);
  await rowByKey(left, w2.id).locator('td').nth(1).click();
  log('AW01-8-空闲删除', 'before', { id: w2.id, name: nameW2 });
  await btn(left, '删除').first().click();
  const delRes = await confirmModalApi(page, '/admin/aps/workflow', 'DELETE');
  log('AW01-8-空闲删除', 'actual', { code: delRes.code, msg: delRes.msg });
  expect(delRes.code).toBe(0);

  const [afterDel] = await Promise.all([waitApi(page, '/admin/aps/workflow/page', 'GET'), btn(left.locator('.query-form'), '查询').click()]);
  expect((afterDel.data as { total: number }).total).toBe(0);
});

test('E2E-AW-02 生产流程节点编排、流程图、生成默认推算、子流程节点维护与节点引用删除保护', async ({ page }) => {
  const built = await buildStandardFiveRowWorkflow(page, 'AW02');

  // 流程图页签核验（限定在当前激活的流程图页签内断言）
  await built.right.locator('.ant-tabs-tab').filter({ hasText: '流程图' }).click();
  await expect(built.right.locator('.ant-tabs-tabpane-active:visible').getByText(built.nodes.nSew.name).first()).toBeVisible();
  log('AW02-流程图核验', 'actual', { mainNodeVisible: built.nodes.nSew.name });

  // 生成默认推算
  await built.right.locator('.ant-tabs-tab').filter({ hasText: '推算设置' }).click();
  log('AW02-生成默认推算', 'before', { workflowId: built.wf.id });
  await btn(built.right, '生成默认推算').first().click();
  const defRes = await confirmModalApi(page, '/admin/aps/workflow/calculation-defaults', 'PUT');
  log('AW02-生成默认推算', 'actual', { code: defRes.code });
  expect(defRes.code).toBe(0);

  // 引用删除保护：尝试删除已被流程引用的裁剪上线节点
  const nodeRoot2 = await openNodePage(page);
  await nodeRoot2.locator('.query-form').getByPlaceholder('请输入节点名称').fill(built.nodes.nCut.name);
  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(nodeRoot2.locator('.query-form'), '查询').click()]);
  await rowByKey(nodeRoot2, built.nodes.nCut.id).locator('td').nth(1).click();
  log('AW02-节点引用删除保护', 'before', { nodeId: built.nodes.nCut.id, name: built.nodes.nCut.name });
  await btn(nodeRoot2, '删除').first().click();
  const blockRes = await confirmModalApi(page, '/admin/aps/node', 'DELETE');
  log('AW02-节点引用删除保护', 'actual', { code: blockRes.code, msg: blockRes.msg });
  expect(blockRes.code).not.toBe(0);
});

test('E2E-AP-01 生产周期必填校验与新建面板初始化接口契约检查', async ({ page }) => {
  const root = await openPeriodPage(page);
  const left = root.locator('.aps-period-left');
  let postCount = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/admin/aps/period' && r.method() === 'POST') postCount++;
  });

  const monitor = collectApiErrors(page);
  log('AP01-1-打开周期新建面板', 'before', { action: '点击左侧新建并空提交' });
  await btn(left, '新建').first().click();
  const form = page.locator('.aps-period-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(800);

  const panel = page.locator('section.record-panel:visible').last();
  await btn(panel, '保存').last().click();
  const nameErr = form.locator('.ant-form-item-explain-error').filter({ hasText: '请输入生产周期名称' }).first();
  const wfErr = form.locator('.ant-form-item-explain-error').filter({ hasText: '请选择包含主排产节点的生产流程' }).first();
  await expect(nameErr).toBeVisible();
  await expect(wfErr).toBeVisible();
  log('AP01-1-必填拦截', 'actual', {
    nameErr: (await nameErr.innerText()).trim(),
    wfErr: (await wfErr.innerText()).trim(),
    postCount,
  });
  expect(postCount).toBe(0);

  await closeDirtyPanel(page, '.aps-period-form');
  monitor.stop();

  log('AP01-2-面板初始化接口契约', 'actual', { initApiErrorCount: monitor.errors.length, initApiErrors: monitor.errors });
  expect(monitor.errors, `生产周期新建面板初始化存在接口错误: ${JSON.stringify(monitor.errors)}`).toEqual([]);
});

test('E2E-AP-02 生产周期建档、子流程串并行汇总、相差天数公式、启禁用保护与引用删除拦截', async ({ page }) => {
  // 先校验生产周期新建抽屉中的生产流程候选接口，再准备上游流程执行完整周期算例
  const periodRoot0 = await openPeriodPage(page);
  log('AP02-1-校验流程候选接口', 'before', { endpoint: '/admin/aps/workflow/options?requireMainRow=true' });
  const wfOptPromise = waitApi(page, '/admin/aps/workflow/options', 'GET');
  await btn(periodRoot0.locator('.aps-period-left'), '新建').first().click();
  await page.locator('.aps-period-form:visible').waitFor({ state: 'visible', timeout: 10000 });
  const wfOptRes = await wfOptPromise;
  log('AP02-1-校验流程候选接口', 'actual', { url: wfOptRes.url, http: wfOptRes.http, code: wfOptRes.code, msg: wfOptRes.msg });
  expect(wfOptRes.code, `生产流程候选接口失败(${wfOptRes.url}): ${wfOptRes.msg}`).toBe(0);
  await closeDirtyPanel(page, '.aps-period-form');

  // 准备含主排产与后整子流程的标准 5 行流程
  const built = await buildStandardFiveRowWorkflow(page, 'AP02');

  // 创建生产周期
  const periodRoot = await openPeriodPage(page);
  const left = periodRoot.locator('.aps-period-left');
  const right = periodRoot.locator('.aps-period-right');
  const periodName = bizName('标准生产周期');
  log('AP02-2-新建生产周期', 'before', { name: periodName, workflowName: built.wf.name, flexibleDays: 2 });
  await btn(left, '新建').first().click();
  const form = page.locator('.aps-period-form:visible');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await formField(form, 'name').fill(periodName);
  await selectDropdownInScope(page, form, 'workflowId', built.wf.name, true);
  await formField(form, 'flexibleDays').fill('2');
  const [createPeriodRes] = await Promise.all([
    waitApi(page, '/admin/aps/period', 'POST'),
    btn(page.locator('section.record-panel:visible').last(), '保存').last().click(),
  ]);
  const periodId = String(createPeriodRes.data);
  log('AP02-2-新建生产周期', 'resource', { resource: 'aps_period', id: periodId, name: periodName, workflowId: built.wf.id });
  expect(createPeriodRes.code).toBe(0);

  // 选中新建周期并配置节点与子流程天数
  await left.locator('.query-form').getByPlaceholder('周期名称').fill(periodName);
  await Promise.all([waitApi(page, '/admin/aps/period/page', 'GET'), btn(left.locator('.query-form'), '查询').click()]);
  await rowByKey(left, periodId).locator('td').nth(1).click();

  // 子流程节点设置：子项 1(1+2=3)，子项 2(1+1=2)，并行汇总=3，切串行汇总=5，再切回并行保存
  await right.locator('.ant-tabs-tab').filter({ hasText: '子流程节点设置' }).click();
  const subPane = right.locator('.ant-tabs-tabpane-active:visible').first();
  const subRows = subPane.locator('tbody tr[data-row-key]');
  await subRows.nth(1).waitFor({ state: 'visible', timeout: 8000 });
  await subRows.nth(0).locator('input[role="spinbutton"]').nth(0).fill('1');
  await subRows.nth(0).locator('input[role="spinbutton"]').nth(1).fill('2');
  await subRows.nth(1).locator('input[role="spinbutton"]').nth(0).fill('1');
  await subRows.nth(1).locator('input[role="spinbutton"]').nth(1).fill('1');
  await expect(subPane.locator('.summary-preview-tag')).toContainText('3 天');
  await subPane.locator('.ant-radio-button-wrapper').filter({ hasText: '串行' }).click();
  await expect(subPane.locator('.summary-preview-tag')).toContainText('5 天');
  await subPane.locator('.ant-radio-button-wrapper').filter({ hasText: '并行' }).click();
  await expect(subPane.locator('.summary-preview-tag')).toContainText('3 天');
  const [subSaveRes] = await Promise.all([
    waitApi(page, '/admin/aps/period/rows', 'PUT'),
    btn(subPane, '保存子流程').first().click(),
  ]);
  expect(subSaveRes.code).toBe(0);

  // 节点列表：裁剪上线(准备 1/生产 3)，交货(准备 0/生产 2)，验证 5 行相差天数 -4, 0, 0, +3, +5
  await right.locator('.ant-tabs-tab').filter({ hasText: '节点列表' }).click();
  const rowsPane = right.locator('.ant-tabs-tabpane-active:visible').first();
  const editRowDays = async (wfRowId: string, ready: string, prod: string) => {
    await rowByKey(rowsPane, wfRowId).locator('td').nth(1).click();
    await btn(rowsPane, '编辑参数').first().click();
    const modal = page.locator('.ant-modal:visible').last();
    await modal.locator('.ant-form-item').filter({ hasText: '准备周期' }).locator('input').fill(ready);
    await modal.locator('.ant-form-item').filter({ hasText: '生产周期' }).locator('input').fill(prod);
    const [r] = await Promise.all([waitApi(page, '/admin/aps/period/rows', 'PUT'), btn(modal, '保存').last().click()]);
    expect(r.code).toBe(0);
    await expect(modal).toBeHidden({ timeout: 8000 });
  };
  await editRowDays(built.rows.rowCut, '1', '3');
  await editRowDays(built.rows.rowDeliver, '0', '2');

  const [rowsRes] = await Promise.all([
    waitApi(page, `/admin/aps/period/${periodId}/rows`, 'GET'),
    btn(rowsPane.locator('.query-form'), '查询').click(),
  ]);
  const rowsPayload = rowsRes.data as { rows?: Array<{ workflowRowId: string; diffDays: number }> } | Array<{ workflowRowId: string; diffDays: number }>;
  const periodRows = Array.isArray(rowsPayload) ? rowsPayload : rowsPayload?.rows ?? [];
  const diffMap = Object.fromEntries(periodRows.map((r) => [String(r.workflowRowId), r.diffDays]));
  log('AP02-3-验证相差天数公式', 'actual', { diffMap });
  expect(diffMap[built.rows.rowFabric]).toBe(-4);
  expect(diffMap[built.rows.rowCut]).toBe(0);
  expect(diffMap[built.rows.rowSew]).toBe(0);
  expect(diffMap[built.rows.rowSub]).toBe(3);
  expect(diffMap[built.rows.rowDeliver]).toBe(5);

  // 禁用与恢复启用
  await rowByKey(left, periodId).locator('td').nth(1).click();
  await left.locator('button[data-design-button="禁用"]').click();
  const disRes = await confirmModalApi(page, '/admin/aps/period/status', 'PUT');
  expect(disRes.code).toBe(0);
  await expect(right.getByText('当前生产周期已禁用，仅可查看')).toBeVisible();
  await expect(btn(rowsPane, '编辑参数').first()).toBeDisabled();

  await left.locator('button[data-design-button="启用"]').click();
  const enRes = await confirmModalApi(page, '/admin/aps/period/status', 'PUT');
  expect(enRes.code).toBe(0);

  // 流程引用删除保护
  const wfRoot2 = await openWorkflowPage(page);
  await wfRoot2.locator('.aps-workflow-left .query-form').getByPlaceholder('流程名称').fill(built.wf.name);
  await Promise.all([waitApi(page, '/admin/aps/workflow/page', 'GET'), btn(wfRoot2.locator('.aps-workflow-left .query-form'), '查询').click()]);
  await rowByKey(wfRoot2.locator('.aps-workflow-left'), built.wf.id).locator('td').nth(1).click();
  await btn(wfRoot2.locator('.aps-workflow-left'), '删除').first().click();
  const wfBlockRes = await confirmModalApi(page, '/admin/aps/workflow', 'DELETE');
  log('AP02-4-流程引用删除保护', 'actual', { code: wfBlockRes.code, msg: wfBlockRes.msg });
  expect(wfBlockRes.code).not.toBe(0);
});

test('E2E-PF-01 加工厂多选生产节点、按生产节点反查、移除保留与节点引用删除保护', async ({ page }) => {
  const nodeRoot = await openNodePage(page);
  const n1 = await createNodeViaUi(page, nodeRoot, { stepId: 'PF01-1-准备节点1', name: bizName('车缝协作') });
  const n2 = await createNodeViaUi(page, nodeRoot, { stepId: 'PF01-2-准备节点2', name: bizName('锁眼钉扣') });

  log('PF01-3-进入加工厂页并校验生产节点候选', 'before', { route: '/#/business/partner/factory/list', nodeIds: [n1.id, n2.id] });
  const nodeOptPromise = waitApi(page, '/admin/aps/node/options', 'GET');
  const pagePromise = waitApi(page, '/admin/partner/factory/page', 'GET');
  await page.goto('/#/business/partner/factory/list');
  const [nodeOptRes, pageRes] = await Promise.all([nodeOptPromise, pagePromise]);
  log('PF01-3-进入加工厂页并校验生产节点候选', 'actual', {
    factoryPageCode: pageRes.code,
    nodeOptionsUrl: nodeOptRes.url,
    nodeOptionsCode: nodeOptRes.code,
    nodeOptionsMsg: nodeOptRes.msg,
  });
  expect(pageRes.code).toBe(0);
  expect(nodeOptRes.code, `加工厂页生产节点候选接口失败(${nodeOptRes.url}): ${nodeOptRes.msg}`).toBe(0);

  // 选中左侧首个加工类型，新建加工厂并多选 2 个生产节点
  const firstType = page.locator('.partner-factory-type__row:visible').first();
  await firstType.waitFor({ state: 'visible', timeout: 10000 });
  if (!(await firstType.evaluate((el) => el.classList.contains('is-selected')))) {
    await firstType.click();
    await expect(firstType).toHaveClass(/is-selected/, { timeout: 8000 });
  }
  const factoryName = bizName('制衣加工厂');
  const main = page.locator('.partner-factory-main:visible');
  await btn(main, '新建').first().click();
  const factoryForm = page.locator('.factory-form:visible');
  await factoryForm.waitFor({ state: 'visible', timeout: 10000 });
  await formField(factoryForm, 'name').fill(factoryName);
  await factoryForm.getByPlaceholder('请输入加工厂简称').fill(factoryName.slice(0, 6));
  await factoryForm.getByPlaceholder('必填，与主联系人邮箱独立').fill('dispatch@chunshan-garment.example');
  await factoryForm.getByPlaceholder('请输入主联系人姓名').fill('陈志远');
  await factoryForm.getByPlaceholder('请输入主联系人电话').fill('13800138001');
  await factoryForm.getByPlaceholder('请输入联系地址').fill('浙江省杭州市萧山区盈丰路88号');
  const nodeSelectBox = formField(factoryForm, 'nodeIds').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
  await selectMultiByBox(page, nodeSelectBox, [n1.name, n2.name]);
  const [createFacRes] = await Promise.all([
    waitApi(page, '/admin/partner/factory', 'POST'),
    btn(page.locator('section.record-panel:visible').last(), '保存').last().click(),
  ]);
  const factoryId = String(createFacRes.data);
  log('PF01-4-新建加工厂关联双节点', 'resource', { resource: 'partner_factory', id: factoryId, name: factoryName, nodeIds: [n1.id, n2.id] });
  expect(createFacRes.code).toBe(0);
  // 加工厂新建保存后会留在详情面板，先关闭面板再操作列表反查
  await page.waitForTimeout(400);
  await closeDirtyPanel(page, '.factory-form');

  // 按节点 1 与节点 2 分别反查命中（先等待列表刷新结束、查询栏解除禁用态）
  const queryNodeBox = main.locator('.query-form .ant-form-item').filter({ hasText: '生产节点' }).locator('.ant-select');
  await expect(queryNodeBox).not.toHaveClass(/ant-select-disabled/, { timeout: 10000 });
  const pickedN1 = await selectByBox(page, queryNodeBox, n1.name, true);
  const queryNodeTextBefore = (await queryNodeBox.innerText()).trim();
  const [f1] = await Promise.all([waitApi(page, '/admin/partner/factory/page', 'GET'), btn(main.locator('.query-form'), '查询').click()]);
  const f1Ids = ((f1.data as { list: Array<{ id: string }> }).list ?? []).map((x) => String(x.id));
  log('PF01-4a-按节点1反查', 'actual', { pickedN1, queryNodeTextBefore, url: f1.url, count: f1Ids.length, ids: f1Ids });
  expect(f1.url, `按节点1反查应携带 nodeId=${n1.id}`).toContain(`nodeId=${n1.id}`);
  expect(f1Ids).toContain(factoryId);

  // 打开详情移除节点 1 并保存
  await rowByKey(main, factoryId).locator('td').nth(1).click();
  await btn(main, '详情').first().click();
  await factoryForm.waitFor({ state: 'visible', timeout: 10000 });
  const removeTag = factoryForm.locator('.ant-select-selection-item').filter({ hasText: n1.name }).locator('.ant-select-selection-item-remove');
  await removeTag.click();
  const [updFacRes] = await Promise.all([
    waitApi(page, '/admin/partner/factory', 'PUT'),
    btn(page.locator('section.record-panel:visible').last(), '保存').last().click(),
  ]);
  expect(updFacRes.code).toBe(0);
  await page.waitForTimeout(400);
  await closeDirtyPanel(page, '.factory-form');

  // 再次按节点 1 反查应排除，按节点 2 反查仍命中
  const queryNodeTextAfter = (await queryNodeBox.innerText()).trim();
  const [f1After] = await Promise.all([waitApi(page, '/admin/partner/factory/page', 'GET'), btn(main.locator('.query-form'), '查询').click()]);
  const f1AfterIds = ((f1After.data as { list: Array<{ id: string }> }).list ?? []).map((x) => String(x.id));
  log('PF01-4b-移除节点1后再次按节点1反查', 'actual', { queryNodeTextAfter, url: f1After.url, count: f1AfterIds.length, ids: f1AfterIds });
  expect(f1After.url, `再次按节点1反查应保持携带 nodeId=${n1.id}`).toContain(`nodeId=${n1.id}`);
  expect(f1AfterIds).not.toContain(factoryId);
  const pickedN2 = await selectByBox(page, queryNodeBox, n2.name, true);
  const [f2After] = await Promise.all([waitApi(page, '/admin/partner/factory/page', 'GET'), btn(main.locator('.query-form'), '查询').click()]);
  const f2AfterIds = ((f2After.data as { list: Array<{ id: string }> }).list ?? []).map((x) => String(x.id));
  log('PF01-4c-按节点2反查仍命中', 'actual', { pickedN2, url: f2After.url, count: f2AfterIds.length, ids: f2AfterIds });
  expect(f2After.url, `按节点2反查应携带 nodeId=${n2.id}`).toContain(`nodeId=${n2.id}`);
  expect(f2AfterIds).toContain(factoryId);

  // 节点 2 仍被加工厂关联，尝试删除应拦截
  const nodeRoot2 = await openNodePage(page);
  await nodeRoot2.locator('.query-form').getByPlaceholder('请输入节点名称').fill(n2.name);
  await Promise.all([waitApi(page, '/admin/aps/node/page', 'GET'), btn(nodeRoot2.locator('.query-form'), '查询').click()]);
  await rowByKey(nodeRoot2, n2.id).locator('td').nth(1).click();
  await btn(nodeRoot2, '删除').first().click();
  const blockNodeRes = await confirmModalApi(page, '/admin/aps/node', 'DELETE');
  log('PF01-5-加工厂关联拦截节点删除', 'actual', { code: blockNodeRes.code, msg: blockNodeRes.msg });
  expect(blockNodeRes.code).not.toBe(0);
});

test('E2E-PO-01 生产订单选启用周期方案展开候选、按交期排节点试算预览、违例拦截与周期引用保护', async ({ page }) => {
  // 1. 先核验生产订单新单「生产与交付」页签中启用大货周期方案下拉接口
  log('PO01-1-进入生产订单页并打开新单', 'before', { route: '/#/business/order/production-order/list' });
  const [listRes] = await Promise.all([
    waitApi(page, '/admin/order/production-order/page', 'GET'),
    page.goto('/#/business/order/production-order/list'),
  ]);
  expect(listRes.code).toBe(0);

  await btn(page, '新单').first().click();
  const orderPanel0 = page.locator('section.record-panel:visible').last();
  await orderPanel0.waitFor({ state: 'visible', timeout: 10000 });
  log('PO01-2-切生产与交付加载启用大货周期候选', 'before', { endpoint: '/admin/aps/period/options?orderType=0&onlyEnabled=true' });
  const periodOptPromise = waitApi(page, '/admin/aps/period/options', 'GET');
  await orderPanel0.locator('.ant-tabs-tab:visible').filter({ hasText: '生产与交付' }).first().click();
  const periodOptRes = await periodOptPromise;
  log('PO01-2-切生产与交付加载启用大货周期候选', 'actual', {
    url: periodOptRes.url,
    http: periodOptRes.http,
    code: periodOptRes.code,
    msg: periodOptRes.msg,
    optionCount: Array.isArray(periodOptRes.data) ? periodOptRes.data.length : 0,
  });
  expect(periodOptRes.code, `生产订单周期方案候选接口失败(${periodOptRes.url}): ${periodOptRes.msg}`).toBe(0);
  await closeDirtyPanel(page, 'section.record-panel');

  // 2. 自动准备 3 个普通大货节点 → 大货流程 → 启用周期方案
  const nodeRoot = await openNodePage(page);
  const nCut = await createNodeViaUi(page, nodeRoot, { stepId: 'PO01-准备裁剪', name: bizName('裁剪'), orderType: '订单' });
  const nSew = await createNodeViaUi(page, nodeRoot, { stepId: 'PO01-准备车缝', name: bizName('车缝'), orderType: '订单' });
  const nIron = await createNodeViaUi(page, nodeRoot, { stepId: 'PO01-准备整烫', name: bizName('整烫'), orderType: '订单' });

  const wfRoot = await openWorkflowPage(page);
  const wf = await createWorkflowViaUi(page, wfRoot, { stepId: 'PO01-准备订单流程', name: bizName('订单排期流程') });
  await wfRoot.locator('.aps-workflow-left .query-form').getByPlaceholder('流程名称').fill(wf.name);
  await Promise.all([waitApi(page, '/admin/aps/workflow/page', 'GET'), btn(wfRoot.locator('.aps-workflow-left .query-form'), '查询').click()]);
  await rowByKey(wfRoot.locator('.aps-workflow-left'), wf.id).locator('td').nth(1).click();
  const wfRight = wfRoot.locator('.aps-workflow-right');
  await addWorkflowRowViaUi(page, wfRight, { stepId: 'PO01-加车缝主行', nodeName: nSew.name, scheduleType: '主排产' });
  await addWorkflowRowViaUi(page, wfRight, { stepId: 'PO01-加裁剪前驱', nodeName: nCut.name, scheduleType: '次要排产', nextName: nSew.name });
  await addWorkflowRowViaUi(page, wfRight, { stepId: 'PO01-加整烫后继', nodeName: nIron.name, scheduleType: '次要排产', previousName: nSew.name });

  const periodRoot = await openPeriodPage(page);
  const periodName = bizName('大货试算周期');
  await btn(periodRoot.locator('.aps-period-left'), '新建').first().click();
  const pForm = page.locator('.aps-period-form:visible');
  await pForm.waitFor({ state: 'visible', timeout: 10000 });
  await formField(pForm, 'name').fill(periodName);
  await selectDropdownInScope(page, pForm, 'workflowId', wf.name, true);
  const [pCreateRes] = await Promise.all([
    waitApi(page, '/admin/aps/period', 'POST'),
    btn(page.locator('section.record-panel:visible').last(), '保存').last().click(),
  ]);
  const periodId = String(pCreateRes.data);
  expect(pCreateRes.code).toBe(0);

  // 3. 勾选首条既有订单执行「复制新增」（自带合法客户与款号明细）→ 清理旧周期节点 → 选方案展开候选、试算预览 9/13/16 日、取消/确认保存及违例拦截
  await Promise.all([waitApi(page, '/admin/order/production-order/page', 'GET'), page.goto('/#/business/order/production-order/list')]);
  const firstOrderRow = page.locator('tbody tr[data-row-key]').first();
  await firstOrderRow.waitFor({ state: 'visible', timeout: 10000 });
  await firstOrderRow.locator('input[type="checkbox"]').first().check();
  await btn(page, '复制新增').first().click();
  const orderPanel = page.locator('section.record-panel[aria-label="新建生产订单"]:visible').last();
  await orderPanel.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(800);

  // 若复制来源带有旧周期节点，先逐行移除保证从 0 行基线验证选方案不自动插行
  await orderPanel.locator('.ant-tabs-tab:visible').filter({ hasText: '周期节点' }).first().click();
  const sheetInit = orderPanel.locator('section.sheet[data-change-field="milestones"]:visible');
  await sheetInit.waitFor({ state: 'visible', timeout: 8000 });
  for (let i = 0; i < 20; i++) {
    const rmBtn = sheetInit.locator('button[data-design-button="周期节点·移除"]').first();
    if (!(await rmBtn.isVisible().catch(() => false))) break;
    await rmBtn.click();
    await page.waitForTimeout(100);
  }

  // 若单头被折叠则先展开单头再填写主日期
  const expandHeaderBtn = btn(orderPanel, '展开单头').first();
  if (await expandHeaderBtn.isVisible({ timeout: 800 }).catch(() => false)) {
    await expandHeaderBtn.click();
  }

  const fillDate = async (field: string, val: string) => {
    const inp = orderPanel.locator(`[data-change-field="${field}"] input`).first();
    await inp.click();
    await inp.fill(val);
    await inp.press('Enter');
    await inp.blur();
  };
  await fillDate('orderDate', '2026-12-01');
  await fillDate('deliveryDate', '2026-12-20');
  await fillDate('exFactoryDate', '2026-12-18');
  await orderPanel.locator('.ant-tabs-tab:visible').filter({ hasText: '生产与交付' }).first().click();
  await fillDate('plannedOfflineDate', '2026-12-16');
  await orderPanel.locator('[data-change-field="cycleDays"] input').first().fill('10');
  const rowsExpandPromise = waitApi(page, `/admin/aps/period/${periodId}/rows`, 'GET');
  await selectByBox(page, orderPanel.locator('[data-change-field="periodName"] .ant-select'), periodName, true);
  const rowsExpandRes = await rowsExpandPromise;
  log('PO01-选方案展开候选接口', 'actual', { url: rowsExpandRes.url, code: rowsExpandRes.code });
  expect(rowsExpandRes.code).toBe(0);

  // 切「周期节点」核验候选展示且不自动插行
  await orderPanel.locator('.ant-tabs-tab:visible').filter({ hasText: '周期节点' }).first().click();
  const sheet = orderPanel.locator('section.sheet[data-change-field="milestones"]:visible');
  await expect(sheet.locator('.candidate-chain .ant-tag')).toHaveCount(3);
  await expect(sheet.locator('tbody tr.ant-table-row')).toHaveCount(0);

  // 按交期排节点试算预览（预期 2026-12-09 / 2026-12-13 / 2026-12-16）
  const [prevRes] = await Promise.all([
    waitApi(page, '/admin/order/production-order/milestone-preview', 'POST'),
    sheet.locator('button[data-design-button="周期节点·按交期排节点"]').click(),
  ]);
  const prevData = prevRes.data as { added: Array<{ plannedDate: string }> };
  log('PO01-3-按交期排节点预览', 'actual', { code: prevRes.code, plannedDates: prevData.added.map((x) => x.plannedDate) });
  expect(prevRes.code).toBe(0);
  expect(prevData.added.map((x) => x.plannedDate)).toEqual(['2026-12-09', '2026-12-13', '2026-12-16']);

  // 取消预览不插行 → 再点预览并确认应用 → 保存订单
  await btn(page.locator('.ant-modal:visible').last(), '取消').click();
  await expect(sheet.locator('tbody tr.ant-table-row')).toHaveCount(0);
  await Promise.all([
    waitApi(page, '/admin/order/production-order/milestone-preview', 'POST'),
    sheet.locator('button[data-design-button="周期节点·按交期排节点"]').click(),
  ]);
  await btn(page.locator('.ant-modal:visible').last(), '确认应用').click();
  const [saveOrderRes] = await Promise.all([
    waitApi(page, '/admin/order/production-order', 'POST'),
    btn(orderPanel, '保存').last().click(),
  ]);
  log('PO01-4-保存生产订单', 'resource', { resource: 'trade_order', id: saveOrderRes.data, periodId, periodName });
  expect(saveOrderRes.code).toBe(0);
  await expect(orderPanel).toBeHidden({ timeout: 10000 });

  // 打开新建订单验证违例日期拦截（最晚下线日 2026-12-19 晚于出厂日 2026-12-18）
  const savedOrderId = String(saveOrderRes.data);
  await rowByKey(page, savedOrderId).locator('td').nth(1).click();
  await btn(page, '详情').first().click();
  const editPanel = page.locator('section.record-panel:visible').last();
  await editPanel.waitFor({ state: 'visible', timeout: 10000 });
  await editPanel.locator('.ant-tabs-tab:visible').filter({ hasText: '生产与交付' }).first().click();
  const offlineInp = editPanel.locator('[data-change-field="plannedOfflineDate"] input').first();
  await offlineInp.click();
  await offlineInp.fill('2026-12-19');
  await offlineInp.press('Enter');
  await offlineInp.blur();
  await editPanel.locator('.ant-tabs-tab:visible').filter({ hasText: '周期节点' }).first().click();
  const [badPrevRes] = await Promise.all([
    waitApi(page, '/admin/order/production-order/milestone-preview', 'POST'),
    editPanel.locator('button[data-design-button="周期节点·按交期排节点"]').click(),
  ]);
  log('PO01-5-下线晚于出厂日拦截', 'actual', { code: badPrevRes.code, msg: badPrevRes.msg });
  expect(badPrevRes.code).not.toBe(0);
  await closeDirtyPanel(page, 'section.record-panel');

  // 周期被订单引用后不可删除
  const periodRoot2 = await openPeriodPage(page);
  await periodRoot2.locator('.aps-period-left .query-form').getByPlaceholder('周期名称').fill(periodName);
  await Promise.all([waitApi(page, '/admin/aps/period/page', 'GET'), btn(periodRoot2.locator('.aps-period-left .query-form'), '查询').click()]);
  await rowByKey(periodRoot2.locator('.aps-period-left'), periodId).locator('td').nth(1).click();
  await btn(periodRoot2.locator('.aps-period-left'), '删除').first().click();
  const blockPeriodRes = await confirmModalApi(page, '/admin/aps/period', 'DELETE');
  log('PO01-6-周期被订单引用删除保护', 'actual', { code: blockPeriodRes.code, msg: blockPeriodRes.msg });
  expect(blockPeriodRes.code).not.toBe(0);
});
