import { expect, test } from '@playwright/test';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

// 原演练 material-qa/live30/hr/hr.md：派给本人的任务已经完成。只读，不再发起派单与通知。
const task = 'OT2612300822326244', production = 'MO2612300822034377';
const key = '2138068180298366977', order = '2138068063851905026';
const list = '/admin/order/task/page', fields = '/admin/pageFields/orderTask/extensions';
const staff = 'person_assigneeId', target = site + '/#/business/tasks/list';
const boot = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/31000']);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('本人筛选前置或演练任务不符');
}

test('SF-060 订单任务本人、本人键及交集', async ({ browser }, info) => {
  const width = Number(process.env.DI_WIDTH || 1366);
  check(!info.retry && info.config.workers === 1 && !info.project.retries && process.env.TEST_RUN_DIR);
  check([1366, 1024, 390].includes(width) && process.env.DI_SELF_READ === task);
  scenarioRunDir(path.resolve(__dirname, '..'));
  const ctx = await admin(browser, width), page = await ctx.newPage();
  const root = page.locator('section.task-list:visible'), form = root.locator('form.query-form');
  const row = root.locator('tr[data-row-key="' + key + '"]:visible');
  const more = form.locator('button[aria-expanded]').filter({ hasText: '动态筛选' });
  const num = form.getByPlaceholder('任务单号', { exact: true });
  let blocked = '', owner = '', name = '', perm = '', stage = 'open';
  let visits = 0, schemas = 0, writes = 0, narrowed = 0;
  let selected: string[] = [], needle = '';
  function note(stepId: string, facts: object = {}) {
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, width, account: '开发管理员本人', task, production,
      stage, visits, schemas, writes, narrowed, ...facts }));
  }
  try {
    page.on('pageerror', () => { blocked ||= 'page'; });
    page.on('download', () => { blocked ||= 'download'; });
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url()), p = u.pathname, q = u.searchParams;
      const method = req.method();
      try {
        check(!blocked && !req.redirectedFrom() && !u.username && !u.password && req.frame() === page.mainFrame());
        if (method === 'GET' && u.origin === site &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p)) {
          return await route.continue();
        }
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!writes && u.origin === api && q.size === new Set(q.keys()).size);
        const pending = q.has('overdue');
        if (p === list) {
          check(owner && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || ''));
          check([...q.keys()].every(k => ['pageNum', 'pageSize', 'mine', 'overdue', 'extensionFilter', 'number'].includes(k)));
          if (pending) {
            check(q.get('overdue') === 'true' && q.get('mine') === 'true' && q.size === 4);
          } else {
            check(!q.has('mine') && (q.get('number') || '') === needle);
            if (selected.length) {
              const parsed = JSON.parse(q.get('extensionFilter') || '{}'), ids = parsed[staff];
              check(Object.keys(parsed).length === 1 && Array.isArray(ids) &&
                JSON.stringify([...ids].sort()) === JSON.stringify([...selected].sort()));
            } else check(!q.has('extensionFilter'));
            // 首屏和重置原生不带单号，送出前仅补本批任务限定，点击查询时始终核实页面填写的原始单号。
            if (!needle) {
              q.set('number', task);
              if (method === 'GET') narrowed++;
            }
          }
        } else if (/^\/admin\/pageFields\/(stock[A-Za-z]+|productionOrder|materialPlan|basicWarehouse)\/extensions$/.test(p)) {
          check(!q.size);
          note('peripheral-denied', { path: p });
          return await route.abort('blockedbyclient');
        } else if (p === '/admin/order/task/options') {
          check(owner && (!q.size || q.size === 1 && q.get('keyword') === ''));
          q.set('keyword', production);
        } else if (p === '/admin/support/feedback/page') {
          check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'));
          q.set('startDate', '2000-01-02');
          q.set('endDate', '2000-01-01');
        } else if (/^\/admin\/pageFields\/(productionOrder|basicWarehouse)\/references$/.test(p)) {
          check(owner && q.get('view') === 'list' && (!q.has('ids') || q.get('ids') === order) &&
            [...q.keys()].every(k => k === 'view' || k === 'ids'));
        } else check(!q.size && (boot.has(p) || p === fields || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
        const res = await route.fetch({ url: u.href, maxRedirects: 0, maxRetries: 0 });
        try {
          check(res.ok());
          if (method === 'GET') {
            const body = await res.json(), data = body.data;
            check(body.code === 0);
            if (p === '/admin/login') {
              check(data.id === '1' && data.administratorFlag && !data.disabledFlag && data.permissionVersion != null);
              owner = data.id;
              check(!perm || perm === String(data.permissionVersion));
              perm = String(data.permissionVersion);
            } else if (p === '/admin/order/task/options') {
              check(Array.isArray(data) && data.every(item => item.id === order && item.orderNo === production));
            } else if (p === fields) {
              const found = data.staffFilters.filter((x: any) => x.field.code === staff);
              check(found.length === 1 && found[0].field.name === '责任人' && found[0].field.searchable);
              const self = found[0].options.filter((x: any) => x.id === owner);
              check(self.length === 1 && self[0].label && found[0].options.filter((x: any) => x.label === self[0].label).length === 1);
              name = self[0].label;
              schemas++;
            } else if (p === list || p === '/admin/support/feedback/page') {
              const count = Number(p === list && !pending && (!needle || needle === task));
              check(data.list.length === count && Number(data.total) === count);
              if (count) {
                const r = data.list[0];
                check(r.id === key && r.number === task && r.productionId === order && r.productionNo === production &&
                  r.assigneeId === owner && r.assigneeName && r.status === 'COMPLETED' && r.version === 2);
              }
              if (p === list && !pending) visits++;
            }
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch {
        if (!page.isClosed()) blocked ||= u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'resource';
        await route.abort().catch(() => {});
      }
    });
    async function verify(count: number) {
      await page.waitForLoadState('networkidle');
      check(!blocked && owner && name && schemas && ctx.pages().length === 1 && page.url() === target);
      await expect(root.locator('tr.ant-table-row:visible')).toHaveCount(count);
      if (count) {
        const text = await row.innerText();
        check(text.includes(task) && text.includes(production) && text.includes(name) && text.includes('已完成'));
      } else await expect(root.getByText('暂无符合条件的订单任务')).toBeVisible();
      check(!blocked);
      note('verified', { count, row: count ? key : null });
    }
    async function submit(reset = false) {
      const before = visits;
      note('before', { number: needle, choices: selected.map(x => x === '@me' ? '本人' : '登录姓名') });
      const button = form.locator('button:visible').filter({ hasText: reset ? /^\s*重\s*置\s*$/ : /^\s*查\s*询\s*$/ });
      await Promise.all([
        page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === list &&
          !new URL(r.url()).searchParams.has('overdue'), { timeout: 13000 }),
        button.click(),
      ]);
      await verify(Number(!needle || needle === task));
      check(visits === before + 1);
      if (reset) {
        await expect(num).toHaveValue('');
        check(!(await more.innerText()).includes('（'));
      } else check((await more.innerText()).includes('（1）'));
    }
    note('start');
    await page.goto(target, { waitUntil: 'domcontentloaded' });
    await more.waitFor({ state: 'visible' });
    await verify(1);
    for (const kind of ['self', 'explicit', 'both']) {
      stage = kind;
      if (await more.getAttribute('aria-expanded') === 'false') await more.click();
      const select = form.locator('.extra-filters:visible .ant-form-item:visible')
        .filter({ has: page.locator('.ant-form-item-label label').filter({ hasText: '责任人' }) }).locator('.ant-select:visible');
      await select.locator('.ant-select-selector').click();
      const dd = page.locator('.ant-select-dropdown:visible');
      selected = kind === 'both' ? ['@me', owner] : [kind === 'self' ? '@me' : owner];
      for (const value of selected) {
        const label = value === '@me' ? '本人' : name;
        await dd.getByText(label, { exact: true }).click();
      }
      if (await dd.isVisible()) await select.locator('input[role=combobox]').press('Escape');
      check(!(await select.innerText()).includes('@me'));
      needle = task;
      await num.fill(needle);
      await submit();
      if (kind === 'both') {
        stage = 'intersection';
        needle = 'OT0000000000000000';
        await num.fill(needle);
        await submit();
      }
      stage = 'reset-' + kind;
      selected = [];
      needle = '';
      await submit(true);
    }
    check(!blocked && !writes);
    note('completed');
  } catch {
    note('blocked', { blocked });
    throw Error('订单任务本人筛选未完成，阶段 ' + stage + ' ' + blocked);
  } finally { await ctx.close(); }
});
