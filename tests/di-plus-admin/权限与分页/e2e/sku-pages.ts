import { expect, type Locator } from '@playwright/test';
import { batch, money, ok, sample, source, type Kind, type Step } from './sku-contract';
import { measureSku } from './sku-geometry';
import type { Run, Window } from './sku-network';

const exact = (label: string) => new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$');
const field = (panel: Locator,key: string) => panel.locator('.item-editor [data-change-field="' + key + '"]:visible');
const input = (panel: Locator,key: string) => field(panel,key).locator('input:visible');
const action = (panel: Locator,label: string) => panel.locator('button[data-design-button="' + label + '"]:visible');
const button = (root: Locator,label: string) => root.locator('button:visible').filter({hasText:exact(label)});
const clean = (value: string) => value.replace(/\s+/g,'');
async function fill(box: Locator, value: string, before = '') {
  await expect(box).toBeEditable();
  await expect(box).toHaveValue(before);
  await box.fill(value);
  await box.press('Tab');
  await expect(box).toHaveValue(value);
}
async function toggle(row: Locator) {
  const cell = row.locator('td.ant-table-selection-column');
  const box = cell.locator('input[type=checkbox]');
  await expect(box).not.toBeChecked();
  await cell.locator('.ant-checkbox-wrapper').click();
  await expect(box).toBeChecked();
}

