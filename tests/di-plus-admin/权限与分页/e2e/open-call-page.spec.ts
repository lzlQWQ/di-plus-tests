import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, api, site } from './context';

const address = site + '/#/system/openapi/list';
const calls = '/admin/open-platform/calls';
const baseline = 4198;
const miss = '开放调用执行人反查无命中0102A';
const columns = new Set(['id', 'appId', 'requestId', 'route', 'actor', 'delegated', 'code', 'status', 'duration', 'success', 'created']);
type Row = { id: string; actor?: string | null };
type Query = { num: number; term: string; size?: number; total?: number; used?: boolean };
const sha = (input: string) => createHash('sha256').update(input).digest('hex');
const lines = (e: unknown) => e instanceof Error
  ? [...(e.stack || '').matchAll(/open-call-page\.spec\.ts:(\d+):\d+/g)].slice(0, 4).map(m => Number(m[1])).join(',') : '';
function check(value: unknown): asserts value {
  if (!value) throw Error('开放调用分页核对失败');
}

test('OC-004 开放调用记录按执行人姓名表头筛选、跨页核对、反查与重置', async ({ browser }, info) => {
  test.setTimeout(180_000);
  check(!info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless
    && info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && !process.env.PWDEBUG && !process.env.DEBUG && !process.env.NODE_DEBUG && !process.env.DI_ROLE_APPLY);
  const ctx = await admin(browser, 1366);
  let step = 'entry', denied = '', apps = 0, feedback = 0, verified = false;
  let pending: Query | undefined;
  const summary: object[] = [];
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    ctx.on('page', () => { denied = 'popup'; });
    await ctx.route('**/*', async route => {
      try {
        const req = route.request(), u = new URL(req.url()), p = u.pathname, q = u.searchParams;
        check(!denied && req.frame() === page.mainFrame() && !req.redirectedFrom() && !u.username && !u.password
          && !u.hash && !req.postDataBuffer());
        if (u.origin === site && req.method() === 'GET'
          && /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p))
          return await route.continue();
        check(u.origin === api && q.size === new Set(q.keys()).size);
        const preflight = req.method() === 'OPTIONS';
        check(preflight ? req.headers()['access-control-request-method'] === 'GET'
          : req.method() === 'GET' && ['xhr', 'fetch'].includes(req.resourceType()));
        // 管理员默认打开应用页。把该页和侧栏的附带请求截停，不合成空列表，不接触应用或反馈记录。
        if (p === '/admin/open-platform/apps' && !u.search) {
          apps++;
          return await route.abort('blockedbyclient');
        }
        if (p === '/admin/support/feedback/page') {
          feedback++;
          return await route.abort('blockedbyclient');
        }
        if (p === calls) {
          const ticket = pending;
          check(verified && ticket && !ticket.used && q.get('pageNum') === String(ticket.num)
            && q.size === (ticket.term ? 4 : 2) && /^(?:[1-9]\d?|100)$/.test(q.get('pageSize') || ''));
          if (ticket.size != null) check(q.get('pageSize') === String(ticket.size));
          if (ticket.term) check(q.get('headerFilters[0].field') === 'actor' && q.get('headerFilters[0].value') === ticket.term);
          if (!preflight) ticket.used = true;
        } else {
          check(!u.search && /^\/admin\/(?:login(?:\/permission-version)?|support\/(?:dict\/data\/list|message\/unread-count|tableColumn\/3116[78]|helpDoc\/list\/1212))$/.test(p));
        }
        await route.continue();
      } catch (e) {
        denied ||= lines(e) || 'route';
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

    const [login] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && r.url() === api + '/admin/login'),
      page.goto(address, { waitUntil: 'domcontentloaded' }),
    ]);
    const { code, data } = await login.json();
    check(login.status() === 200 && code === 0 && data.administratorFlag === true && data.disabledFlag === false
      && data.permissionVersion && Array.isArray(data.menuList)
      && data.menuList.some((m: { webPerms: string }) => m.webPerms === 'open:app:logs')
      && sha(JSON.stringify(['user', ['id'], [['integer', data.id]]])) === '97c633bb2fa8558300f61b3cec2d133c37819ac91695f8749b0776c52628ff36');
    verified = true;
    const hub = page.locator('section.hub:visible');
    const pager = hub.locator('.query-table-page .ant-pagination');
    const header = hub.locator('button.record-filter[aria-label="筛选执行人"]:visible');
    const rows = hub.locator('tbody tr.ant-table-row:visible[data-row-key]');
    async function query(label: string, ticket: Query, trigger: () => Promise<unknown>) {
      step = label;
      check(!denied && !pending);
      pending = ticket;
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'GET' && r.url().startsWith(api + calls + '?')),
        trigger(),
      ]);
      check(!denied && ticket.used && response.status() === 200 && page.url() === address);
      pending = undefined;
      const size = Number(new URL(response.url()).searchParams.get('pageSize'));
      const body = await response.json(), result = body.data, total = Number(result.total);
      const list: Row[] = result.list;
      check(body.code === 0 && Number.isSafeInteger(total) && total >= 0 && total <= baseline
        && (ticket.total == null || total === ticket.total) && Number(result.pageNum) === ticket.num
        && Number(result.pageSize) === size && Number(result.pages) === Math.ceil(total / size)
        && Array.isArray(list) && list.length === Math.min(size, total - (ticket.num - 1) * size));
      check(list.every(r => Object.keys(r).every(k => columns.has(k)) && typeof r.id === 'string' && /^\d+$/.test(r.id)
        && (r.actor == null || typeof r.actor === 'string') && (!ticket.term || r.actor?.includes(ticket.term))));
      const ids = list.map(r => r.id);
      check(new Set(ids).size === ids.length);
      await header.waitFor();
      // 网络完成不代表 Vue 已替换旧页。同长度翻页也要等到每个行键及执行人单元格一致。
      await expect.poll(async () => {
        if (await hub.locator('.ant-spin-spinning').count()) return false;
        const col = await header.evaluate(b => (b.closest('th') as HTMLTableCellElement).cellIndex);
        const visible = await rows.evaluateAll((trs, index) => trs.map(tr => ({
          id: tr.getAttribute('data-row-key'), name: (tr as HTMLTableRowElement).cells[index]?.textContent?.trim(),
        })), col);
        return visible.length === list.length && visible.every((v, i) => v.id === list[i].id && v.name === (list[i].actor ?? '—').trim());
      }, { timeout: 8_000 }).toBe(true);
      check(await header.getAttribute('title') === (ticket.term || '筛选执行人')
        && (await pager.locator('.ant-pagination-total-text').innerText()) === '共' + total + '条');
      if (total) check(await pager.locator('.ant-pagination-item-active').innerText() === String(ticket.num));
      else check(await hub.locator('.ant-table-placeholder').isVisible());
      const digest = sha(JSON.stringify(ids));
      summary.push({ step: label, page: ticket.num, size, total, rows: list.length, idDigest: digest });
      return { size, total, ids, digest, names: list.map(r => r.actor?.trim() || '') };
    }

    const initial = await query('initial', { num: 1, term: '', total: baseline },
      () => hub.getByRole('tab', { name: '调用日志', exact: true }).click());
    // 首屏两个执行人各不足一页。按独立只读汇总，从第 14 页首行取跨页样本。
    check(initial.size === 20);
    const source = await query('jump', { num: 14, term: '', size: initial.size, total: baseline }, async () => {
      const input = pager.locator('.ant-pagination-options-quick-jumper input');
      await input.fill('14');
      await input.press('Enter');
    });
    const term = source.names[0];
    check(term && term.length <= 120 && !/[\r\n]/.test(term));
    const { size } = initial;
    async function filter(label: string, value: string, total?: number) {
      step = label;
      await header.click();
      const form = page.locator('form.record-filter-form:visible');
      const input = form.locator('input[aria-label="筛选执行人"]');
      await input.click();
      await input.press('Control+a');
      await page.keyboard.insertText(value);
      check(await input.inputValue() === value);
      return query(label, { num: 1, size, term: value, total }, () => form.getByRole('button', { name: /^筛\s*选$/ }).click());
    }
    const first = await filter('actor', term);
    check(first.total === 420);
    const turn = (num: number) => query('actor-page-' + num, { num, size, term, total: first.total },
      () => pager.locator('.ant-pagination-item-' + num + ' a').click());
    const seen = new Set(first.ids);
    for (const n of new Set([2, Math.ceil(first.total / size)])) {
      const next = await turn(n);
      for (const id of next.ids) {
        check(!seen.has(id));
        seen.add(id);
      }
    }
    check((await turn(1)).digest === first.digest);
    await filter('empty', miss, 0);
    const reset = await query('reset', { num: 1, term: '', size, total: baseline },
      () => hub.locator('.log-actions').getByRole('button', { name: /^重\s*置$/ }).click());
    check(reset.digest === initial.digest && apps > 0 && !denied);
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'OC-004', account: '开发管理员', width: 1366,
      pages: summary, distinctSampleRows: seen.size, blockedApps: apps, blockedFeedback: feedback, writes: 0 }));
  } catch (e) {
    // 禁止输出原始异常，Playwright 的定位器、网络错误及调用栈可能带入实名和请求内容。
    throw Error('OC-004 未通过，步骤 ' + step + '，行 ' + (lines(e) || '-') + '，拦截 ' + (denied || '-'));
  } finally {
    await ctx.close();
  }
});
