import { expect, type Locator, type Page } from '@playwright/test';
import { axes, check, draft, forbidden, group, item, keys, sample, visible, type Axis, type Stage,
  duplicateMessage, type productReads, type saveGuard } from './axis-boundary';
import { site } from './context';

type Monitor = ReturnType<typeof productReads>;
type Blocker = Awaited<ReturnType<typeof saveGuard>>;
const route = '#/business/product/item/list';
const text = (value: string) => new RegExp('^\\s*' + [...value].join('\\s*') + '\\s*$');
const button = (area: Locator, title: string) => area.locator('button:visible').filter({ hasText: text(title) });
const rows = (area: Locator) => area.locator('tr.ant-table-row:visible');
const timeout = 30_000;

async function absent(p: Page, terms: string[]) {
  if (!terms.length) return;
  check(await p.evaluate(words => {
    const bad = (v: unknown) => words.some(s => String(v ?? '').includes(s));
    if (bad(document.body.textContent)) return false;
    for (const node of document.body.querySelectorAll('*')) {
      if ([...node.attributes].some(a => bad(a.value))) return false;
      if (node.matches('input,textarea,select') && bad((node as HTMLInputElement).value)) return false;
    }
    return true;
  }, terms), '旧草稿或未授权字段仍留在页面');
}

export async function hold(p: Page, sibling: Page, key: Axis, batch: string, net: Monitor) {
  const selectors = ['.record-panel .item-editor', key === 'color' ? '.color-picker .ant-select-selection-item' : '.size-browser .chosen-sizes .ant-tag',
    key === 'color' ? '.reference-details[aria-label="已选档案资料"]' : '.size-browser'];
  // 等待弹层过渡完成，避开仍挂在 body 下的已关闭副本。
  await expect.poll(() => p.evaluate(({ selectors, marker }) => {
    const matches = selectors.map((sel, i) => [...document.querySelectorAll(sel)]
      .filter(node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        && (i !== 2 || node.textContent?.includes(marker))).length);
    return [!document.hidden, ...matches];
  }, { selectors, marker: axes[key].value }), { timeout: 10000 }).toEqual([true, 1, 1, 1]);
  const handle = await p.evaluateHandle(({ selectors, marker }) => {
    const [editor, chosen, overlay] = selectors.map((sel, i) => [...document.querySelectorAll(sel)]
      .find(node => shown(node) && (i !== 2 || node.textContent?.includes(marker))) ?? null);
    function shown(node: Element | null) {
      if (!node?.isConnected || !node.getClientRects().length) return false;
      for (let el: Element | null = node; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0') return false;
      }
      return true;
    }
    const nodes = [editor, chosen, overlay];
    const fact = { started: !document.hidden && nodes.every(shown) && !!overlay?.textContent?.includes(marker),
      hidden: 0, trustedReturns: 0, simulated: 0, retained: false, oldFramesCovered: 0, overlayFramesCovered: 0 };
    const sampleFrame = () => {
      if (document.hidden) return;
      if (!shown(editor)) fact.oldFramesCovered++;
      if (!shown(chosen) && !shown(overlay)) fact.overlayFramesCovered++;
    };
    function change(e: Event) {
      if (!e.isTrusted) { fact.simulated++; return; }
      if (document.hidden) { fact.hidden++; return; }
      fact.trustedReturns++;
      fact.retained = nodes.every(n => n?.isConnected);
      requestAnimationFrame(() => { sampleFrame(); requestAnimationFrame(sampleFrame); });
    }
    document.addEventListener('visibilitychange', change);
    return { state: () => ({ ...fact, detached: nodes.every(n => !n?.isConnected), background: document.hidden,
      covered: document.documentElement.hasAttribute('data-di-return') }),
    stop: () => document.removeEventListener('visibilitychange', change) };
  }, { selectors, marker: axes[key].value });
  const state = () => handle.evaluate(h => h.state());
  check((await state()).started, '切签前未持有旧编辑器和非空已选浮层');
  net.hold();
  await sibling.bringToFront();
  const hidden = async () => {
    const fact = await state();
    return fact.background && fact.hidden === 1 && !fact.simulated && !fact.trustedReturns && !fact.detached
      && await sibling.evaluate(() => !document.hidden);
  };
  await expect.poll(hidden, { timeout }).toBe(true);
  return {
    hidden,
    async verify() {
      await expect.poll(async () => {
        const fact = await state();
        return !fact.background && !fact.covered && fact.detached && fact.oldFramesCovered === 2 && fact.overlayFramesCovered === 2;
      }, { timeout }).toBe(true);
      const fact = await state();
      check(fact.retained && fact.hidden === 1 && !fact.simulated && fact.trustedReturns === 1 && new URL(p.url()).hash.split('?')[0] === route,
        '未在真实切签返回时保留全部旧节点');
      await handle.evaluate(h => h.stop());
      await handle.dispose();
      await absent(p, [batch + '-临时试填', batch + '-T', ...keys.flatMap(forbidden)]);
      return { heldAxis: key, trustedReturns: fact.trustedReturns, oldFramesCovered: fact.oldFramesCovered,
        overlayFramesCovered: fact.overlayFramesCovered, retained: true, detached: true, payloadCleared: true };
    },
  };
}