export function pages(w: Window, run: Run) {
  const p = w.page, s = run.state;
  const panels = p.locator('.record-panel:visible');
  const panel = panels.first();
  const brandInput = (label: string) => panel.locator('.ant-form-item:visible')
    .filter({has:p.locator('.ant-form-item-label label').filter({hasText:exact(label)})}).locator('input:visible');
  const tab = async (title: RegExp) => {
    const entry = panel.locator('[role=tab]:visible').filter({hasText:title});
    if (await entry.getAttribute('aria-selected') !== 'true') await entry.click();
    await expect(entry).toHaveAttribute('aria-selected','true');
    await w.healthy();
  };
  async function close() {
    await expect(panels).toHaveCount(1);
    await panel.locator('.record-panel-header button[aria-label="关闭窗口"]:visible').click();
    await expect(panels).toHaveCount(0);
    await expect(p.locator('.ant-modal-confirm:visible')).toHaveCount(0);
    await w.healthy();
  }
  async function search(kind: Kind | 'price') {
    w.progress('query-' + kind);
    await expect(panels).toHaveCount(0);
    await w.visit(kind);
    const keyword = kind === 'price' ? sample.code : batch;
    const form = p.locator('.query-form:visible').filter({has:p.getByPlaceholder(
      kind === 'brand' ? '品牌编码 / 名称' : kind === 'item' ? '款号 / 款名' : '输入款号', {exact:true})});
    const box = form.getByPlaceholder(kind === 'price' ? '输入款号' : kind === 'brand' ? '品牌编码 / 名称' : '款号 / 款名', {exact:true});
    await box.fill(keyword);
    const before = w.pages[kind];
    w.searching(true);
    try {
      await button(form,'查询').click();
      await expect.poll(() => { w.guard(); return w.pages[kind]; }, {timeout:20_000}).toBeGreaterThan(before);
      await w.healthy();
    } finally { w.searching(false); }
    const key = kind === 'price' ? s.skuId : kind === 'item' ? s.itemId : s.brandId;
    const rows = p.locator('tr.ant-table-row:visible');
    await expect(rows).toHaveCount(key ? 1 : 0);
    if (key) {
      await expect(rows).toHaveAttribute('data-row-key',key);
      await expect(rows).toContainText(kind === 'price' ? sample.code : w.code[kind]);
    }
    return rows;
  }
  async function verifyOpen(kind: Kind) {
    await expect(panels).toHaveCount(1);
    await w.healthy();
    if (kind === 'brand') {
      await expect(brandInput('品牌名称')).toHaveValue(sample.brandName);
      await expect(brandInput('品牌编码')).toHaveValue(w.code.brand);
    } else {
      await expect(input(panel,'name')).toHaveValue(sample.itemName);
      await expect(input(panel,'code')).toHaveValue(w.code.item);
    }
  }
  async function open(kind: Kind) {
    const row = await search(kind);
    const before = w.counts[kind];
    w.progress('open-' + kind);
    await row.locator('td:visible').filter({hasText:new RegExp('^\\s*' + w.code[kind] + '\\s*$')}).dblclick();
    await expect.poll(() => { w.guard(); return w.counts[kind]; }, {timeout:25_000}).toBeGreaterThan(before);
    await verifyOpen(kind);
  }
  async function blank(kind: Kind) {
    await search(kind);
    w.progress('blank-' + kind);
    await expect(p.locator('button:visible').filter({hasText:exact('停用')})).toBeDisabled();
    await p.locator('button:visible').filter({hasText:exact(kind === 'item' ? '新建正式款' : '新建')}).click();
    await expect(panels).toHaveCount(1);
    await expect(panel).toHaveAttribute('aria-label',kind === 'item' ? '新建款号' : '新建品牌');
    await w.healthy();
    if (kind === 'brand') {
      await expect(brandInput('品牌编码')).toHaveValue('');
      await expect(brandInput('品牌名称')).toHaveValue('');
      await expect(brandInput('品牌名称')).toHaveAttribute('maxlength','160');
    } else {
      await expect(input(panel,'code')).toHaveValue('');
      await expect(input(panel,'code')).toHaveAttribute('maxlength','64');
      await expect(input(panel,'name')).toHaveValue('');
      await expect(panel.locator('.item-editor .item-stage:visible')).toHaveText('正式款');
      await expect(panel.getByRole('tab',{name:/货品规格/})).toHaveCount(0);
    }
  }
  async function prices(saved: boolean) {
    await tab(/^价格与设计$/);
    for (const [key, value] of Object.entries(money)) {
      const amount = input(panel,key);
      await expect(amount).toHaveValue(saved ? value : '');
      if (!saved) await expect(amount).toBeEditable();
    }
    await tab(/^基本信息$/);
  }
  async function choose(box: Locator, key: 'color'|'brand'|'group') {
    await box.locator('.ant-select-selector').click();
    await w.healthy();
    const label = w.options[key];
    ok(label, 'missing-' + key);
    const control = box.locator('input[role=combobox]');
    await control.fill(label.split(' · ')[0]);
    const choice = p.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({has:p.getByText(label,{exact:true})});
    await expect(choice).toHaveCount(1);
    await choice.click();
    await expect(box.locator('.ant-select-selection-item:visible')).toHaveText(label);
    if (await control.getAttribute('aria-expanded') === 'true') await p.keyboard.press('Escape');
    await p.locator('.ant-select-dropdown:visible').waitFor({state:'hidden'});
    await w.healthy();
  }
  async function createItem() {
    await blank('item');
    w.progress('item-name');
    await fill(input(panel,'name'),sample.itemName);
    const split = field(panel,'splitBrandFlag');
    await split.locator('.ant-select-selector').click();
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({hasText:exact('按品牌生成')}).click();
    await expect(split.locator('.ant-select-selection-item')).toHaveText('按品牌生成');
    await choose(field(panel,'sizeGroupId').locator('.common-select-shell'),'group');
    await tab(/^款色与款码/);
    w.progress('item-axes');
    const colors = panel.locator('[data-change-field="colors"]:visible');
    const sizes = panel.locator('[data-change-field="sizes"]:visible');
    await choose(colors.locator('.color-picker:visible .common-select-shell'),'color');
    await action(colors,'带入颜色').click();
    await expect(colors.locator('tr.ant-table-row:visible')).toHaveCount(1);
    await action(sizes,'带入组内尺码').click();
    const dialog = p.locator('.ant-modal:visible').filter({has:p.locator('.size-browser:visible')});
    await dialog.locator('input[aria-label="查找尺码"]').fill(source.size.code);
    await toggle(dialog.locator('tr.ant-table-row[data-row-key="' + source.size.id + '"]:visible'));
    await button(dialog,'带入所选（1）').click();
    await dialog.waitFor({state:'hidden'});
    await expect(sizes.locator('tr.ant-table-row:visible')).toHaveCount(1);
    ok(w.sources.has('color') && w.sources.has('size'), 'unconfirmed-source');
    w.progress('item-prices');
    await tab(/^价格与设计$/);
    for (const [key, value] of Object.entries(money)) await fill(input(panel,key),value);
    await tab(/^品牌与客户$/);
    w.progress('item-brand');
    await action(panel,'添加品牌').click();
    const card = panel.locator('[data-change-field="brands"]:visible');
    await choose(card.locator('.common-select-shell'),'brand');
    await expect(card.locator('input[type=radio]:checked')).toHaveCount(1);
    await tab(/^基本信息$/);
    await expect(input(panel,'code')).toHaveValue('');
  }
  async function generate() {
    await open('item');
    w.progress('generate');
    await tab(/^货品规格\s*·\s*0$/);
    await action(panel,'生成规格').click();
    const dialog = p.locator('.record-panel[aria-label*="按组合补齐规格"]:visible');
    await expect(panels).toHaveCount(2);
    await w.healthy();
    const barcode = dialog.locator('input[aria-label$=" 外部条码"]:visible');
    const label = await barcode.getAttribute('aria-label');
    ok([sample.brandName,source.color.name,source.size.name].every(s => label?.includes(s)), 'combination');
    const shown = await dialog.locator('.price-cell:visible > span:first-child').allTextContents();
    ok(shown.length === 3 && Object.values(money).every(x => shown.filter(v => v.trim() === x).length === 1), 'scope-money');
    await button(dialog,'全选当前结果（1）').click();
    await fill(barcode,sample.barcode);
    ok(clean(await dialog.innerText()).includes('自动发号0条，外部条码1条'), 'barcode-count');
    const before = w.counts.item;
    await w.send(button(dialog,'确认生成（1）'),'sku');
    await expect.poll(() => w.counts.item).toBeGreaterThan(before);
    await expect(dialog.locator('.generated-barcode:visible')).toHaveText(new RegExp('已生成\\s*·\\s*' + sample.barcode));
    await dialog.locator('.record-panel-header button[aria-label="关闭窗口"]:visible').click();
    await expect(panels).toHaveCount(1);
    await expect(panel.locator('[role=tab][aria-selected=true]:visible')).toContainText(/货品规格\s*·\s*1/);
    await close();
    await open('item');
    await close();
    await search('price');
  }
  async function disable(kind: Kind) {
    await open(kind);
    await close();
    const row = await search(kind);
    await toggle(row);
    await expect(p.locator('tr.ant-table-row:visible td.ant-table-selection-column input:checked')).toHaveCount(1);
    await p.locator('button:visible').filter({hasText:exact('停用')}).click();
    const modal = p.locator('.ant-modal-confirm:visible');
    await expect(modal.locator('.ant-modal-confirm-title:visible')).toHaveText('确认停用 1 条记录？');
    await expect(modal.locator('.ant-modal-confirm-content:visible')).toHaveText(
      kind === 'item' ? sample.code : w.code.brand + ' · ' + sample.brandName);
    await w.send(button(modal,'停用'),kind === 'item' ? 'stopitem' : 'stopbrand');
    await modal.waitFor({state:'hidden'});
    await open(kind);
    await close();
  }
  async function act(step: Step) {
    if (step === 'stopbrand') return disable('brand');
    if (step !== 'brand') { await open('brand'); await close(); }
    if (step === 'stopitem') return disable('item');
    if (step === 'sku') return generate();
    if (step === 'brand') {
      await blank('brand');
      await fill(brandInput('品牌名称'),sample.brandName);
      await expect(brandInput('品牌编码')).toHaveValue('');
    } else if (step === 'item') await createItem();
    else {
      await open('item');
      await fill(input(panel,'code'),sample.code,w.code.item);
    }
    const kind = step === 'brand' ? 'brand' : 'item';
    const before = w.counts[kind];
    const owner = await panel.elementHandle();
    ok(owner, 'missing-panel');
    w.progress('save-' + step);
    await w.send(action(panel,'保存').filter({hasText:exact('保存')}),step);
    await expect.poll(() => w.counts[kind],{timeout:20_000}).toBeGreaterThan(before);
    ok(await panel.evaluate((el,was) => el === was,owner), 'window-changed');
    await owner.dispose();
    await verifyOpen(kind);
    if (kind === 'item') await prices(true);
    await close();
    await open(kind);
    await close();
  }
  async function verify() {
    if (s.brandId) await open('brand'); else await blank('brand');
    await close();
    if (s.itemId) await open('item'); else await blank('item');
    await prices(!!s.itemId);
    if (s.itemId) {
      await tab(s.skuCreated ? /^货品规格\s*·\s*1$/ : /^货品规格\s*·\s*0$/);
      if (s.skuCreated) {
        const line = panel.locator('.sku-section:visible tr.ant-table-row[data-row-key="' + s.skuId + '"]:visible');
        await expect(line).toHaveCount(1);
        for (const word of [sample.brandName,sample.barcode,...Object.values(money)]) await expect(line).toContainText(word);
      }
    }
    await close();
    await search('price');
    await w.healthy();
  }
  async function layout(report: Parameters<typeof measureSku>[0]['report']) {
    const ctx = {p,report,healthy:w.healthy,note:(name: string) => run.note('layout',{part:name})};
    await open('brand');
    await close();
    await open('item');
    await tab(/^货品规格\s*·\s*1$/);
    await measureSku(ctx,'item',panel.locator('.sku-section:visible .record-table:visible'),s);
    await close();
    await search('price');
    await measureSku(ctx,'price',p.locator('.sku-catalog:visible .record-table:visible'),s);
    await open('item');
    await close();
    await w.healthy();
  }
  return {act,verify,layout};
}
