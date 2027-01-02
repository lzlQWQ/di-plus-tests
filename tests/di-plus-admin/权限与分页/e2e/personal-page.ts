import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

type Stage = 'initial' | 'saved' | 'published' | 'full' | 'revoked' | 'restored' | 'reset';
type Send = (step: 'save-columns' | 'reset-columns', action: () => Promise<unknown>) => Promise<void>;
type Column = { key: string; title: string; width: number; shown: boolean };
const address = site + '/#/business/product/size-group/list';
const endpoint = api + '/admin/product/size-group/page';
const preference = api + '/admin/support/tableColumn/30006';
const keyword = 'DEMO-WM-0102A';
const title = '组列核验0102A';
// 第 27 窗清空并停用后的两条尺码组，编码和名称相同，必须按列位置分别核实。
const samples = [
  { id: '2139275827701874689', code: keyword + '-A' },
  { id: '2139275847419297793', code: keyword + '-B' },
];
const timeout = 30_000;
const button = (root: Locator, label: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
const custom = (stage: Stage) => stage !== 'initial' && stage !== 'reset';
const dynamic = (stage: Stage) => stage === 'full' || stage === 'restored' || stage === 'reset';
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('个人列检查失败，' + reason);
}

// 调用方核实普通成员登录、实时权限和每个请求，收窄自动首查，并负责写入前后见证。
export function createColumnPage(page: Page, ids: { roleId: string; userId: string; fieldCode: string }, send: Send) {
  const { roleId, userId } = ids;
  const root = page.locator('.product-catalog:visible').filter({ has: page.getByPlaceholder('组编码 / 名称', { exact: true }) });
  const form = root.locator('form.query-form:visible');
  const input = form.getByPlaceholder('组编码 / 名称', { exact: true });
  const opener = root.locator('.table-setting-block button[aria-label="个人列设置"]:visible');
  const panel = page.locator('.record-panel[aria-label="设置列"]:visible');
  const footer = panel.locator('.record-panel-footer');
  const options = panel.locator('tbody tr.ant-table-row:visible[data-row-key]');
  const grid = root.locator('.record-table:visible');
  let origin: number | undefined, field = '', inspected: Stage | undefined;
  let saveSent = false, resetSent = false;

  async function sameDocument() {
    check(roleId && userId && roleId === ids.roleId && userId === ids.userId && page.url() === address &&
      origin !== undefined && await page.evaluate(() => performance.timeOrigin) === origin, '账号或原页面发生变化');
  }

  function columns(stage: Stage): Column[] {
    if (stage !== 'initial' && stage !== 'saved') {
      check(/^ext_[1-9]\d{15,18}$/.test(ids.fieldCode) && (!field || field === ids.fieldCode), '本批动态字段不符');
      field = ids.fieldCode;
    }
    const list: Column[] = [{ key: 'code', title: '尺码组编码', width: 150, shown: true }];
    if (stage !== 'revoked') list.push({ key: 'name', title: '尺码组名称', width: 185, shown: true });
    list.push({ key: 'disabledFlag', title: '状态', width: 100, shown: !custom(stage) });
    if (dynamic(stage)) list.push({ key: field, title, width: 156, shown: true });
    return list;
  }

  async function get(path: string, query = (_q: URLSearchParams) => true) {
    const res = await page.waitForResponse(r => {
      const u = new URL(r.url());
      return r.request().method() === 'GET' && u.origin + u.pathname === path && query(u.searchParams);
    }, { timeout });
    const body = await res.json();
    check(res.status() === 200 && body.code === 0, '原生读取未成功');
    return body.data;
  }

  function stored(stage: Stage, data: unknown) {
    if (!custom(stage)) return check(data == null, '个人列应为空');
    check(typeof data === 'string', '缺少已保存的个人列');
    const saved = columns('initial').map((c, i) => ({
      columnKey: c.key, sort: i + 1, width: c.width, showFlag: c.key !== 'disabledFlag',
    }));
    check(same(JSON.parse(data), saved), '个人偏好被改写或带入了公司新列');
  }

  async function table(stage: Stage) {
    const expected = columns(stage).filter(c => c.shown);
    await expect(root.locator('.query-table-page .ant-pagination-total-text:visible')).toHaveText('共2条', { timeout });
    const rows = grid.locator('tbody tr.ant-table-row:visible[data-row-key]');
    await expect(rows).toHaveCount(2, { timeout });
    const headers = grid.locator('thead th:visible .record-heading');
    await expect.poll(async () => {
      const visible = await headers.evaluateAll(els => els.map(el =>
        el.querySelector('.record-sort, .record-heading-title')?.textContent?.trim()));
      return same(visible, expected.map(c => c.title));
    }, { timeout, message: '列表表头与授权、公司设置及个人偏好不符' }).toBe(true);
    const positions = await headers.evaluateAll(els => els.map(el => (el.closest('th') as HTMLTableCellElement).cellIndex));
    for (const sample of samples) {
      const row = grid.locator('tbody tr.ant-table-row:visible[data-row-key="' + sample.id + '"]');
      await expect(row).toHaveCount(1);
      for (const [i, col] of expected.entries()) {
        const text = col.key === 'disabledFlag' ? '停用' : col.key === field ? '—' : sample.code;
        await expect(row.locator('td').nth(positions[i])).toHaveText(text, { timeout });
      }
      const values = await row.locator('td').allTextContents();
      check(values.filter(v => v.trim() === sample.code).length === (stage === 'revoked' ? 1 : 2) &&
        values.some(v => v.trim() === '停用') === !custom(stage), '行内名称或状态可见性不符');
    }
    await expect(button(root.locator('.company-tools'), '动态字段')).toHaveCount(Number(dynamic(stage)), { timeout });
    check(!await root.locator('button:visible').filter({ hasText: /公司页面设计|新建|删除|导入|^启用$|^停用$/ }).count(),
      '只读成员出现业务变更入口');
    check(!await root.locator('.ant-alert-error:visible,.company-tools .design-strip:visible').count(), '读取失败或布局尚未同步');
    if (!dynamic(stage)) check(!(await root.innerText()).includes(title), '无权动态列仍有显示');
  }

  async function verifyPanel(stage: Stage) {
    const list = columns(stage);
    await expect(options).toHaveCount(list.length, { timeout });
    const keys = await options.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-row-key')));
    check(same(keys, list.map(c => c.key)), '可设置列的授权范围或顺序不符');
    for (const [i, col] of list.entries()) {
      const option = options.nth(i);
      await expect(button(option, col.title)).toHaveCount(1);
      await expect(option.locator('input.ant-checkbox-input')).toBeChecked({ checked: col.shown });
      await expect(option.locator('input.ant-input-number-input')).toHaveValue(String(col.width));
    }
    await expect(panel.locator('.query-table-page')).toHaveText('共 ' + list.length + ' 列，已选 ' + list.filter(c => c.shown).length + ' 列');
    for (const text of ['保存', '恢复默认', '取消']) await expect(button(footer, text)).toBeEnabled({ timeout });
    check(!await panel.locator('.ant-alert-warning:visible').count(), '个人偏好保存状态未确认');
  }

  async function open(stage: Stage) {
    await sameDocument();
    await expect(panel).toHaveCount(0);
    await expect(opener).toBeEnabled({ timeout });
    const [data] = await Promise.all([get(preference, q => !q.size), opener.click()]);
    stored(stage, data);
    await verifyPanel(stage);
  }

  async function close() {
    await button(footer, '取消').click();
    await panel.waitFor({ state: 'hidden', timeout });
    await sameDocument();
  }

  async function inspect(stage: Stage, fresh: boolean) {
    inspected = undefined;
    if (fresh) {
      await page.goto('about:blank');
      const [data] = await Promise.all([
        get(preference, q => !q.size), get(endpoint),
        page.goto(address, { waitUntil: 'domcontentloaded' }),
      ]);
      origin = await page.evaluate(() => performance.timeOrigin);
      stored(stage, data);
    } else if (origin === undefined) {
      // 调用方已打开原列表时允许在当前文档开始观察。
      origin = await page.evaluate(() => performance.timeOrigin);
    }
    await sameDocument();
    await expect(input).toBeEditable({ timeout });
    await input.fill(keyword);
    await expect(input).toHaveValue(keyword);
    const [data] = await Promise.all([
      get(endpoint, q => q.get('keyword') === keyword && q.get('pageNum') === '1'),
      button(form, '查询').click(),
    ]);
    check(Number(data.total) === 2 && Array.isArray(data.list) && data.list.length === 2, '手工查询须命中两组');
    for (const sample of samples) {
      const row = data.list.find((v: { id: string }) => v.id === sample.id);
      check(row && row.code === sample.code && row.version === 3 && row.disabledFlag === true &&
        (stage === 'revoked' ? row.name == null : row.name === sample.code), '样本主键、版本或字段裁剪异常');
    }
    await table(stage);
    await open(stage);
    await close();
    await table(stage);
    await sameDocument();
    inspected = stage;
  }

  async function save() {
    check(inspected === 'initial' && !saveSent && !resetSent, '缺初始核对或已发出个人设置');
    await open('initial');
    const status = panel.locator('tr.ant-table-row[data-row-key="disabledFlag"]');
    await status.locator('td.ant-table-selection-column label').click();
    await verifyPanel('saved');
    await sameDocument();
    inspected = undefined;
    saveSent = true;
    await send('save-columns', () => button(footer, '保存').click());
    await verifyPanel('saved');
    await close();
    await table('saved');
  }

  async function reset() {
    check(inspected === 'restored' && !resetSent, '恢复默认前须先核对已复权页面');
    await open('restored');
    await button(footer, '恢复默认').click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    await expect(dialog).toContainText('确定要恢复默认吗？');
    await expect(dialog).toContainText('恢复后会清除这张表的个人列设置。');
    await sameDocument();
    inspected = undefined;
    resetSent = true;
    await send('reset-columns', () => button(dialog, '确定恢复').click());
    await dialog.waitFor({ state: 'hidden', timeout });
    await verifyPanel('reset');
    await close();
    await table('reset');
  }

  return { inspect, save, reset };
}
