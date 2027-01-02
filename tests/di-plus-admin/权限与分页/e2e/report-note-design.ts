import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

const target = site + '/#/business/track/list?orderId=860724000002400';
const design = api + '/admin/system/pageDesign/orderTrackNote';
const schema = api + '/admin/pageFields/orderTrackNote/extensions';
const rows = ['860724000002401', '860724000002402', '860724000002403',
  '860724000002404', '860724000002405', '860724000002406'];
const field = {
  name: 'DEMO-RN-0102A-跟踪备注', kind: 'TEXT', anchor: 'record', searchable: true,
  inList: true, active: true, required: false, serverValidate: true,
};
const timeout = 35_000;
type Step = 'publish' | 'remove';
type Transaction = (step: Step, trigger: () => Promise<unknown>) => Promise<string>;

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('跟单备注设计核验失败，' + reason);
}
function valid(code: string) {
  return typeof code === 'string' && /^ext_[1-9]\d{15,18}$/.test(code) && BigInt(code.slice(4)) < 2n ** 63n;
}
function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}
function emptyAppearance(value: unknown) {
  if (value == null) return true;
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  return typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([key, item]) =>
    lists.includes(key) ? same(item, []) : ['aliases', 'flows', 'valueRules'].includes(key) ? same(item, {}) :
      key === 'preset' && item == null);
}

// 设计稿与实际授权字段分别读取。已用字段只能停用，本用例只接受已清空且可以彻底撤列的原稿。
function inspect(data: any, revision: number, code: string, runtime = false) {
  const page = runtime ? data : data?.page;
  check(page?.revision === revision && emptyAppearance(page.appearance) && Array.isArray(page.fields)
    && page.fields.length === Number(revision === 1), '修订、显示设置或字段数量不符');
  if (runtime) {
    check(same(page.buttons, []) && same(page.staffFilters ?? [], []), '运行时出现额外设置');
  } else {
    check(same(data.usedFields, []) && same(page.actions, []) && same(page.removed ?? [], [])
      && Object.keys(page).every(key => ['revision', 'fields', 'appearance', 'actions', 'removed'].includes(key)),
      '仍有使用记录或稿件包含其它变更');
  }
  if (revision !== 1) return;
  const [entry] = page.fields;
  if (runtime) check(entry?.create === true && entry.edit === true && same(entry.options, []), '备注不允许新增或修改');
  const current = runtime ? entry.field : entry;
  check(valid(code) && current?.code === code && current.rule == null && current.dictionary == null
    && Object.entries(field).every(([key, value]) => current[key] === value), '本批列编码或定义不符');
}

