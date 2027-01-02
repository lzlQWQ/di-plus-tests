import { expect, type Locator, type Page } from '@playwright/test';
import { site } from './context';
import { batch, button, catalog, check, data, field, layout, member, note, peer, same, validId, workspace,
  type Driver, type Row } from './people-contract';
import { checkExcel, checkReader } from './people-excel';

type Mode = 'full' | 'partial' | 'denied';
type Download = 'export-full' | 'export-partial' | 'export-restored';
const schema = workspace + '/extensions', pagePath = workspace + '/page';
const main = (p: Page) => p.locator('.product-catalog:visible').filter({ has: p.getByPlaceholder('组编码 / 名称') });
const tools = (p: Page) => main(p).locator('.company-tools:visible');
const drawer = (p: Page) => p.locator('.ant-drawer-content:visible').filter({ has: p.getByPlaceholder('编码、名称或记录主键') });
const line = (root: Locator, r: Row) => root.locator('tr.ant-table-row:visible[data-row-key="' + r.id + '"]');
const read = (p: Page, endpoint: string, test = (_url: URL) => true) => p.waitForResponse(res =>
  res.request().method() === 'GET' && new URL(res.url()).pathname === endpoint && test(new URL(res.url())),
  { timeout: 35_000 }).then(data);

function emptyAppearance(value: any) {
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  const maps = ['aliases', 'flows', 'valueRules'];
  return value == null || Object.entries(value).every(([key, entry]) => lists.includes(key) ? same(entry, []) :
    maps.includes(key) ? same(entry, {}) : key === 'preset' && entry == null);
}

