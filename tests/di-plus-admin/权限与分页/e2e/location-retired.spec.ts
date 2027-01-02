import { test, expect, type Locator, type Request } from '@playwright/test';
import { admin, api, site } from './context';

const warehouse = 'DEMO-WMS-WH-01';
const parent = '860724000003401';
const tree = '/admin/basic/warehouse/tree';
const location = '/admin/basic/location/page';
const runtime = '/admin/pageFields/basicLocation/extensions';
const design = '/admin/system/pageDesign/basicLocation';
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const support = /^\/admin\/(?:login(?:\/(?:permission-version|two-factor))?|support\/(?:message\/unread-count|dict\/data\/list|(?:tableColumn|helpDoc\/list)\/\d+))$/;
const fields = /^\/admin\/pageFields\/basic(?:Location|Warehouse)\/(?:extensions|page|references)$/;
const button = (area: Locator, name: string) => area.locator('button:visible').filter({
  hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$'),
});

test('WHRET-211 库位停用列在设计器保留，刷新后不进入业务列表', async ({ browser }, info) => {
  const key = process.env.DI_RETIRED_LOCATION;
  test.skip(!key, '需要已清退库位列的批号后缀、字段编码和终版');
  const match = /^([A-F0-9]{10})\/(ext_[1-9]\d{15,18})\/([1-9]\d*)$/.exec(key || '');
  if (!match || info.retry || info.project.retries || info.config.workers !== 1 ||
      process.env.BASE_URL !== site || process.env.GT_EXECUTE || process.env.DI_ROLE_APPLY) throw Error('只读场景配置不符');
  const label = 'DEMO-货位-' + match[1], code = match[2], revision = Number(match[3]);
  const context = await admin(browser, 1440);
  let stage = 'entry', writes = 0, blocked = 0, errors = 0, finished = 0, previous = 0;
  let unrelated = 0;
  const excluded = new WeakSet<Request>();
  const pending = new Map<Request, { api: string; start: number; replied: boolean }>();
  const log = (stepId: string) => console.log('[TEST_CONTEXT]', JSON.stringify({
    stepId, stage, actor: 'admin', warehouse, label, code, revision, writes, blocked, errors, finished, previous, unrelated,
    pending: [...pending.values()].map(x => ({ api: x.api, replied: x.replied, elapsedMs: Date.now() - x.start })),
  }));
  try {
    const page = await context.newPage();
    const business = (p: string) => [tree, location, design].includes(p) || fields.test(p);
    page.on('pageerror', () => errors++);
    page.on('request', request => {
      if (!['xhr', 'fetch'].includes(request.resourceType())) return;
      const p = new URL(request.url()).pathname;
      pending.set(request, { api: business(p) ? p : 'shell', start: Date.now(), replied: false });
    });
    page.on('response', res => {
      const entry = pending.get(res.request());
      if (entry) {
        entry.replied = true;
        if (res.status() !== 200) errors++;
      }
    });
    page.on('requestfinished', request => { if (pending.delete(request)) finished++; });
    page.on('requestfailed', request => { if (pending.delete(request) && !excluded.has(request)) errors++; });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), p = url.pathname, q = url.searchParams;
      const read = ['GET', 'OPTIONS'].includes(request.method());
      if (!read) writes++;
      if (read && !request.redirectedFrom() && !url.username && !url.password && request.frame() === page.mainFrame()) {
        if (url.origin === site && asset.test(p)) return route.continue();
        if (url.origin === api && q.size === new Set(q.keys()).size) {
          // 库位列表会自动取关联辅料。此项不属于库位字段的验收范围，明确拒绝并单独计数。
          if (p === '/admin/pageFields/materialAccessory/references') {
            excluded.add(request);
            unrelated++;
            return route.abort('blockedbyclient');
          }
          if ((support.test(p) && !url.search) || business(p)) return route.continue();
          if (p === '/admin/support/feedback/page' && q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize')) {
            q.set('startDate', '2000-01-01');
            q.set('endDate', '2000-01-01');
            return route.continue({ url: url.href });
          }
        }
      }
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'blocked', method: request.method(), type: request.resourceType() }));
      blocked++;
      return route.abort('blockedbyclient');
    });
    function response(p: string, accept = (_: URLSearchParams) => true) {
      return page.waitForResponse(res => {
        const url = new URL(res.url());
        return res.request().method() === 'GET' && url.origin === api && url.pathname === p && accept(url.searchParams);
      }, { timeout: 25000 }).then(async res => {
        const payload = await res.json();
        if (res.status() !== 200 || payload.code !== 0) throw Error('业务读取失败');
        return payload.data;
      });
    }
    const main = page.locator('.admin-content:visible').first();
    log('before');
    for (const mode of ['enter', 'reload']) {
      stage = mode;
      previous = pending.size;
      const [identity, schema] = await Promise.all([
        response('/admin/login'), response(runtime), response(tree),
        mode === 'enter' ? page.goto(site + '/#/business/basic/warehouse/list', { waitUntil: 'domcontentloaded' })
          : page.reload({ waitUntil: 'domcontentloaded' }),
      ]);
      if (!identity.administratorFlag || identity.disabledFlag || !identity.permissionVersion) throw Error('管理员身份不符');
      if (schema.revision !== revision || !Array.isArray(schema.fields) || schema.fields.length) throw Error('运行时列不符');
      stage = mode + '-warehouse';
      const pane = main.locator('.warehouse-list:visible');
      await pane.getByPlaceholder('编码 / 名称', { exact: true }).fill(warehouse);
      await Promise.all([response(tree, q => q.get('warehouse') === warehouse), button(pane.locator('.query-form'), '查询').click()]);
      const row = pane.locator('tr.ant-table-row:visible[data-row-key="' + parent + '"]');
      await row.locator('td').filter({ hasText: warehouse }).first().click();
      const content = main.locator('.locations:visible');
      await expect(content.locator('.warehouse-caption:visible')).toContainText(warehouse);
      const [rows] = await Promise.all([
        response(location, q => q.get('warehouseId') === parent && q.get('pageNum') === '1'),
        button(content.locator('form.query-form:visible'), '查询').click(),
      ]);
      if (!rows.list.length || rows.list.some((r: { warehouseId: string }) => r.warehouseId !== parent)) throw Error('父仓归属不符');
      await expect(content.locator('tr.ant-table-row:visible[data-row-key]')).toHaveCount(rows.list.length);
      await expect(content.locator('thead').getByText(label, { exact: true })).toHaveCount(0);
      stage = mode + '-design';
      const tools = content.locator('.company-tools:visible');
      await button(tools, '库位 · 公司页面设计').click();
      const [editor] = await Promise.all([response(design), button(tools, '字段管理').click()]);
      const field = editor.page.fields[0];
      if (editor.page.revision !== revision || editor.page.fields.length !== 1 || field.code !== code ||
          field.name !== label || field.active !== false || editor.page.removed.length) throw Error('停用定义不符');
      const drawer = page.locator('.ant-drawer-content:visible').filter({ hasText: '编辑页面' });
      await drawer.getByPlaceholder('名称 / 类型 / 位置 / 状态').fill(label);
      await drawer.locator('.field-list [role=option]:visible').click();
      await expect(drawer.locator('.design-form button[role=switch]:visible')).toHaveAttribute('aria-checked', 'false');
      await expect.poll(() => pending.size, { timeout: 20000 }).toBe(0);
      expect({ writes, blocked, errors, previous }).toEqual({ writes: 0, blocked: 0, errors: 0, previous: 0 });
      log('verified-' + mode);
    }
  } catch {
    log('paused');
    throw Error('库位只读复验未通过，参见脱敏阶段记录');
  } finally {
    await context.close();
  }
});