// 由外层守卫先核管理员、限定演练订单和两条备注的清值回执。此处仅操作原生页面，
// 不重发请求，不切换订单，不将设计器的选中项当成已发布的字段。
export function createReportNoteDesign(page: Page, transaction: Transaction) {
  const root = page.locator('section.track:visible');
  const settings = button(root, '备注列设置');
  const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('编辑页面', { exact: true }) });
  const choices = drawer.locator('.field-list[role="listbox"] .field-choice[role="option"]');
  const form = drawer.locator('.design-form:visible');
  const input = form.getByPlaceholder('例如 IP', { exact: true });
  const submit = button(drawer, '发布页面');
  let owned = '';
  let attempted = false, retiring = false;
  const read = (url: string, method = 'GET') => page.waitForResponse(r => r.request().method() === method
    && r.url() === url && r.request().frame() === page.mainFrame(), { timeout }).then(async response => {
    check(response.status() === 200, '接口状态不符');
    const body = await response.json();
    check(body?.code === 0, '业务响应不符');
    return body.data;
  });

  async function view(present: boolean) {
    check(page.url() === target, '非指定生产订单');
    check(await root.locator('.query-form input[placeholder^="生产单号"]:visible').inputValue() === 'DEMO-MO-PLAN', '来源单号已变');
    await expect(root.locator('.query-form label.ant-radio-button-wrapper-checked:visible')).toHaveText('分色分码', { timeout });
    await expect(settings).toBeEnabled({ timeout });
    await expect(drawer).toHaveCount(0, { timeout });
    await expect(page.locator('.ant-modal:visible')).toHaveCount(0, { timeout });
    const body = root.locator('tr.ant-table-row:visible');
    await expect(body).toHaveCount(rows.length, { timeout });
    check(same((await body.evaluateAll(list => list.map(item => item.getAttribute('data-row-key')))).sort(), rows),
      '分码行范围变化');
    await expect.poll(async () => {
      const notes = (await root.locator('thead th:visible').allInnerTexts()).map(t => t.replace(/\s/g, ''))
        .filter(t => t.startsWith('备注·'));
      return same(notes, present ? ['备注·' + field.name] : []);
    }, { timeout }).toBe(true);
    await expect(root.locator('button:visible').filter({ hasText: /^(填写备注|查看备注)$/ }))
      .toHaveCount(Number(present), { timeout });
    check(page.url() === target, '列表核对时来源已变');
  }

  async function inspectForm(saved: boolean) {
    await expect(choices).toHaveCount(1, { timeout });
    await expect(choices).toHaveAttribute('aria-selected', 'true');
    await expect(choices.locator('strong')).toHaveText(field.name);
    await expect(input).toHaveValue(field.name);
    await expect(form.locator('.ant-radio-wrapper-checked')).toHaveText('文本');
    await expect(form.locator('.ant-select-selection-item:visible')).toHaveText('明细备注');
    for (const name of ['允许筛选', '列表显示', '必填']) {
      await expect(form.getByRole('checkbox', { name, exact: true })).toBeChecked({ checked: name !== '必填' });
    }
    await expect(form.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    await expect(button(form, saved ? '删除字段' : '移除未发布字段')).toBeEnabled({ timeout });
  }

  async function change(step: Step, code: string) {
    const removing = step === 'remove', revision = removing ? 1 : 0;
    await view(removing);
    const [before] = await Promise.all([read(design), settings.click()]);
    inspect(before, revision, code);
    await expect(drawer).toBeVisible({ timeout });
    if (removing) {
      await inspectForm(true);
      await button(form, '删除字段').click();
      const confirm = page.locator('.ant-modal-confirm:visible');
      await expect(confirm).toContainText('删除「' + field.name + '」？');
      await button(confirm, '确认删除').click();
      await expect(confirm).toHaveCount(0);
      await expect(drawer).toContainText('待删除 1 项');
      await expect(choices).toHaveCount(0);
    } else {
      await expect(choices).toHaveCount(0);
      await button(drawer, '新增字段').click();
      await expect(input).toHaveValue('');
      await input.fill(field.name);
      await inspectForm(false);
    }
    await expect(submit).toBeEnabled({ timeout });
    check(page.url() === target, '发布前来源已变');
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'RN-210-' + step, actor: '开发测试管理员',
      resource: 'orderTrackNote', revision, field, fieldCode: code, used: 0, expectedFields: Number(!removing) }));
    let clicked = false;
    const [, draft, runtime, confirmed] = await Promise.all([
      read(design, 'PUT'), read(design), read(schema),
      transaction(step, async () => {
        check(!clicked && page.url() === target, '重复提交或订单已切换');
        clicked = true;
        await submit.click();
      }),
    ]);
    check(clicked && valid(confirmed) && (!removing || confirmed === code), '本次发布回执编码不符');
    inspect(draft, revision + 1, confirmed);
    inspect(runtime, revision + 1, confirmed, true);
    await expect(submit).toBeEnabled({ timeout });
    if (removing) {
      await expect(drawer.locator('.ant-alert-warning:visible')).toHaveCount(0, { timeout });
      await expect(choices).toHaveCount(0);
      await expect(button(drawer, '新增字段')).toBeEnabled();
    } else await inspectForm(true);
    await button(drawer, '取消').click();
    await view(!removing);
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'RN-210-' + step, verified: true,
      fieldCode: confirmed, revision: revision + 1, rows: rows.length, noteColumns: Number(!removing) }));
    return confirmed;
  }

  return {
    async publish(): Promise<string> {
      check(!attempted && !retiring, '发布不可重试');
      attempted = true;
      owned = await change('publish', '');
      return owned;
    },
    async verify(code: string): Promise<void> {
      check(valid(code) && (!attempted || owned === code) && !retiring, '待核列与首次发布不符');
      await view(true);
    },
    async remove(code: string): Promise<void> {
      check(valid(code) && (!attempted || owned === code) && !retiring, '撤列编码或步骤不符');
      retiring = true;
      await change('remove', code);
    },
  };
}
