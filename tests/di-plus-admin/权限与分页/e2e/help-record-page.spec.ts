import { expect, test, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, api, site } from './context';

const address = site + '/#/support/help-doc/management/list';
const help = '/admin/support/helpDoc';
const list = help + '/page';
const records = '/admin/support/helpDoc/user/record';
const feedback = '/admin/support/feedback/page';
const metadata = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/20008', help + '/list/19', help + '/catalog', '/admin/menu/list']);
const actorHash = '97C633BB2FA8558300F61B3CEC2D133C37819AC91695F8749B0776C52628FF36';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const note = (stepId: string, facts: object) => console.log('[TEST_CONTEXT]', JSON.stringify({
  stepId: 'HD-004-' + stepId, actor: '原开发管理员本人', scope: '管理详情阅读记录页签', ...facts,
}));
function check(value: unknown): asserts value {
  if (!value) throw Error('核对条件不符');
}

function sourceLines(error: unknown) {
  if (!(error instanceof Error)) return [];
  return [...(error.stack ?? '').matchAll(/help-record-page\.spec\.ts:(\d+):\d+/g)].map(m => Number(m[1])).slice(0, 3);
}
const button = (scope: Locator, text: string) => scope.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...text].join('\\s*') + '\\s*$') });
const timeout = 25_000;