export async function exerciseAxis(p: Page, stage: Stage, next: Stage | undefined, batch: string, net: Monitor,
  blocker: Blocker, guard: () => void, progress: (name: string) => void) {
  const panel = p.locator('.record-panel:visible').filter({ has: p.locator('.item-editor:visible') });
  const editor = panel.locator('.item-editor:visible');
  const area = (key: Axis) => editor.locator('[data-change-field="' + key + 's"]:visible');
  const groupBox = panel.locator('[data-change-field="sizeGroupId"]:visible .common-select-shell');
  const colorBox = area('color').locator('.color-picker:visible .common-select-shell');
  const input = (key: string) => panel.locator('[data-change-field="' + key + '"] input.ant-input:visible');
  const pickSize = area('size').locator('button[data-design-button="带入组内尺码"]:visible');
  const bringColor = area('color').locator('button[data-design-button="带入颜色"]:visible');
  const forbiddenWords = keys.filter(k => !visible(stage, k)).flatMap(forbidden);
  const draftData = draft(batch, stage);

  async function settle() {
    await expect.poll(() => { guard(); return net.counts().busy; }, { timeout }).toBe(0);
    await p.locator('.ant-spin-spinning:visible,button.ant-btn-loading:visible').first().waitFor({ state: 'hidden', timeout });
  }
  async function search() {
    if (new URL(p.url()).hash.split('?')[0] !== route) {
      check(stage === 'begin', '权限变化后未保留编辑路由');
      await p.goto(site + '/' + route, { waitUntil: 'domcontentloaded' });
    }
    const warning = p.locator('.record-panel:visible').filter({ has: p.locator('.ant-result-warning') });
    if (await warning.count()) {
      await expect(warning).toContainText(/权限已变化|重新打开核对/);
      await button(warning, '返回列表').click();
      await warning.waitFor({ state: 'hidden' });
    }
    const keyword = p.getByPlaceholder('款号 / 款名', { exact: true });
    await keyword.waitFor({ timeout });
    await settle();
    await keyword.fill(sample.code);
    net.search(true);
    try {
      await button(p.locator('.query-form:visible').filter({ has: keyword }), '查询').click();
      await expect.poll(() => { guard(); return net.counts().matched; }, { timeout }).toBe(true);
    } finally { net.search(false); }
    await settle();
    const row = p.locator('tr.ant-table-row:visible').filter({ has: p.getByText(sample.code, { exact: true }) });
    await expect(row).toHaveAttribute('data-row-key', sample.id);
    return row;
  }
  async function section(label: string) {
    const tab = editor.locator('.item-tabs [role=tab]:visible').filter({ hasText: label });
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await settle();
  }
  async function close(dirty: boolean) {
    await panel.locator('.record-panel-header:visible button[aria-label="关闭窗口"]').click();
    if (dirty) {
      const leave = p.locator('.ant-modal-confirm:visible .record-change-actions button:visible')
        .filter({ hasText: /^\s*(?:不保存并返回|放弃并返回)\s*$/ });
      await leave.click();
      await leave.waitFor({ state: 'hidden' });
    }
    await panel.waitFor({ state: 'hidden', timeout });
    await settle();
  }
  async function option(shell: Locator, source: typeof group, color = false) {
    const label = source.code + ' · ' + source.name;
    const combo = shell.locator('input[role=combobox]');
    await shell.locator('.ant-select-selector').click();
    await combo.fill(source.code);
    const candidate = p.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({ has: p.getByText(label, { exact: true }) });
    await candidate.waitFor({ timeout });
    await settle();
    if (color && visible(stage, 'color')) {
      await expect(candidate).toContainText(axes.color.label);
      await expect(candidate).toContainText(axes.color.value);
    } else if (color) await expect(candidate.locator('.reference-option,.option-fields')).toHaveCount(0);
    await candidate.click();
    await expect(shell.locator('.ant-select-selection-item:visible')).toHaveText(label);
    if (await combo.getAttribute('aria-expanded') === 'true') await p.keyboard.press('Escape');
    await p.locator('.ant-select-dropdown:visible').waitFor({ state: 'hidden' });
    await settle();
  }
  async function open(saved: boolean, withGroup = true) {
    progress(saved ? 'stored' : 'draft');
    const row = await search();
    const add = p.locator('button[data-design-button="新建"]:visible').filter({ hasText: '新建正式款' });
    if (saved) {
      await expect(add).toHaveCount(0);
      await row.getByText(sample.code, { exact: true }).first().dblclick();
      await expect(panel).toHaveAttribute('aria-label', new RegExp(sample.code));
    } else {
      await add.click();
      await expect(panel).toHaveAttribute('aria-label', '新建款号');
    }
    await expect(panel.locator('header.record-panel-header:visible strong.item-stage:visible')).toHaveText('正式款');
    await expect(editor.locator('[data-change-field="code"] span.item-stage:visible')).toHaveText('正式款');
    await expect(editor.locator('.item-tabs [role=tab]').filter({ hasText: '货品规格' })).toHaveCount(0);
    if (!saved) {
      for (const k of ['code', 'name'] as const) {
        await expect(input(k)).toBeEditable();
        await expect(input(k)).toHaveValue('');
        await input(k).fill(draftData[k]);
      }
      if (stage === 'size-query') {
        const root = panel.locator('[data-change-field="sizeGroupId"]:visible');
        await expect(root).toHaveCount(1);
        await expect(root.locator('.common-select-shell,input,[role=combobox]')).toHaveCount(0);
      } else if (withGroup) await option(groupBox, group);
    }
    await section('款色与款码');
    for (const key of keys) {
      await area(key).waitFor({ timeout });
      await expect(rows(area(key))).toHaveCount(saved ? 1 : 0);
      if (saved) {
        await expect(rows(area(key))).toHaveAttribute('data-row-key', axes[key].row);
        await value(key);
      }
    }
  }
  async function value(key: Axis, enabled = true, root = area(key), row = rows(root)) {
    const ref = axes[key];
    const header = root.locator('th:visible').filter({ hasText: new RegExp(ref.prefix + '\\s*·\\s*' + ref.label) });
    if (visible(stage, key)) {
      await expect(header).toHaveCount(1);
      const cell = row.locator('td').nth(await header.evaluate(n => (n as HTMLTableCellElement).cellIndex));
      await cell.scrollIntoViewIfNeeded();
      await expect(cell).toHaveText(enabled ? ref.value : '—');
      await expect(cell.locator('input,textarea,select,[contenteditable=true]')).toHaveCount(0);
    } else {
      await expect(header).toHaveCount(0);
      await absent(p, forbiddenWords);
    }
  }
  async function choose(key: Axis, pending = false) {
    progress((pending ? 'hold-' : 'select-') + key);
    const source = axes[key];
    if (stage === key + '-query') {
      await expect(key === 'color' ? colorBox : pickSize).toHaveCount(0);
      if (key === 'color') await expect(bringColor).toHaveCount(0);
      await area(key).locator('button[data-design-button="' + (key === 'size' ? '添加款码' : '添加款色') + '"]:visible').click();
      const row = rows(area(key));
      await row.getByPlaceholder(key === 'color' ? '色号' : '尺码编码', { exact: true }).fill(source.code);
      await row.getByPlaceholder(key === 'color' ? '色名' : '尺码名称', { exact: true }).fill(source.name);
    } else if (key === 'color') {
      await option(colorBox, source, true);
      const inspect = colorBox.locator('button[aria-label="查看已选档案资料"]:visible');
      if (visible(stage, key)) {
        await inspect.click();
        const details = p.locator('.reference-details[aria-label="已选档案资料"]:visible');
        await expect(details).toContainText(source.label);
        await expect(details).toContainText(source.value);
        if (pending) return;
        await p.keyboard.press('Escape');
        await details.waitFor({ state: 'hidden' });
      } else await expect(inspect).toHaveCount(0);
      await bringColor.click();
    } else {
      await pickSize.click();
      const dialog = p.locator('.ant-modal:visible').filter({ has: p.locator('.size-browser:visible') });
      await dialog.locator('.size-browser[aria-busy="false"]').waitFor({ timeout });
      await dialog.locator('input[aria-label="查找尺码"]').fill(source.code);
      const row = dialog.locator('tr.ant-table-row:visible[data-row-key="' + source.id + '"]');
      await expect(row).toContainText(source.name);
      await value('size', true, dialog, row);
      await row.locator('td.ant-table-selection-column .ant-checkbox-wrapper').click();
      await expect(dialog.locator('.chosen-sizes .ant-tag:visible')).toHaveText(source.code + ' · ' + source.name);
      const accept = button(dialog, '带入所选（1）');
      await expect(accept).toBeEnabled();
      if (pending) return;
      await accept.click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await settle();
    const line = rows(area(key));
    await expect(line).toHaveCount(1);
    await expect(line.getByPlaceholder(key === 'color' ? '色号' : '尺码编码', { exact: true })).toHaveValue(source.code);
    await expect(line.getByPlaceholder(key === 'color' ? '色名' : '尺码名称', { exact: true })).toHaveValue(source.name);
    await value(key);
  }
  async function denySave() {
    progress('intercept');
    await section('基本信息');
    await expect(input('code')).toHaveValue(draftData.code);
    await expect(input('name')).toHaveValue(draftData.name);
    const save = panel.locator('button[data-design-button="保存"]:visible');
    const stale = panel.getByText('记录已变化或保存结果未知。请核对修改，关闭后重新查询，避免重复提交。', { exact: true });
    await expect(save).toBeEnabled();
    await expect(stale).toHaveCount(0);
    const clicks = await save.evaluateHandle(el => {
      const seen: boolean[] = [];
      el.addEventListener('click', e => seen.push(e.isTrusted && el.isConnected && !document.hidden), true);
      return seen;
    });
    const before = net.counts().lists;
    guard();
    blocker.arm(stage);
    await save.click();
    await blocker.finish(stage);
    if (blocker.duplicate) {
      await expect(p.getByText(duplicateMessage, { exact: true }).first()).toBeVisible();
      await expect(stale).toHaveCount(0);
      await expect(save).toBeEnabled();
      await expect(input('name')).toHaveValue(draftData.name);
      check(net.counts().lists === before, '同码拒绝不应提交或重开');
    } else {
      await expect.poll(() => net.counts().lists, { timeout }).toBeGreaterThan(before);
      await expect(stale).toBeVisible();
      await expect(save).toBeDisabled();
    }
    await expect(p.locator('.ant-message-success:visible')).toHaveCount(0);
    check(JSON.stringify(await clicks.jsonValue()) === '[true]', '保存点击不是一次真实用户动作');
    await clicks.dispose();
    await p.locator('.ant-message-error:visible,.ant-notification-notice-error:visible').first().waitFor({ state: 'hidden', timeout });
    guard();
  }
  async function status(key: Axis, active: boolean, otherActive: boolean) {
    progress('stored-' + key + (active ? '-enable' : '-disable'));
    const header = area(key).locator('th:visible').filter({ hasText: '状态' });
    const cell = rows(area(key)).locator('td').nth(await header.evaluate(n => (n as HTMLTableCellElement).cellIndex));
    const label = active ? '启用' : '停用';
    const before = net.counts().projected[key];
    await cell.locator('.ant-select-selector').click();
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({ hasText: text(label) }).click();
    await expect(cell).toContainText(label);
    await value(key, active);
    await value(key === 'color' ? 'size' : 'color', otherActive);
    await settle();
    check(active ? net.counts().projected[key] > before : net.counts().projected[key] === before, '停复用读取不符');
  }
  const isBlocked = stage === 'color-field' || stage === 'size-field';
  if (stage === 'saved') {
    await open(true);
    await status('color', false, true);
    await status('size', false, false);
    await status('color', true, false);
    await status('size', true, true);
    await status('color', false, true);
    await close(true);
    await open(true);
    await close(false);
    check(net.counts().details >= 2 && blocker.complete(), '原款未重开或两次提交未完成');
  } else {
    await open(false);
    for (const k of keys) await choose(k);
    await absent(p, forbiddenWords);
    if (isBlocked) await denySave();
    await close(true);
  }
  const report = net.counts();
  check(report.matched && report.schemas > 0 && keys.every(k => (report.projected[k] > 0) === visible(stage, k)), '读取与权限档不符');
  let held: Axis | undefined;
  if (next) {
    held = keys.find(k => next.startsWith(k + '-')) ?? keys.find(k => visible(stage, k));
    check(held && visible(stage, held), '无可保留的已授权候选');
    await open(false, held === 'size');
    await choose(held, true);
    await settle();
    await expect(rows(area(held))).toHaveCount(0);
    await absent(p, forbiddenWords);
  }
  return { held, facts: { stage, matched: true, projected: report.projected, blockedSaves: Number(isBlocked && !blocker.duplicate),
    forwarded: Number(isBlocked && blocker.duplicate),
    ...(isBlocked ? { ...draftData, noExtension: true, requestFailed: !blocker.duplicate, trustedClick: true,
      responses: Number(blocker.duplicate), ...(blocker.duplicate ? { rejection: 30001, duplicate: true } : {}) } : {}),
    ...(stage === 'saved' ? { storedReopened: true, storedVersion: sample.version } : {}) } };
}
