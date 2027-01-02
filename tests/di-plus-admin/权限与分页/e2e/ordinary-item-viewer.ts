import type { BrowserContext, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

const batch = 'DEMO-MA-0102A', realName = '演练云杉岗';
const endpoint = '/admin/login', factor = endpoint + '/two-factor', version = endpoint + '/permission-version';
const feedback = '/admin/support/feedback/page';
const reads = new Set([endpoint, factor, version, '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/helpDoc/list/0']);
const assets = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
type Ids = { roleId: string; userId: string; departmentId: string };
type Step = 'login' | 'logout';
type Witness = (step: Step, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => void | Promise<void>;

function check(value: unknown, issue: string): asserts value {
  if (!value) throw Object.assign(Error('普通管理员登录或权限核验未通过'), { issue });
}
const issue = (e: any) => /^ma-[a-z-]{1,58}$/.test(e?.issue || '') ? e.issue as string : 'ma-session';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const id = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && BigInt(value) <= 9223372036854775807n;

// 单一 ADMIN 绑定由建号步骤独立读取。LoginResultVO 提供实际菜单和字段，不含角色成员列表。
function inspect(data: any, ids: Ids) {
  check(data?.username === batch && data.realName === realName && data.id === ids.userId &&
    data.departmentId === ids.departmentId && data.administratorFlag === false && data.disabledFlag === false &&
    (data.roleIdList == null || same(data.roleIdList, ['1'])) && typeof data.permissionVersion === 'string' &&
    data.permissionVersion && Array.isArray(data.menuList) && Array.isArray(data.fieldPermissions), 'ma-identity');
  const pages = new Set<string>(), actions = new Set<string>(), commands = new Set<string>();
  const grants: string[] = [], fields = new Map<string, boolean>();
  for (const m of data.menuList) {
    if (m.menuType !== 2 && m.menuType !== 3) continue;
    check(id(m.id) && !pages.has(m.id) && !actions.has(m.id) && m.disabledFlag !== true, 'ma-menu');
    (m.menuType === 2 ? pages : actions).add(m.id);
    if (m.webPerms) commands.add(m.webPerms);
    grants.push(JSON.stringify([m.id, m.menuType, m.webPerms, m.apiPerms]));
  }
  check(pages.size === 256 && actions.size === 4696 && ['query', 'add', 'queryFormalItem', 'queryDesignItem']
    .every(k => commands.has('product:item:' + k)), 'ma-item-access');
  for (const f of data.fieldPermissions) {
    check(typeof f.resourceCode === 'string' && f.resourceCode && typeof f.fieldCode === 'string' && f.fieldCode &&
      f.canView === true && typeof f.canEdit === 'boolean', 'ma-field');
    const key = f.resourceCode + '.' + f.fieldCode;
    check(!fields.has(key), 'ma-duplicate-field');
    fields.set(key, f.canEdit);
  }
  check(fields.has('productItem.code') && fields.has('productItem.name'), 'ma-item-fields');
  const signature = digest(JSON.stringify([data.permissionVersion, grants.sort(), [...fields].sort()]));
  return { signature, fields: fields.size, revision: data.permissionVersion as string };
}

// 专属空上下文使用原生登录页。只在此页存活时接管认证流量，关页并移除本守卫后再交还业务步骤。
export function createOrdinaryItemViewer(ctx: BrowserContext, ids: Ids, witness: Witness) {
  let member: Ids | undefined, auth = '', grant: ReturnType<typeof inspect> | undefined;
  let state: 'new' | 'busy' | 'ready' | 'closed' = 'new';
  const approved = () => {
    check(process.env.DI_MA_APPLY === batch && process.env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
      process.env.BASE_URL === site && ids.roleId === '1' && id(ids.departmentId) &&
      id(ids.userId) && ids.userId.length >= 16 && ids.userId !== ids.departmentId, 'ma-gate');
    check(!member || (member.roleId === ids.roleId && member.userId === ids.userId &&
      member.departmentId === ids.departmentId), 'ma-member-changed');
  };
  function verifyLogin(data: unknown) {
    approved();
    check(member && auth && grant && (state === 'ready' || state === 'busy'), 'ma-no-session');
    const current = inspect(data, member);
    const token = (data as { token?: unknown }).token;
    check(current.signature === grant.signature && typeof token === 'string' && digest('Bearer ' + token) === auth,
      'ma-session-changed');
  }

  async function run(step: Step, secret = '') {
    approved();
    const entering = step === 'login';
    check(!ctx.pages().length && (entering ? state === 'new' && typeof secret === 'string' && secret.length > 5
      : state === 'ready' && !!member && !!auth && !!grant), 'ma-window');
    state = 'busy';
    member ??= { roleId: ids.roleId, userId: ids.userId, departmentId: ids.departmentId };
    const page = await ctx.newPage();
    const method = entering ? 'POST' : 'DELETE';
    let armed = false, sent = false, ack = false, anonymous = false;
    let active = 0, last = Date.now(), identities = 0, failed = '';
    const extra = () => { failed ||= 'ma-popup'; };
    function clean() {
      approved();
      check(!failed && !page.isClosed() && ctx.pages().length === 1, failed || 'ma-page');
    }
    async function guard(route: Route) {
      let tracked = false;
      try {
        clean();
        const req = route.request(), url = new URL(req.url()), path = url.pathname, m = req.method();
        check(req.frame() === page.mainFrame() && !req.redirectedFrom() && !url.username && !url.password &&
          !url.hash, 'ma-origin');
        if (url.origin === site) {
          check(m === 'GET' && assets.test(path) && !req.postDataBuffer() && (!req.isNavigationRequest() ||
            path === '/' && !url.search), 'ma-static');
          return await route.continue();
        }
        check(url.origin === api, 'ma-api');
        const intent = m === 'OPTIONS' ? req.headers()['access-control-request-method'] : m;
        if (intent === 'GET') {
          if (path === feedback) {
            // 首页侧栏自动读取反馈。沿用演练空日期，仅允许空页返回。
            const q = url.searchParams;
            check(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || ''),
              'ma-feedback-query');
            q.set('startDate', '2000-01-01');
            q.set('endDate', '2000-01-01');
          } else check(!url.search && reads.has(path), 'ma-read');
        } else check(armed && !sent && intent === method && path === endpoint && !url.search, 'ma-ticket');
        if (m === 'OPTIONS') return await route.continue();
        active++; tracked = true;
        const headers = await req.allHeaders();
        check(['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest() &&
          !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)),
          'ma-transport');
        // 登录成功切换路由时可能重挂登录页，只接受不携带凭据的双因子探测。
        // 用请求发出时的阶段判定登录前、退出后证据，防止迟到响应跨阶段计入。
        const factorProof = entering ? !sent : ack;
        if (path === factor) {
          check(m === 'GET' && !headers.authorization, 'ma-factor-auth');
        } else if (m === 'POST') {
          check(!headers.authorization && entering && !sent, 'ma-anonymous');
        } else {
          check((entering ? ack : !ack) && auth && /^Bearer [^\s,]+$/.test(headers.authorization || '') &&
            digest(headers.authorization) === auth, 'ma-auth');
        }
        if (m === 'GET') check(!req.postDataBuffer(), 'ma-read-body');
        else {
          check(armed && !sent && headers.origin === site && m === method, 'ma-duplicate');
          if (entering) {
            const body = req.postDataJSON();
            check(anonymous && !auth && !grant && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] || '') &&
              req.postData() === JSON.stringify(body) && typeof body.password === 'string' && body.password.length > 5 &&
              body.password !== secret && same({ ...body, password: '' }, { username: batch, password: '', emailCode: '',
                captchaCode: '', captchaUuid: '', loginDevice: 1 }), 'ma-login-body');
            secret = '';
          } else check(identities > 0 && !req.postDataBuffer(), 'ma-logout-body');
          sent = true;
          await witness(step, 'sent', { method, path });
        }
        clean();
        const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
        try {
          check(response.url() === url.href && response.status() === 200 &&
            response.headers()['content-type']?.includes('application/json'), 'ma-http');
          const { code, data } = await response.json();
          check(code === 0, 'ma-code');
          if (m === 'GET') {
            if (path === feedback) check(same(data?.list, []) && Number(data.total) === 0, 'ma-feedback');
            if (path === factor) {
              check(data === false, 'ma-factor');
              if (factorProof) anonymous = true;
            }
            if (path === endpoint) { verifyLogin(data); identities++; }
            if (path === version) check(grant && data === grant.revision, 'ma-version');
          } else {
            check(sent && !ack, 'ma-ack');
            if (entering) {
              check(member && typeof data?.token === 'string' && data.token.length > 0, 'ma-token');
              grant = inspect(data, member);
              auth = digest('Bearer ' + data.token);
            } else check(data == null, 'ma-logout-ack');
            await witness(step, 'ack', { status: 200, code: 0 });
            ack = true;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (e) {
        failed ||= issue(e);
        await route.abort('blockedbyclient').catch(() => {});
      } finally {
        if (tracked) { active--; last = Date.now(); }
      }
    }

    async function quiet(ready: () => boolean) {
      for (let i = 0; i < 400; i++) {
        clean();
        if (ready() && !active && Date.now() - last > 500) return;
        await page.waitForTimeout(100);
      }
      check(false, 'ma-pending');
    }
    async function submit(click: () => Promise<void>) {
      clean();
      armed = true;
      try { await click(); await quiet(() => sent && ack); }
      finally { armed = false; }
    }
    const user = page.getByPlaceholder('请输入用户名', { exact: true });
    const account = page.locator('button[aria-label$="账户菜单"]:visible').first();
    ctx.on('page', extra);
    page.on('download', d => { failed ||= 'ma-download'; void d.cancel().catch(() => {}); });
    page.on('dialog', d => { failed ||= 'ma-dialog'; void d.dismiss().catch(() => {}); });
    page.on('filechooser', () => { failed ||= 'ma-file'; });
    try {
      await ctx.route('**/*', guard);
      await page.routeWebSocket('**/*', socket => socket.close());
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'MA-' + step, account: batch, role: 'ADMIN', ...member }));
      if (entering) {
        await page.goto(site + '/#/login', { waitUntil: 'domcontentloaded' });
        await quiet(() => anonymous);
        await user.fill(batch);
        check(!await page.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count(),
          'ma-interactive');
        await page.getByPlaceholder('请输入密码', { exact: true }).fill(secret);
        await submit(() => page.locator('.login-form button.btn').click());
        await page.waitForURL(site + '/#/home');
        await quiet(() => true);
        await page.goto('about:blank');
      }
      const prior = identities;
      await page.goto(site + '/#/home', { waitUntil: 'domcontentloaded' });
      await quiet(() => identities > prior);
      await account.waitFor({ state: 'visible' });
      await page.locator('.home-page .user-header:visible').filter({ hasText: realName }).waitFor({ state: 'visible' });
      clean();
      if (!entering) {
        await account.click();
        await submit(() => page.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }).click());
        await page.waitForURL(u => u.origin === site && u.hash.startsWith('#/login'));
        await user.waitFor({ state: 'visible' });
        await quiet(() => anonymous);
        check(await page.evaluate(() => !Object.keys(localStorage).some(k =>
          /^di-plus-admin:[^:]+:user_token$/.test(k) && localStorage.getItem(k))), 'ma-logout-token');
      }
      clean();
    } catch (e) {
      check(false, failed || issue(e));
    } finally {
      secret = '';
      try { await page.close(); }
      finally { ctx.off('page', extra); await ctx.unroute('**/*', guard); }
    }
    approved();
    check(!failed && sent && ack && identities && grant && auth && !ctx.pages().length, failed || 'ma-completion');
    const proof = { verified: true, administrator: false, menuCount: 4952, pageCount: 256,
      actionCount: 4696, fields: grant.fields, loggedOut: !entering };
    if (!entering) { auth = ''; grant = undefined; }
    state = entering ? 'ready' : 'closed';
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'MA-' + step, account: batch, ...proof }));
    await witness(step, 'read', proof);
  }

  return Object.freeze({
    login: (initial: string) => run('login', initial),
    logout: () => run('logout'),
    verifyLogin,
  });
}
