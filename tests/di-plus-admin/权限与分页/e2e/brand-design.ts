import { expect, type Locator, type Page } from '@playwright/test';
import { api, site } from './context';

const address = site + '/#/business/product/brand/list';
const design = api + '/admin/system/pageDesign/productBrand';
const field = { name: '品牌核对人0102A', kind: 'USERS', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
const button = (root: Locator, title: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...title].join('\\s*') + '\\s*$') });
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('品牌页面设计：' + reason);
}

// 调用方先安装请求守卫，核验管理员、原稿和发布差异。此处只等待原生 PUT 出现，不判断是否转发或成功。
export async function brandDesign(page: Page, action: 'add' | 'remove', code?: string): Promise<void> {
  const removing = action === 'remove';
  check(removing ? !!code && /^ext_[1-9]\d{15,18}$/.test(code) : action === 'add' && code === undefined,
    '新增不带编码，删除须提供本批发布后回读的编码');
  const root = page.locator('.product-catalog:visible').filter({ has: page.getByPlaceholder('品牌编码 / 名称', { exact: true }) });
  const tools = root.locator('.company-tools:visible');
  const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('编辑页面', { exact: true }) });
  const choices = drawer.locator('.field-list[role="listbox"] .field-choice[role="option"]');
  const match = choices.filter({ has: page.locator('strong').filter({ hasText: /^品牌核对人0102A$/ }) });
  const form = drawer.locator('.design-form:visible');
  const input = form.getByPlaceholder('例如 IP', { exact: true });
  const timeout = 35_000;
  await page.goto(address, { waitUntil: 'domcontentloaded' });
  await expect(root).toBeVisible({ timeout });
  let revision: number | undefined;
  let count = 0;
  // 外层核原有定义。两次配置回读还须确认移除目标确属第十九项，且未被使用。
  for (const title of ['公司页面设计', '字段管理']) {
    const entry = button(tools, title);
    await expect(entry).toBeEnabled({ timeout });
    check(page.url() === address, '品牌档案入口已改变');
    const [res] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && r.url() === design, { timeout }),
      entry.click(),
    ]);
    const { code: status, data } = await res.json();
    const draft = data?.page;
    check(res.status() === 200 && status === 0 && Number.isSafeInteger(draft?.revision)
      && (revision === undefined || revision === draft.revision) && !draft.removed?.length
      && Array.isArray(draft.fields) && draft.fields.length === (removing ? 19 : 18), '设计稿数量或修订异常');
    revision = draft.revision;
    const fields: Record<string, unknown>[] = draft.fields;
    check(fields.slice(0, 18).every(f => f.name !== field.name && (!removing || f.code !== code)), '原稿已有同名或同编码字段');
    if (removing) {
      const own = fields[18];
      check(own.code === code && !own.dictionary && !own.rule && Object.entries(field).every(([k, v]) => own[k] === v)
        && Array.isArray(data.usedFields) && !data.usedFields.includes(code), '本批字段不匹配或仍有数据');
    }
    count = fields.filter(f => typeof f.anchor === 'string' && !f.anchor.startsWith('rows.')).length;
  }
  await expect(choices).toHaveCount(count);
  if (removing) {
    await expect(match).toHaveCount(1);
    await match.click();
  } else {
    await expect(match).toHaveCount(0);
    await button(drawer, '新增字段').click();
    await expect(choices).toHaveCount(count + 1);
    await expect(input).toHaveValue('');
    await input.fill(field.name);
    await form.locator('.ant-radio-wrapper').filter({ hasText: '人员多选' }).click();
  }
  await expect(match).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveValue(field.name);
  await expect(form.locator('.ant-radio-wrapper-checked')).toHaveText('人员多选');
  await expect(form.locator('.ant-select-selection-item:visible')).toHaveText('主记录 · 动态字段');
  for (const label of ['列表显示', '允许筛选']) await expect(form.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: '必填', exact: true })).toBeChecked({ checked: false });
  await expect(form.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  if (removing) {
    await button(form, '删除字段').click();
    const confirm = page.locator('.ant-modal-confirm:visible');
    await expect(confirm).toContainText('删除「' + field.name + '」？');
    await button(confirm, '确认删除').click();
    await expect(confirm).toHaveCount(0);
    await expect(drawer).toContainText('待删除 1 项');
    await expect(choices).toHaveCount(count - 1);
    await expect(match).toHaveCount(0);
  }
  const publish = button(drawer, '发布页面');
  await expect(publish).toBeEnabled();
  check(page.url() === address, '发布前页面已改变');
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'brand-design-' + action, actor: '开发测试管理员',
    action, revision, field, code, expectedFields: removing ? 18 : 19 }));
  await Promise.all([
    page.waitForRequest(req => req.method() === 'PUT' && req.url() === design, { timeout }),
    publish.click(),
  ]);
}
