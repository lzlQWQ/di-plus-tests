import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, api, site } from './context';

const address = site + '/#/support/message/list';
const endpoint = '/admin/message/page';
const fragment = '演练';
const negative = '消息接收人反查无命中0102A';
const timeout = 30_000;
const log = (stepId: string, facts: object) =>
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, account: '开发管理员', ...facts }));
type Row = { id: string; name: string; read: boolean };
type Result = { size: number; rows: Row[] };
type Query = { num: number; size?: number; term: string; total: number; used?: boolean; result?: Result };
type Settings = { defaultSize: number; options: number[] };
const digest = (rows: Row[]) => createHash('sha256').update(JSON.stringify(rows.map(r => [r.id, r.read]))).digest('hex');
function check(value: unknown): asserts value {
  if (!value) throw Error('消息分页核对失败');
}

test('MSG-002 消息管理按接收人筛选、翻页、反查并重置', async ({ browser }, info) => {
  test.setTimeout(180_000);
  check(!info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless
    && info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off'
    && !process.env.DEBUG && !process.env.PWDEBUG && !process.env.DI_ROLE_APPLY);
  const ctx = await admin(browser, 1366);
  let step = 'open', denied = '', self = '', reads = 0;
  let settings: Settings | undefined, pending: Query | undefined;
  try {
    const page = await ctx.newPage();
    ctx.on('page', () => { denied = 'popup'; });
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url()), p = u.pathname, q = u.searchParams;
      try {
        check(!denied && req.frame() === page.mainFrame() && !req.redirectedFrom() && !u.username && !u.password
          && !u.hash && !req.postDataBuffer());
        if (u.origin === site && req.method() === 'GET'
          && /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p))
          return await route.continue();
        check(u.origin === api && q.size === new Set(q.keys()).size);
        const feedback = p === '/admin/support/feedback/page';
        check(p === endpoint || feedback || (!u.search && /^\/admin\/(?:login(?:\/permission-version)?|support\/(?:dict\/data\/list|message\/unread-count|tableColumn\/20011|helpDoc\/list\/\d+))$/.test(p)));
        // 跨源预检仅限同一白名单内的 GET。禁止写入消息状态、用户偏好以及其他业务数据。
        if (req.method() === 'OPTIONS') {
          check(req.headers()['access-control-request-method'] === 'GET');
          return await route.continue();
        }
        check(req.method() === 'GET' && ['xhr', 'fetch'].includes(req.resourceType())
          && !Object.keys(req.headers()).some(k => /^(?:x-(?:http-method|method|source|webhook)|proxy-|forwarded$)/i.test(k)));
        const ticket = p === endpoint ? pending : undefined;
        if (p === endpoint) {
          check(ticket && !ticket.used && self && q.get('pageNum') === String(ticket.num)
            && q.size === (ticket.term ? 4 : 2) && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || ''));
          const size = Number(q.get('pageSize'));
          check(size <= 500 && (ticket.size === undefined || ticket.size === size));
          if (ticket.term) check([self, fragment, negative].includes(ticket.term)
            && q.get('headerFilters[0].field') === 'receiverUserName' && q.get('headerFilters[0].value') === ticket.term);
          ticket.used = true;
        } else if (feedback) {
          check(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || ''));
          q.set('startDate', '2000-01-01');
          q.set('endDate', '2000-01-01');
        }
        const response = await route.fetch({ url: u.href, maxRetries: 0, maxRedirects: 0, timeout: 25_000 });
        try {
          check(response.status() === 200);
          const raw = response.headers()['x-page-settings'];
          if (raw) {
            const config: Settings = JSON.parse(raw);
            check(Array.isArray(config.options) && config.options.includes(config.defaultSize)
              && config.options.every(n => Number.isInteger(n) && n >= 1 && n <= 500)
              && (!settings || JSON.stringify(settings) === JSON.stringify(config)));
            settings = config;
          }
          const { code, data } = await response.json();
          check(code === 0);
          if (p === '/admin/login') {
            check(String(data.id) === '1' && data.administratorFlag === true && data.disabledFlag === false
              && typeof data.realName === 'string' && data.realName.trim() === data.realName && data.realName.length > 0
              && (!self || self === data.realName));
            self = data.realName;
          } else if (feedback) check(Number(data.total) === 0 && data.list.length === 0);
          if (ticket) {
            const size = Number(q.get('pageSize'));
            check(pending === ticket && settings && size === (ticket.size ?? settings.defaultSize)
              && settings.options.includes(size) && Number(data.pageNum) === ticket.num && Number(data.pageSize) === size
              && Number(data.total) === ticket.total && Number(data.pages) === Math.ceil(ticket.total / size)
              && data.list.length === Math.min(size, ticket.total - (ticket.num - 1) * size));
            // 只保留分页核对所需的主键、接收人及已读标记。原生响应不改写，不打印正文或个人姓名。
            const rows: Row[] = data.list.map((r: Record<string, unknown>) => {
              check(typeof r.id === 'string' && /^[1-9]\d{0,18}$/.test(r.id) && typeof r.readFlag === 'boolean'
                && !Object.hasOwn(r, 'receiverUserId') && (r.receiverUserName == null || typeof r.receiverUserName === 'string'));
              if (ticket.term) check(r.receiverUserType === 1 && typeof r.receiverUserName === 'string' && r.receiverUserName.includes(ticket.term));
              return { id: r.id, name: r.receiverUserName ?? '', read: r.readFlag };
            });
            await route.fulfill({ response });
            ticket.result = { rows, size };
            reads++;
          } else await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        denied ||= req.method() + ' ' + (u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'other');
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

    const header = page.locator('button.record-filter[aria-label="筛选接收人"]:visible');
    const pager = page.locator('.query-table-page:visible .ant-pagination');
    const rows = page.locator('tbody tr.ant-table-row:visible[data-row-key]');
    async function query(label: string, ticket: Query, trigger: () => Promise<unknown>): Promise<Result> {
      check(!denied && !pending);
      step = label;
      pending = ticket;
      await trigger();
      await expect.poll(() => !!denied || !!ticket.result, { timeout }).toBe(true);
      check(!denied && ticket.result && page.url() === address);
      pending = undefined;
      const result = ticket.result;
      await expect(header).toBeEnabled({ timeout });
      await expect(pager.locator('.ant-pagination-total-text')).toHaveText('共' + ticket.total + '条');
      if (ticket.total) await expect(pager.locator('.ant-pagination-item-active')).toHaveText(String(ticket.num));
      check((await header.getAttribute('title')) === (ticket.term || '筛选接收人'));
      await expect(rows).toHaveCount(result.rows.length);
      const column = await header.evaluate(el => (el.closest('th') as HTMLTableCellElement).cellIndex);
      const visible = await rows.evaluateAll((items, index) => items.map(tr => ({
        id: tr.getAttribute('data-row-key'), name: (tr as HTMLTableRowElement).cells[index]?.textContent?.trim(),
      })), column);
      check(visible.every((r, i) => r.id === result.rows[i].id && (result.rows[i].name
        ? r.name === result.rows[i].name : r.name === '' || r.name === '—')));
      log(step, { page: ticket.num, size: result.size, filtered: !!ticket.term, total: ticket.total,
        rows: result.rows.length, http: 200, code: 0, idReadDigest: digest(result.rows) });
      return result;
    }

    let first = await query('initial', { num: 1, term: '', total: 45 }, () => page.goto(address, { waitUntil: 'domcontentloaded' }));
    const available = (): Settings => { check(settings); return settings; };
    const { defaultSize, options } = available();
    const size = Math.max(...options.filter(n => n < 22));
    check(size > 0);
    if (size !== defaultSize) {
      await pager.locator('.ant-pagination-options-size-changer .ant-select-selector').click();
      const option = page.locator('.ant-select-dropdown:visible .ant-select-item-option-content')
        .filter({ hasText: new RegExp('^\\s*' + size + '\\s*条\\s*/\\s*页\\s*$') });
      first = await query('page-size', { num: 1, size, term: '', total: 45 }, () => option.click());
    }
    const turn = (num: number) => pager.locator('.ant-pagination-item-' + num + ' a').click();
    async function collect(start: Result, term: string, total: number) {
      const collected = [...start.rows];
      for (let num = 2; num <= Math.ceil(total / size); num++) {
        const entry = await query(term ? 'recipient-next' : 'all-next', { num, size, term, total }, () => turn(num));
        collected.push(...entry.rows);
      }
      check(collected.length === total && new Set(collected.map(r => r.id)).size === total);
      return collected;
    }
    const all = await collect(first, '', 45);
    const expected = all.filter(r => r.name.includes(fragment));
    const personal = all.filter(r => r.name === self);
    check(expected.length === 22 && personal.length === 14 && !all.some(r => r.name.includes(negative)));
    async function filter(label: string, term: string, total: number) {
      await header.click();
      const form = page.locator('form.record-filter-form:visible');
      const input = form.locator('input[aria-label="筛选接收人"]');
      if (term) await input.fill(term);
      const submit = form.getByRole('button', { name: term ? /^筛\s*选$/ : /^重\s*置$/ });
      return query(label, { num: 1, size, term, total }, () => submit.click());
    }
    const own = await filter('own', self, 14);
    check(digest(own.rows) === digest(personal.slice(0, size)));
    const hit = await filter('recipient', fragment, 22);
    const filtered = await collect(hit, fragment, 22);
    check(digest(filtered) === digest(expected));
    const back = await query('recipient-back', { num: 1, size, term: fragment, total: 22 }, () => turn(1));
    check(digest(back.rows) === digest(hit.rows));
    await filter('negative', negative, 0);
    const reset = await filter('reset', '', 45);
    check(digest(reset.rows) === digest(first.rows) && !denied);
    log('MSG-002', { defaultSize, size, all: all.length, matched: filtered.length, pages: Math.ceil(22 / size),
      negative: 0, reset: 45, idReadDigest: digest(filtered), reads, writes: 0 });
  } catch {
    throw Error('MSG-002 接收人分页核对未通过，步骤 ' + step + (denied ? '，拦截 ' + denied : ''));
  } finally {
    await ctx.close();
  }
});