export function forms(driver: Driver) {
  const { manager, viewer, state, explicit, confirmed } = driver;
  const { a, b } = state;
  const records = [a, b];
  const active = () => records.filter(r => r.id);
  const expected = (r: Row) => r === a ? [state.userId, state.peerId] : [state.userId];
  const sameRow = (r: Row, row: any) => row?.id === r.id && row.version === r.version &&
    row.code === r.code && row.name === r.code && row.disabledFlag === r.disabled;

  function names(ids: string[]) {
    return ids.map(id => {
      check(id === state.userId || id === state.peerId, '出现非本批人员键');
      return id === state.userId ? member.realName : peer.realName;
    });
  }

  // 停用一人时按原始存储的整格验证，不能从已裁剪的服务端响应推导预期。
  function visible(r: Row, mode: Mode) {
    return mode === 'denied' || (mode === 'partial' && r.value.includes(state.peerId)) ? [] : r.value;
  }

  function checkField(value: any) {
    check(/^ext_[1-9]\d{15,18}$/.test(value.code) && (!state.fieldCode || value.code === state.fieldCode)
      && !value.dictionary && !value.rule && Object.entries(field).every(([k, v]) => value[k] === v),
      '人员多选字段与专属定义不符');
  }

  function checkDesign(draft: any, present: boolean, submitting = false) {
    check(draft.revision === state.revision && same(draft.actions, []) && emptyAppearance(draft.appearance)
      && Object.keys(draft).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k))
      && Array.isArray(draft.fields) && draft.fields.length === Number(present)
      && same(draft.removed ?? [], submitting && !present ? [state.fieldCode] : []), '公司稿范围、删除清单或修订不符');
    if (present && submitting) check(same(draft.fields[0], field), '只允许新增本批人员栏');
    else if (present) checkField(draft.fields[0]);
  }

  function checkSchema(p: Page, current: any, mode: Mode | 'empty') {
    const shown = mode !== 'empty' && mode !== 'denied';
    check(current.revision === state.revision && current.fields.length === Number(shown), '运行时字段或修订不符');
    if (!shown) {
      const wire = JSON.stringify(current);
      check([field.name, state.fieldCode, state.userId, state.peerId, member.realName, peer.realName]
        .filter(Boolean).every(v => !wire.includes(v)), '不可见的布局或人员泄露');
      return;
    }
    const item = current.fields[0];
    checkField(item.field);
    check(item.edit === true && Array.isArray(item.options), '人员栏不可编辑或无候选');
    if (p === manager) return;
    const ids = mode === 'partial' ? [state.userId] : [state.userId, state.peerId];
    check(new Set(ids).size === ids.length && ids.every(validId) && item.options.length === ids.length
      && ids.every(id => item.options.some((o: any) => o.id === id && o.label === names([id])[0])),
      '人员候选未精确匹配已授权的在职人员');
    if (mode === 'partial') check([state.peerId, peer.realName].every(v => !JSON.stringify(current).includes(v)),
      '停用人员仍出现在字段响应');
  }

  async function inspectCatalog(p: Page, mode: Mode | 'empty') {
    const form = main(p).locator('.query-form').filter({ has: p.getByPlaceholder('组编码 / 名称') });
    await form.getByPlaceholder('组编码 / 名称').fill(batch);
    explicit.set(p, catalog + '/page');
    try {
      const [result] = await Promise.all([
        read(p, catalog + '/page', u => u.searchParams.get('keyword') === batch), button(form, '查询').click(),
      ]);
      check(Number(result.total) === active().length && result.list.length === active().length &&
        active().every(r => result.list.some((row: any) => sameRow(r, row))), '尺码组列表状态、版本或条数不符');
      const hidden = mode === 'denied' || mode === 'empty';
      if (hidden) {
        await expect(button(tools(p), '动态字段')).toHaveCount(0);
        await expect(main(p)).not.toContainText(field.name);
        check(!JSON.stringify(result).includes(field.name) && (!state.fieldCode || !JSON.stringify(result).includes(state.fieldCode)),
          '不可见字段仍在列表响应');
      } else await expect(button(tools(p), '动态字段')).toBeVisible();
      for (const r of active()) {
        const row = line(main(p), r);
        await expect(row).toContainText(r.code);
        await expect(row).toContainText(r.disabled ? '停用' : '启用');
        const labels = hidden ? [] : names(visible(r, mode));
        if (labels.length) await expect(row).toContainText(labels.join('、'));
        // 清值后的管理员仍能看到独立的创建人、更新人栏。只允许这两栏显示本批建档人。
        if (p === manager) {
          check(r.disabled && !r.value.length && state.disabled && state.detached, '仅在清退后核对管理员审计列');
          const positions = await row.evaluate((tr, name) => {
            const headers = tr.closest('.ant-table')?.querySelectorAll('.ant-table-thead tr:last-child th');
            return Array.from(tr.querySelectorAll(':scope > td')).flatMap((td,i) =>
              td.textContent?.includes(name) ? [(headers?.[i]?.textContent ?? '').trim().replace(/\s+/g,'')] : []);
          }, member.realName);
          check(positions.every(title => /^(创建人|更新人)$/.test(title)), '清值后建档人出现在非审计列');
          await expect(row).not.toContainText(peer.realName);
          note('audit-columns', { actor:'管理员', id:r.id, positions, revision:state.revision });
          continue;
        }
        for (const v of [member.realName, peer.realName].filter(name => !labels.includes(name))) await expect(row).not.toContainText(v);
      }
    } finally { explicit.delete(p); }
  }

  async function enter(p: Page, mode: Mode | 'empty') {
    driver.guard();
    await p.goto('about:blank');
    confirmed.delete(p);
    const [, runtime] = await Promise.all([
      read(p, '/admin/login'), read(p, schema), read(p, catalog + '/page'),
      p.goto(site + '/#/business/product/size-group/list', { waitUntil: 'domcontentloaded' }),
    ]);
    check(confirmed.has(p), '未核实尺码组页面身份');
    checkSchema(p, runtime, mode);
    await inspectCatalog(p, mode);
  }

  async function precheck() {
    checkReader();
    check(!state.fieldCode && !active().length && a.code === batch + '-A' && b.code === batch + '-B',
      '未经独立核验不得接续既有记录');
    await enter(manager, 'empty');
  }

  async function design(step: 'add' | 'remove') {
    const removing = step === 'remove';
    if (removing) {
      check(records.every(r => r.id && r.disabled && !r.value.length && r.version === 3) && state.rights === 'none'
        && state.disabled && state.detached && state.peerDisabled, '清值、停用、清权及解绑后才能回收字段');
      await enter(manager, 'full');
    } else check(!state.fieldCode && !active().length, '已有组或字段不能重复发布');
    note(step + '-editor', { actor: '原开发库测试管理员', revision: state.revision, field, removing });
    for (const title of ['尺码组 · 公司页面设计', '字段管理']) {
      const [before] = await Promise.all([read(manager, layout), button(tools(manager), title).click()]);
      checkDesign(before.page, removing);
    }
    const modal = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
    if (removing) {
      await expect(modal.getByPlaceholder('例如 IP')).toHaveValue(field.name);
      await button(modal, '删除字段').click();
      const confirm = manager.locator('.ant-modal-confirm:visible');
      await expect(confirm).toContainText(field.name);
      await button(confirm, '确认删除').click();
      await expect(modal).toContainText('待删除 1 项');
    } else {
      await button(modal, '新增字段').click();
      await modal.getByPlaceholder('例如 IP').fill(field.name);
      await modal.locator('.design-form .ant-radio-wrapper').filter({ hasText: '人员多选' }).click();
      await expect(modal.locator('.design-form .ant-radio-wrapper-checked')).toHaveText('人员多选');
    }
    const [result] = await Promise.all([
      read(manager, layout),
      driver.submit(step, {}, button(modal, '发布页面'), (body, url) => {
        check(!url.search, '布局请求不应有附加参数');
        checkDesign(body, !removing, true);
      }),
    ]);
    state.revision++;
    checkDesign(result.page, !removing);
    if (!removing) state.fieldCode = result.page.fields[0].code;
    await expect(button(modal, '发布页面')).toBeEnabled();
    await enter(manager, removing ? 'empty' : 'full');
    await driver.verified(step, { fields: removing ? [] : [field], emptyAppearance: true });
  }

  async function create(r: Row) {
    const step = r === a ? 'create-a' : 'create-b';
    check(records.includes(r) && !r.id && !r.value.length && !r.version && !r.disabled, '不允许重复新建');
    await enter(viewer, 'full');
    note(step + '-form', { code: r.code, name: r.code });
    await button(main(viewer), '新建').click();
    const form = viewer.locator('.record-panel:visible').filter({ has: viewer.getByPlaceholder('留空自动生成，也可输入旧编码') });
    await form.getByPlaceholder('留空自动生成，也可输入旧编码').fill(r.code);
    await form.locator('.ant-form-item').filter({ has: viewer.locator('label').filter({ hasText: /^尺码组名称$/ }) })
      .locator('input.ant-input').fill(r.code);
    const [detail] = await Promise.all([
      viewer.waitForResponse(res => res.request().method() === 'GET' && !!r.id && new URL(res.url()).pathname === catalog + '/' + r.id,
        { timeout: 35_000 }).then(data),
      driver.submit(step, { code: r.code, name: r.code }, form.locator('[data-design-button="保存"]')),
    ]);
    check(validId(r.id) && a.id !== b.id && sameRow(r, detail), '尺码组新建后详情与专属记录不符');
    const panel = viewer.locator('.record-panel:visible').filter({ has: viewer.locator('[data-design-button="保存"]') });
    const input = panel.locator('.inline-item[data-field="' + state.fieldCode + '"]');
    await expect(input).toContainText(field.name);
    await expect(input.locator('.ant-select-selection-item')).toHaveCount(0);
    await button(panel, '取消').click();
    await panel.waitFor({ state: 'hidden' });
    await inspectCatalog(viewer, 'full');
    await driver.verified(step);
  }

  function checkEntry(r: Row, row: any, mode: Mode) {
    const ids = visible(r, mode);
    check(row?.id === r.id && row.code === r.code && row.label === r.code && row.version === r.version &&
      row.editable === true && same(row.extensions ?? {}, ids.length ? { [state.fieldCode]: ids } : {}),
      '动态字段行的主键、版本、可写状态或整格人员不符');
  }

  async function query(mode: Mode, rows: Row[], id?: string) {
    const panel = drawer(viewer);
    const input = panel.getByPlaceholder('编码、名称或记录主键');
    const filter = id ? JSON.stringify({ [state.fieldCode]: [id] }) : null;
    await input.fill(batch);
    explicit.set(viewer, pagePath);
    try {
      const [result] = await Promise.all([
        read(viewer, pagePath, u => u.searchParams.get('keyword') === batch && u.searchParams.get('extensionFilter') === filter),
        button(panel.locator('form').filter({ has: viewer.getByPlaceholder('编码、名称或记录主键') }), '查询').click(),
      ]);
      check(Number(result.total) === rows.length && result.rows.length === rows.length, '人员筛选条数不符');
      await expect(panel.locator('tbody tr.ant-table-row:visible')).toHaveCount(rows.length);
      for (const r of rows) {
        checkEntry(r, result.rows.find((v: any) => v.id === r.id), mode);
        const row = line(panel, r);
        await expect(row).toContainText(r.code);
        const labels = names(visible(r, mode));
        await expect(row).toContainText(labels.join('、') || '—');
        for (const v of [member.realName, peer.realName].filter(name => !labels.includes(name))) await expect(row).not.toContainText(v);
        await expect(button(row, '编辑')).toBeEnabled();
      }
      await expect(button(panel, '导出筛选结果')).toBeEnabled();
      await expect(button(panel, '导入更新')).toHaveCount(0);
      await expect(button(panel, '下载维护模板')).toHaveCount(0);
      note('workspace-' + mode, { keyword: batch, filter, total: rows.length,
        rows: rows.map(r => ({ id: r.id, version: r.version, names: names(visible(r, mode)) })) });
    } finally { explicit.delete(viewer); }
  }

  async function inspectDetail(r: Row, mode: Mode) {
    const [detail, latest] = await Promise.all([
      read(viewer, catalog + '/' + r.id),
      mode === 'denied' ? undefined : read(viewer, pagePath, u =>
        u.searchParams.get('ids') === r.id && u.searchParams.get('size') === '1'),
      line(main(viewer), r).getByText(r.code, { exact: true }).first().dblclick(),
    ]);
    check(sameRow(r, detail), '双击打开的尺码组详情不符');
    const panel = viewer.locator('.record-panel:visible').filter({ has: viewer.locator('[data-design-button="保存"]') });
    const code = panel.locator('.ant-form-item').filter({ has: viewer.locator('label').filter({ hasText: /^尺码组编码$/ }) });
    await expect(code.locator('input.ant-input')).toHaveValue(r.code);
    const item = panel.locator('.inline-item[data-field="' + state.fieldCode + '"]');
    const labels = names(visible(r, mode));
    if (mode === 'denied') {
      check(!JSON.stringify(detail).includes(state.fieldCode), '撤权后详情仍含人员栏');
      await expect(item).toHaveCount(0);
      await expect(panel).not.toContainText(field.name);
    } else {
      check(latest.rows.length === 1, '尺码组详情应按单一主键回读');
      checkEntry(r, latest.rows[0], mode);
      await expect(item).toContainText(field.name);
      await expect(item.locator('.ant-select-selection-item-content')).toHaveText(labels);
    }
    if (mode !== 'denied') for (const v of [member.realName, peer.realName].filter(name => !labels.includes(name))) {
      await expect(item).not.toContainText(v);
    }
    note('detail-' + mode, { id: r.id, code: r.code, version: r.version, fieldVisible: mode !== 'denied', names: labels });
    await button(panel, '取消').click();
    await panel.waitFor({ state: 'hidden' });
  }

  async function open(mode: Mode, withDetails = false) {
    await enter(viewer, mode);
    if (withDetails) for (const r of records) await inspectDetail(r, mode);
    if (mode === 'denied') return;
    await Promise.all([
      read(viewer, pagePath, u => !u.searchParams.has('ids')), button(tools(viewer), '动态字段').click(),
    ]);
    await query(mode, records);
  }

  async function select(control: Locator, values: string[]) {
    const tags = control.locator('.ant-select-selection-item-content');
    if (!await control.locator('input[aria-expanded="true"]').count()) await control.locator('.ant-select-selector').click();
    const choices = viewer.locator('.ant-select-dropdown:visible .ant-select-item-option-content');
    for (const [i, name] of values.entries()) {
      await choices.filter({ hasText: new RegExp('^' + name + '$') }).click();
      await expect(tags).toHaveText(values.slice(0, i + 1));
    }
    // 点标题收起下拉，不使用 Escape 以免关闭整个侧窗。
    await control.locator('xpath=ancestor::*[contains(@class,"ant-drawer-content")][1]').locator('.ant-drawer-title').first().click();
    await expect(choices).toHaveCount(0);
  }

  async function clearSelection(control: Locator, count: number) {
    const choices = control.locator('.ant-select-selection-item-remove');
    await expect(choices).toHaveCount(count);
    for (let remaining = count; remaining; remaining--) {
      await choices.last().click();
      await expect(choices).toHaveCount(remaining - 1);
    }
  }

  async function assign(r: Row, clear: boolean) {
    const step = clear ? (r === a ? 'clear-a' : 'clear-b') : (r === a ? 'assign-a' : 'assign-b');
    check(records.includes(r) && !r.disabled && r.version === Number(clear) && same(r.value, clear ? expected(r) : []),
      '填值或清值的基线不符');
    const ids = clear ? [] : expected(r);
    await open('full');
    note(step + '-edit', { id: r.id, version: r.version, from: names(r.value), to: names(ids) });
    await button(line(drawer(viewer), r), '编辑').click();
    const edit = viewer.locator('.ant-drawer-content:visible').filter({ has: viewer.getByText('保存修改', { exact: true }) });
    await expect(edit.locator('.ant-drawer-title')).toContainText(r.code);
    const control = edit.locator('.ant-form-item').filter({ hasText: field.name }).locator('.ant-select-multiple');
    const save = button(edit, '保存修改');
    const tags = control.locator('.ant-select-selection-item-content');
    await expect(control).toBeVisible();
    await expect(tags).toHaveText(names(r.value));
    await expect(save).toBeDisabled();
    if (clear) await clearSelection(control, r.value.length);
    else await select(control, names(ids));
    await expect(tags).toHaveText(names(ids));
    await expect(save).toBeEnabled();
    const body = { id: r.id, version: r.version, revision: state.revision, values: { [state.fieldCode]: ids } };
    const [result, updated] = await Promise.all([
      read(viewer, pagePath, u => u.searchParams.get('ids') === r.id && u.searchParams.get('size') === '1'),
      driver.submit(step, body, save),
      read(viewer, pagePath, u => u.searchParams.get('keyword') === batch),
    ]);
    check(updated === 1 && result.rows.length === 1, '动态字段未准确更新一行');
    r.value = ids;
    r.version++;
    checkEntry(r, result.rows[0], 'full');
    await expect(save).toBeDisabled();
    await expect(tags).toHaveText(names(ids));
    await button(edit, '关闭').click();
    await edit.waitFor({ state: 'hidden' });
    await query('full', records);
    await driver.verified(step, { updated, names: names(ids) });
  }

  async function inspect(mode: Mode) {
    check(records.every(r => same(r.value, expected(r)) && r.version === 1 && !r.disabled)
      && state.rights === (mode === 'denied' ? 'denied' : 'full') && state.peerDisabled === (mode === 'partial'),
      '检查多人栏前的角色、成员或业务状态不符');
    await open(mode, true);
    if (mode === 'denied') {
      note('denied', { visibleField: false, workspace: false, total: records.length });
      return;
    }
    const control = drawer(viewer).locator('.extra-filters .ant-form-item').filter({ hasText: field.name })
      .locator('.ant-select-multiple');
    await select(control, ['本人']);
    await query(mode, mode === 'partial' ? [b] : records, '@me');
    if (mode === 'full') {
      await clearSelection(control, 1);
      await select(control, [peer.realName]);
      await query(mode, [a], state.peerId);
    }
  }

  async function download(step: Download) {
    const mode = step === 'export-partial' ? 'partial' : 'full';
    check(records.every(r => same(r.value, expected(r)) && r.version === 1 && !r.disabled)
      && state.rights === 'full' && state.peerDisabled === (mode === 'partial'), '导出前置状态不符');
    // 导出前重新进入，清除之前的人员条件，两行均须在文件中。
    await open(mode);
    const panel = drawer(viewer);
    await expect(panel.getByPlaceholder('编码、名称或记录主键')).toHaveValue(batch);
    const cells = records.map(r => names(visible(r, mode)).join('\n'));
    note(step + '-input', { keyword: batch, template: false, expected: cells });
    const [bytes, event] = await Promise.all([
      driver.submit(step, {}, button(panel, '导出筛选结果'), (_, url) => {
        const q = url.searchParams;
        check(q.size === 2 && q.get('keyword') === batch && q.get('template') === 'false', '导出仅允许本批两组');
      }),
      viewer.waitForEvent('download', { timeout: 35_000 }),
    ]);
    check(event.suggestedFilename().endsWith('.xlsx'), '未收到原生工作簿下载事件');
    const sha256 = checkExcel(bytes, state, cells, mode === 'partial' ? [peer.realName] : []);
    await driver.verified(step, { total: 2, keyword: batch, matched: true, ids: records.map(r => r.id), cells, sha256 });
  }

  async function disable(r: Row) {
    const step = r === a ? 'disable-a' : 'disable-b';
    check(records.includes(r) && !r.disabled && r.version === 2 && records.every(entry => !entry.value.length),
      '仅允许停用已清值的本批组');
    await enter(viewer, 'full');
    const box = line(main(viewer), r).locator('.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(main(viewer).locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
    await button(main(viewer), '停用').click();
    const dialog = viewer.locator('.ant-modal-confirm:visible');
    await expect(dialog).toContainText('确认停用 1 条记录');
    await expect(dialog).toContainText(r.code);
    await driver.submit(step, { id: r.id, version: r.version, disabledFlag: true }, button(dialog, '停用'));
    await dialog.waitFor({ state: 'hidden' });
    r.disabled = true;
    r.version++;
    await inspectCatalog(viewer, 'full');
    await driver.verified(step);
  }

  return { precheck, design, create, assign, inspect, download, disable };
}
