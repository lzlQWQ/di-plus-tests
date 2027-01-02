import type { Locator, Response } from '@playwright/test';
import { api, site } from './context';
import { itemSample as sample, itemSteps, type ItemStep, type OrdinaryNetwork } from './ordinary-item-network';

const entry = '/admin/product/item';
const route = site + '/#/business/product/item/list';
const actions = {
  create: '新建设计款', formalize: '转正式款', allow: '允许下单', withdraw: '取消下单',
  edit: '保存', design: '转设计款', disable: '停用',
} as const;
type ItemKey = { id: string; version: number };
type Stage = boolean | undefined;
const stageLabel = (flag: Stage) => flag === undefined ? '全部' : flag ? '设计款' : '正式款';
const compact = (s: string) => s.replace(/\s+/g, '');
const text = async (element: Locator) => compact(await element.innerText());
const command = (root: Locator, name: string) => root.locator('button[data-design-button="' + name + '"]:visible');
const button = (root: Locator, name: string) => root.locator('button:visible').filter({
  hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$'),
});
const validId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id);
function check(ok: unknown, point: string): asserts ok {
  if (!ok) throw new Error('普通管理员款号核验失败 ' + point);
}
function state(key: ItemKey) {
  const { id, version } = key;
  check(Number.isInteger(version) && version >= -1 && version <= 6 &&
    (version < 0 ? id === '' : validId(id)), '主键或步骤版本');
  return {
    id, version, code: sample.code, name: version >= 4 ? sample.editedName : sample.name,
    designFlag: version <= 0 || version >= 5, orderAllowedFlag: version === 2,
    disabledFlag: version === 6, approvedFlag: false,
  };
}
type State = ReturnType<typeof state>;
function timestamp(value: unknown, required: boolean) {
  if (!required) {
    check(value == null, '时间未清空');
    return null;
  }
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value), '时间缺失');
  return value;
}
async function fill(input: Locator, value: string) {
  await input.waitFor();
  check(await input.isEditable(), '输入框不可编辑');
  await input.fill(value);
  await input.press('Tab');
  check(await input.inputValue() === value, '输入回显');
}
async function stageTag(tag: Locator, design: boolean) {
  await tag.waitFor();
  check(await text(tag) === stageLabel(design) && await tag.evaluate(node => {
    const css = getComputedStyle(node);
    const [r, g, b] = css.color.match(/[\d.]+/g)?.map(Number) || [];
    return r > g + 25 && r > b + 25 && Number.parseInt(css.fontWeight) >= 600;
  }), '阶段标识');
}

