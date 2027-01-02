import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, site, api } from './context';

const endpoint = '/admin/support/feedback/page';
const address = site + '/#/support/feedback/list';
const negative = 'DEMO-FB-0102-ZERO';
const expectedIdDigest = '81b843513810816aca8485f3240e3e77708a5184b6548019e299c9df0e78116e';
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('反馈分页核对失败');
}

test('FB-002 反馈按历史创建人命中、反查空集与重置', async ({ browser }, info) => {
  check(!info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless
    && info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off'
    && !process.env.DEBUG && !process.env.PWDEBUG && !process.env.DI_ROLE_APPLY);
  const ctx = await admin(browser, 1366);
  let phase = 'open', blocked = false, name = '', size = 0, count = 0;
  let ticket: { term: string; sent: boolean } | undefined;
  try {
    const page = await ctx.newPage();
    ctx.on('page', () => { blocked = true; });
    await ctx.route('**/*', async route => {
      try {
        const req = route.request(), u = new URL(req.url()), q = u.searchParams;
        check(!blocked && !req.redirectedFrom() && req.frame() === page.mainFrame() && !req.postDataBuffer()
          && !u.username && !u.password && !req.headers()['x-http-method-override']);
        if (u.origin === site && req.method() === 'GET' &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(u.pathname))
          return await route.continue();
        check(u.origin === api && (u.pathname === endpoint || (!u.search &&
          /^\/admin\/(login(\/permission-version)?|support\/(dict\/data\/list|message\/unread-count|tableColumn\/31163|helpDoc\/list\/16))$/.test(u.pathname))));
        if (req.method() === 'OPTIONS') {
          check(req.headers()['access-control-request-method'] === 'GET');
          return await route.continue();
        }
        check(req.method() === 'GET' && ['xhr', 'fetch'].includes(req.resourceType()));
        if (u.pathname === endpoint) {
          check(ticket && (!ticket.sent || (phase === 'FB-002-open' && count === 1)) && q.size === (ticket.term ? 3 : 2) && q.get('pageNum') === '1'
            && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') && (q.get('searchWord') ?? '') === ticket.term);
          ticket.sent = true;
          count++;
        }
        return await route.continue();
      } catch {
        if (!blocked) {
          const u = new URL(route.request().url());
          const path = u.origin === api && /^\/admin\/[\w/-]+$/.test(u.pathname) ? u.pathname.replace(/\d+/g, '#') : 'other';
          console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'FB-002-block', path, count, keys: u.searchParams.size }));
        }
        blocked = true;
        await route.abort().catch(() => {});
      }
    });
    const input = page.getByPlaceholder('反馈内容/创建人', { exact: true });
    const form = page.locator('form').filter({ has: input });
    const footer = page.locator('.query-table-page:visible .ant-pagination-total-text');
    async function query(label: string, term: string, total: number, action: () => Promise<unknown>) {
      phase = label;
      ticket = { term, sent: false };
      // 侧栏和列表首载各查询一次，须等两条真实响应均返回。
      let seen = 0;
      const [res] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === endpoint
        && r.request().method() === 'GET' && r.status() === 200 && ++seen === (label === 'FB-002-open' ? 2 : 1),
      { timeout: 25_000 }), action()]);
      check(!blocked && ticket.sent && res.status() === 200 && page.url() === address);
      ticket = undefined;
      const { code, data } = await res.json();
      size ||= Number(new URL(res.url()).searchParams.get('pageSize'));
      check(code === 0 && Number(data.total) === total && data.list.length === total
        && Number(data.pageNum) === 1 && Number(data.pageSize) === size);
      await expect(input).toHaveValue(term);
      await expect(footer).toHaveText('共' + total + '条');
      const rows = page.locator('tr.ant-table-row:visible[data-row-key]');
      await expect(rows).toHaveCount(total);
      if (total) {
        const r = data.list[0];
        check(createHash('sha256').update(String(r.id)).digest('hex') === expectedIdDigest && (!r.feedbackAttachment || (Array.isArray(r.feedbackAttachment) && !r.feedbackAttachment.length))
          && typeof r.userName === 'string' && r.userName.trim() && r.userName.length <= 25
          && r.feedbackContent.trim() && !r.feedbackContent.includes(r.userName) && (!name || name === r.userName));
        name = r.userName;
        await expect(rows).toHaveAttribute('data-row-key', String(r.id));
        await expect(rows.getByText(name, { exact: true })).toBeVisible();
      }
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: label, actor: '开发管理员', http: 200, code, size, total }));
    }
    await query('FB-002-open', '', 1, () => page.goto(address, { waitUntil: 'domcontentloaded' }));
    for (const term of [name, negative]) {
      await input.fill(term);
      await query(term === name ? 'FB-002-name' : 'FB-002-miss', term, term === name ? 1 : 0,
        () => form.getByRole('button', { name: /查\s*询/ }).click());
    }
    await query('FB-002-reset', '', 1, () => form.getByRole('button', { name: /重\s*置/ }).click());
    check(!blocked && count === 5);
  } catch (err) {
    const line = err instanceof Error ? err.stack?.match(/feedback-name\.spec\.ts:(\d+):/)?.[1] : '';
    throw Error('行 ' + line + ' FB-002 检查未通过，步骤 ' + phase + (blocked ? '，请求被拦截' : ''));
  } finally {
    await ctx.close();
  }
});
