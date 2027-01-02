import type { ElementHandle, Locator, Page } from '@playwright/test';
import { isDeepStrictEqual as equal } from 'node:util';
import { api, site } from './context';

// RK-210。上层先核实演示单、六个键均未建备注、本人身份及独占写窗，再按预期请求逐笔放行。
// 原单仅查询，单独备注的业务键是订单 ID + 配码行 ID。清值保留备注版本，不能再当作首次填写。
export const noteSteps = Object.freeze([
  'create-a', 'reject-create-a', 'create-b', 'update-a', 'reject-update-a', 'clear-a', 'clear-b',
] as const);
export type NoteStep = typeof noteSteps[number];
const batch = 'DEMO-RN-0102A';
export const noteValues: Readonly<Record<NoteStep, string>> = Object.freeze({
  'create-a': batch + '-甲初', 'reject-create-a': batch + '-甲迟', 'create-b': batch + '-乙初',
  'update-a': batch + '-甲改', 'reject-update-a': batch + '-甲旧', 'clear-a': '', 'clear-b': '',
});

type Order = { orderId: string; orderNo: string; lineA: string; lineB: string };
export type NoteSample = Order & { fieldCode: string; fieldName: string; revision: number };
export type NoteBody = { orderId: string; id: string; version: number; extensions: Record<string, string[]> };
export type NoteTransaction = (
  slot: { step: NoteStep; body: NoteBody; expectedCode: 0 | 30001 }, click: () => Promise<void>,
) => Promise<{ status: number; code: number; data?: unknown; msg?: string }>;
type Quiet = (page: Page) => Promise<void>;
type State = NoteSample & { aVersion: number; bVersion: number; aValue: string; bValue: string };
const conflict = '备注已变更，请刷新后重试';
const query = '/admin/order/track/page';
const schema = '/admin/pageFields/orderTrackNote/extensions';

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('RK-210 ' + reason);
}
function fixture({ orderId, orderNo, lineA, lineB }: Order) {
  check(orderId === '860724000002400' && orderNo === 'DEMO-MO-PLAN' &&
    lineA === '860724000002401' && lineB === '860724000002404', '演示单或配码行不符');
  return [50, 100, 50, 25, 50, 25].map((quantity, i) => ({
    id: String(BigInt(orderId) + BigInt(i + 1)), quantity, po: i < 3 ? '淘宝' : '海外', size: ['S', 'M', 'L'][i % 3],
  }));
}
const compact = (text: string) => text.replace(/\s/g, '');
const button = (root: Locator, name: RegExp) => root.locator('button:visible').filter({ hasText: name });
function view(page: Page, order: Order, quiet?: Quiet) {
  const lines = fixture(order);
  const target = site + '/#/business/track/list?orderId=' + order.orderId;
  const root = page.locator('section.track:visible');
  const form = root.locator('.query-form:visible');
  const keyword = form.locator('input[placeholder^="生产单号"]:visible');
  const search = button(form, /^查\s*询$/);
  const radio = form.locator('label.ant-radio-button-wrapper:visible');
  const row = (id: string) => root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');
  const dialog = page.locator('.ant-modal:visible').filter({ hasText: '生产订单进度分码备注' });
  const field = (s: State) => dialog.locator('[data-design-field="' + s.fieldCode + '"]:visible');
  const input = (s: State) => field(s).locator('input:visible');
  const save = button(dialog, /^保存备注$/);

  async function settled() {
    await quiet?.(page);
    await root.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').first().waitFor({ state: 'hidden' });
    check(page.url() === target && await form.isVisible() &&
      !await root.locator('.ant-alert-error:visible,.record-panel:visible').count(), '跟单页状态异常');
  }
  function closed() {
    return page.locator('.ant-modal:visible,.ant-drawer-content:visible').first().waitFor({ state: 'hidden' });
  }
  async function read(path: string) {
    const response = await page.waitForResponse(r => r.request().method() === 'GET' &&
      r.request().frame() === page.mainFrame() && new URL(r.url()).pathname === path, { timeout: 25000 });
    const url = new URL(response.url());
    check(url.origin === api && response.status() === 200, '读取未成功');
    const result = await response.json();
    check(result.code === 0 && result.data, '无有效回读');
    return { data: result.data, params: url.searchParams };
  }
  async function layout(s?: State) {
    const { data } = await read(schema);
    check(data.revision === (s?.revision ?? 0) && Array.isArray(data.fields) &&
      data.fields.length === (s ? 1 : 0), '备注布局版本或字段数量不符');
    if (!s) return;
    const [{ field: f, create, edit }] = data.fields;
    check(f.code === s.fieldCode && f.name === s.fieldName && f.kind === 'TEXT' && f.active === true &&
      f.inList === true && f.anchor === 'record' && !f.required && create === true && edit === true &&
      !data.appearance?.hidden?.includes(f.code) && !data.appearance?.formHidden?.includes(f.code), '临时备注列或权限不符');
  }
  function expected(id: string, s?: State) {
    if (s && id === order.lineA) return { value: s.aValue, version: s.aVersion };
    if (s && id === order.lineB) return { value: s.bValue, version: s.bVersion };
    return { value: '', version: 0 };
  }
  async function projection(split: boolean, s?: State, explicit = true) {
    const { data, params } = await read(query);
    check(params.get('orderId') === order.orderId && params.get('split') === String(split) &&
      params.get('keyword') === (explicit ? order.orderNo : null), '查询脱离演示单');
    const rows = data.list;
    check(Array.isArray(rows) && rows.length === (split ? lines.length : 1) && Number(data.total) === rows.length &&
      rows.every(r => r.orderId === order.orderId && r.orderNo === order.orderNo && !r.lines?.length), '订单或行数不符');
    if (!split) {
      check(rows[0].id === order.orderId && rows[0].note == null && Number(rows[0].quantity) === 300, '汇总行携带备注或数量错误');
      return;
    }
    for (const l of lines) {
      const r = rows.find(item => item.id === l.id);
      const { value, version } = expected(l.id, s);
      check(r && r.itemCode === 'DEMO-KH-04' && r.color === '焦糖' && r.po === l.po && r.size === l.size &&
        Number(r.quantity) === l.quantity && (l.id !== order.lineA && l.id !== order.lineB || r.canOperate === true),
      '配码来源或操作权限不符');
      check(equal(r.note, { version, extensions: value && s ? { [s.fieldCode]: [value] } : {} }), '备注串行、值或版本错误');
    }
  }
  async function table(split: boolean, s?: State) {
    await settled();
    const headers = await root.locator('thead th:visible').evaluateAll(nodes =>
      nodes.map(node => ({ name: (node as HTMLElement).innerText, index: (node as HTMLTableCellElement).cellIndex })));
    const noteHeaders = headers.map(h => compact(h.name)).filter(t => t.startsWith('备注·'));
    const noteTitle = split && s ? '备注·' + s.fieldName : '';
    check(equal(noteHeaders, noteTitle ? [noteTitle] : []) &&
      await root.locator('tr.ant-table-row:visible').count() === (split ? lines.length : 1), '列表列或可见行异常');
    const column = (title: string) => {
      const matches = headers.filter(h => compact(h.name) === title);
      check(matches.length === 1, '未找到唯一目标列');
      return matches[0].index;
    };
    for (const line of split ? lines : [{ id: order.orderId, quantity: 300, po: '', size: '' }]) {
      const cells = await row(line.id).locator('td').allInnerTexts();
      const text = (title: string) => cells[column(title)]?.trim();
      check(text('生产单号') === order.orderNo && text('订单数量') === String(line.quantity), '界面订单或数量错误');
      if (split) check(text('PO') === line.po && text('尺码') === line.size, '界面 PO 或尺码错误');
      if (noteTitle) check(text(noteTitle) === (expected(line.id, s).value || '—'), '界面备注错行或未清空');
    }
    if (!noteTitle) check(!await button(root, /^(填写备注|查看备注|批量填写备注|重新读取备注设置)$/).count(), '无列时仍显示填写入口');
    if (!split) check(!await button(root, /^备注列设置$/).count(), '汇总误开备注列设置');
  }
  async function transition(trigger: Locator, split: boolean, s?: State, entering = false) {
    await closed();
    await Promise.all([projection(split, s), entering && layout(s), trigger.click()]);
    if (entering && s) await button(root, /^查看备注$/).waitFor({ state: 'visible' });
    await table(split, s);
  }
  async function enter(s?: State) {
    check(page.url() === 'about:blank' || page.url() === target, '页面不是本次专用窗口');
    await closed();
    if (page.url() === target) await settled();
    await Promise.all([projection(false, s, false), page.url() === target
      ? page.reload({ waitUntil: 'domcontentloaded' }) : page.goto(target, { waitUntil: 'domcontentloaded' })]);
    await form.waitFor({ state: 'visible', timeout: 32000 });
    await table(false, s);
    await keyword.fill(order.orderNo);
    await transition(search, false, s);
    await transition(radio.filter({ hasText: '分色分码' }), true, s, true);
  }
  async function refresh(s: State, summary = false) {
    check(await keyword.inputValue() === order.orderNo, '订单号筛选已变化');
    if (summary) {
      await transition(radio.filter({ hasText: '订单汇总' }), false, s);
      await transition(radio.filter({ hasText: '分色分码' }), true, s, true);
    } else await transition(search, true, s);
  }

  async function inspect(s: State, id: string, value: string, dirty: boolean) {
    await settled();
    check(id === order.lineA || id === order.lineB, '非目标行');
    check(await row(id).getAttribute('aria-current') === 'true' &&
      await root.locator('tr.ant-table-row[aria-current=true]:visible').count() === 1 &&
      !await root.locator('tr.ant-table-row-selected:visible').count(), '当前行不唯一');
    check(await dialog.locator('[data-design-field]:visible').count() === 1 &&
      (await field(s).locator('label').innerText()).trim() === s.fieldName && await input(s).isEditable() &&
      await input(s).inputValue() === value && await save.isEnabled() === dirty, '备注表单内容或编辑状态不符');
  }
  async function open(s: State, id: string) {
    await closed();
    check(id === order.lineA || id === order.lineB, '目标配码超出范围');
    const headers = root.locator('thead th:visible');
    const names = (await headers.allInnerTexts()).map(compact);
    const index = await headers.nth(names.indexOf('订单数量')).evaluate(n => (n as HTMLTableCellElement).cellIndex);
    await row(id).locator('td').nth(index).click();
    check(await row(id).getAttribute('aria-current') === 'true', '未选中目标行');
    await button(root, /^填写备注$/).click();
    await input(s).waitFor({ state: 'visible' });
    await inspect(s, id, expected(id, s).value, false);
  }
  async function draft(s: State, id: string, value: string) {
    await open(s, id);
    await input(s).fill(value);
    await button(dialog, /^取\s*消$/).waitFor({ state: 'visible' });
    await inspect(s, id, value, true);
  }
  async function close() {
    await button(dialog, /^关\s*闭$/).click();
    await closed();
  }
  async function reopen(s: State, id: string) {
    await open(s, id);
    await close();
  }
  async function commit(transaction: NoteTransaction, key: NoteStep, before: State, after: State, id: string) {
    const reject = key === 'reject-create-a' || key === 'reject-update-a';
    const value = noteValues[key];
    const body: NoteBody = { orderId: order.orderId, id, version: expected(id, before).version,
      extensions: { [before.fieldCode]: value ? [value] : [] } };
    const expectedCode = reject ? 30001 : 0;
    let clicked = false;
    const [ack, response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'PUT' && r.url() === api + '/admin/order/track/notes' &&
        r.request().frame() === page.mainFrame(), { timeout: 30000 }),
      transaction({ step: key, body: structuredClone(body), expectedCode }, async () => {
        check(!clicked, '重复提交');
        clicked = true;
        await inspect(before, id, value, true);
        await save.click();
      }),
      reject ? undefined : projection(true, after),
      page.locator(reject ? '.ant-message-error:visible' : '.ant-message-success:visible')
        .filter({ hasText: reject ? conflict : '备注已保存' }).first().waitFor({ state: 'visible' }),
    ]);
    const result = await ack.json();
    check(clicked && equal(ack.request().postDataJSON(), body) && ack.status() === 200 && response.status === 200 &&
      result.code === expectedCode && response.code === expectedCode && result.data == null && response.data == null,
    '实际请求或保存回执不符');
    if (reject) {
      check(response.msg === conflict && result.msg === conflict, '拒绝原因不是备注版本冲突');
      await inspect(before, id, value, true);
      await button(dialog, /^取\s*消$/).click();
      const discard = page.locator('.ant-modal-confirm:visible').filter({ hasText: '放弃未保存的备注？' });
      await button(discard, /^放\s*弃$/).click();
      await closed();
      await refresh(after, true);
    } else {
      await button(dialog, /^关\s*闭$/).waitFor({ state: 'visible' });
      await inspect(after, id, value, false);
      await close();
      await table(true, after);
    }
    await reopen(after, id);
  }
  return { enter, refresh, table, draft, inspect, input, commit, reopen };
}

