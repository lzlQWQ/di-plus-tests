import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
const batch = 'DEMO-EH-240';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserMenuAndGroup', 'smMenuGroup/listPage',
]);
const treePath = 'depot/getTreePage';
const listPath = 'baEmployee/listPage';
type Ticket = { state: 0 | 1; request?: Request; passed?: boolean };


function check(value: unknown): asserts value {
  if (!value) throw new Error('核验条件未满足');
}
function readState(origin: string) {
  const saved = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))'],
    { input: readFileSync(process.env.DI_OLD_STATE!), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 48_000_000 });
  check(saved.status === 0 && !saved.stderr && saved.stdout.trim());
  const access = JSON.parse(Buffer.from(saved.stdout.trim(), 'base64').toString());
  check(access.origin === origin && access.state.origins.length === 1 && access.state.origins[0].origin === origin
    && access.state.cookies.every((c: {domain: string}) => c.domain === new URL(origin).hostname));
  return access;
}
async function locate(page: Page, screen: { title: string }) {
  const menu = page.locator('.el-menu-item').filter({ hasText: new RegExp('^\\s*' + screen.title + '\\s*$') });
  await menu.waitFor({ state: 'attached' });
  await expect(menu).toHaveCount(1);
  for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
    if (await menu.isVisible()) break;
    await parent.locator(':scope > .el-submenu__title').hover();
  }
  await menu.click();
  await page.mouse.move(950, 150);
}
test('YZ-EH-240 旧站员工档案查询授权及在职、离职双码对照', async ({ browser }, info) => {
  test.setTimeout(160_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, tree: 0, list: 0, preferences: 0, writes: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', verified = 0, unsafe = false;
  let pending: Ticket | undefined;
  // 非空模式限定已核实的当前测试岗。工号、员工详情和个人参数不写回执。
  const self = process.env.DI_OLD_EMPLOYEE_SELF;
  const synthetic = () => batch + '-' + randomUUID().replaceAll('-', '').toUpperCase();
  const marker = [self || synthetic(), synthetic()].join(',');
  const sample = self ? '测试岗本人和合成码' : marker;
  let sent = 0, treeSent = false, queryGranted = false, menuReady = false;
  const inspectAccess = process.env.DI_OLD_EMPLOYEE_ACCESS === 'compare-actions';
  let restricted = false;
  let branch: string | undefined;
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_EMPLOYEE === batch && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
      info.project.use.headless && info.project.use.video === 'off' && info.project.use.screenshot === 'off' && info.project.use.trace === 'off');
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da'
      && new URL(base).port === '30085');
    if (self !== undefined) check(inspectAccess && /^\d{3,10}$/.test(self) &&
      process.env.DI_OLD_EMPLOYEE_MATCH === 'verified-active-self-same-depot');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked.websocket++; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    const urlFor = (name: string) => base + '/smagar/' + name;
    await ctx.route('**/*', async route => {
      const req = route.request();
      try {
        const u = new URL(req.url());
        if (u.origin !== base || u.username || u.password || req.redirectedFrom() || req.frame() !== page.mainFrame()) {
          blocked.external++;
          return await route.abort();
        }
        const key = u.pathname.startsWith('/smagar/') ? u.pathname.substring(8) : '';
        const asset = req.method() === 'GET' && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json)|(?:icons|assets|static)\/[\w@./+-]+\.(?:png|svg|webp))$/.test(key);
        const params = new URLSearchParams(req.postData() ?? '');
        const preferences = key === 'smUser/getUserParams' && req.method() === 'POST' && !u.search &&
          [...params.keys()].every(k => ['moduleCodes', 'useLang', 'isShowLoading'].includes(k)) &&
          params.getAll('moduleCodes').length === 1 &&
          params.get('moduleCodes')!.split(',').every(code => /^(smTheme|mainVue(?:cn)?|baEmployee|depot)$/.test(code));
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        const ticket = pending;
        if (key === treePath || key === listPath) {
          check(req.method() === 'POST' && !u.search && req.headers().origin === base &&
            ['fetch', 'xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(JSON.stringify(body) === req.postData());
          if (key === treePath) {
            // 只有原生页面首次加载部门树。树可能含负责人等信息，禁止解析、采集或输出树内容。
            if (!menuReady || unsafe || treeSent || stage !== '员工档案入口') {
              blocked.tree++;
              return await route.abort();
            }
            check(body.isOuter === 0 && body.isCheckDepots === 1 && body.enabled == null &&
              Object.keys(body).every(k => ['isOuter', 'isCheckDepots', 'enabled'].includes(k)));
            treeSent = true;
          } else {
            if (!ticket || ticket.request || !treeSent || !queryGranted || unsafe) {
              blocked.list++;
              return await route.abort();
            }
            // BaEmployeeDAO.getPage 仅在 employee 含英文逗号时按编码或姓名 IN 匹配。
            note('shape', { exact: body.employee === marker, stateMatches: body.state === ticket.state,
              treeType: typeof body.treeid, hasTree: !!body.treeid, page: body.pageNO, size: body.pageSize,
              treeFormat: /^[\d.\/-]+$/.test(String(body.treeid)), keys: Object.keys(body).filter(k => /^[a-zA-Z]+$/.test(k)) });
            check(body.employee === marker && body.state === ticket.state && body.isCheckDepots === 1 &&
              body.pageNO === 1 && [50, 100, 200, 500, 1000].includes(body.pageSize) &&
              typeof body.treeid === 'string' && /^[\d.\/-]+$/.test(body.treeid) &&
              (branch === undefined || branch === body.treeid) &&
              (body.parentId == null || /^-?\d+$/.test(String(body.parentId))) &&
              body.code === '' && body.name === '' && body.showUnEnabledDepot === true &&
              body.entryBeginDate == null && body.entryEndDate == null &&
              Array.isArray(body.queryDate) && body.queryDate.length === 0 &&
              ['', 'id', 'code'].includes(body.sortName) && ['', 'asc', 'desc'].includes(body.sortOrder) &&
              Object.keys(body).every(k => ['pageNO', 'pageSize', 'sortName', 'sortOrder', 'multiSortOrder',
                'employee', 'state', 'code', 'name', 'isChanged', 'isCheckDepots', 'treeid', 'parentId',
                'entryBeginDate', 'entryEndDate', 'queryDate', 'showUnEnabledDepot'].includes(k)));
            if (body.multiSortOrder != null) {
              check(Object.values(body.multiSortOrder).every(v => Array.isArray(v) && !v.length));
            }
            branch = body.treeid;
            ticket.request = req;
            note('sent-' + ++sent, { path: key, employee: sample, state: body.state, pageNO: body.pageNO,
              pageSize: body.pageSize, isCheckDepots: 1, sameTree: true, original: true, match: 'IN' });
          }
        } else if (!asset && !boot && !preferences) {
          blocked.other++;
          if (/^[a-zA-Z]+\/[a-zA-Z]+$/.test(key)) note('refused', { key });
          // 旧页更改筛选输入时尝试存个人参数。拒绝请求，不允许进入服务器。
          if (key === 'smUser/saveUserParams') {
            blocked.preferences++;
            return await route.abort('blockedbyclient');
          }
          if (key !== 'smUser/getUserPrints' && /(save|insert|update|delete|submit|add|export|remove|upload|print|import)/i.test(key)) {
            blocked.writes++;
            unsafe = true;
          }
          return await route.abort();
        }
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        try {
          if (res.status() >= 300 && res.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (boot || preferences) {
            const code = await res.json().then(body => Number(body.code)).catch(() => null);
            note('read', { key, status: res.status(), code });
          }
          if (key === 'smUser/getUserMenuAndGroup') {
            const data = await res.json();
            note('menu', { status: res.status(), code: Number(data.code) });
            check(res.ok() && data.code === 0);
            menuReady = true;
          }
          if (preferences && params.get('moduleCodes') === 'baEmployee') {
            const data = await res.json();
            check(res.ok() && data.code === 0);
            const grants = new Set(String(data.data?.baEmployee?.grantCodes ?? '').split(','));
            queryGranted = grants.has('query');
            if (inspectAccess) {
              restricted = queryGranted && grants.has('genUser') && !grants.has('genMbUser') &&
                !grants.has('export') && !grants.has('print');
              check(restricted);
            }
            note('permission', { path: key, module: 'baEmployee', queryGranted });
          }
          if (key === listPath) {
            check(res.status() === 200 && ticket?.request === req && ticket === pending);
            const data = await res.json();
            const expected = self && ticket.state === 1 ? 1 : 0;
            check(data.code === 0 && data.data?.total === expected && Array.isArray(data.data.rows) &&
              data.data.rows.length === expected);
            if (expected) {
              const [row] = data.data.rows;
              check(String(row.code) === self && String(row.state) === '1');
            }
            ticket.passed = true;
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch (err) {
        const lines = [...String((err as Error).stack).matchAll(/legacy-employee\.spec\.ts:(\d+):/g)].map(m => m[1]);
        if (!page.isClosed()) { unsafe = true; note('request-error', { lines }); }
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('before', { batch, marker: sample, expected: self ? '同部门在职一人、离职排除、恢复在职一人' : '员工档案具查询权，同一部门双码在职、离职、在职均为零条' });
    stage = '员工档案入口';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    await locate(page, { title: '员工档案' });
    const table = page.locator('.vxeTable-style:visible');
    const header = page.locator('.list-header:visible').filter({ has: page.locator('.smQueryItem input:visible') });
    const query = header.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
    const input = header.locator('.smQueryItem input:visible');
    const status = header.locator('.el-select.list-query-input input:visible').first();
    await expect.poll(() => queryGranted).toBe(true);
    note('controls', { treeSent, headers: await header.count(), buttons: await query.count(), tables: await table.count(),
      tree: await page.locator('.treeList-aside:visible .tree-table .vxe-body--row:visible').count() });
    await expect(table).toBeVisible();
    await expect(page.locator('.treeList-aside:visible .tree-table .vxe-body--row:visible').first()).toBeVisible();
    await expect(query).toBeEnabled();
    check(treeSent && queryGranted && !unsafe);
    if (inspectAccess) {
      stage = '员工操作权限对照';
      check(restricted);
      const more = header.locator('.content-button-center .el-dropdown:visible button:visible');
      await expect(more).toHaveCount(1);
      await more.hover();
      const menu = page.locator('.el-dropdown-menu:visible');
      await expect(menu).toHaveCount(1);
      const action = (label: RegExp) => menu.locator('.el-dropdown-menu__item').filter({ hasText: label });
      const normal = action(/^\s*生成用户\s*$/);
      const mobile = action(/^\s*生成移动用户\s*$/);
      const exporting = action(/^\s*导出(?:\s*Excel)?\s*$/i);
      await expect(normal).toBeVisible();
      // 隐藏项也必须在本次菜单内找到，避免把选择器失效误判为权限收回。
      for (const item of [mobile, exporting]) {
        await expect(item).toHaveCount(1);
        await expect(item).toBeHidden();
      }
      await page.mouse.move(950, 150);
      await expect(menu).toHaveCount(0);
      check(!unsafe && !sent);
      note('restricted-menu', { query: true, genUser: true, genMbUser: false, export: false, actionsClicked: 0 });
    }
    stage = '员工双码输入';
    await expect(header.locator('.el-select.bill-input-label input:visible').first()).toHaveValue(/员工/);
    await expect(status).toHaveValue(/在职/);
    await expect(input).toHaveValue('');
    await input.fill(marker);
    await input.blur();
    await expect(input).toHaveValue(marker);
    for (const state of [1, 0, 1] as const) {
      const label = state ? /在职/ : /离职/;
      stage = ['默认在职', '切换离职', '恢复在职'][verified];
      note('input-' + (verified + 1), { stage, employee: sample, state, expected: self && state ? '响应和表格仅本人' : '响应和表格均为空' });
      const button = verified ? page.locator('.el-select-dropdown:visible .el-select-dropdown__item:visible')
        .filter({ hasText: label }) : query;
      if (verified) await status.click();
      check(!pending && !unsafe);
      const ticket: Ticket = { state };
      pending = ticket;
      const [result] = await Promise.all([
        page.waitForResponse(response => response.request() === ticket.request, { timeout: 10_000 }),
        button.click(),
      ]);
      check(result.status() === 200 && ticket.passed && !unsafe);
      pending = undefined;
      await result.finished();
      await expect(status).toHaveValue(label);
      await expect(input).toHaveValue(marker);
      const count = self && state ? 1 : 0;
      const rows = table.locator('.vxe-table--main-wrapper .vxe-body--row:visible');
      await expect(rows).toHaveCount(count);
      if (count && self) {
        const cells = rows.locator('td:visible .vxe-cell');
        await expect.poll(async () => (await cells.allTextContents()).some(v => v.trim() === self)).toBe(true);
      } else {
        await expect(table.locator('.vxe-body--row:visible')).toHaveCount(0);
        await expect(table.locator('.vxe-table--empty-content:visible,.vxe-table--empty-placeholder:visible').first()).toBeVisible();
      }
      note('verified-' + ++verified, { stage, state, http: result.status(), code: 0, total: count, rows: count,
        uiEmpty: !count, comparedSelf: Boolean(self) });
    }
    check(sent === 3 && verified === 3 && !unsafe && !pending);
    stage = 'complete';
  } catch (e) {
    const lines = [...String((e as Error).stack).matchAll(/legacy-employee\.spec\.ts:(\d+):/g)].map(m => m[1]);
    note('interrupted', { stage, lines });
    throw Error('旧站员工档案核验未通过，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end', { stage, sent, verified, blocked, unsafe, businessWrites: 0,
      limitation: self ? '只比对本测试岗在职及离职排除，未采集人员资料，未验跨部门或多人回显' : '原生页加载部门树，未采集树内容。空查仅核查询授权及状态参数，未验证非空排除、跨部门或多人回显' });
    writeFileSync(path.join(out, 'legacy-employee.json'), JSON.stringify(events), { flag: 'wx' });
    check(!unsafe);
  }
});
