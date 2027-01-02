import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual as equal } from 'node:util';
import { brandGrants, type BrandStage } from './brand-profile';
import { api, site } from './context';

type BrandIds = {
  roleId: string; userId: string; userA: string; userB: string; userC: string;
  fieldCode: string; brandA: string; brandB: string;
};
type Brand = { id: string; code: string; name: string; stored: string[] };
type State = { stage: BrandStage; directory: string[]; shown: boolean; edit: boolean; canExport: boolean };
type Params = URLSearchParams;
const batch = 'DEMO-BR-0102A';
const title = '品牌核对人0102A';
const brand = '/admin/product/brand';
const list = brand + '/page';
const fields = '/admin/pageFields/productBrand';
const rowsPath = fields + '/page';
const timeout = 25_000;
const button = (root: Locator, name: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });
const line = (root: Locator, id: string) => root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');
const rowIds = (q: Params) => q.getAll('ids').flatMap(part => part.split(',')).sort();
const sameKeys = (a: string[], b: string[]) => equal([...a].sort(), [...b].sort());
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error('品牌多人核验失败，' + message);
}

// 调用方绑定受限账号及只读网络守卫。所有定位均以本轮真实主键为准，禁止按同名员工反查。
export function createBrandView(page: Page, ids: BrandIds) {
  const { userA: a, userB: b, userC: c, userId: viewer, fieldCode: key } = ids;
  const labels = new Map([[a, '韩禾'], [b, '林柏'], [c, '韩禾'], [viewer, '苏晴']]);
  const first = { id: ids.brandA, code: batch + '-01', name: '演练杉木0102A', stored: [a, b] };
  const second = { id: ids.brandB, code: batch + '-02', name: '演练杉木0102B', stored: [a] };
  const pair = [first, second];
  const keys = pair.map(row => row.id);
  const main = page.locator('.product-catalog:visible').filter({ has: page.getByPlaceholder('品牌编码 / 名称') });
  const form = main.locator('form.query-form:visible');
  const drawer = page.locator('.ant-drawer-content:visible').filter({
    has: page.locator('.ant-drawer-title').filter({ hasText: /品牌档案\s*·\s*动态字段/ }),
  });
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option:visible');
  const names = (values: string[]) => values.map(v => labels.get(v)!);
  const visible = (s: State, row: Brand) => row.stored.every(id => s.directory.includes(id)) ? row.stored : [];
  const text = (s: State, row: Brand) => names(visible(s, row)).join('、');
  const filter = (values: string[]) => values.length ? JSON.stringify({ [key]: values }) : null;
  function note(stage: BrandStage, action: string, facts: object) {
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'brand-' + stage + '-' + action,
      account: '品牌核对岗', batch, ...facts }));
  }

  async function get(path: string, match: (q: Params) => boolean = () => true) {
    const response = await page.waitForResponse(res => {
      const url = new URL(res.url());
      return res.request().method() === 'GET' && url.origin === api && url.pathname === path && match(url.searchParams);
    }, { timeout });
    check(response.status() === 200, '读取状态异常');
    const result = await response.json();
    check(result?.code === 0 && result.data != null, '接口未返回成功结果');
    return result.data;
  }

  function state(stage: BrandStage, schema: any): State {
    const grants = brandGrants(stage, key);
    const shown = !!grants.fields['systemUser.realName'] && !!grants.leaves['system:user:query'];
    const edit = stage === 'editDraft';
    const canExport = !!grants.leaves['product:brand:export'];
    check(schema.revision === 39 && schema.fields.length === Number(shown), '品牌布局修订或字段数不符');
    let directory: string[] = [];
    if (shown) {
      const { field, options: people, create, edit: writable } = schema.fields[0];
      check(field.code === key && field.name === title && field.kind === 'USERS' && field.anchor === 'record' &&
        field.active && field.inList && field.searchable && !field.required && !field.dictionary && !field.rule &&
        create === false && writable === edit && !schema.appearance.hidden.includes(key) &&
        !schema.appearance.formHidden.includes(key), '本批字段属性或授权不符');
      // 查看者属于第三个部门。不能显示本人，两个韩禾的顺序以本次受权候选为准。
      const expected = stage === 'selfScope' || edit ? [a] : stage === 'empBDisabled' ? [a, c] : [a, b, c];
      directory = people.map((v: any) => v.id);
      check(sameKeys(directory, expected) && people.every((v: any) => v.label === labels.get(v.id) && v.code === v.label),
        '员工目录与范围、姓名或停用状态不符');
    } else {
      check([title, key, a, b, c, '韩禾', '林柏'].every(v => !JSON.stringify(schema).includes(v)), '撤权后字段或候选仍可见');
    }
    return { stage, shown, directory, edit, canExport };
  }

  function checkNative(row: Brand, record: any) {
    check(record?.id === row.id && record.code === row.code && record.name === row.name && record.version === 0 &&
      record.departmentId == null && record.disabledFlag == null && record.extensions == null, '原品牌键值、版本或裁剪不符');
    check(![key, ...labels.keys(), ...labels.values()].some(v => JSON.stringify(record).includes(v)), '原生档案返回额外人员信息');
  }

  function checkNativeRows(data: any, expected: Brand[]) {
    check(Number(data.total) === expected.length && data.list.length === expected.length, '列表条数不符');
    for (const row of expected) checkNative(row, data.list.find((v: any) => v.id === row.id));
  }

  function checkFields(s: State, data: any, expected: Brand[]) {
    check(Number(data.total) === expected.length && data.rows.length === expected.length, '扩展行数不符');
    for (const row of expected) {
      const record = data.rows.find((v: any) => v.id === row.id);
      const values = visible(s, row);
      check(record?.code === row.code && record.label === row.name && record.version === 0 && record.editable === s.edit &&
        equal(record.extensions, values.length ? { [key]: values } : {}), '扩展键、版本、可写性或多人整格保护不符');
    }
  }

  async function table(s: State, root: Locator, expected: Brand[]) {
    await expect(root.locator('tbody tr.ant-table-row:visible')).toHaveCount(expected.length, { timeout });
    const th = root.locator('thead th:visible').filter({ hasText: title });
    await expect(th).toHaveCount(Number(s.shown));
    const index = s.shown ? await th.evaluate(el => (el as HTMLTableCellElement).cellIndex) : -1;
    for (const row of expected) {
      const tr = line(root, row.id);
      await expect(tr).toContainText(row.code);
      await expect(tr).toContainText(row.name);
      if (s.shown) await expect(tr.locator('td').nth(index)).toHaveText(text(s, row) || '—', { timeout });
      const displayed = await tr.innerText();
      check(![...labels.keys(), ...[...labels.values()].filter(n => !text(s, row).includes(n))]
        .some(n => displayed.includes(n)), '列表或工作台显示越权人员');
    }
  }

  async function enter(stage: BrandStage) {
    check(['full', 'selfScope', 'noName', 'noDirectory', 'editDraft', 'empBDisabled', 'restored', 'preview'].includes(stage),
      '不允许在建档、清退或已打开的预览阶段重新导航');
    const records = [ids.roleId, a, b, c, viewer, ...keys];
    check(records.every(id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)) &&
      new Set(records).size === records.length && /^ext_[1-9]\d{15,18}$/.test(key), '本批主键缺失或重复');
    note(stage, 'start', { revision: 39, field: title, fieldCode: key, brands: pair.map(({ id, code, name }) => ({ id, code, name })) });
    await page.goto('about:blank');
    const denied = stage === 'noName' || stage === 'noDirectory';
    const [schema, result, dynamic] = await Promise.all([
      get(fields + '/extensions'), get(list), denied ? undefined : get(rowsPath, q => sameKeys(rowIds(q), keys)),
      page.goto(site + '/#/business/product/brand/list', { waitUntil: 'domcontentloaded' }),
    ]);
    const s = state(stage, schema);
    checkNativeRows(result, pair);
    if (s.shown) checkFields(s, dynamic, pair);
    await table(s, main, pair);
    await expect(main.locator('button.quick-extra:visible')).toHaveCount(Number(s.shown));
    await expect(button(main.locator('.company-tools'), '动态字段')).toHaveCount(Number(s.shown));
    return s;
  }

  async function select(s: State, control: Locator, wanted: string[]) {
    await control.locator('.ant-select-selector').click();
    await expect(options).toHaveText(names(s.directory));
    for (const id of wanted) {
      const i = s.directory.indexOf(id);
      check(i >= 0, '试图选择目录外人员');
      await options.nth(i).click();
    }
    await control.locator('input').first().press('Tab');
    await expect(options).toHaveCount(0);
  }

  async function detail(s: State, row: Brand, draft = false) {
    const [record, extra] = await Promise.all([
      get(brand + '/' + row.id),
      s.shown ? get(rowsPath, q => q.get('ids') === row.id && q.get('size') === '1') : undefined,
      line(main, row.id).getByText(row.code, { exact: true }).first().dblclick(),
    ]);
    checkNative(row, record);
    if (s.shown) checkFields(s, extra, [row]);
    const panel = page.locator('.record-panel:visible').last();
    await expect(panel).toBeVisible({ timeout });
    if (s.edit) {
      for (const [label, value] of [['品牌编码', row.code], ['品牌名称', row.name]]) {
        await expect(panel.locator('.ant-form-item').filter({ has: page.locator('label').filter({ hasText: label }) })
          .locator('input.ant-input')).toHaveValue(value);
      }
    } else {
      await expect(panel).toContainText(row.code);
      await expect(panel).toContainText(row.name);
    }
    await expect(panel.locator('.ant-alert-warning:visible')).toHaveCount(0);
    const box = panel.locator('.inline-item[data-field="' + key + '"]');
    await expect(box).toHaveCount(Number(s.shown));
    if (s.shown) {
      await expect(box).toContainText(title);
      const tags = box.locator('.ant-select-selection-item-content');
      await expect(tags).toHaveText(names(visible(s, row)));
      await expect(box.locator('input').first()).toBeEnabled({ enabled: s.edit });
      if (!visible(s, row).length) {
        await expect(box).not.toContainText(/韩禾|林柏|已失效/);
        await expect(box.locator('.ant-select-selection-placeholder')).toHaveText(s.edit ? '请选择或搜索' : '—');
      }
      if (draft) {
        check(s.edit && row === first, '仅编辑档可试填首条品牌');
        note(s.stage, 'draft', { brand: row.id, value: a, name: labels.get(a), action: '不保存并关闭' });
        await select(s, box, [a]);
        await expect(tags).toHaveText(['韩禾']);
      }
    } else await expect(panel).not.toContainText(/品牌核对人0102A|韩禾|林柏/);
    await button(panel, s.edit ? '取消' : '关闭').click();
    if (draft) {
      const confirm = page.locator('.ant-modal-confirm:visible');
      await expect(confirm).toContainText('本次修改将丢失');
      await button(confirm, '不保存并关闭').click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(panel).toBeHidden({ timeout });
  }

  async function filters(s: State) {
    if (!s.shown) return 0;
    const keyword = form.getByPlaceholder('品牌编码 / 名称');
    const popup = page.locator('.quick-extra-panel:visible');
    const toggle = form.locator('button.quick-extra');
    const results: number[] = [];
    async function run(ids: string[], term: string, rows: Brand[], submit: Locator) {
      note(s.stage, 'filter', { keyword: term, selected: ids, names: names(ids), expected: rows.map(row => row.id) });
      const [result] = await Promise.all([
        get(list, q => q.get('keyword') === term && q.get('extensionFilter') === filter(ids)), submit.click(),
      ]);
      checkNativeRows(result, rows);
      await table(s, main, rows);
    }
    async function one(ids: string[], rows: Brand[], narrowed?: Brand, expected?: Brand[]) {
      await keyword.fill(batch);
      await toggle.click();
      const choice = popup.locator('.choice');
      await expect(choice).toHaveCount(1);
      await expect(choice).toContainText(title);
      await select(s, choice, ids);
      await run(ids, batch, rows, button(popup, '应用筛选'));
      results.push(rows.length);
      await expect(popup).toHaveCount(0);
      if (narrowed && expected) {
        await keyword.fill(narrowed.code);
        await run(ids, narrowed.code, expected, button(form, '查询'));
        results.push(expected.length);
      }
      await keyword.fill(batch);
      await toggle.click();
      await run([], batch, pair, button(popup, '清空条件'));
      await expect(popup).toHaveCount(0);
    }
    // 甲乙混合值中只要一人不可读，该记录就不能靠筛选甲而被推断出来。
    const full = s.directory.includes(b);
    await one([a], full ? pair : [second], second, [second]);
    if (full) {
      await one([b], [first], first, [first]);
      await one([a, b], pair);
    } else {
      await keyword.fill(first.code);
      await toggle.click();
      await select(s, popup.locator('.choice'), [a]);
      await run([a], first.code, [], button(popup, '应用筛选'));
      results.push(0);
      await keyword.fill(batch);
      await toggle.click();
      await run([], batch, pair, button(popup, '清空条件'));
    }
    if (s.directory.includes(c)) await one([c], []);
    return results.length;
  }

  async function workspace(s: State, exercise: boolean) {
    check(s.shown, '无字段权限不得打开工作台');
    const query = drawer.locator('form').filter({ has: page.getByPlaceholder('编码、名称或记录主键') });
    const [initial] = await Promise.all([
      get(rowsPath, q => !q.has('ids')), button(main.locator('.company-tools'), '动态字段').click(),
    ]);
    checkFields(s, initial, pair);
    await table(s, drawer, pair);
    const choice = drawer.locator('.extra-filters .ant-form-item').filter({ hasText: title });
    await expect(choice).toHaveCount(1);
    async function run(term: string, selected: string[], rows: Brand[], action: string) {
      const [pageRows] = await Promise.all([
        get(rowsPath, q => !q.has('ids') && (q.get('keyword') || '') === term &&
          q.get('extensionFilter') === filter(selected)), button(query, action).click(),
      ]);
      checkFields(s, pageRows, rows);
      await table(s, drawer, rows);
    }
    if (exercise) {
      await select(s, choice, [a]);
      await run('', [a], s.directory.includes(b) ? pair : [second], '查询');
      await run('', [], pair, '重置');
    }
    await drawer.getByPlaceholder('编码、名称或记录主键').fill(batch);
    await run(batch, [], pair, '查询');
    await expect(button(drawer, '导出筛选结果')).toHaveCount(Number(s.canExport));
    await expect(button(drawer, '导入更新')).toHaveCount(0);
    await expect(button(drawer, '下载维护模板')).toHaveCount(0);
    return drawer;
  }

  async function closeWorkspace() {
    await drawer.locator('button.ant-drawer-close').click();
    await expect(drawer).toBeHidden({ timeout });
  }

  async function openWorkspace(stage: BrandStage) {
    check(['full', 'selfScope', 'preview'].includes(stage), '此阶段无导出权限');
    return workspace(await enter(stage), false);
  }

  async function references(s: State) {
    await page.goto('about:blank');
    const [items] = await Promise.all([
      get('/admin/product/item/page'), page.goto(site + '/#/business/product/item/list', { waitUntil: 'domcontentloaded' }),
    ]);
    check(Number(items.total) === 0 && items.list.length === 0, '款号仅本人范围必须为空');
    const query = page.locator('.query-form:visible').filter({ has: page.getByPlaceholder('款号 / 款名') });
    const [catalog] = await Promise.all([get(brand + '/options'), button(query, '展开').click()]);
    const label = (row: Brand) => row.code + ' · ' + row.name;
    check(catalog.length === 2 && pair.every(row => catalog.some((o: any) => o.value === row.id && o.label === label(row))),
      '款号品牌候选与两份原档不符');
    const select = query.locator('.ant-form-item').filter({ has: page.locator('label').filter({ hasText: /^品牌$/ }) })
      .locator('.common-select-shell');
    const refs = (wanted: string[]) => get(fields + '/references', q => q.get('view') === 'list' && sameKeys(rowIds(q), wanted));
    const summary = (row: Brand) => text(s, row) && title + ' ' + text(s, row);
    function assertRefs(data: any, wanted: Brand[]) {
      const expected = wanted.filter(row => text(s, row));
      check(equal(data.columns, s.shown ? [{ code: key, label: title }] : []) && data.rows.length === expected.length &&
        expected.every(row => data.rows.some((v: any) => v.id === row.id && equal(v.values, { [key]: text(s, row) }))),
        '款号选择器来源列、投影行或人员显示不符');
      check(![...labels.keys()].some(id => JSON.stringify(data).includes(id)), '引用接口返回员工主键');
      return expected.length;
    }
    const [projection] = await Promise.all([refs(keys), select.locator('.ant-select-selector').click()]);
    const count = assertRefs(projection, pair);
    await expect(options).toHaveCount(2);
    for (const row of pair) {
      const item = options.filter({ hasText: label(row) });
      await expect(item).toHaveCount(1);
      if (summary(row)) await expect(item.locator('.option-fields')).toHaveText(summary(row), { timeout });
      else await expect(item).toHaveText(label(row));
    }
    const [single] = await Promise.all([refs([first.id]), (async () => {
      await options.filter({ hasText: label(first) }).click();
      await select.locator('input').first().focus();
    })()]);
    assertRefs(single, [first]);
    await expect(select.locator('.ant-select-selection-item')).toContainText(label(first));
    const aria = select.locator('.ant-select').first();
    if (summary(first)) await expect(aria).toHaveAttribute('aria-description', label(first) + '　' + summary(first), { timeout });
    else await expect(aria).not.toHaveAttribute('aria-description', /.+/);
    return count;
  }

  async function verify(stage: BrandStage) {
    const s = await enter(stage);
    const reopen = stage === 'selfScope' || s.edit;
    await detail(s, first, s.edit);
    if (reopen) await detail(s, first);
    await detail(s, second);
    const cases = await filters(s);
    if (s.shown) {
      await workspace(s, true);
      await closeWorkspace();
    }
    const refsRows = await references(s);
    const result = { stage, list: 2, details: reopen ? 3 : 2, filters: cases, workspace: s.shown, refsRows,
      fieldVisible: s.shown, candidates: s.directory.length, draftDiscarded: s.edit, selectedReference: true };
    note(stage, 'done', result);
    return result;
  }

  return { verify, openWorkspace, closeWorkspace };
}