// 仅供发布临时列前打开分色分码页。此阶段的空版本可能来自权限裁剪，须由上层另核库。
export async function openReportNoteDetails(page: Page, sample: Order, quiet?: Quiet) {
  await view(page, { ...sample }, quiet).enter();
}

export function createReportNoteConcurrency(pages: readonly [Page, Page], sample: NoteSample,
  transaction: NoteTransaction, quiet?: Quiet) {
  const [first, second] = pages;
  check(first !== second && first.context() === second.context() && first.context().pages().length === 2,
    '需要同一会话的两个独立窗口');
  const { orderId, orderNo, lineA, lineB, fieldCode, fieldName, revision } = sample;
  check(fieldName === batch + '-跟踪备注' && /^ext_[1-9]\d{15,18}$/.test(fieldCode) && revision === 1, '非本批临时列');
  const order = { orderId, orderNo, lineA, lineB };
  const a = view(first, order, quiet), b = view(second, order, quiet);
  let state: State = { ...order, fieldCode, fieldName, revision, aVersion: 0, bVersion: 0, aValue: '', bValue: '' };
  let stale: { key: NoteStep; source: State; control: ElementHandle } | undefined;
  let next = 0, busy = false, failed = false;
  const snapshot = () => ({ ...state });
  async function checkStale() {
    check(stale && await stale.control.evaluate(el => el.isConnected) &&
      await b.input(stale.source).evaluate((el, original) => el === original, stale.control), '旧窗输入框已被替换');
    await b.table(true, stale.source);
    await b.inspect(stale.source, lineA, noteValues[stale.key], true);
  }
  async function step(key: NoteStep) {
    check(!failed && !busy && next < noteSteps.length && noteSteps[next] === key, '禁止重试或跳步');
    busy = true;
    try {
      check(!first.isClosed() && !second.isClosed() && first.context().pages().length === 2, '窗口已变化');
      if (key === 'create-a') {
        await a.enter(state);
        await b.enter(state);
      }
      if (stale) {
        check(key === stale.key, '旧窗提交次序错误');
        await checkStale();
        await b.commit(transaction, key, stale.source, state, lineA);
        await stale.control.dispose();
        stale = undefined;
        await a.refresh(state);
        await a.reopen(state, lineA);
      } else {
        const id = key === 'create-b' || key === 'clear-b' ? lineB : lineA;
        if (key !== 'create-a') await a.refresh(state);
        if (key === 'create-a' || key === 'update-a') {
          if (key === 'update-a') await b.refresh(state);
          const reject = key === 'create-a' ? 'reject-create-a' : 'reject-update-a';
          // 先真实输入两份不同草稿。第二页保持同一控件和旧版本，不构造或替换报文。
          await b.draft(state, lineA, noteValues[reject]);
          const control = await b.input(state).elementHandle();
          check(control, '旧窗输入框未就绪');
          stale = { key: reject, source: snapshot(), control };
        }
        await a.draft(state, id, noteValues[key]);
        if (stale) await checkStale();
        const after = id === lineA ? { ...state, aVersion: state.aVersion + 1, aValue: noteValues[key] }
          : { ...state, bVersion: state.bVersion + 1, bValue: noteValues[key] };
        await a.commit(transaction, key, state, after, id);
        if (stale) await checkStale();
        else {
          await b.refresh(after, key === 'clear-b');
          await b.reopen(after, id);
        }
        if (key === 'clear-b') await a.refresh(after, true);
        state = after;
      }
      next++;
      return snapshot();
    } catch (error) {
      failed = true;
      throw error;
    } finally { busy = false; }
  }
  return { step, snapshot };
}
