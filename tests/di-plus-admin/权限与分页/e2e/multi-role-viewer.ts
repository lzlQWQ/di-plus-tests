import type { BrowserContext, ElementHandle, Page, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

type Ids = { roleId: string; roleBId: string; userId: string };
type Action = 'login' | 'logout';
type Witness = (step: Action, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => void | Promise<void>;
type Ticket = { action: Action; claimed: boolean; ack: boolean; delivered: boolean };
const batch = 'DEMO-MR-0102A', account = batch + '-U', name = '演练紫杉岗';
const departmentId = '860723000000011';
const stages = ['login', 'drop-fields', 'hide-fields', 'restore-fields', 'self-only-ranges', 'restore-ranges'];
// 本人、指定部门、部门外同名、本人同部门的另一个账号。三个旧样本均停用，列表要选全部。
const samples = [account, 'DEMO-BR-0102A-A', 'DEMO-BR-0102A-C', 'DEMO-UA-0102A-U'];
const endpoint = '/admin/login', factor = endpoint + '/two-factor', version = endpoint + '/permission-version';
const location = site + '/#/system/user/index', list = '/admin/user/page';
const reads = new Set([endpoint, factor, version, '/admin/department/options', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/helpDoc/list/0', '/admin/support/helpDoc/list/4',
  '/admin/support/tableColumn/10001']);
const assets = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const fresh = (id: string) => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id) && BigInt(id) < 9223372036854775808n;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function check(value: unknown, issue: string): asserts value {
  if (!value) throw Object.assign(Error('普通成员组合权限核验中止'), { issue });
}
const reason = (e: any) => /^mr-[a-z-]{1,60}$/.test(e?.issue || '') ? e.issue as string : 'mr-runtime';

function inspect(data: any, ids: Ids, visible: boolean) {
  check(data?.id === ids.userId && data.username === account && data.realName === name &&
    data.departmentId === departmentId && data.administratorFlag === false && data.disabledFlag === false &&
    (data.roleIdList == null || same([...data.roleIdList].sort(), [ids.roleId, ids.roleBId].sort())) &&
    Array.isArray(data.menuList) && Array.isArray(data.fieldPermissions), 'mr-identity');
  const fields: string[] = [];
  for (const f of data.fieldPermissions) {
    if (!f.canView && !f.canEdit) continue;
    check(f.resourceCode === 'systemUser' && f.canView === true && f.canEdit === false, 'mr-read-only');
    fields.push(f.fieldCode);
  }
  check(same(fields.sort(), visible ? ['realName', 'username'] : ['username']), 'mr-fields');
  const seen = new Set<string>();
  for (const m of data.menuList) {
    check(['1', '4', '107'].includes(m.id) && !seen.has(m.id) && m.disabledFlag !== true &&
      m.menuType === (m.id === '107' ? 3 : m.id === '4' ? 2 : 1) &&
      (m.id === '107' ? m.webPerms === 'system:user:query' && m.apiPerms === m.webPerms : !m.apiPerms && !m.webPerms),
      'mr-menu');
    seen.add(m.id);
  }
  check(seen.has('4') && seen.has('107'), 'mr-query');
}

export function createMultiRoleViewer(ctx: BrowserContext, ids: Ids, witness: Witness, targetId: string) {
  let page: Page, auth = '', initial = '', failed = '', owner = '';
  let ticket: Ticket | undefined, prior: ElementHandle | null = null;
  let active = 0, last = 0, identities = 0, cursor = 0;
  let anonymous = false, closed = false, busy = false, loggedOut = false;
  const revisions: string[] = [];
  const receipts: { stage: string; keyword: string; all: boolean; count: number }[] = [];
  const current = () => stages[revisions.length - 1];
  const identity = () => [ids.roleId, ids.roleBId, ids.userId, targetId].join('/');
  const extra = () => { failed ||= 'mr-extra-page'; };
  const username = () => page.getByPlaceholder('请输入用户名', { exact: true });
  const input = () => page.getByPlaceholder('姓名/手机号/登录账号', { exact: true });
  const avatar = () => page.locator('button[aria-label$="账户菜单"]:visible').first();
  const root = () => page.locator('.user-container:visible');
  const rows = () => root().locator('tr.ant-table-row:visible[data-row-key]');
  function approved() {
    check(process.env.DI_MR_BATCH === batch && process.env.DI_MR_APPLY === batch &&
      process.env.DI_MR_WAIT_CHECKPOINT === '1' && process.env.DI_MR_PREFLIGHT !== '1' &&
      process.env.QA_DI_REF_DEV === 'verified-original-di-plus' && process.env.BASE_URL === site &&
      [ids.roleId, ids.roleBId, ids.userId, targetId].every(fresh) &&
      new Set([ids.roleId, ids.roleBId, ids.userId, targetId]).size === 4 && owner === identity(), 'mr-gate');
  }
  function clean() {
    approved();
    check(!failed && !closed && !page.isClosed() && ctx.pages().length === 1 && ctx.pages()[0] === page,
      failed || 'mr-page');
  }
  function identify(data: any) {
    check(typeof data?.token === 'string' && data.token && auth === digest('Bearer ' + data.token) &&
      typeof data.permissionVersion === 'string' && data.permissionVersion, 'mr-session');
    const stamp = data.permissionVersion;
    if (stamp !== revisions.at(-1)) {
      check(!revisions.includes(stamp) && revisions.length === cursor && cursor < stages.length, 'mr-version-order');
      revisions.push(stamp);
    }
    inspect(data, ids, current() !== 'hide-fields');
    identities++;
  }
  function narrow(url: URL) {
    const p = url.pathname, q = url.searchParams;
    if (p !== list) return check(reads.has(p) && !url.search, 'mr-read');
    check(q.size === new Set(q.keys()).size && q.get('pageNum') === '1' &&
      /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '') &&
      [...q.keys()].every(k => ['keyword', 'disabledFlag', 'pageNum', 'pageSize'].includes(k)) &&
      (!q.has('disabledFlag') || q.get('disabledFlag') === 'false') &&
      (!q.get('keyword') || samples.includes(q.get('keyword')!)), 'mr-filter');
    if (!q.get('keyword')) q.set('keyword', account);
  }
  function observe(url: URL, data: any) {
    if (url.pathname === endpoint) return identify(data);
    if (url.pathname === version) {
      check(typeof data === 'string' && !!data &&
        (data === revisions.at(-1) || !revisions.includes(data) && revisions.length === cursor &&
          cursor < stages.length), 'mr-version');
    }
    if (url.pathname !== list) return;
    const stage = current(), keyword = url.searchParams.get('keyword')!, all = !url.searchParams.has('disabledFlag');
    const n = samples.indexOf(keyword);
    const expected = Number(n === 0 || n === 1 && all && stage !== 'self-only-ranges');
    check(stage && n >= 0 && Array.isArray(data?.list) && Number(data.total) === expected &&
      data.list.length === expected, 'mr-total');
    if (expected) {
      const row = data.list[0], visible = stage !== 'hide-fields';
      check(row.id === (n === 0 ? ids.userId : targetId) && row.username === keyword &&
        (visible ? row.realName === (n === 0 ? name : '韩禾') : row.realName == null && row.realNameManaged == null),
        'mr-user');
      check(Object.entries(row).every(([k, v]) => v == null ||
        ['id', 'username', 'usernameManaged', 'realName', 'realNameManaged'].includes(k)), 'mr-disclosure');
    }
    receipts.push({ stage, keyword, all, count: expected });
  }
  async function guard(route: Route) {
    let tracked = false;
    try {
      clean();
      const req = route.request(), url = new URL(req.url()), path = url.pathname, method = req.method();
      check(req.frame() === page.mainFrame() && !url.username && !url.password && !url.hash &&
        !req.redirectedFrom(), 'mr-frame');
      if (url.origin === site) {
        check(method === 'GET' && assets.test(path) && !req.postDataBuffer() &&
          (!req.isNavigationRequest() || path === '/' && !url.search && cursor === 0), 'mr-asset');
        return await route.continue();
      }
      check(url.origin === api, 'mr-api');
      const intent = method === 'OPTIONS' ? req.headers()['access-control-request-method'] : method;
      const slot = ticket;
      if (intent === 'GET') narrow(url);
      else check(slot && !slot.claimed && path === endpoint && !url.search &&
        intent === (slot.action === 'logout' ? 'DELETE' : 'POST'), 'mr-ticket');
      if (method === 'OPTIONS') return await route.continue();
      active++; tracked = true;
      const headers = await req.allHeaders();
      check(['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)),
        'mr-transport');
      const beforeLogin = cursor === 0 && !auth && !slot?.claimed;
      const afterLogout = slot?.action === 'logout' && slot.ack && !auth;
      if (path === factor) check(method === 'GET' && !headers.authorization, 'mr-factor-auth');
      else if (method === 'POST') check(!headers.authorization && beforeLogin, 'mr-anonymous');
      else check(auth && /^Bearer [^\s,]+$/.test(headers.authorization || '') &&
        digest(headers.authorization) === auth, 'mr-bearer');
      if (method === 'GET') check(!req.postDataBuffer(), 'mr-read-body');
      else {
        check(slot && slot === ticket && !slot.claimed && headers.origin === site, 'mr-duplicate');
        slot.claimed = true;
        if (method === 'DELETE') {
          check(cursor === stages.length && !req.postDataBuffer(), 'mr-logout');
        } else {
          const body = req.postDataJSON();
          check(anonymous && initial && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] || '') &&
            req.postData() === JSON.stringify(body) && typeof body.password === 'string' && body.password.length > 5 &&
            body.password !== initial && same({ ...body, password: '' }, {
              username: account, password: '', emailCode: '', captchaCode: '', captchaUuid: '', loginDevice: 1,
            }), 'mr-login-body');
          initial = '';
          anonymous = false;
        }
        clean();
        await witness(slot.action, 'sent', { method, path });
      }
      clean();
      const response = await route.fetch({ ...(method === 'GET' ? { url: url.href } : {}),
        maxRedirects: 0, maxRetries: 0, timeout: 30000 });
      try {
        check(response.status() === 200 && response.url() === url.href &&
          response.headers()['content-type']?.includes('application/json'), 'mr-http');
        const { code, data } = await response.json();
        check(code === 0, 'mr-code');
        if (method === 'GET') {
          if (path === factor) {
            check(data === false, 'mr-factor');
            if (beforeLogin || afterLogout) anonymous = true;
          }
          observe(url, data);
        } else {
          check(slot && slot === ticket && slot.claimed && !slot.ack, 'mr-ack');
          if (slot.action === 'login') {
            check(typeof data?.token === 'string' && data.token, 'mr-token');
            auth = digest('Bearer ' + data.token);
            identify(data);
          } else {
            check(data == null, 'mr-empty');
            auth = '';
          }
          await witness(slot.action, 'ack', { status: 200, code });
          slot.ack = true;
        }
        await route.fulfill({ response });
        if (method !== 'GET' && slot) slot.delivered = true;
      } finally { await response.dispose(); }
    } catch (e) {
      failed ||= reason(e);
      await route.abort('blockedbyclient').catch(() => {});
    } finally {
      if (tracked) { active--; last = Date.now(); }
    }
  }

  async function quiet(ready: () => boolean) {
    const limit = Date.now() + 40000;
    do {
      clean();
      if (ready() && !active && Date.now() - last > 450) return;
      await page.waitForTimeout(100);
    } while (Date.now() < limit);
    check(false, 'mr-timeout');
  }
  async function submit(action: Action, click: () => Promise<void>) {
    await quiet(() => true);
    check(!ticket, 'mr-busy');
    const slot: Ticket = { action, claimed: false, ack: false, delivered: false };
    ticket = slot;
    await click();
    await quiet(() => slot.delivered);
    check(slot.claimed && slot.ack && ticket === slot, 'mr-receipt');
  }
  async function finish(step: Action, facts: Record<string, unknown>) {
    clean();
    check(ticket?.action === step && ticket.delivered, 'mr-phase');
    ticket = undefined;
    await witness(step, 'read', { verified: true, ...facts });
    clean();
  }
  async function settled() {
    await quiet(() => true);
    await root().locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').first().waitFor({ state: 'hidden' });
    check(page.url() === location && !await root().locator('.ant-alert-error').count() &&
      !await root().locator('.table-operate-block button:visible').filter({ hasText: /添加成员|个人授权|重置密码|批量删除/ }).count(),
      'mr-list-permissions');
  }
  async function query(n: number, stage: string) {
    const keyword = samples[n];
    await input().fill(keyword);
    const before = receipts.length;
    await input().press('Enter');
    await quiet(() => receipts.length > before);
    await settled();
    const result = receipts[before];
    check(receipts.length === before + 1 && result.stage === stage && result.keyword === keyword && result.all &&
      await input().inputValue() === keyword && await rows().count() === result.count, 'mr-list');
    if (result.count) {
      const item = rows().first(), text = await item.innerText();
      check(await item.getAttribute('data-row-key') === (n === 0 ? ids.userId : targetId) &&
        text.includes(keyword) && text.includes(n === 0 ? name : '韩禾') === (stage !== 'hide-fields'), 'mr-row');
    }
    return result.count;
  }
  async function inspectStage(stage: string) {
    check(stage === stages[cursor] && !loggedOut, 'mr-stage');
    await page.bringToFront();
    await quiet(() => current() === stage && receipts.at(-1)?.stage === stage);
    await page.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'));
    await input().waitFor({ state: 'visible' });
    await settled();
    if (prior) {
      check(!await prior.evaluate(node => node.isConnected), 'mr-old-row');
      await prior.dispose();
      prior = null;
    }
    const nameVisible = stage !== 'hide-fields';
    const head = await root().locator('thead:visible').allTextContents();
    check(head.join('').includes('登录账号') && head.join('').includes('姓名') === nameVisible, 'mr-header');
    const form = page.locator('.query-form:visible').filter({ has: input() });
    const all = form.locator('.ant-radio-button-wrapper').filter({ hasText: '全部' });
    if (!await all.locator('input').isChecked()) {
      const before = receipts.length;
      await all.click();
      await quiet(() => receipts.length > before);
      await settled();
    }
    check(await all.locator('input').isChecked(), 'mr-disabled');
    const counts: number[] = [];
    // 最后保留指定部门的非空资料，下一轮先核实旧节点失效，再查询四个受控样本。
    for (const n of [0, 2, 3, 1]) counts[n] = await query(n, stage);
    if (counts[1] && cursor < stages.length - 1) {
      prior = await rows().first().elementHandle();
      check(prior, 'mr-handoff');
    }
    check(current() === stage && revisions.length === cursor + 1 && identities >= cursor + 2, 'mr-refresh');
    cursor++;
    return { verified: true, stage, counts, nameVisible, readOnly: true, identityReads: identities,
      queries: 4, targetId: counts[1] ? targetId : '' };
  }
  async function login(secret: string) {
    check(!ctx.pages().length && typeof secret === 'string' && secret.length > 5 && !owner, 'mr-context');
    owner = identity();
    approved();
    page = await ctx.newPage();
    ctx.on('page', extra);
    page.on('download', d => { failed ||= 'mr-download'; void d.cancel().catch(() => {}); });
    page.on('dialog', d => { failed ||= 'mr-dialog'; void d.dismiss().catch(() => {}); });
    page.on('filechooser', () => { failed ||= 'mr-file'; });
    await ctx.route('**/*', guard);
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(site + '/#/login', { waitUntil: 'domcontentloaded' });
    await quiet(() => anonymous);
    await username().fill(account);
    check(!await page.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count(),
      'mr-interactive');
    initial = secret;
    secret = '';
    await page.getByPlaceholder('请输入密码', { exact: true }).fill(initial);
    await submit('login', () => page.locator('.login-form button.btn').click());
    await page.waitForURL(u => u.origin === site && u.hash.startsWith('#/home'));
    await avatar().waitFor({ state: 'visible' });
    await quiet(() => current() === 'login');
    const before = identities;
    await page.goto('about:blank');
    await page.goto(location, { waitUntil: 'domcontentloaded' });
    await quiet(() => identities > before);
    const viewer = await inspectStage('login');
    await finish('login', { administrator: false, viewer });
  }
  async function logout() {
    check(cursor === stages.length && page.url() === location && !loggedOut && !!auth, 'mr-logout-order');
    await page.bringToFront();
    await settled();
    await avatar().click();
    anonymous = false;
    await submit('logout', () => page.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }).click());
    await page.waitForURL(u => u.origin === site && u.hash.startsWith('#/login'));
    await username().waitFor({ state: 'visible' });
    await quiet(() => anonymous);
    check(!auth && await page.evaluate(() => !Object.keys(localStorage).some(key =>
      /^di-plus-admin:[^:]+:user_token$/.test(key) && localStorage.getItem(key))), 'mr-local-session');
    loggedOut = true;
    await finish('logout', { loggedOut: true });
    await close();
  }
  async function close() {
    if (closed) return;
    closed = true;
    initial = auth = '';
    ctx.off('page', extra);
    try { if (page && !page.isClosed()) await page.close(); }
    finally { await ctx.unroute('**/*', guard); }
  }
  async function run<T>(fn: () => Promise<T>) {
    check(!failed && !busy && !closed, 'mr-order');
    busy = true;
    try { return await fn(); }
    catch (e) {
      failed ||= reason(e);
      const frames = [...String((e as Error).stack).matchAll(/multi-role-viewer\.ts:(\d+):/g)].slice(0, 6).map(m => m[1]);
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'MR-viewer-stop', batch, cursor, identities,
        lists: receipts.length, revisions: revisions.length, reason: failed, frames }));
      throw Object.assign(Error('普通成员组合权限核验中止'), { issue: failed });
    } finally { initial = ''; busy = false; }
  }
  return Object.freeze({
    login: (secret: string) => run(() => login(secret)),
    verify: (key: string) => run(() => inspectStage(key)),
    logout: () => run(logout),
    close,
  });
}
