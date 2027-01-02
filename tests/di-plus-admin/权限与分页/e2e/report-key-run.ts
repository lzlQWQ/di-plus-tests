import { expect, type Browser, type Locator, type Route, type TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

// 旧衣智 aps/apsOrderProgress.vue 按 billNo 核订单数量、节点与交付。DI 汇总无配码备注，
// OrderTrackService.fillNotes 按订单和原配码行读备注。同色同码的两组 PO 不能共用行键。
// 旧衣智 wms/wmsMonthlyRead.js 用 yearMonth、仓库、物料、批号及 monthlyRowIds 下钻，
// 汇总行可有多个 id。DI StockMonthService.noteKey 仅定位本仓本月的一个实物批次。
// 用例对照上述来源粒度，旧端节点备注、原单动态字段、DI 独立备注分别核算。
const order = '860724000002400', bill = 'DEMO-MO-PLAN';
const group = 'ext_860725000000801'; // demo-page-fields.sql 中唯一允许的原订单文本投影
const warehouse = '862812470000001', bin = '862812470000002';
const code = 'DEMO-MON-WH', month = '2026-11', keyword = 'DEMO-MON-';
// di-plus-server/sql/mysql/demo/demo.sql 的生产订单快照。
const lines = ['S', 'M', 'L', 'S', 'M', 'L'].map((size, index) => ({
  id: String(BigInt(order) + BigInt(index + 1)), size, po: index < 3 ? '淘宝' : '海外',
  quantity: [50, 100, 50, 25, 50, 25][index],
}));
// demo-material-month.sql 中 3 笔流水对应 2 个批次，出库行本身不是批次。
const lots = [
  { id: '862812470000005', batch: 'DEMO-MON-F', itemCode: 'DEMO-ML-01', category: '面料',
    itemId: '860723000000220', inbound: 12.5, outbound: 2.5, closing: 10 },
  { id: '862812470000006', batch: 'DEMO-MON-A', itemCode: 'DEMO-FL-01', category: '辅料',
    itemId: '860723000000222', inbound: 80, outbound: 0, closing: 80 },
];

function check(value: unknown): asserts value {
  if (!value) throw Error('报表演练前置、范围或结果不符');
}

type Scope = {
  verified: boolean; demoOnly: boolean; checkedAt: string; actorSha256: string;
  mode: 'track' | 'material' | 'cost'; ownerId: string;
  book?: string; month?: string; periodComplete?: boolean; stockVersion?: number; costVersion?: number;
  sourceField?: string; blockSourceSchema?: boolean;
  rows: { id: string; version: number; fields: object; batch?: string; itemCode?: string; itemId?: string; binId?: string;
    extensionSha256?: Record<string, string> }[];
};

const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function preflight(cost: boolean) {
  const raw = process.env.DI_REPORT_SCOPE_JSON;
  delete process.env.DI_REPORT_SCOPE_JSON;
  let s: Scope;
  try { s = JSON.parse(raw ?? ''); } catch { throw Error('缺少本轮报表只读预检'); }
  check(s?.verified === true && s.demoOnly === true && /^[a-f0-9]{64}$/.test(s.actorSha256));
  const age = Date.now() - Date.parse(s.checkedAt);
  check(age >= -5000 && age < 300_000 && (cost ? s.mode === 'cost' : ['track', 'material'].includes(s.mode)));
  // 成本盘点仅支持整仓期间。只在预检确认该账簿本期仅含下列两个演示批次时进入。
  if (cost) check(s.periodComplete === true && s.book === 'material' && s.month === month &&
    s.costVersion === 9 && Number.isSafeInteger(s.stockVersion) && s.stockVersion! >= 0);
  const track = s.mode === 'track';
  if (track) check(s.blockSourceSchema === true && s.sourceField === group);
  const samples = track ? lines : lots;
  check(s.ownerId === (track ? order : warehouse) && Array.isArray(s.rows) && s.rows.length === samples.length);
  for (const { id } of samples) {
    const row = s.rows.find(r => r.id === id);
    check(row && row.version === 0 && equal(row.fields, {}));
    if (!track) {
      const lot = lots.find(l => l.id === id)!;
      check(row.batch === lot.batch && row.itemId === lot.itemId && row.itemCode === lot.itemCode && row.binId === bin);
      const hashes = row.extensionSha256;
      check(hashes && typeof hashes === 'object' && !Array.isArray(hashes));
      if (lot.category === '面料') check(equal(hashes, {}));
      else {
        const entries = Object.entries(hashes);
        check(entries.length === 1 && (cost ? /^ext_[0-9]+$/ : /^materialAccessory_ext_[0-9]+$/).test(entries[0][0]) &&
          typeof entries[0][1] === 'string' && /^[a-f0-9]{64}$/.test(entries[0][1]));
      }
    }
  }
  return s;
}

const rowsIn = (root: Locator) => root.locator('tr.ant-table-row:visible');
const action = (root: Locator, name: RegExp) => root.locator('button:visible').filter({ hasText: name });
const compact = (s: string) => s.replace(/\s/g, '');
async function visibleCell(root: Locator, id: string, title: string) {
  const headers = root.locator('thead th:visible');
  const names = (await headers.allInnerTexts()).map(compact);
  check(names.filter(t => t === title).length === 1);
  const index = await headers.nth(names.indexOf(title)).evaluate(node => (node as HTMLTableCellElement).cellIndex);
  const target = root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"] td').nth(index);
  await target.scrollIntoViewIfNeeded();
  check(await target.isVisible());
  return target;
}
async function cell(root: Locator, id: string, title: string, expected: string) {
  const target = await visibleCell(root, id, title);
  check((await target.innerText()).trim() === expected);
  return target;
}

export async function checkReport(browser: Browser, info: TestInfo, cost: boolean,
  checkAccessory?: (route: Route, native: unknown) => Promise<void>) {
  check(!checkAccessory || cost);
  check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR);
  scenarioRunDir(path.resolve(__dirname, '..'));
  const scope = preflight(cost), track = scope.mode === 'track';
  const width = Number(process.env.DI_WIDTH || 1366);
  check([1366, 1024, 390].includes(width));
  const resource = cost ? 'financeMonthCost' : track ? 'orderTrackNote' : 'stockMaterialMonthNote';
  const target = cost ? '/business/finance/month-cost/list' : track ? '/business/track/list?orderId=' + order : '/business/stock/material-month/list';
  const query = cost ? '/admin/finance/month-cost/page' : track ? '/admin/order/track/page' : '/admin/stock/material-month/page';
  const option = '/admin/stock/material-month/options/warehouseId';
  const defaultOption = '/admin/stock/month/options/warehouseId';
  const layout = '/admin/pageFields/' + resource + '/extensions';
  const source = '/admin/pageFields/productionOrder/extensions';
  const refs = new Map([['/admin/pageFields/basicWarehouse/references', warehouse]]);
  if (cost) {
    refs.set('/admin/pageFields/materialItem/references', lots[0].itemId);
    refs.set('/admin/pageFields/materialAccessory/references', lots[1].itemId);
  } else refs.set('/admin/pageFields/basicLocation/references', bin);
  const support = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
    '/admin/support/dict/data/list', ...(cost ? ['31490'] : track ? ['30979', '30980'] : ['30977']).map(n => '/admin/support/tableColumn/' + n)]);
  const identity = (id: string) => digest(id) === scope.actorSha256;
  const noteKey = (id: string) => [resource, ...(cost ? ['material'] : []), scope.ownerId, ...(track ? [] : [month]), id].join(':');
  const keys = scope.rows.map(r => noteKey(r.id)).sort();
  const ctx = await admin(browser, width);
  const page = await ctx.newPage();
  const root = page.locator(cost ? 'section.month-cost:visible' : track ? 'section.track:visible' : 'section.month-report:visible');
  const form = root.locator('.query-form:visible');
  let stage = 'start', blocked = '', permission = '', whLabel = '';
  let sourceRefused = 0;
  let accessoryTitle = '';
  const projections = new Set<string>();
  let detailId = '';
  const itemTitle = cost ? '货品编码' : '物料编码', closingTitle = cost ? '期末数量' : '期末';
  const archiveHashes = (id: string) => scope.rows.find(row => row.id === id)!.extensionSha256!;
  async function verifyArchiveText(target: Locator, id: string) {
    // 月结按换行、成本引用按顿号拼接。分别核原始顺序和空格，不记录选项正文。
    const text = await target.textContent();
    const [expected] = Object.values(archiveHashes(id));
    check(await target.isVisible() && (expected ? typeof text === 'string' && digest(text) === expected : text === '—'));
  }
  let reads = 0, options = 0, layouts = 0, limited = 0, feedback = 0, writes = 0;
  let split = false, explicit = false;
  function record(stepId: string, facts: object) {
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, account: '原开发库已预检管理员', width, resource, ...facts }));
  }
  function validateProjection(data: Record<string, any>, id: string, view: string) {
    const lot = lots.find(l => l.itemId === id);
    check(lot && Array.isArray(data.columns) && Array.isArray(data.rows));
    if (lot.category === '面料') check(equal(data.rows, []));
    else {
      const [[key, hash]] = Object.entries(archiveHashes(lot.id));
      const columns = data.columns.filter((column: { code: string }) => column.code === key);
      check(columns.length === 1 && typeof columns[0].label === 'string' && columns[0].label.trim());
      const title = '辅料·' + compact(columns[0].label);
      check(!accessoryTitle || accessoryTitle === title);
      accessoryTitle = title;
      const [row] = data.rows;
      check(data.rows.length === 1 && row.id === id && equal(Object.keys(row.values), [key]) &&
        typeof row.values[key] === 'string' && digest(row.values[key]) === hash);
    }

  }
  function validateList(data: Record<string, any>) {
    const rows = data.list;
    check(Array.isArray(rows) && Number(data.total) === rows.length);
    if (track) {
      check(rows.every(r => r.orderId === order && r.orderNo === bill && r.price == null && !r.lines?.length));
      check(rows.every(r => equal(r.extensions, { [group]: ['华东一组'] })));
      if (!split) {
        check(rows.length === 1 && rows[0].id === order && rows[0].note == null && Number(rows[0].quantity) === 300);
        return;
      }
      for (const l of lines) {
        const row = rows.find(r => r.id === l.id);
        check(row && row.itemCode === 'DEMO-KH-04' && row.po === l.po && row.size === l.size &&
          row.color === '焦糖' && Number(row.quantity) === l.quantity);
      }
    } else if (cost) {
      check(whLabel && data.book === '物料' && data.month === month && data.warehouseName === whLabel &&
        data.stockClosed === false && data.status === '草稿' && data.version === scope.costVersion &&
        data.stockVersion === scope.stockVersion && Array.isArray(data.history) &&
        equal(data.history.map((h: {operation:string}) => h.operation).sort(),
          ['核定入库成本','核定入库成本','月调价','月调价','盘点审核','金额月结','锁定财务期间','解锁财务期间','金额反月结'].sort()));
      for (const lot of lots) {
        const row = rows.find(r => r.id === lot.id);
        check(row && row.materialId === lot.itemId && row.accessoryFlag === (lot.category === '辅料') &&
          row.itemCode === lot.itemCode && row.batch === lot.batch && row.styleId == null && row.skuId == null);
        for (const [key, n] of Object.entries({ opening: 0, inbound: lot.inbound, outbound: lot.outbound, closing: lot.closing })) {
          check(typeof row[key] === 'string' && /^\d+(?:\.\d+)?$/.test(row[key]) && Number(row[key]) === n);
        }
      }
    } else {
      check(whLabel && data.month === month && data.warehouseName === whLabel && data.closed === false &&
        !data.locked && !data.closedBy);
      for (const lot of lots) {
        const row = rows.find(r => r.id === lot.id);
        check(row && row.warehouseId === warehouse && row.warehouseName === whLabel && row.binId === bin &&
          row.batch === lot.batch && row.itemCode === lot.itemCode && row.category === lot.category);
        const expected = archiveHashes(lot.id);
        check(row.extensions && typeof row.extensions === 'object' && !Array.isArray(row.extensions) &&
          equal(Object.keys(row.extensions), Object.keys(expected)));
        for (const [key, hash] of Object.entries(expected)) {
          const value = row.extensions[key];
          check(typeof value === 'string' && value.split('\n').length === 2 && digest(value) === hash);
          const columns = data.extensionColumns.filter((column: { key: string }) => column.key === key);
          check(columns.length === 1 && typeof columns[0].title === 'string' && columns[0].title.startsWith('辅料 · '));
          const title = compact(columns[0].title);
          check(!accessoryTitle || accessoryTitle === title);
          accessoryTitle = title;
        }
        for (const [key, n] of Object.entries({ opening: 0, inbound: lot.inbound, outbound: lot.outbound, closing: lot.closing })) {
          check(row[key] != null && row[key] !== '' && Number(row[key]) === n);
        }
      }
    }
    check(equal(rows.map(r => noteKey(r.id)).sort(), keys));
    // ReportNotes.read 对未开放字段不泄漏备注版本或代理主键。不能据此证明非空值隔离。
    for (const row of rows) check(equal(row.note, { version: 0, extensions: {} }));
  }

  try {
    page.on('pageerror', () => { blocked ||= 'pageerror'; });
    page.on('download', () => { blocked ||= 'download'; });
    page.on('popup', () => { blocked ||= 'popup'; });
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      const p = u.pathname, q = u.searchParams, method = req.method();
      const only = (...keys: string[]) => [...q.keys()].every(key => keys.includes(key));
      try {
        check(!blocked && !req.redirectedFrom() && req.frame() === page.mainFrame() && !u.username && !u.password);
        if (method === 'GET' && u.origin === site &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p)) {
          return await route.continue();
        }
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!writes && u.origin === api && q.size === new Set(q.keys()).size);
        const refId = !track ? refs.get(p) : undefined;
        if (p === query) {
          check(permission && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''));
          if (cost) {
            check(whLabel && options && reads < 2 && ['lot-pair', 'lot-return'].includes(stage) &&
              only('pageNum', 'pageSize', 'book', 'warehouseId', 'month') && q.get('book') === 'material' &&
              q.get('warehouseId') === warehouse && q.get('month') === month);
          } else if (track) {
            check(only('pageNum', 'pageSize', 'orderId', 'split', 'keyword') && q.get('orderId') === order &&
              q.get('split') === String(split) && q.get('keyword') === (explicit ? bill : null));
          } else {
            check(whLabel && only('pageNum', 'pageSize', 'warehouseId', 'month', 'keyword') &&
              q.get('warehouseId') === warehouse && q.get('month') === month && q.get('keyword') === keyword);
          }
        } else if (!track && (p === option || cost && p === defaultOption)) {
          check(permission && only('keyword'));
          // 默认成品账簿挂载时只允许同一演示仓的空检索，绝不放行成品账簿查询。
          if (p === defaultOption) check(stage === 'start' && !q.get('keyword'));
          // 仓库控件首次展开或批量选择框挂载时会自动查全部仓库，只收紧空条件。
          if (!q.get('keyword')) {
            q.set('keyword', code);
            if (method === 'GET') limited++;
          } else if (method === 'GET') options++;
          check(q.get('keyword') === code);
        } else if (refId) {
          check(permission && only('view', 'ids') && ['list', 'detail'].includes(q.get('view') || '') &&
            (!q.has('ids') || q.get('ids') === refId));
          if (cost && refId !== warehouse) {
            check(reads > 0 && q.get('ids') === refId && (q.get('view') === 'list' || detailId === refId));
          }
        } else if (p === '/admin/support/feedback/page') {
          // FeedbackDao.xml 同时要求创建日期大于等于开始日、小于等于截止日。空区间排除所有反馈。
          check(only('pageNum', 'pageSize') && q.get('pageNum') === '1' && q.has('pageSize'));
          q.set('startDate', '2000-01-02');
          q.set('endDate', '2000-01-01');
        } else if (track && p === source) {
          // 生产订单布局可能带人员选项。阻止实际请求，保留界面原生加载告警，无模拟响应。
          check(!u.search && scope.blockSourceSchema === true);
          sourceRefused++;
          return await route.abort('blockedbyclient');
        } else if (p === layout) {
          check(permission && !u.search && (!track || split));
        } else {
          check(!u.search && (support.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
        }
        const response = await route.fetch({ url: u.href, maxRedirects: 0, maxRetries: 0, timeout: 25000 });
        try {
          check(response.ok());
          if (method === 'GET') {
            check(response.status() === 200);
            const body = await response.json();
            check(body.code === 0);
            const data = body.data;
            if (p === '/admin/login') {
              check(typeof data.id === 'string' && identity(data.id) && data.administratorFlag === true &&
                data.disabledFlag === false && data.permissionVersion != null);
              check(!permission || permission === String(data.permissionVersion));
              permission = String(data.permissionVersion);
            } else if (p === '/admin/login/permission-version') {
              check(permission && permission === String(data));
            } else if (p === '/admin/support/feedback/page') {
              check(Number(data.total) === 0 && equal(data.list, []));
              feedback++;
            } else if (p === option || cost && p === defaultOption) {
              check(Array.isArray(data) && data.length === 1 && data[0].value === warehouse &&
                !data[0].disabled && data[0].label.startsWith(code + ' · ') && (!whLabel || whLabel === data[0].label));
              whLabel = data[0].label;
            } else if (cost && refId && refId !== warehouse) {
              validateProjection(data, refId, q.get('view')!);
              if (checkAccessory && refId === lots[1].itemId) await checkAccessory(route, data);
            } else if (refId) {
              check(Array.isArray(data.rows) && data.rows.length <= (q.has('ids') ? 1 : 0) &&
                data.rows.every((r: { id: string; values: object }) => r.id === refId && equal(r.values, {})));
            } else if (p === layout) {
              check(equal(data.fields, []) && Number.isSafeInteger(data.revision));
              layouts++;
            } else if (p === query) {
              validateList(data);
              reads++;
            }
          }
          await route.fulfill({ response });
          if(method==='GET' && cost && refId && refId!==warehouse) projections.add(q.get('view') + ':' + refId);
        } finally { await response.dispose(); }
      } catch {
        if (!page.isClosed()) blocked ||= (u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'resource');
        await route.abort().catch(() => {});
      }
    });
    async function settled() {
      await page.waitForLoadState('networkidle');
      await root.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').first().waitFor({ state: 'hidden' });
      check(permission && !blocked && ctx.pages().length === 1 && page.url() === site + '/#' + target);
    }
    async function verify(actionName: string, click: Locator) {
      stage = actionName;
      const before = reads;
      if (cost) projections.clear();
      record(stage + '-before', { split, input: cost ? { book: '物料', warehouse: code, month } : track ? bill : keyword,
        expectedRows: track && !split ? 1 : keys.length });
      await Promise.all([
        page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === query, { timeout: 20000 }),
        click.click(),
      ]);
      await settled();
      check(reads > before && await rowsIn(root).count() === (track && !split ? 1 : keys.length));
      const buttons = action(root, /^(填写备注|查看备注|批量填写备注|重新读取备注设置)$/);
      check(!await buttons.count() && !(await root.locator('thead th:visible').allInnerTexts()).some(t => compact(t).startsWith('备注·')));
      if (track && !split) {
        check(!await action(root, /^备注列设置$/).count());
        await cell(root, order, '生产单号', bill);
        await cell(root, order, '订单数量', '300');
      } else {
        check(layouts > 0);
        if (track) {
          for (const line of lines) {
            await cell(root, line.id, '生产单号', bill);
            await cell(root, line.id, 'PO', line.po);
            await cell(root, line.id, '尺码', line.size);
            await cell(root, line.id, '订单数量', String(line.quantity));
          }
        } else {
          if (cost) {
            // 面料行也依赖辅料投影生成的表头，等待两路真实响应和表头渲染。
            await expect.poll(() => blocked || lots.every(lot => projections.has('list:' + lot.itemId)), { timeout: 30000 }).toBe(true);
            await expect.poll(async () => (await root.locator('thead th:visible').allInnerTexts()).map(compact)
              .filter(t => t === accessoryTitle).length).toBe(1);
            const summary = compact(await root.locator('.summary').innerText());
            check(summary.includes(compact(whLabel) + '·物料·' + month) &&
              summary.includes('数量未结') && summary.includes('草稿'));
          }
          for (const lot of lots) {
            if (cost) {
              await expect.poll(() => blocked || projections.has('list:' + lot.itemId), { timeout: 7500 }).toBe(true);
              await cell(root, lot.id, '期初数量', '0');
              await cell(root, lot.id, '入库数量', String(lot.inbound));
              await cell(root, lot.id, '出库数量', String(lot.outbound));
            }
            await cell(root, lot.id, itemTitle, lot.itemCode);
            await cell(root, lot.id, '批号', lot.batch);
            await cell(root, lot.id, closingTitle, String(lot.closing));
            await verifyArchiveText(await visibleCell(root, lot.id, accessoryTitle), lot.id);
          }
        }
      }
      record(stage + '-after', { status: 200, code: 0, exactKeys: true, rows: await rowsIn(root).count(),
        projection: track && !split ? '汇总无备注' : '各行备注版本零、备注扩展空', valuesMatch: true,
        ...(!track ? { archive: '面料无值，辅料多选展示摘要逐行一致' } : {}) });
    }
    record('scope', { input: cost ? { book: '物料', warehouse: code, month, keys, lots } : track ? { order: bill } : { warehouse: code, month, keyword },
      key: cost ? '账簿 + 仓库主键 + 月份 + 批次主键' : track ? '订单主键 + 配码行主键' : '仓库主键 + 月份 + 批次主键', rows: keys.length,
      expected: '仅核固定演练行、来源与空备注投影，未验证非空备注分离', feedback: '空日期区间' });
    await page.goto(site + '/#' + target, { waitUntil: 'domcontentloaded' });
    await form.waitFor({ state: 'visible', timeout: 32000 });
    await settled();
    const search = action(form, /^查\s*询$/);
    if (track) {
      check(reads && sourceRefused > 0 && !await action(form, /^来源筛选/).count());
      record('source-restricted', { sourceRefused, source: '仅校验列表响应中唯一演练文本，拒绝加载人员选项及来源布局',
        sourceColumnVerified: false, warningExpected: true });
      await form.locator('input[placeholder^="生产单号"]:visible').fill(bill);
      explicit = true;
      await verify('summary', search);
      const radio = form.locator('label.ant-radio-button-wrapper:visible');
      for (const [i, mode] of [true, false, true].entries()) {
        split = mode;
        await verify(['split', 'summary-return', 'split-return'][i], radio.filter({ hasText: mode ? '分色分码' : '订单汇总' }));
      }
    } else {
      stage = 'period';
      const field = (label: string) => form.locator('.ant-form-item:visible').filter({ has: page.locator('label').filter({ hasText: label }) });
      if (cost) {
        const book = field('账簿').locator('.ant-select:visible');
        const current = book.locator('.ant-select-selection-item:visible');
        if ((await current.innerText()).trim() !== '物料') {
          await book.locator('.ant-select-selector').click();
          await page.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({ hasText: /^物料$/ }).click();
          await settled();
        }
        check((await current.innerText()).trim() === '物料' && !reads);
      }
      const period = field('月份').locator('.ant-picker input:visible');
      await period.click();
      await period.fill(month);
      await period.press('Enter');
      check(await period.inputValue() === month);
      if (!cost) await form.locator('input.month-keyword:visible,.month-keyword input.ant-input:visible').fill(keyword);
      const picker = field('仓库').locator('.ant-select:visible');
      await picker.locator('.ant-select-selector').click();
      await settled();
      await Promise.all([
        page.waitForResponse(r => {
          const u = new URL(r.url());
          return r.request().method() === 'GET' && u.pathname === option && u.searchParams.get('keyword') === code;
        }, { timeout: 12000 }),
        picker.locator('input').fill(code),
      ]);
      await settled();
      check(options && whLabel && !reads);
      const choice = page.locator('.ant-select-dropdown:visible .ant-select-item-option:visible').filter({ hasText: code });
      await verify('lot-pair', choice);
      for (const lot of lots) {
        stage = 'lot-detail';
        detailId = lot.itemId;
        record('detail-before', { batch: lot.batch, item: lot.itemCode, month });
        await (await cell(root, lot.id, itemTitle, lot.itemCode)).click();
        check(await root.locator('tr[data-row-key="' + lot.id + '"]').getAttribute('aria-current') === 'true');
        await action(root, /^详\s*情$/).click();
        const panel = page.locator('.record-panel:visible');
        await panel.getByText(cost ? '批次成本' : '物料批次 · ' + month, { exact: true }).waitFor();
        await settled();
        if (cost) await expect.poll(() => blocked || projections.has('detail:' + lot.itemId), { timeout: 7500 }).toBe(true);
        for (const [title, value] of [[itemTitle, lot.itemCode], ['批号', lot.batch], [closingTitle, String(lot.closing)]]) {
          const label = panel.locator('.ant-descriptions-item-label:visible').filter({ hasText: new RegExp('^' + title + '$') });
          check((await label.locator('..').locator('.ant-descriptions-item-content').innerText()).trim() === value);
        }
        const labels = panel.locator('.ant-descriptions-item-label:visible');
        const names = (await labels.allInnerTexts()).map(compact);
        // 成本详情只加载当前行对应的档案类型，面料详情不能混入辅料列。
        if (cost && lot.category === '面料') check(!names.some(name => name.startsWith('辅料·')));
        else {
          check(names.filter(name => name === accessoryTitle).length === 1);
          const value = labels.nth(names.indexOf(accessoryTitle)).locator('..').locator('.ant-descriptions-item-content');
          await verifyArchiveText(value, lot.id);
        }
        await panel.getByRole('button', { name: '关闭窗口' }).click();
        await panel.waitFor({ state: 'hidden' });
        detailId = '';
        record('detail-after', { batch: lot.batch, sameSource: true, balanceMatch: true, archiveMatch: true });
      }
      await verify('lot-return', search);
    }
    await settled();
    check(!blocked && !writes && layouts > 0);
    record('complete', { reads, layouts, limited, feedback, writes, sourceRefused, nonemptyNotesVerified: false, rechecked: true });
  } catch (error) {
    const lines = error instanceof Error ? Array.from((error.stack ?? '').matchAll(/report-key-run\.ts:(\d+):/g), m => m[1]) : [];
    record('stopped', { stage, lines, projectionCount: projections.size, blocked, reads, layouts, options, limited, feedback, writes, sourceRefused });
    throw Error('报表只读核验未通过，请按脱敏步骤检查');
  } finally { await ctx.close(); }
}