// 只允许管理端原详情。用户阅读入口即使是 GET 也会写入阅读计数。
test('HD-004 帮助文档管理详情阅读记录页签按姓名及表头筛选', async ({ browser }, info) => {
  const use = info.project.use;
  const helpDocId = process.env.DI_HELP_DOC_ID;
  check(validId(helpDocId) && !info.retry && !info.project.retries && info.config.workers === 1 &&
    use.headless && use.screenshot === 'off' && use.video === 'off' && use.trace === 'off' &&
    !process.env.DEBUG && !process.env.PWDEBUG && !process.env.DI_ROLE_APPLY);
  const width = Number(process.env.DI_WIDTH ?? 1440), dark = process.env.DI_DARK === '1';
  check([1440, 1024, 390].includes(width) && [undefined, '0', '1'].includes(process.env.DI_DARK));
  const detail = help + '/' + helpDocId;
  const ctx = await admin(browser, width);
  let pageErrors = 0;
  const catalogs = new Map<string, string>();
  let allowDetail = false, detailCount = 0, detailReady = false, rowId = '', targetCatalog = '', activeCatalog = '';
  let fault: { path: string; lines: number[] } | undefined;
  let step = 'identity', blocked = false, ready = false, reads = 0, pageSize = 0;
  let name = '', session = '', version = '', original = '';
  let ticket: { params: URLSearchParams; expected: number; sent: boolean; verified: boolean } | undefined;
  try {
    const page = await ctx.newPage();
    page.on('pageerror', () => { pageErrors++; });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    ctx.on('page', () => { blocked = true; });
    page.on('download', () => { blocked = true; });
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && frame.url() !== address && frame.url() !== site + '/') blocked = true;
    });
    await ctx.route('**/*', async route => {
      let label = 'outside';
      try {
        const req = route.request(), url = new URL(req.url()), path = url.pathname, q = url.searchParams;
        label = url.origin === site ? 'static' : url.origin !== api ? 'outside' :
          metadata.has(path) || [feedback, records, list, detail].includes(path) ? path.replace(/\d+/g, '#') : 'other';
        check(!blocked && !req.redirectedFrom() && !url.username && !url.password && !req.postDataBuffer()
          && req.frame() === page.mainFrame());
        if (url.origin === site && req.method() === 'GET' &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(path)) {
          return await route.continue();
        }
        check(url.origin === api && q.size === new Set(q.keys()).size &&
          (metadata.has(path) || path === feedback || path === list || path === detail || path === records));
        const current = path === records ? ticket : undefined;
        if (path === records) {
          check(ready && detailReady && page.url() === address && current && !current.sent && current.params.size === q.size &&
            [...current.params].every(([k, v]) => q.get(k) === v));
        } else if (path === detail) {
          check(allowDetail && !detailCount && page.url() === address && !q.size);
        } else if (path === list) {
          check(!allowDetail && !detailCount && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
            !q.get('keywords') && (!q.has('helpDocCatalogId') || catalogs.has(q.get('helpDocCatalogId')!)) &&
            [...q.keys()].every(k => ['pageNum','pageSize','keywords','helpDocCatalogId'].includes(k)));
        } else if (path === feedback) {
          check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
            [...q.keys()].every(k => ['pageNum', 'pageSize'].includes(k)));
        } else check(q.size === 0);
        // 浏览器跨端口预检只允许以上 GET 目标，不允许任何业务写方法。
        if (req.method() === 'OPTIONS') {
          check(req.headers()['access-control-request-method'] === 'GET');
          return await route.continue();
        }
        check(req.method() === 'GET' && req.headers().origin === site && !req.isNavigationRequest() &&
          !req.headers()['x-http-method-override']);
        if (path === feedback) {
          q.set('startDate', '2000-01-01');
          q.set('endDate', '2000-01-01');
        }
        if (path === detail || path === list || current) {
          check(session && digest(req.headers().authorization ?? '') === session);
        }
        if (path === detail) { detailCount++; allowDetail = false; }
        if (current) current.sent = true;
        const response = await route.fetch({ ...(path === feedback ? { url: url.href } : {}),
          maxRedirects: 0, maxRetries: 0, timeout: 20_000 });
        try {
          check(response.status() === 200);
          const { data, code } = await response.json();
          check(code === 0);
          const raw = response.headers()['x-page-settings'];
          if (raw) {
            const settings = JSON.parse(raw);
            check(Number.isInteger(settings.defaultSize) && settings.defaultSize > 0 && settings.defaultSize <= 500 &&
              settings.options.includes(settings.defaultSize) && (!pageSize || pageSize === settings.defaultSize));
            pageSize = settings.defaultSize;
          }
          if (path === '/admin/login') {
            const auth = req.headers().authorization ?? '';
            check(/^Bearer \S+$/.test(auth) && validId(data.id) && data.administratorFlag === true &&
              data.disabledFlag === false && data.permissionVersion && typeof data.realName === 'string' &&
              data.realName.trim() && data.realName === data.realName.trim() &&
              digest(JSON.stringify(['user', ['id'], [['integer', data.id]]])).toUpperCase() === actorHash);
            if (session) check(session === digest(auth) && version === String(data.permissionVersion) && name === data.realName);
            session = digest(auth);
            name = data.realName;
            version = String(data.permissionVersion);
          } else if (path === feedback) {
            check(Number(data.total) === 0 && data.list.length === 0);
          } else if (path === help + '/catalog') {
            check(Array.isArray(data));
            for (const item of data) {
              check(validId(item.id) && typeof item.name === 'string' && item.name);
              catalogs.set(item.id, item.name);
            }
          } else if (path === list) {
            check(Array.isArray(data.list) && Number(data.pageNum) === 1);
            const catalog = q.get('helpDocCatalogId');
            if (catalog) activeCatalog = catalog;
            const hits = data.list.filter((row: { id: string }) => row.id === helpDocId);
            if (hits.length) {
              check(hits.length === 1 && validId(hits[0].helpDocCatalogId) && Number(hits[0].pageViewCount) > 0 &&
                (!targetCatalog || targetCatalog === hits[0].helpDocCatalogId));
              targetCatalog = hits[0].helpDocCatalogId;
            }
          } else if (path === detail) {
            check(data.id === helpDocId && data.helpDocCatalogId === targetCatalog && data.userViewCount === 1 &&
              (data.attachment == null || data.attachment === '' || (Array.isArray(data.attachment) && !data.attachment.length)));
            check(typeof data.contentHtml === 'string' &&
              !/<\s*(?:img|image|svg|script|iframe|object|embed|video|audio|source|link|style|base|meta)\b|(?:src(?:set)?|href|background|on\w+)\s*=|url\s*\(|@import|https?:\/\//i.test(data.contentHtml));
            detailReady = true;
          } else if (current) {
            check(current === ticket && Number(data.pageNum) === 1 && Number(data.pageSize) === pageSize &&
              Number(data.total) === current.expected && Number(data.pages) === current.expected &&
              Array.isArray(data.list) && data.list.length === current.expected && data.emptyFlag === !current.expected);
            if (current.expected) {
              const [row] = data.list;
              check(validId(row.id) && row.userName === name && !Object.hasOwn(row, 'userId') &&
                Number.isSafeInteger(row.pageViewCount) && row.pageViewCount > 0);
              // 关键词也会搜索 IP 及设备，排除这些字段造成的假阳性。整行仅保留内存摘要。
              check([row.firstIp, row.lastIp, row.firstUserAgent, row.lastUserAgent].every(v =>
                v == null || (typeof v === 'string' && !v.toLowerCase().includes(name.toLowerCase()))));
              if (!rowId) rowId = row.id;
              check(row.id === rowId);
              const signature = digest(JSON.stringify(row));
              if (!original) original = signature;
              check(original === signature);
            }
            reads++;
            current.verified = true;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        fault ??= { path: label, lines: sourceLines(error) };
        blocked = true;
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

    note('open', { width, dark, writeAllowed: false, expectedRecords: 1 });
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    const account = page.locator('button[aria-haspopup="menu"][aria-label$="的账户菜单"]:visible');
    await account.waitFor({ timeout });
    await expect.poll(() => blocked || !!(activeCatalog && targetCatalog && pageSize), { timeout }).toBe(true);
    check(!blocked && page.url() === address && session && name && await account.getAttribute('aria-label') === name + '的账户菜单');
    const root = page.locator('.help-doc-workspace:visible');
    const table = root.locator('.help-doc-box');
    const source = table.locator('tr.ant-table-row:visible[data-row-key="' + helpDocId + '"]');
    step = 'catalog';
    if (activeCatalog !== targetCatalog) {
      const title = catalogs.get(targetCatalog);
      check(title && [...catalogs.values()].filter(v => v === title).length === 1);
      const node = root.locator('.tree .ant-tree-title:visible').getByText(title, { exact: true });
      await node.click();
      await expect.poll(() => activeCatalog === targetCatalog, { timeout }).toBe(true);
    }
    await source.waitFor({ timeout });
    await table.locator('.ant-spin-spinning:visible').waitFor({ state: 'hidden', timeout });
    check(!blocked && !detailReady && !reads && await source.count() === 1);
    note('identity', { matched: true, matchedDocument: true, pageSize });

    step = 'management-detail';
    const panel = page.locator('.record-panel[aria-label="帮助文档详情"]:visible');
    const tabs = panel.getByRole('tablist', { name: '帮助文档分区' });
    const readTab = tabs.getByRole('tab', { name: '阅读记录', exact: true });
    const keyword = panel.getByPlaceholder('姓名/IP/设备', { exact: true });
    allowDetail = true;
    await source.locator('td:not(.ant-table-selection-column):visible').first().dblclick();
    await panel.getByPlaceholder('请输入标题', { exact: true }).waitFor({ timeout });
    await expect(tabs.getByRole('tab', { name: '基本信息', exact: true })).toHaveAttribute('aria-selected', 'true');
    check(!blocked && detailReady && Number(detailCount) === 1 && !reads && (await keyword.count()) === 0);
    ready = true;
    note(step, { openedByDoubleClick: true, noAttachments: true, lazyLoad: true });

    const form = panel.locator('.view-records form.query-form:visible');
    const filter = panel.locator('button.record-filter[aria-label="筛选用户名"]:visible');
    const popover = page.locator('form.record-filter-form:visible').filter({ has: page.locator('input[aria-label="筛选用户名"]') });
    const rows = panel.locator('tr.ant-table-row:visible[data-row-key]');
    const total = panel.locator('.query-table-page .ant-pagination-total-text:visible');
    const miss = '演练无此阅读人HD004';
    check(!name.includes(miss));
    const stages = ['open-tab', 'keyword-hit', 'keyword-miss', 'keyword-reset', 'header-hit', 'header-miss', 'header-reset'];
    for (const stage of stages) {
      step = stage;
      const expected = stage.endsWith('-miss') ? 0 : 1;
      const term = stage.endsWith('-hit') ? name : expected ? '' : miss;
      const header = stage.startsWith('header-');
      const params = new URLSearchParams({ helpDocId, pageNum: '1', pageSize: String(pageSize), keywords: header ? '' : term });
      if (header && term) {
        params.set('headerFilters[0].field', 'userName');
        params.set('headerFilters[0].value', term);
      }
      let action = readTab;
      if (header) {
        await filter.click();
        const input = popover.locator('input[aria-label="筛选用户名"]');
        await input.waitFor({ timeout });
        if (term) await input.fill(term);
        action = button(popover, term ? '筛选' : '重置');
      } else if (stage.startsWith('keyword-')) {
        if (term) await keyword.fill(term);
        action = button(form, term ? '查询' : '重置');
      }
      check(!blocked && !ticket && page.url() === address);
      ticket = { params, expected, sent: false, verified: false };
      note(stage + '-input', { expected, pageNum: 1, pageSize, targets: await action.count() });
      await Promise.all([
        page.waitForResponse(res => res.request().method() === 'GET' && res.url().split('?')[0] === api + records, { timeout }),
        action.click({ timeout: 6500 }),
      ]);
      check(!blocked && ticket.sent && ticket.verified);
      ticket = undefined;
      if (header) await popover.waitFor({ state: 'hidden', timeout });
      await expect(readTab).toHaveAttribute('aria-selected', 'true');
      await expect(filter).toBeEnabled({ timeout });
      await expect(total).toHaveText('共' + expected + '条', { timeout });
      await expect(rows).toHaveCount(expected, { timeout });
      check(await keyword.inputValue() === (header ? '' : term));
      check(await filter.evaluate(el => el.classList.contains('applied')) === !!(header && term));
      if (expected) {
        check(rowId && await rows.getAttribute('data-row-key') === rowId);
        const cells = await rows.locator('td').allTextContents();
        check(cells.filter(v => v.trim() === name).length === 1);
      }
      note(stage, { code: 0, http: 200, total: expected, rows: expected, sameId: !!expected, visibleTotal: true });
    }
    check(!pageErrors);
    step = 'viewport';
    await keyword.scrollIntoViewIfNeeded();
    const layout = await panel.evaluate(el => {
      const b = el.getBoundingClientRect();
      const body = el.querySelector('.record-panel-body')!;
      const inside = (node: Element) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= innerWidth + 1;
      };
      const controls = Array.from(el.querySelectorAll('.archive-tabs button, .view-records form.query-form input, .view-records form.query-form button, .view-records .ant-pagination-total-text')).filter(n => n.getClientRects().length);
      return { width: innerWidth, height: innerHeight, dark: document.documentElement.dataset.theme === 'dark',
        panelFits: inside(el) && b.top >= -1 && b.bottom <= innerHeight + 1,
        contentFits: body.scrollWidth <= body.clientWidth + 2, pageFits: document.documentElement.scrollWidth <= innerWidth + 2,
        controlsFit: controls.length >= 6 && [...controls].every(inside) };
    });
    note(step, layout);
    check(layout.width === width && layout.height === (width === 390 ? 844 : 900) && layout.dark === dark &&
      layout.panelFits && layout.pageFits && layout.controlsFit && layout.contentFits);
    const expand = panel.locator('header button[title="全屏"]');
    if (await expand.isVisible()) {
      await expand.click();
      const restore = panel.locator('header button[title="还原"]');
      await expect(restore).toBeVisible();
      await expect.poll(() => panel.evaluate(el => Math.abs(el.getBoundingClientRect().width - innerWidth) < 2)).toBe(true);
      await expect(rows).toHaveCount(1);
      await restore.click();
      await expect(expand).toBeVisible();
      await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width < innerWidth - 10)).toBe(true);
      check(await rows.getAttribute('data-row-key') === rowId);
      note('restore', { sameRecord: true, count: reads });
    } else check(width <= 1024);
    await tabs.getByRole('tab', { name: '基本信息', exact: true }).click();
    await expect(keyword).toHaveCount(0);
    await expect(panel.getByPlaceholder('请输入标题', { exact: true })).toBeVisible();
    check(!pageErrors);
    step = 'close';
    await panel.getByRole('button', { name: '关闭窗口', exact: true }).click();
    await panel.waitFor({ state: 'hidden', timeout });
    check(!blocked && reads === stages.length && original && page.url() === address && Number(detailCount) === 1);
    note('done', { reads, writes: 0, userDetailRequests: 0, originalUnchanged: true, returnedToList: true });
  } catch (error) {
    // 仅保留脚本行号及不带参数的路由类别，避免异常携带姓名、文章、设备信息或请求头。
    note('failure', { step, blocked, lines: sourceLines(error), fault, reads, width, dark, pageErrors, sent: ticket?.sent });
    throw Error('HD-004 页面核对未通过，阶段 ' + step);
  } finally {
    await ctx.close();
  }
});
