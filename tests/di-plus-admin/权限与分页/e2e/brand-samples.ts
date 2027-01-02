import { expect, type Locator, type Page } from '@playwright/test';
import { api, site } from './context';

const address = site + '/#/business/product/brand/list';
const catalog = api + '/admin/product/brand';
const workspace = api + '/admin/pageFields/productBrand';
const timeout = 35_000;
const samples = [
  { code: 'DEMO-BR-0102A-01', name: '演练杉木0102A' },
  { code: 'DEMO-BR-0102A-02', name: '演练杉木0102B' },
] as const;
type Index = 0 | 1;
type Option = { id: string; label: string };
const validId = (s: string) => typeof s === 'string' && /^[1-9]\d{15,18}$/.test(s);
const button = (root: Locator, name: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('品牌样本：' + reason);
}

// 调用方负责账号、范围、历史同码（含已删除）、请求体和回执核验。每步仅操作原生页面至发出指定写请求。
export function brandSamples(page: Page, data: { a: string; b: string; code: string }) {
  const { a, b, code } = data;
  check(validId(a) && validId(b) && a !== b && /^ext_[1-9]\d{15,18}$/.test(code), '人员或字段编码异常');
  const ids = (index: Index) => index === 0 ? [a, b] : [a];
  const names = (index: Index) => index === 0 ? ['韩禾', '林柏'] : ['韩禾'];
  const search = page.getByPlaceholder('品牌编码 / 名称', { exact: true });
  const root = page.locator('.product-catalog:visible').filter({ has: search });
  const panel = page.locator('.record-panel:visible').filter({ has: page.locator('[data-design-button="保存"]') });
  const input = (title: string) => panel.locator('.ant-form-item')
    .filter({ has: page.locator('label').filter({ hasText: new RegExp('^' + title + '$') }) }).locator('input.ant-input');
  const field = panel.locator('.inline-item[data-field="' + code + '"]');
  const select = field.locator('.ant-select-multiple');
  const tags = select.locator('.ant-select-selection-item-content');
  const save = panel.locator('[data-design-button="保存"]');
  const row = (id: string) => root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');

  async function read(path: string, matches = (_params: URLSearchParams) => true) {
    const result = await page.waitForResponse(res => {
      const url = new URL(res.url());
      return res.request().method() === 'GET' && url.origin + url.pathname === path && matches(url.searchParams);
    }, { timeout });
    const body = await result.json();
    check(result.status() === 200 && body.code === 0 && body.data, '页面回读失败');
    return body.data;
  }

  async function enter(index: Index, id?: string) {
    check((index === 0 || index === 1) && (id === undefined || validId(id)), '样本序号或主键异常');
    const item = samples[index];
    await page.goto('about:blank');
    const [schema] = await Promise.all([
      read(workspace + '/extensions'), read(catalog + '/page'),
      page.goto(address, { waitUntil: 'domcontentloaded' }),
    ]);
    check(page.url() === address, '未进入品牌档案');
    await expect(search).toBeEditable({ timeout });
    await search.fill(item.code);
    const [result] = await Promise.all([
      read(catalog + '/page', params => params.get('keyword') === item.code),
      button(root.locator('.query-form'), '查询').click(),
    ]);
    const count = id === undefined ? 0 : 1;
    check(Number(result.total) === count && result.list.length === count, '按编码查询数量异常');
    await expect(root.locator('tr.ant-table-row:visible')).toHaveCount(count, { timeout });
    const record = result.list[0];
    if (id !== undefined) {
      check(record.id === id && record.code === item.code && record.name === item.name
        && Number.isSafeInteger(record.version) && record.version >= 0, '主键、编码、名称或版本异常');
      await expect(row(id)).toContainText(item.code);
      await expect(row(id)).toContainText(item.name);
    }
    return { item, schema, record };
  }

  async function send(index: Index, action: 'create' | 'clear' | 'disable', trigger: Locator, id?: string) {
    const method = action === 'create' ? 'POST' : 'PUT';
    const path = action === 'create' ? catalog : action === 'clear' ? workspace + '/values' : catalog + '/disabled';
    await expect(trigger).toBeEnabled({ timeout });
    check(page.url() === address, '操作前已离开品牌档案');
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'brand-' + action + '-' + index, actor: '专属普通岗',
      ...samples[index], id, field: code, method, path }));
    await Promise.all([
      page.waitForRequest(req => req.method() === method && req.url() === path, { timeout }),
      trigger.click(),
    ]);
  }

  async function create(index: Index) {
    const { item, schema } = await enter(index);
    const definition = schema.fields.filter((f: { field: { code: string } }) => f.field.code === code);
    check(definition.length === 1 && definition[0].field.name === '品牌核对人0102A'
      && definition[0].field.kind === 'USERS' && definition[0].create === true, '缺少专属人员新增权');
    const options: Option[] = definition[0].options;
    check(Array.isArray(options) && new Set(options.map(o => o.id)).size === options.length
      && options.some(o => o.id === a && o.label === '韩禾') && options.some(o => o.id === b && o.label === '林柏'),
      '专属人员与可选目录不符');
    await button(root, '新建').click();
    await expect(panel.getByPlaceholder('留空自动生成，也可输入旧编码')).toBeEditable({ timeout });
    await input('品牌编码').fill(item.code);
    await input('品牌名称').fill(item.name);
    await expect(field.locator('label')).toHaveText('品牌核对人0102A');
    await expect(tags).toHaveCount(0);
    await select.locator('.ant-select-selector').click();
    // FieldInput 按原顺序映射全部有效候选，存在同名时依照主键定位，核对完整选中状态后才保存。
    const choices = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
    await expect(choices.locator('.ant-select-item-option-content')).toHaveText(options.map(o => o.label));
    const selected = ids(index);
    for (const id of selected) await choices.nth(options.findIndex(o => o.id === id)).click();
    for (const [i, option] of options.entries()) {
      await expect(choices.nth(i)).toHaveAttribute('aria-selected', String(selected.includes(option.id)));
    }
    await field.locator('label').click();
    await expect(choices).toHaveCount(0);
    await expect(tags).toHaveText(names(index));
    await expect(input('品牌编码')).toHaveValue(item.code);
    await expect(input('品牌名称')).toHaveValue(item.name);
    await send(index, 'create', save);
  }

  async function clear(index: Index, id: string) {
    check(validId(id), '清值缺少样本主键');
    const { item, record } = await enter(index, id);
    const [detail, result] = await Promise.all([
      read(catalog + '/' + id),
      read(workspace + '/page', params => params.get('ids') === id && params.get('size') === '1'),
      row(id).getByText(item.code, { exact: true }).first().dblclick(),
    ]);
    check(detail.id === id && detail.version === record.version && detail.code === item.code && detail.name === item.name,
      '业务详情与目标不符');
    const entry = result.rows[0];
    check(result.rows.length === 1 && entry.id === id && entry.version === record.version && entry.editable === true
      && JSON.stringify(entry.extensions?.[code]) === JSON.stringify(ids(index)), '专属人员值或可写状态异常');
    await expect(input('品牌编码')).toHaveValue(item.code);
    await expect(input('品牌名称')).toHaveValue(item.name);
    await expect(field.locator('label')).toHaveText('品牌核对人0102A');
    await expect(tags).toHaveText(names(index));
    const remove = select.locator('.ant-select-selection-item-remove');
    for (let remaining = ids(index).length; remaining; remaining--) {
      await expect(remove).toHaveCount(remaining);
      await remove.last().click();
      await expect(tags).toHaveCount(remaining - 1);
    }
    await send(index, 'clear', save, id);
  }

  async function disable(index: Index, id: string) {
    check(validId(id), '停用缺少样本主键');
    const { item, record } = await enter(index, id);
    check(record.disabledFlag === false, '目标未处于启用状态');
    await expect(row(id)).toContainText('启用');
    const box = row(id).locator('.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(box).toBeChecked();
    await expect(root.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
    await button(root.locator('.table-operate-block'), '停用').click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    await expect(dialog).toContainText('确认停用 1 条记录？');
    await expect(dialog).toContainText(item.code + ' · ' + item.name);
    await send(index, 'disable', button(dialog, '停用'), id);
  }

  return { create, clear, disable };
}
