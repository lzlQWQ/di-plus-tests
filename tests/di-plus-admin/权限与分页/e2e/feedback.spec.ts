import { expect, test } from '@playwright/test';
import { admin, api, site } from './context';

const query = '春季样衣工艺说明需补充领口尺寸及袖长调整后复核结果';
const endpoint = '/admin/support/feedback/page';
const log = (stepId: string, facts: object) =>
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, account: '开发管理员', ...facts }));

test('FB-001 意见反馈按创建人或内容搜索，服务端分页和输入边界', async ({ browser }) => {
  const width = Number(process.env.DI_WIDTH ?? 1366);
  expect([1366, 1024, 390]).toContain(width);
  expect(query).toHaveLength(25);
  const ctx = await admin(browser, width);
  const denied: string[] = [];
  try {
    await ctx.route('**/*', async route => {
      const request = route.request();
      const u = new URL(request.url());
      if (request.method() === 'GET' && u.origin === site && !u.pathname.startsWith('/admin/')) {
        return route.continue();
      }
      if (u.origin === api && ['GET', 'OPTIONS'].includes(request.method())) {
        if (/^\/admin\/(login(\/permission-version)?|support\/(dict\/data\/list|message\/unread-count|tableColumn\/31163|helpDoc\/list\/16))$/.test(u.pathname)) {
          return route.continue();
        }
        if (u.pathname === endpoint) {
          const term = u.searchParams.get('searchWord');
          if (!term) {
            // 表格和侧栏的首载及重置仅允许已核实为空的日期，关键词请求原样送达。
            u.searchParams.set('startDate', '2000-01-01');
            u.searchParams.set('endDate', '2000-01-01');
            return route.continue({ url: u.href });
          }
          if (term === query || term === query + '。') return route.continue();
        }
      }
      denied.push(request.method() + ' ' + (u.origin === api ? u.pathname.replace(/\d+/g, '#') : 'outside'));
      return route.abort();
    });
    const page = await ctx.newPage();
    let settings: { defaultSize: number; options: number[] } | undefined;
    page.on('response', response => {
      const raw = response.headers()['x-page-settings'];
      if (raw) settings = JSON.parse(raw);
    });
    log('open', { width, dateLimit: '2000-01-01', expected: '已授权列表，首载零条' });
    await page.goto(site + '/#/support/feedback/list');
    const input = page.getByPlaceholder('反馈内容/创建人', { exact: true });
    await expect(input).toBeVisible({ timeout: 30_000 });
    const footer = page.locator('.query-table-page:visible .ant-pagination-total-text');
    await expect(footer).toHaveText('共0条');
    log('ready', { settings, denied, nameColumn: await page.getByText('反馈人', { exact: true }).isVisible() });
    expect(settings?.options).toContain(settings?.defaultSize);
    const search = async (step: string, term: string, valid: boolean) => {
      log(step, { term, length: term.length, expected: valid ? '业务成功，零命中' : '拒绝超长关键词' });
      await input.fill(term);
      const waiting = page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === endpoint && r.request().method() === 'GET' && url.searchParams.get('searchWord') === term;
      });
      if (valid) await page.locator('form').filter({ has: input }).getByRole('button', { name: /查\s*询/ }).click();
      else await input.press('Enter');
      const response = await waiting;
      const params = new URL(response.url()).searchParams;
      const body = await response.json();
      log(step + '-result', { http: response.status(), code: body.code, page: params.get('pageNum'),
        size: params.get('pageSize'), total: body.data?.total, rows: body.data?.list?.length });
      expect(params.get('pageNum')).toBe('1');
      expect(Number(params.get('pageSize'))).toBe(settings?.defaultSize);
      expect(response.status()).toBe(200);
      expect(body.code).toBe(valid ? 0 : 30001);
      if (valid) {
        expect(Number(body.data.total)).toBe(0);
        expect(body.data.list.length).toBe(0);
        await expect(footer).toHaveText('共0条');
      }
    };
    await search('limit', query, true);
    await search('too-long', query + '。', false);
    await expect(input).toHaveValue(query + '。');
    const reset = page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'GET'
      && !new URL(r.url()).searchParams.has('searchWord'));
    await page.locator('form').filter({ has: input }).getByRole('button', { name: /重\s*置/ }).click();
    const result = await (await reset).json();
    expect(result.code).toBe(0);
    expect(Number(result.data.total)).toBe(0);
    await expect(input).toHaveValue('');
    await expect(footer).toHaveText('共0条');
    expect(denied).toEqual([]);
    log('reset', { total: 0, keywordCleared: true });
  } finally {
    log('close', { denied, width });
    await ctx.close();
  }
});