// 仅由专用网络控制器签发写票。所有读证据均来自页面自身请求。
export function ordinaryItemPages(rt: OrdinaryNetwork) {
  const { page } = rt;
  const host = page.locator('.admin-content:visible .product-catalog:visible');
  const panel = page.locator('.record-panel:visible').filter({ has: page.locator('.item-editor') });
  const keyword = host.locator('.query-form input[placeholder="款号 / 款名"]:visible');
  const choices = host.locator('.item-stage-switch .ant-radio-button-wrapper');
  const selected = host.locator('.item-stage-switch .ant-radio-button-wrapper-checked');
  const rows = host.locator('tr.ant-table-row:visible');
  const row = (s: State) => host.locator('tr.ant-table-row:visible[data-row-key="' + s.id + '"]');
  const field = (key: string) => panel.locator('.item-profile [data-design-field="' + key + '"]:visible');
  const input = (key: string) => field(key).locator('input.ant-input:visible');
  const variants = panel.getByRole('tab', { name: /^款色与款码/ });
  let entered = false, busy = false, failed = false;
  let catalog = '', formalTime: string | null = null, allowedTime: string | null = null;

  async function guarded<T>(fn: () => Promise<T>) {
    check(!failed && !busy, '操作重复或前序未通过');
    busy = true;
    try { return await fn(); }
    catch (error) { failed = true; throw error; }
    finally { busy = false; }
  }
  async function read(path: string | RegExp, click: () => Promise<unknown>, query?: (q: URLSearchParams) => boolean) {
    const matches = (res: Response) => {
      const req = res.request(), u = new URL(req.url());
      return [api, site].includes(u.origin) && req.method() === 'GET' && req.frame() === page.mainFrame() &&
        !req.redirectedFrom() && (typeof path === 'string' ? u.pathname === path : path.test(u.pathname)) &&
        (query ? query(u.searchParams) : !u.search);
    };
    const [response] = await Promise.all([page.waitForResponse(matches, { timeout: 60000 }), click()]);
    check(response.status() === 200, '页面回读状态');
    const body = await response.json();
    check(body?.code === 0 && body.data != null, '页面回读结果');
    await rt.quiet();
    return body.data;
  }
  async function enter() {
    if (!entered) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await keyword.waitFor({ timeout: 45000 });
      entered = true;
    }
    await rt.quiet();
    check(page.url() === route && !await panel.count() &&
      (await choices.allInnerTexts()).map(compact).join('/') === '正式款/设计款/全部', '阶段查询入口');
  }
  function checkRecord(r: Record<string, unknown>, s: State) {
    check(r && Object.entries(s).every(([k, v]) => r[k] === v) && !r.ownerSetId &&
      r.setFlag === false && r.quoteSubmittedFlag === false && r.unitId === sample.unitId, '本款身份及状态');
    const at = timestamp(r.formalTime, s.version > 0);
    const allowed = timestamp(r.orderAllowedTime, s.orderAllowedFlag);
    if (at) {
      formalTime ??= at;
      check(formalTime === at, '转正时间被改写');
    }
    if (allowed) {
      allowedTime ??= allowed;
      check(allowedTime === allowed, '下单时间被改写');
    }
    return { formalTime: at, orderAllowedTime: allowed };
  }
  async function list(s: State, flag: Stage) {
    const stage = stageLabel(flag);
    if (await keyword.inputValue() !== sample.code) await keyword.fill(sample.code);
    const current = await text(selected);
    const result = await read(entry + '/page', () => current === stage ? button(host, '查询').click() :
      choices.filter({ hasText: new RegExp('^' + stage + '$') }).click(), q =>
      q.get('pageNum') === '1' && q.get('keyword') === sample.code &&
      q.get('designFlag') === (flag === undefined ? null : String(flag)));
    const count = Number(!!s.id && (flag === undefined || flag === s.designFlag));
    check(Array.isArray(result.list) && result.list.length === count && Number(result.total) === count &&
      await rows.count() === count && await keyword.inputValue() === sample.code && await text(selected) === stage &&
      await text(command(host, '新建')) === (flag ? '新建设计款' : '新建正式款'), '阶段筛选 ' + stage);
    if (count) {
      checkRecord(result.list[0], s);
      const line = row(s);
      check(await line.count() === 1 && (await text(line)).includes(s.code) &&
        (await text(line)).includes(compact(s.name)), '精确命中演练款');
      await stageTag(line.locator('strong.item-stage:visible'), s.designFlag);
    }
  }
  async function matrix(s: State) {
    await enter();
    await list(s, !s.designFlag);
    await list(s, undefined);
    await list(s, s.designFlag);
  }
  async function pick(s: State) {
    const cell = row(s).locator('td.ant-table-selection-column').first();
    const box = cell.locator('input[type=checkbox]');
    check(await rows.count() === 1 && await box.isEnabled(), '单选目标');
    if (!await box.isChecked()) await cell.locator('label').click();
    await rt.quiet();
    check(await box.isChecked() && await rows.locator('td.ant-table-selection-column input:checked').count() === 1 &&
      await text(host.locator('.record-count:visible')) === '已选1条', '单选回显');
  }
  async function header(s: State) {
    await panel.waitFor();
    await rt.quiet();
    check(await panel.getAttribute('aria-label') === (s.id ? '款号档案 · ' + s.code : '新建款号'), '款号页标题');
    await stageTag(panel.locator('.record-panel-header strong.item-stage:visible'), s.designFlag);
    await stageTag(field('code').locator('span.item-stage:visible'), s.designFlag);
  }
  async function summary(label: string, value: string | null) {
    const key = panel.locator('.archive-summary:visible .ant-descriptions-item-label').filter({ hasText: new RegExp('^' + label + '$') });
    if (value === null) check(!await key.count(), '设计款不应已有转正时间');
    else {
      const content = key.locator('xpath=following-sibling::td[1]');
      await content.scrollIntoViewIfNeeded();
      check(await content.isVisible() && (await content.innerText()).trim() === value, '款号摘要 ' + label);
    }
  }
  async function details(s: State, data: Record<string, unknown>) {
    const dates = checkRecord(data, s);
    check(Array.isArray(data.skus) && data.skus.length === 0 && data.splitBrandFlag === false, '不得生成规格');
    for (const key of ['parts','materials','brands','customers','factories','images','attachments','crafts','measurements','operations']) {
      const group = data[key];
      check(group == null || Array.isArray(group) && !group.length, '无关资料 ' + key);
    }
    const axes = (['color','size'] as const).map(axis => {
      const group = data[axis + 's'];
      check(Array.isArray(group) && group.length === 1, '仅限一色一码');
      const [item] = group;
      check(validId(item.id) && Number.isInteger(item.version) && item.version >= 0 && item.disabledFlag === false &&
        item.code === sample[axis].code && item.name === sample[axis].name && item.sortOrder === 1 &&
        item[axis + 'Id'] == null, '手工款色与款码');
      return { id: String(item.id), version: item.version as number };
    });
    const [color, size] = axes;
    catalog ||= JSON.stringify(axes);
    check(catalog === JSON.stringify(axes) && new Set([s.id, color.id, size.id]).size === 3, '款色款码被改动');
    await header(s);
    check(await input('code').inputValue() === s.code && await input('name').inputValue() === s.name &&
      await text(field('unitId').locator('.ant-select-selection-item:visible')) === sample.unitName &&
      (await text(variants)).includes('1色/1码') &&
      await text(panel.getByRole('tab', { name: /^货品规格/ })) === '货品规格·0', '基本信息与规格');
    const tags = (await panel.locator('.record-panel-header .ant-tag:visible').allInnerTexts()).map(compact);
    check(tags.includes('款号未审核') && tags.includes(s.orderAllowedFlag ? '已允许下单' : '未允许下单'), '下单许可标识');
    const save = command(panel, '保存');
    if (s.orderAllowedFlag) {
      check(!await save.count() && await input('name').isDisabled() && await input('code').isDisabled() &&
        (await text(panel)).includes('款号已允许下单，请先取消下单再修改。'), '已允许下单时锁定编辑');
    } else if (!s.disabledFlag) {
      check(await input('name').isEditable() && await save.isDisabled(), '款名字段或保存状态');
    }
    for (const [name, disabled] of [['允许下单', s.orderAllowedFlag], ['取消下单', !s.orderAllowedFlag],
      [s.designFlag ? '转正式款' : '转设计款', false]] as const) {
      check(await command(panel, name).isDisabled() === (disabled || s.disabledFlag), '动作状态 ' + name);
    }
    await summary('允许下单', s.orderAllowedFlag ? '是' : '否');
    await summary('允许下单时间', dates.orderAllowedTime ?? '—');
    await summary('转正式款时间', dates.formalTime);
    return { ...s, ...dates, skuCount: 0, colorId: color.id, sizeId: size.id };
  }
  async function open(s: State) {
    await pick(s);
    const detail = await read(entry + '/' + s.id, () => button(host, '详情').click());
    return details(s, detail);
  }
  async function back(s: State) {
    await button(panel, '返回列表').click();
    await panel.waitFor({ state: 'hidden' });
    await rt.quiet();
    check(await text(selected) === stageLabel(s.designFlag) && await keyword.inputValue() === s.code, '返回原阶段与关键词');
  }
  async function create(s: State) {
    const add = command(host, '新建');
    check(!s.id && await text(selected) === '设计款' && await text(add) === '新建设计款', '必须选择设计款');
    await add.click();
    await header(s);
    check(!await input('code').inputValue() && !await input('name').inputValue() &&
      !await field('unitId').locator('.ant-select-selection-item').count(), '新建表单非空');
    await fill(input('code'), s.code);
    await fill(input('name'), s.name);
    const unit = field('unitId').locator('.ant-select:visible');
    const options = await read(entry + '/options', () => unit.locator('.ant-select-selector').click());
    check(Array.isArray(options), '单位选项');
    const found = options.filter(o => o.field === 'unitId' && o.dataLabel === sample.unitName && o.disabledFlag === false);
    check(found.length === 1 && found[0].id === sample.unitId, '单位不唯一');
    await unit.locator('input[role=combobox]').fill(sample.unitName);
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option:not(.ant-select-item-option-disabled) .ant-select-item-option-content')
      .filter({ hasText: /^\s*件\s*$/ }).click();
    check(await text(unit.locator('.ant-select-selection-item:visible')) === sample.unitName, '单位选择');
    await variants.click();
    for (const [op, code, name, value] of [['添加款色','色号','色名',sample.color],
      ['添加款码','尺码编码','尺码名称',sample.size]] as const) {
      const grid = panel.locator('.variant-detail:visible');
      const codeInput = grid.getByPlaceholder(code, { exact: true });
      const nameInput = grid.getByPlaceholder(name, { exact: true });
      const addOne = command(grid, op);
      await addOne.waitFor();
      check(!await codeInput.count() && !await nameInput.count(), '手工行已有值');
      await addOne.click();
      await fill(codeInput, value.code);
      await fill(nameInput, value.name);
    }
    check((await text(variants)).includes('1色/1码'), '新建行数');
    await panel.getByRole('tab', { name: '基本信息', exact: true }).click();
    await header(s);
    check(await input('code').inputValue() === s.code && await input('name').inputValue() === s.name, '新建最终确认');
    return command(panel, '保存');
  }
  async function confirm(action: Exclude<ItemStep, 'create' | 'edit' | 'disable'>, s: State) {
    const label = actions[action];
    await command(panel, label).click();
    const dialog = page.locator('.ant-modal:visible').filter({
      has: page.locator('.ant-modal-title').filter({ hasText: new RegExp('^确认' + label + '$') }),
    });
    await dialog.waitFor();
    const targets = dialog.locator('.state-targets li');
    check(await targets.count() === 1 && await text(targets) === compact(s.code + ' · ' + s.name) &&
      (await text(dialog)).includes('本次操作1款。'), '流转目标');
    if (action === 'formalize') {
      const options = dialog.locator('.formal-options');
      await options.waitFor();
      await options.locator('[role="status"]').waitFor({ state: 'hidden' });
      const keep = options.locator('.formal-code .ant-radio-button-wrapper-checked');
      check(await keep.count() ? await text(keep) === '沿用原款号' : (await text(options)).includes('沿用原款号'), '必须保留原码');
      const generate = options.locator('input[type=checkbox]');
      if (await generate.count()) {
        if (await generate.isChecked()) await options.locator('label').filter({ hasText: '同时补齐货品规格' }).click();
        check(!await generate.isChecked() && (await text(options)).includes('本次只转正'), '禁止补规格');
      } else check((await text(options)).includes('本次不生成规格'), '缺少转正选项');
    }
    return { dialog, control: button(dialog, '确认' + label) };
  }
  async function review(s: State) {
    await matrix(s);
    const facts = await open(s);
    await back(s);
    return facts;
  }
  async function run(action: ItemStep) {
    const before = state(rt.snapshot());
    check(itemSteps[before.version + 1] === action, '非预期步骤');
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: action, actor: '普通系统管理员', operation: actions[action],
      id: before.id, version: before.version, code: sample.code, ...(action === 'create' ? { sample } : {}),
      ...(action === 'edit' ? { name: sample.editedName } : {}) }));
    await matrix(before);
    let control: Locator, dialog: Locator | undefined;
    if (action === 'create') control = await create(before);
    else {
      await open(before);
      if (action === 'disable') {
        await back(before);
        await pick(before);
        await button(host, '停用').click();
        dialog = page.locator('.ant-modal-confirm:visible').filter({ hasText: '确认停用 1 条记录？' });
        await dialog.waitFor();
        check((await text(dialog)).includes(sample.code), '停用对象');
        control = button(dialog, '停用');
      } else if (action === 'edit') {
        check(!before.designFlag && !before.orderAllowedFlag && before.name === sample.name, '正式款编辑条件');
        await fill(input('name'), sample.editedName);
        control = command(panel, '保存');
      } else ({ control, dialog } = await confirm(action, before));
    }
    await rt.quiet();
    const marker = action === 'disable' ? null : await panel.elementHandle();
    check(await control.isEnabled() && page.url() === route, '确认入口');
    const submit = () => rt.write(action, () => control.click());
    const result = action === 'disable' ?
      await read(entry + '/page', submit, q => q.get('keyword') === before.code && q.get('designFlag') === 'true') :
      await read(before.id ? entry + '/' + before.id : /^\/admin\/product\/item\/[1-9]\d{15,18}$/, submit);
    if (dialog) await dialog.waitFor({ state: 'hidden' });
    const after = state(rt.snapshot());
    check(after.version === before.version + 1 && (!before.id || before.id === after.id), '回执主键或版本');
    if (marker) {
      check(await marker.evaluate(el => el.isConnected), '提交后未保留原页');
      await marker.dispose();
      await details(after, result);
      await back(after);
    } else {
      check(result.list?.length === 1 && Number(result.total) === 1, '停用列表');
      checkRecord(result.list[0], after);
    }
    const facts = await review(after);
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: action, actor: '普通系统管理员', verified: true, ...facts }));
    return facts;
  }
  return {
    preflight: () => guarded(async () => {
      const prior = state(rt.snapshot());
      if (prior.id) return review(prior);
      await matrix(prior);
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'item-preflight', actor: '普通系统管理员',
        code: sample.code, stage: '设计款', matches: 0 }));
    }),
    step: (action: ItemStep) => guarded(() => run(action)),
    verify: () => guarded(async () => {
      const current = state(rt.snapshot());
      check(current.id, '未创建本批演练款');
      return review(current);
    }),
  };
}
