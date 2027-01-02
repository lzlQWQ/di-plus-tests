import { test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, api, site } from './context';

const address = site + '/#/support/feedback/list';
const records = '/admin/support/helpDoc/user/record';
const feedback = '/admin/support/feedback/page';
const metadata = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/31163', '/admin/support/helpDoc/list/16']);
const actorHash = '97C633BB2FA8558300F61B3CEC2D133C37819AC91695F8749B0776C52628FF36';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const note = (stepId: string, facts: object) => console.log('[TEST_CONTEXT]', JSON.stringify({
  stepId: 'HD-003-' + stepId, actor: '原开发管理员本人', scope: '仅阅读记录查询接口', ...facts,
}));
function check(value: unknown): asserts value {
  if (!value) throw Error('核对条件不符');
}

// 帮助正文的 GET 也会写入阅读计数。只借用反馈空列表检查现有会话，再调用同页原生查询客户端。
test('HD-003 仅接口核对本人已有帮助阅读记录的姓名关键词与表头分页', async ({ browser }, info) => {
  const use = info.project.use;
  const helpDocId = process.env.DI_HELP_DOC_ID;
  check(validId(helpDocId) && !info.retry && !info.project.retries && info.config.workers === 1 &&
    use.headless && use.screenshot === 'off' && use.video === 'off' && use.trace === 'off' &&
    !process.env.DEBUG && !process.env.PWDEBUG && !process.env.DI_ROLE_APPLY);
  const ctx = await admin(browser, 1366);
  let step = 'identity', blocked = false, ready = false, reads = 0, pageSize = 0;
  let userId = '', name = '', session = '', version = '', original = '';
  let ticket: { params: URLSearchParams; expected: number; sent: boolean; verified: boolean } | undefined;
  try {
    const page = await ctx.newPage();
    ctx.on('page', () => { blocked = true; });
    page.on('download', () => { blocked = true; });
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && frame.url() !== address && frame.url() !== site + '/') blocked = true;
    });
    await ctx.route('**/*', async route => {
      try {
        const req = route.request(), url = new URL(req.url()), path = url.pathname, q = url.searchParams;
        check(!blocked && !req.redirectedFrom() && !url.username && !url.password && !req.postDataBuffer()
          && req.frame() === page.mainFrame());
        if (url.origin === site && req.method() === 'GET' &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(path)) {
          return await route.continue();
        }
        check(url.origin === api && q.size === new Set(q.keys()).size &&
          (metadata.has(path) || path === feedback || path === records));
        const current = path === records ? ticket : undefined;
        if (path === records) {
          check(ready && page.url() === address && current && !current.sent && current.params.size === q.size &&
            [...current.params].every(([k, v]) => q.get(k) === v));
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
        if (current) {
          check(session && digest(req.headers().authorization ?? '') === session);
          current.sent = true;
        }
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
            userId = data.id;
            name = data.realName;
            version = String(data.permissionVersion);
          } else if (path === feedback) {
            check(Number(data.total) === 0 && data.list.length === 0);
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
              const signature = digest(JSON.stringify(row));
              if (!original) original = signature;
              check(original === signature);
            }
            reads++;
            current.verified = true;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        blocked = true;
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

    note(step, { login: '复用已保护的原会话', newLogin: false, existingRecordRequired: true });
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('反馈内容/创建人', { exact: true }).waitFor({ timeout: 30_000 });
    const account = page.locator('button[aria-haspopup="menu"][aria-label$="的账户菜单"]:visible');
    await account.waitFor({ timeout: 10_000 });
    check(!blocked && page.url() === address && session && pageSize > 0 && userId && name &&
      await account.getAttribute('aria-label') === name + '的账户菜单');
    ready = true;
    note('ready', { identityVerified: true, pageSize, onlySelf: true });
    step = 'client';
    const client = await page.evaluateHandle("import('/src/api/support/help-doc-api.ts').then(m => m.helpDocApi)");
    const miss = '演练无此阅读人HD003';
    check(!name.includes(miss));
    const modes = ['baseline', 'keyword-hit', 'keyword-miss', 'header-hit', 'header-miss', 'reset'] as const;
    for (const mode of modes) {
      step = mode;
      const term = mode.endsWith('-hit') ? name : miss;
      const expected = mode.endsWith('-miss') ? 0 : 1;
      const args = { helpDocId, userId, pageNum: 1, pageSize };
      const params = new URLSearchParams({ helpDocId, userId, pageNum: '1', pageSize: String(pageSize) });
      if (mode.startsWith('keyword-')) {
        Object.assign(args, { keywords: term });
        params.set('keywords', term);
      }
      if (mode.startsWith('header-')) {
        Object.assign(args, { headerFilters: [{ field: 'userName', value: term }] });
        params.set('headerFilters[0].field', 'userName');
        params.set('headerFilters[0].value', term);
      }
      check(!blocked && !ticket && page.url() === address);
      ticket = { params, expected, sent: false, verified: false };
      note(mode + '-input', { expected, pageNum: 1, pageSize });
      const ok = await client.evaluate(async (service: any, input) => {
        try { return (await service.queryViewRecord(input)).code === 0; } catch { return false; }
      }, args);
      check(ok && !blocked && ticket.sent && ticket.verified);
      note(mode, { http: 200, code: 0, total: expected, rows: expected, sameRecord: expected === 1 });
      ticket = undefined;
    }
    await client.dispose();
    check(!blocked && reads === modes.length && original && page.url() === address);
    note('done', { reads, writes: 0, detailRequests: 0, originalUnchanged: true, interfaceOnly: true });
  } catch {
    // 不传播请求 URL、登录响应、访问设备、真实姓名或浏览器异常原文。
    throw Error('HD-003 接口核对未通过，阶段 ' + step + (blocked ? '，请求或响应校验失败' : ''));
  } finally {
    await ctx.close();
  }
});
