import type { BrowserContext, ElementHandle, Page, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

type Ids = { roleId: string; userId: string; newId: string };
type Step = 'login' | 'reject' | 'add' | 'logout';
type Witness = (step: Step, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => void | Promise<void>;
type Ticket = { step: Step; claimed: boolean; sent: boolean; ack: boolean; delivered: boolean };
const batch = 'DEMO-UA-0102A', account = batch + '-U', name = '演练白桦岗';
const departmentId = '860723000000011', departmentName = 'DEMO · 商品开发部';
const sample = Object.freeze({
  departmentId, realName: '演练青松岗', username: batch + '-N', phone: '14002100352', disabledFlag: false,
});
const endpoint = '/admin/login', version = endpoint + '/permission-version', factor = endpoint + '/two-factor';
const users = '/admin/user', list = users + '/page', options = '/admin/department/options';
const location = site + '/#/system/user/index';
const reads = new Set([endpoint, version, factor, '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/helpDoc/list/0', '/admin/support/helpDoc/list/4',
  '/admin/support/tableColumn/10001', options]);
const assets = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const paths = { login: endpoint, logout: endpoint, reject: users, add: users };
const fresh = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id)
  && BigInt(id) <= 9223372036854775807n;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function check(value: unknown, issue: string): asserts value {
  if (!value) throw Object.assign(Error('新增员工撤授复验未通过'), { issue });
}
const reason = (e: any) => /^ua-[a-z-]{1,60}$/.test(e?.issue || '') ? e.issue as string : 'ua-runtime';

// 只认这一名普通成员及原生生效权限。角色绑定、部门范围及无个人授权另由每步独立核库确认。
function inspect(data: any, ids: Ids) {
  check(data?.id === ids.userId && data.username === account && data.realName === name &&
    data.departmentId === departmentId && data.administratorFlag === false && data.disabledFlag === false &&
    (data.roleIdList == null || same(data.roleIdList, [ids.roleId])) && typeof data.permissionVersion === 'string' &&
    data.permissionVersion && Array.isArray(data.menuList) && Array.isArray(data.fieldPermissions), 'ua-identity');
  const fields: string[] = [];
  for (const f of data.fieldPermissions) {
    if (!f.canView && !f.canEdit) continue;
    check(f.resourceCode === 'systemUser' && f.canView === true && f.canEdit === true, 'ua-field');
    fields.push(f.fieldCode);
  }
  check(same(fields.sort(), Object.keys(sample).sort()), 'ua-fields');
  const seen = new Set<string>();
  for (const m of data.menuList) {
    const command = m.id === '102' ? 'system:user:add' : m.id === '107' ? 'system:user:query' : '';
    check(['1', '4', '102', '107'].includes(m.id) && !seen.has(m.id) && m.disabledFlag !== true &&
      m.menuType === (command ? 3 : m.id === '4' ? 2 : 1) &&
      (command ? m.webPerms === command && m.apiPerms === command : !m.apiPerms && !m.webPerms), 'ua-menu');
    seen.add(m.id);
  }
  check(seen.has('4') && seen.has('107'), 'ua-query');
  return seen.has('102');
}

function checkDepartment(data: any[]) {
  const flatten = (rows: any[]): any[] => rows.flatMap(d => [d, ...flatten(d.children || [])]);
  const matches = flatten(data).filter(d => d.id === departmentId || d.departmentName === departmentName);
  check(matches.length === 1 && matches[0].id === departmentId && matches[0].departmentName === departmentName,
    'ua-department');
}

// 每个实例仅允许一次完整流程。prepare 持有浏览器原请求，调用方完成撤权和核库后才能以 revoke 释放。
export function createUserAddViewer(ctx: BrowserContext, ids: Ids, witness: Witness) {
  let page: Page, owner = '', auth = '', initial = '', created = '', failed = '';
  let phase: 'new' | 'granted' | 'held' | 'denied' | 'created' | 'out' | 'closed' = 'new';
  let busy = false, anonymous = false, inFlight = 0, last = 0;
  let revision = '', grants = -1, identities = 0, departments = 0, lists = 0, details = 0;
  let ticket: Ticket | undefined, release: ((allow: boolean) => void) | undefined;
  let original: ElementHandle | null = null, button: ElementHandle | null = null;
  const extra = () => { failed ||= 'ua-extra-page'; };
  function approved() {
    check(process.env.DI_UA_BATCH === batch && process.env.DI_UA_APPLY === batch &&
      process.env.DI_UA_WAIT_CHECKPOINT === '1' && process.env.DI_UA_PREFLIGHT !== '1' &&
      process.env.QA_DI_REF_DEV === 'verified-original-di-plus' && process.env.BASE_URL === site &&
      fresh(ids.roleId) && fresh(ids.userId) && ids.userId !== ids.roleId && ids.newId === created &&
      owner === ids.roleId + '/' + ids.userId, 'ua-gate');
  }
  function clean() {
    approved();
    check(!failed && phase !== 'closed' && !page.isClosed() && ctx.pages().length === 1 &&
      ctx.pages()[0] === page, failed || 'ua-page');
  }
  function identify(data: any) {
    const add = inspect(data, ids);
    check(typeof data.token === 'string' && data.token && auth === digest('Bearer ' + data.token), 'ua-login-token');
    if (grants === -1) {
      check(add && phase === 'new', 'ua-initial-rights');
      grants = 0;
    } else if (revision !== data.permissionVersion) {
      check(grants === 0 && phase === 'held' && !add || grants === 1 && phase === 'denied' && add,
        'ua-unexpected-revision');
      grants++;
    }
    check(add === (grants !== 1), 'ua-effective');
    revision = data.permissionVersion;
    identities++;
  }
  function row(data: any) {
    check(fresh(data?.id) && ![ids.roleId, ids.userId].includes(data.id) &&
      Object.entries(sample).every(([key, value]) => data[key] === value) &&
      data.administratorFlag == null && data.roleIdList == null && data.roleNameList == null &&
      data.positionId == null && data.email == null && data.remark == null, 'ua-user');
    if (!created) {
      check(ticket?.step === 'add' && ticket.ack && !ids.newId, 'ua-unplanned-user');
      created = ids.newId = data.id;
    }
    check(created === data.id, 'ua-id-changed');
  }
  function narrow(url: URL) {
    const p = url.pathname, q = url.searchParams;
    if (p === list) {
      check(q.size === new Set(q.keys()).size && q.get('pageNum') === '1' &&
        /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '') &&
        [...q.keys()].every(k => ['keyword', 'disabledFlag', 'pageNum', 'pageSize'].includes(k)) &&
        (!q.has('disabledFlag') || q.get('disabledFlag') === 'false') &&
        (!q.get('keyword') || q.get('keyword') === sample.username), 'ua-filter');
      // 首屏、权限热刷新和保存后的自动查询也限定到同一用户名。
      q.set('keyword', sample.username);
    } else check(!url.search && (reads.has(p) || created && p === users + '/' + created), 'ua-read');
  }
  function observe(p: string, data: any) {
    if (p === endpoint) identify(data);
    if (p === version) check(typeof data === 'string' && !!data &&
      (data === revision || phase === 'held' && grants === 0 || phase === 'denied' && grants === 1), 'ua-version');
    if (p === options) { checkDepartment(data); departments++; }
    if (p === list) {
      const expected = Number(!!created || ticket?.step === 'add' && ticket.ack);
      check(Array.isArray(data?.list) && Number(data.total) === expected && data.list.length === expected, 'ua-total');
      if (expected) row(data.list[0]);
      lists++;
    }
    if (created && p === users + '/' + created) { row(data); details++; }
  }
  async function guard(route: Route) {
    let tracked = false;
    try {
      clean();
      const req = route.request(), url = new URL(req.url()), path = url.pathname, method = req.method();
      check(req.frame() === page.mainFrame() && !url.username && !url.password && !url.hash &&
        !req.redirectedFrom(), 'ua-frame');
      if (url.origin === site) {
        check(method === 'GET' && assets.test(path) && !req.postDataBuffer() &&
          (!req.isNavigationRequest() || path === '/' && !url.search && (phase === 'new' || phase === 'created')),
          'ua-asset');
        return await route.continue();
      }
      check(url.origin === api, 'ua-api');
      const intent = method === 'OPTIONS' ? req.headers()['access-control-request-method'] : method;
      const current = ticket;
      if (intent === 'GET') narrow(url);
      else check(current && !current.claimed && !url.search && paths[current.step] === path &&
        intent === (current.step === 'logout' ? 'DELETE' : 'POST'), 'ua-ticket');
      if (method === 'OPTIONS') return await route.continue();
      inFlight++; tracked = true;
      const headers = await req.allHeaders();
      check(['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)),
        'ua-transport');
      // 路由切换重挂登录页时仍可触发匿名双因子探测。只有登录前、退出后发出的请求才是对应证据。
      const beforeLogin = phase === 'new' && !auth && !current?.claimed;
      const afterLogout = current?.step === 'logout' && current.ack && !auth;
      if (path === factor) {
        check(method === 'GET' && !headers.authorization, 'ua-factor-auth');
      } else if (path === endpoint && method === 'POST') {
        check(!headers.authorization && beforeLogin, 'ua-anonymous');
      } else check(auth && /^Bearer [^\s,]+$/.test(headers.authorization || '') &&
        digest(headers.authorization) === auth, 'ua-bearer');
      if (method === 'GET') check(!req.postDataBuffer(), 'ua-read-body');
      else {
        check(current && current === ticket && !current.claimed && headers.origin === site, 'ua-duplicate');
        current.claimed = true;
        if (method === 'DELETE') {
          check(grants === 2 && created && details && !req.postDataBuffer(), 'ua-logout');
        } else {
          const body = req.postDataJSON();
          check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] || '') &&
            req.postData() === JSON.stringify(body), 'ua-json');
          if (current.step === 'login') {
            check(anonymous && initial && typeof body.password === 'string' && body.password.length > 5 &&
              body.password !== initial && same({ ...body, password: '' }, {
                username: account, password: '', emailCode: '', captchaCode: '', captchaUuid: '', loginDevice: 1,
              }), 'ua-login-body');
            initial = '';
            anonymous = false;
          } else {
            check(page.url() === location && !created && same(body, sample), 'ua-add-body');
            if (current.step === 'reject') {
              check(phase === 'granted' && grants === 0 && !release, 'ua-hold');
              const allowed = await new Promise<boolean>(resolve => { release = resolve; });
              check(allowed && stillRevoked(), 'ua-release');
            } else check(phase === 'denied' && grants === 2, 'ua-restore');
          }
        }
        clean();
        check(ticket === current && !current.sent, 'ua-replay');
        current.sent = true;
        await witness(current.step, 'sent', { method, path });
      }
      clean();
      const response = await route.fetch({ ...(method === 'GET' ? { url: url.href } : {}),
        maxRedirects: 0, maxRetries: 0, timeout: 30000 });
      try {
        check(response.status() === 200 && response.url() === url.href &&
          response.headers()['content-type']?.includes('application/json'), 'ua-http');
        const { code, data } = await response.json();
        if (method === 'GET') {
          check(code === 0, 'ua-read-code');
          if (path === factor) {
            check(data === false, 'ua-factor');
            if (beforeLogin || afterLogout) anonymous = true;
          }
          observe(path, data);
        } else {
          check(current && current === ticket && current.sent && !current.ack, 'ua-ack');
          check(code === (current.step === 'reject' ? 30005 : 0), 'ua-write-code');
          if (current.step === 'login') {
            check(typeof data?.token === 'string' && data.token, 'ua-token');
            auth = digest('Bearer ' + data.token);
            identify(data);
          } else if (current.step === 'add') {
            // 由页面接收一次性初始密码。这里不保存、打印、复制或签收该值。
            check(typeof data === 'string' && data.length > 5, 'ua-created');
          } else {
            check(data == null, 'ua-empty');
            if (current.step === 'logout') auth = '';
          }
          await witness(current.step, 'ack', { status: 200, code });
          current.ack = true;
        }
        await route.fulfill({ response });
        if (method !== 'GET' && current) current.delivered = true;
      } finally { await response.dispose(); }
    } catch (e) {
      failed ||= reason(e);
      await route.abort('blockedbyclient').catch(() => {});
    } finally {
      if (tracked) { inFlight--; last = Date.now(); }
    }
  }

  function stillRevoked() {
    return phase === 'held' && grants === 1 && !created && page.url() === location;
  }
  function arm(step: Step) {
    clean();
    check(!ticket && !inFlight, 'ua-busy');
    ticket = { step, claimed: false, sent: false, ack: false, delivered: false };
  }
  async function quiet(ready: () => boolean, parked = false) {
    const limit = Date.now() + 40000;
    do {
      clean();
      if (ready() && inFlight === Number(parked) && Date.now() - last > 450) return;
      await page.waitForTimeout(100);
    } while (Date.now() < limit);
    check(false, 'ua-not-ready');
  }
  const addButton = () => page.locator('.user-container .table-operate-block button')
    .filter({ hasText: /^\s*添加成员\s*$/ });
  const input = () => page.getByPlaceholder('姓名/手机号/登录账号', { exact: true });
  const panel = () => page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入登录名') });
  const loginInput = () => page.getByPlaceholder('请输入用户名', { exact: true });
  const avatar = () => page.locator('button[aria-label$="账户菜单"]:visible').first();
  const delivered = () => !!ticket?.delivered;
  async function finish(step: Step, facts: Record<string, unknown>) {
    clean();
    check(ticket?.step === step && ticket.sent && ticket.ack && ticket.delivered && !release,
      'ua-checkpoint');
    ticket = undefined;
    await witness(step, 'read', { verified: true, ...facts });
    clean();
  }
  async function queryEmpty() {
    const before = lists;
    check(page.url() === location && !created, 'ua-user-page');
    await input().fill(sample.username);
    await input().press('Enter');
    await quiet(() => lists > before);
    check(await input().inputValue() === sample.username &&
      !await page.locator('.user-container tr.ant-table-row').count(), 'ua-not-empty');
  }
  async function fill() {
    check(await addButton().count() === 1 && await addButton().isEnabled() && !await panel().count(), 'ua-no-add');
    await addButton().click();
    const form = panel();
    const login = form.getByPlaceholder('请输入登录名');
    await login.waitFor({ state: 'visible' });
    check(!await login.inputValue() && !await form.locator('[data-change-field="roleIdList"]').count() &&
      !await form.getByPlaceholder('请输入姓名').inputValue() &&
      !await form.getByPlaceholder('请输入手机号').inputValue(), 'ua-draft');
    await login.fill(sample.username);
    await form.getByPlaceholder('请输入姓名').fill(sample.realName);
    await form.getByPlaceholder('请输入手机号').fill(sample.phone);
    const control = form.locator('[data-change-field="departmentId"] .ant-select');
    // 部门选项异步加载。等表单稳定后再筛选，避免数据返回时树只剩折叠的父节点。
    await quiet(() => departments > 0);
    await control.locator('.ant-select-selector').click();
    await control.locator('input').fill(departmentName);
    const match = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible')
      .filter({ hasText: /^\s*DEMO · 商品开发部\s*$/ });
    await quiet(() => departments > 0);
    if (!await match.count()) {
      const parent = page.locator('.ant-select-dropdown:visible .ant-select-tree-treenode')
        .filter({ hasText: /^\s*DEMO · 示例事业部\s*$/ });
      const expand = parent.locator('.ant-select-tree-switcher_close');
      if (await expand.count() === 1) await expand.click();
    }
    await match.click();
    await login.focus();
    await quiet(() => departments > 0);
    check((await control.innerText()).includes(departmentName) && (await form.innerText()).includes('启用') &&
      (await login.inputValue()) === sample.username, 'ua-form');
  }
  async function save(step: 'reject' | 'add') {
    const action = panel().locator('button:visible').filter({ hasText: /^\s*保\s*存\s*$/ });
    check(await action.count() === 1 && await action.isEnabled(), 'ua-save');
    arm(step);
    await action.click();
  }
  async function login(secret: string) {
    check(!ctx.pages().length && typeof secret === 'string' && secret.length > 5 && !ids.newId, 'ua-empty-context');
    owner = ids.roleId + '/' + ids.userId;
    approved();
    page = await ctx.newPage();
    ctx.on('page', extra);
    page.on('download', d => { failed ||= 'ua-download'; void d.cancel().catch(() => {}); });
    page.on('dialog', d => { failed ||= 'ua-dialog'; void d.dismiss().catch(() => {}); });
    page.on('filechooser', () => { failed ||= 'ua-file'; });
    await ctx.route('**/*', guard);
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(site + '/#/login', { waitUntil: 'domcontentloaded' });
    await quiet(() => anonymous);
    await loginInput().fill(account);
    check(!await page.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count(),
      'ua-interactive');
    initial = secret;
    secret = '';
    await page.getByPlaceholder('请输入密码', { exact: true }).fill(initial);
    await quiet(() => anonymous);
    arm('login');
    await page.locator('.login-form button.btn').click();
    await quiet(delivered);
    await page.waitForURL(u => u.origin === site && u.hash.startsWith('#/home'));
    await avatar().waitFor({ state: 'visible' });
    await quiet(() => grants === 0);
    // 登录后独立从原生入口核实 GET 登录信息。直至复授后新增回读结束，保留这份文档。
    const before = identities;
    await page.goto('about:blank');
    await page.goto(location, { waitUntil: 'domcontentloaded' });
    await quiet(() => identities > before && lists > 0 && departments > 0);
    await addButton().waitFor({ state: 'visible' });
    await queryEmpty();
    check(grants === 0, 'ua-login-stage');
    phase = 'granted';
    await finish('login', { administrator: false, add: true });
  }
  async function prepare() {
    await page.bringToFront();
    await quiet(() => grants === 0);
    check(page.url() === location && auth && !created && !release, 'ua-prepare');
    button = await addButton().elementHandle();
    await fill();
    original = await panel().getByPlaceholder('请输入登录名').elementHandle();
    check(button && original, 'ua-controls');
    await save('reject');
    // 此时只有被截停的那一笔仍在途。既未调用 fetch，也未生成 sent 见证。
    await quiet(() => !!release && !!ticket?.claimed && !ticket.sent, true);
    phase = 'held';
  }
  async function revoke() {
    check(release && original && button && ticket?.step === 'reject' && !ticket.sent, 'ua-missing-hold');
    await page.bringToFront();
    await quiet(stillRevoked, true);
    await input().waitFor({ state: 'visible' });
    await addButton().waitFor({ state: 'detached' });
    await page.getByPlaceholder('请输入登录名').waitFor({ state: 'detached' });
    check(!await original.evaluate(node => node.isConnected) && !await button.evaluate(node => node.isConnected) &&
      !await panel().count() && !await addButton().count() && stillRevoked(), 'ua-old-page');
    await original.dispose();
    await button.dispose();
    original = button = null;
    const resume = release;
    release = undefined;
    resume(true);
    await quiet(delivered);
    await queryEmpty();
    check(stillRevoked() && !await addButton().count(), 'ua-rejected');
    phase = 'denied';
    await finish('reject', { held: true, buttonHidden: true, draftDetached: true, total: 0 });
  }
  async function restore() {
    await page.bringToFront();
    await quiet(() => grants === 2 && page.url() === location);
    await addButton().waitFor({ state: 'visible' });
    await queryEmpty();
    await fill();
    const before = lists;
    await save('add');
    await quiet(() => delivered() && lists > before && !!created && details > 0);
    const result = page.locator('.user-container tr.ant-table-row[data-row-key="' + created + '"]').first();
    await result.waitFor({ state: 'visible' });
    // 一次性凭据弹窗可能覆盖记录面板，只检查公开的账号字段，不操作“复制密码并关闭”。
    await page.locator('.ant-modal:visible button.account-copy').waitFor({ state: 'visible' });
    const form = panel();
    await form.getByText('用户详情', { exact: true }).first().waitFor({ state: 'visible' });
    check(grants === 2 && page.url() === location && (await result.innerText()).includes(sample.realName) &&
      await form.getByPlaceholder('请输入登录名').inputValue() === sample.username &&
      await form.getByPlaceholder('请输入姓名').inputValue() === sample.realName &&
      await form.getByPlaceholder('请输入手机号').inputValue() === sample.phone &&
      !await form.locator('[data-change-field="roleIdList"]').count() &&
      !await form.locator('button:visible').filter({ hasText: /^\s*保\s*存\s*$/ }).count(), 'ua-readback');
    phase = 'created';
    await finish('add', { restored: true, administratorHidden: true, disabled: false, total: 1 });
  }
  async function logout() {
    const before = identities;
    // 离开文档销毁一次性凭据弹窗，不接触系统剪贴板。
    await page.goto('about:blank');
    await page.goto(site + '/#/home', { waitUntil: 'domcontentloaded' });
    await quiet(() => grants === 2 && identities > before);
    await avatar().click();
    await quiet(() => true);
    anonymous = false;
    arm('logout');
    await page.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }).click();
    await page.waitForURL(u => u.origin === site && u.hash.startsWith('#/login'));
    await loginInput().waitFor({ state: 'visible' });
    await quiet(() => delivered() && anonymous);
    check(!auth && await page.evaluate(() => !Object.keys(localStorage).some(key =>
      /^di-plus-admin:[^:]+:user_token$/.test(key) && localStorage.getItem(key))), 'ua-local-session');
    phase = 'out';
    await finish('logout', { loggedOut: true });
    await close();
  }
  async function close() {
    if (phase === 'closed') return;
    phase = 'closed';
    release?.(false);
    release = undefined;
    initial = auth = '';
    ctx.off('page', extra);
    try { if (page && !page.isClosed()) await page.close(); }
    finally { await ctx.unroute('**/*', guard); }
  }
  async function run(expected: typeof phase, fn: () => Promise<void>) {
    check(!failed && !busy && phase === expected, 'ua-order');
    busy = true;
    try { await fn(); }
    catch (e) {
      failed ||= reason(e);
      release?.(false);
      release = undefined;
      check(false, failed);
    } finally { initial = ''; busy = false; }
  }
  return Object.freeze({
    login: (secret: string) => run('new', () => login(secret)),
    prepare: () => run('granted', prepare),
    revoke: () => run('held', revoke),
    restore: () => run('denied', restore),
    logout: () => run('created', logout),
    close,
  });
}
