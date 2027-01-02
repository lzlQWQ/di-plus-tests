import { expect, test, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { axes, check, item, keys, sample } from './axis-boundary';
import { admin, api, site } from './context';

const field = 'ext_2138211587129868289', label = 'DEMO款号核对1230', value = 'DEMO-IT-1230';
const list = item + '/page', detail = item + '/' + sample.id, schema = item + '/extensions';
const design = '/admin/system/pageDesign/productItem', preference = '/admin/support/tableColumn/';
const login = '/admin/login', stamp = login + '/permission-version';
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const reads = new Set([login, stamp, design, schema, '/admin/pageFields/productItem/extensions',
  '/admin/pageFields/sampleQuote/extensions', '/admin/support/dict/data/list', '/admin/support/message/unread-count',
  '/admin/product/category/tree', '/admin/product/category/list', '/admin/product/style/options',
  '/admin/product/color/options', '/admin/product/size-group/options', ...[30008, 31606, 31607].map(id => preference + id)]);

function button(scope: Locator, name: string) {
  return scope.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });
}

test('DI-PREF 款码和款色个人列、公司布局预览与放弃后复读 #233–237', async ({ browser }, info) => {
  const width = Number(process.env.DI_WIDTH ?? 1366);
  check([1366, 1024, 390].includes(width) && !info.retry && !info.project.retries && info.config.workers === 1
    && process.env.TEST_RUN_DIR, '需要指定宽度与独立串行回读目录');
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const evidence: object[] = [];
  let stage = 'open';
  function note(stepId: string, facts: object) {
    const record = { stepId, stage, at: new Date().toISOString(), account: '原开发库测试管理员', width, ...facts };
    evidence.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  const ctx = await admin(browser, width);
  const page = await ctx.newPage();
  const host = page.locator('.product-catalog:visible');
  const search = host.getByPlaceholder('款号 / 款名', { exact: true });
  const row = host.locator('tr.ant-table-row:visible[data-row-key="' + sample.id + '"]');
  const tools = host.locator('.table-btn-block .company-tools:visible');
  const projected = new Set<string>();
  const stored = new Map<string, string>();
  let revision: number | undefined, generation: string | undefined;
  let authenticated = false, explicit = false, opened = false;
  let writes = 0, failed = false, narrowed = 0, shellBlocked = 0, searches = 0, designs = 0, details = 0;
  const response = (endpoint: string) => page.waitForResponse(r => new URL(r.url()).pathname === endpoint
    && r.request().method() === 'GET' && r.status() === 200);

  async function personal(scope: Locator, tableId: number, column: string, title: string) {
    const endpoint = preference + tableId;
    note('open-' + tableId, { tableId, column, title, expected: '已勾选，仅取消' });
    await Promise.all([response(endpoint), scope.locator('button[aria-label="个人列设置"]:visible').click()]);
    const panel = page.locator('.record-panel[aria-label="设置列"]:visible');
    const entry = panel.locator('[data-change-field="visibleKeys"] tr.column-row[data-row-key="' + column + '"]');
    await expect(entry).toContainText(title);
    await expect(entry.locator('input.ant-checkbox-input')).toBeChecked();
    await expect(button(panel, '保存')).toBeEnabled();
    await expect(button(panel, '恢复默认')).toBeEnabled();
    const raw = stored.get(endpoint);
    check(!failed && raw !== undefined, '缺个人列读取回执');
    const rows = raw ? JSON.parse(raw) : [];
    check(Array.isArray(rows), '个人列格式异常');
    const matches = rows.filter(c => c.columnKey === column);
    check(!matches.length || matches.length === 1 && matches[0].showFlag === true, '个人列显示与回执不符');
    await button(panel, '取消').click();
    await panel.waitFor({ state: 'hidden' });
    note('cancel-' + tableId, { tableId, column, stored: matches.length === 1, shown: true, canceled: true });
  }
  async function grid(shown: boolean) {
    await expect(search).toHaveValue(sample.code);
    await expect(row).toBeVisible();
    await expect(host.locator('th.ant-table-cell:visible').filter({ hasText: label })).toHaveCount(Number(shown));
    await expect(row.getByText(value, { exact: true })).toHaveCount(Number(shown));
  }
  async function startDesign() {
    await Promise.all([response(design), button(tools, '公司页面设计').click()]);
    await expect(tools.locator('[aria-label="公司布局操作"]')).toBeVisible();
    await grid(true);
    check(!failed && revision !== undefined, '缺公司布局回执');
  }
  async function settings(checked: boolean, preview = false) {
    await button(tools, '显示与隐藏').click();
    const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('公司显示设置', { exact: true }) });
    await expect(drawer.getByRole('tab', { name: '详情字段' })).toHaveAttribute('aria-selected', 'true');
    const filter = drawer.getByPlaceholder('查找字段', { exact: true });
    if (await filter.isVisible()) await filter.fill(label);
    const detailCheck = drawer.locator('.form-setting:visible').filter({ hasText: label })
      .locator(':scope > label.ant-checkbox-wrapper input.ant-checkbox-input');
    await expect(detailCheck).toBeChecked({ checked });
    if (preview) await detailCheck.uncheck();
    await drawer.getByRole('tab', { name: '列表表头' }).click();
    const listCheck = drawer.locator('.dynamic-heads label:visible').filter({ hasText: label }).locator('input.ant-checkbox-input');
    await expect(listCheck).toBeChecked({ checked });
    if (preview) await listCheck.uncheck();
    await button(drawer, '完成').click();
    await drawer.waitFor({ state: 'hidden' });
    await grid(checked && !preview);
  }
  async function leave(action: '保留修改' | '放弃修改') {
    await button(tools, '退出设计').click();
    const modal = page.locator('.ant-modal-confirm:visible').filter({ hasText: '放弃未发布的布局修改？' });
    await button(modal, action).click();
    await modal.waitFor({ state: 'hidden' });
  }

  try {
    await ctx.route('**/*', async route => {
      const req = route.request(), method = req.method(), url = new URL(req.url());
      const p = url.pathname, q = url.searchParams;
      const axis = keys.find(k => p === '/admin/pageFields/' + axes[k].resource + '/references');
      const direct = explicit;
      try {
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!failed && !writes && !req.redirectedFrom() && !url.username && !url.password
          && req.frame() === page.mainFrame(), '非只读主页面请求');
        if (url.origin === site && method === 'GET' && asset.test(p)) return await route.continue();
        check(url.origin === api && req.headers().origin === site && q.size === new Set(q.keys()).size
          && (method === 'OPTIONS' ? req.headers()['access-control-request-method'] === 'GET'
            : ['xhr', 'fetch'].includes(req.resourceType())), '非开发站读取');
        if (p === '/admin/support/feedback/page' || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)) {
          shellBlocked++;
          return await route.abort('blockedbyclient');
        }
        if (p === list) {
          check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '')
            && [...q.keys()].every(k => ['pageNum', 'pageSize', 'keyword', 'designFlag'].includes(k))
            && (!q.has('designFlag') || ['true', 'false'].includes(q.get('designFlag')!)), '列表条件越界');
          if (!direct && !q.get('keyword')) { q.set('keyword', sample.code); narrowed++; }
          check(q.get('keyword') === sample.code, '非指定款号');
        } else if (axis) {
          check(opened && q.get('view') === 'list' && [...q.keys()].every(k => ['view', 'ids'].includes(k))
            && (!q.get('ids') || q.get('ids') === axes[axis].id), '来源查询越界');
        } else check(!url.search && (reads.has(p) || opened && p === detail), '未授权请求');
        check(authenticated || p === login || p === stamp, '未核实管理员身份');
        const res = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          check(res.ok(), '读取失败');
          if (method === 'GET') {
            const body = await res.json(), data = body.data;
            check(res.status() === 200 && body.code === 0, '读取业务失败');
            if (p === login || p === stamp) {
              const current = p === login ? data.permissionVersion : data;
              check(current && (!generation || generation === current), '权限代次变化');
              generation = current;
              if (p === login) {
                check(data.administratorFlag === true && data.disabledFlag === false, '身份不符');
                authenticated = true;
              }
            } else if (p === list || p === detail) {
              if (p === list) check(data.list.length <= 1 && Number(data.total) === data.list.length, '列表不唯一');
              const record = p === list ? data.list[0] : data;
              if (record || direct || p === detail) check(record?.id === sample.id && record.code === sample.code
                && record.version === sample.version && record.extensions?.[field]?.length === 1
                && record.extensions[field][0] === value, '原款不符');
              if (p === list && direct) searches++;
              if (p === detail) {
                for (const key of keys) {
                  const lines = record[key + 's'];
                  check(lines.length === 1 && lines[0].id === axes[key].row && lines[0][key + 'Id'] === axes[key].id,
                    '款内行或标准档案键不符');
                }
                details++;
              }
            } else if (axis) {
              const ref = axes[axis];
              check(data.rows.length === Number(!!q.get('ids')) && data.columns.some((c: { code: string; label: string }) =>
                c.code === ref.field && c.label === ref.label), '来源列不符');
              if (q.get('ids')) {
                check(data.rows[0].id === ref.id && data.rows[0].values[ref.field] === ref.value, '来源值不符');
                projected.add(axis);
              }
            } else if (p === design || p === schema) {
              const doc = p === design ? data.page : data;
              const fields = doc.fields.map((f: any) => p === design ? f : f.field).filter((f: any) => f.code === field);
              check(Number.isSafeInteger(doc.revision) && (revision === undefined || revision === doc.revision)
                && fields.length === 1 && fields[0].name === label && fields[0].active && fields[0].inList
                && !doc.appearance?.hidden?.includes(field) && !doc.appearance?.formHidden?.includes(field), '公司显示或版本不符');
              revision = doc.revision;
              if (p === design) designs++;
            } else if (p.startsWith(preference)) {
              const raw = data ?? '';
              check(typeof raw === 'string' && (!stored.has(p) || stored.get(p) === raw), '个人偏好发生变化');
              stored.set(p, raw);
            }
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch {
        if (!failed) note('blocked', { method, resource: reads.has(p) || [list, detail].includes(p) || axis ? p : '其他' });
        failed = true;
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    note('before', { code: sample.code, id: sample.id, version: sample.version, field, value,
      scope: '首屏限定款号，阻断反馈和帮助文档，个人列只查看，公司设计只预览和放弃' });
    await page.goto(site + '/#/business/product/item/list', { waitUntil: 'domcontentloaded' });
    await search.waitFor({ timeout: 32_000 });
    await page.waitForLoadState('networkidle');
    await expect.poll(() => !failed && authenticated && revision !== undefined, { timeout: 15000 }).toBe(true);
    stage = 'search';
    await search.fill(sample.code);
    const all = host.locator('.item-stage-switch .ant-radio-button-wrapper:visible').filter({ hasText: /^全\s*部$/ });
    const action = await all.count() && !await all.locator('input:checked').count() ? all : button(host.locator('.query-form'), '查询');
    explicit = true;
    await Promise.all([response(list), action.click()]);
    explicit = false;
    await grid(true);
    check(!failed && searches === 1, '未唯一命中原款');
    note('match', { code: sample.code, version: sample.version, revision, searches });

    stage = 'columns';
    opened = true;
    await Promise.all([response(detail), row.getByText(sample.code, { exact: true }).first().dblclick()]);
    const panel = page.locator('.record-panel:visible:has(.item-editor)');
    await panel.locator('.item-tabs [role=tab]:visible').filter({ hasText: '款色与款码' }).first().click();
    for (const key of ['size', 'color'] as const) {
      const ref = axes[key];
      const area = panel.locator('.variant-detail [data-change-field="' + key + 's"]:visible');
      const heading = area.locator('th:visible').filter({ hasText: ref.label });
      const index = await heading.evaluate(el => (el as HTMLTableCellElement).cellIndex);
      const cell = area.locator('tr.ant-table-row:visible[data-row-key="' + ref.row + '"] td').nth(index);
      await cell.scrollIntoViewIfNeeded();
      await expect(cell).toHaveText(ref.value);
      await expect(cell.locator('input,textarea,select,[contenteditable=true]')).toHaveCount(0);
      check(projected.has(key), '缺标准档案投影');
      await personal(area, key === 'size' ? 31607 : 31606, 'reference.' + key + '.' + ref.resource + '.' + ref.field, ref.label);
      await expect(cell).toHaveText(ref.value);
      note('verified-' + key, { standard: ref.id, line: ref.row, value: ref.value, readOnly: true });
    }
    await button(panel, '返回列表').click();
    await panel.waitFor({ state: 'hidden' });
    opened = false;
    await grid(true);

    stage = 'preview';
    const main = host.locator('.table-setting-block');
    await personal(main, 30008, field, label);
    await startDesign();
    note('hide', { revision, field, list: false, detail: false, publish: false });
    await settings(true, true);
    await leave('保留修改');
    await grid(false);
    await settings(false);
    note('retained', { hidden: true, detailUnchecked: true, next: '放弃修改' });
    stage = 'discard';
    await leave('放弃修改');
    await grid(true);
    await personal(main, 30008, field, label);
    await startDesign();
    await settings(true);
    await button(tools, '退出设计').click();
    await expect(button(tools, '公司页面设计')).toBeVisible();
    await grid(true);
    await page.waitForLoadState('networkidle');
    check(!failed && !writes && designs >= 2 && details === 1 && stored.size === 3, '回读不完整');
    note('restored', { revision, personalUnchanged: true, list: true, detail: true, published: false });
    stage = 'complete';
  } catch (error) {
    note('interrupted', { stage, kind: error instanceof Error ? error.name : 'unknown', lines: error instanceof Error ?
      [...(error.stack ?? '').matchAll(/preferences-view\.spec\.ts:(\d+)/g)].map(x => x[1]) : [] });
    throw Error('个人列与公司布局只读核验失败，阶段 ' + stage);
  } finally {
    await page.close().catch(() => { failed = true; });
    await ctx.close().catch(() => { failed = true; });
    note('end', { authenticated, failed, writes, shellBlocked, narrowed, searches, details, designs, revision });
    writeFileSync(path.join(out, 'preferences-view.json'), JSON.stringify(evidence), { flag: 'wx' });
    check(!failed && !writes, '存在未通过的只读请求或上下文未关闭');
  }
});
