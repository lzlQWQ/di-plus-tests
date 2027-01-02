import { expect, test, type Browser, type TestInfo, type BrowserContext, type Locator, type Page, type Response } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

import { employeeGrant } from './employee-grant';

const config = 'noLoginController/getDefalutTenantCode';
const list = 'smRole/listPage', tree = 'smRoleModule/getTreePage', detail = 'smRoleModule/getPermissionByModuleCode';
const shell = new Set([config, 'smParameterValue/getTenantField', 'noLoginController/getLangsSetting',
  'smTenantModule/isModuleGranted', 'smUser/getUserParams', 'smUser/getUserMenuAndGroup', 'tsTenant/get',
  'smNoPermissionsController/getUserStoreList', 'smCustReport/getTodoListReport',
  'smMenuGroup/listPage', 'smNotice/getUserNotice', 'smNoPermissionsController/getNoticeChargePage']);
const splitModules = [
  { code: 'baCustomer', source: 'baCustomerList.vue', newGate: 'IsGrant(edit)', saveGate: 'IsGrant(edit)' },
  { code: 'baSizeGroup', source: 'baSizeGroupList.vue', newGate: 'IsTreeGrant(edit)', saveGate: 'IsTreeGrant(edit)' },
  { code: 'baSizeGroupList', source: 'baSizeGroupList.vue', newGate: 'IsGrant(edit)', saveGate: 'IsGrant(edit)' },
] as const;
type Item = { id: number | string; name: string; code: string; selectAll: number; unSelectAll: number; children?: Item[] };
type Grant = { name: string; grantCode: string; selected: number; roleModuleId?: string; tabName?: string; tabNameEx?: string };

function check(value: unknown): asserts value {
  if (!value) throw Error('旧站角色明细核验条件未满足');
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

function flatten(rows: Item[]): Item[] {
  return rows.flatMap(item => [item, ...flatten(item.children ?? [])]);
}
async function detailButton(p: Page, root: Locator, item: Item) {
  const catalog = root.locator('#smRoleModule-tableList');
  const search = root.getByPlaceholder('搜索分类、模块或编码');
  if (await search.count()) {
    await search.fill(item.code);
    const button = catalog.locator('button.grant-detail').filter({ has: p.getByText(item.name, { exact: true }) });
    await expect(button).toHaveCount(1);
    return { button, ui: '明细按钮' };
  }
  // 原版整项复选框只悬停。仅点击该控件自己关联的浮层中的更多按钮。
  const label = catalog.locator('label.moduleCheck').filter({ has: p.getByText(item.name, { exact: true }) });
  await expect(label).toHaveCount(1);
  await expect(label.locator('input[type=checkbox]')).not.toBeChecked();
  await label.hover();
  const id = await label.getAttribute('aria-describedby');
  check(id && /^[\w-]+$/.test(id));
  const button = p.locator('.el-popover[id="' + id + '"]:visible button').filter({ has: p.locator('.el-icon-more') });
  await expect(button).toHaveCount(1);
  return { button, ui: '悬停明细' };
}

test('YZ-CS-201 旧站专属空角色的客户、尺码组和尺码新增修改授权项', async ({ browser }, info) => {
  await inspect(browser, info, false);
});
test('YZ-EG-240 旧站专用空角色单授员工查询、撤权与清退', async ({ browser }, info) => {
  await inspect(browser, info, true);
});

async function inspect(browser: Browser, info: TestInfo, employee: boolean) {
  const modules = employee ? [{ code: 'baEmployee' }] : splitModules;
  test.setTimeout(120_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const name = process.env.DI_OLD_ROLE ?? '';
  const base = process.env.DI_OLD_ORIGIN ?? '';
  let roleId = '', stage = 'identity', requestBody = '', reads = 0, verified = 0;
  let ctx: BrowserContext | undefined;
  let blocked = false;
  const note = (stepId: string, facts: object) => {
    const entry = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', name, roleId, ...facts };
    writeFileSync(path.join(out, 'split-' + stepId + '.json'), JSON.stringify(entry) + '\n', { flag: 'wx' });
    console.log('[TEST_CONTEXT]', JSON.stringify(entry));
  };
  const grant = employee ? employeeGrant(note) : null;
  try {
    check(/^DEMO-RA-[A-Z0-9]{5,9}$/.test(name) && !process.env.DI_OLD_APPLY && !process.env.DI_ROLE_APPLY
      && process.env.TEST_RUN_DIR && info.config.workers === 1 && !info.project.retries && !info.retry
      && info.project.use.headless && info.project.use.trace === 'off' && info.project.use.video === 'off'
      && info.project.use.screenshot === 'off' && !process.env.PWDEBUG && !process.env.DEBUG);
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da'
      && new URL(base).port === '30085');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked = true; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    const urlFor = (key: string) => base + '/smagar/' + key;
    const is = (key: string) => (r: Response) => r.url() === urlFor(key) && r.request().method() === 'POST';
    await ctx.route('**/*', async route => {
      const req = route.request();
      const u = new URL(req.url());
      const key = u.pathname.startsWith('/smagar/') ? u.pathname.substring(8) : '';
      try {
        check(u.origin === base && !u.username && !u.password && !req.redirectedFrom() && req.frame() === page.mainFrame());
        const get = req.method() === 'GET';
        if (get && !u.search && (key === 'mes/undefined' || key === 'mes/icons/indexundefined.jpg')) return await route.abort();
        const asset = get && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json)|(?:icons|assets|static)\/[\w@./+-]+\.(?:png|svg|webp))$/.test(key);
        const post = req.method() === 'POST' && !u.search;
        let postData: string | undefined;
        if (key === list) {
          // 两版页面均自动选首行，先让真实服务器按本批角色名筛选，禁止默认取其他角色的权限。
          check(post && !roleId && req.postData() === '{}');
          postData = JSON.stringify({ name });
        } else if (key === tree) {
          check(post && roleId && String(req.postDataJSON().roleId) === roleId && Number(req.postDataJSON().type ?? 1) === 1);
        } else if (key === detail) {
          check(!blocked && roleId && post && requestBody && req.postData() === requestBody);
          grant?.detail(req);
          requestBody = '';
          reads++;
        } else check((!blocked && roleId === '2714' && grant?.accept(key, req, u)) || asset || ((get || req.method() === 'POST') && shell.has(key)));
        const res = await route.fetch({ ...(postData ? { postData } : {}), maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        try {
          check(res.status() < 300 || res.status() >= 400);
          if (key === list) {
            const body = await res.json();
            check(res.ok() && body.code === 0 && Array.isArray(body.data.rows) && body.data.rows.length === 1);
            const row = body.data.rows[0];
            check(row.name === name && /^[1-9]\d*$/.test(String(row.id)) && !Number(row.parentId)
              && !row.menuGroupCodes && !row.menuGroupCodeList?.length
              && (!process.env.DI_OLD_ROLE_ID || String(row.id) === process.env.DI_OLD_ROLE_ID));
            roleId = String(row.id);
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch {
        if (!page.isClosed()) {
          blocked = true;
          console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'blocked', stage, method: req.method(),
            route: [list, tree, detail].includes(key) ? key : '其他' }));
        }
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(config), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('intent', { roleFilter: { name }, modules: modules.map(m => m.code), expected: grant ? '员工档案仅查询 ' + grant.action : '核对新增与修改的实际授权项，不勾选、不保存' });
    stage = 'menu';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    const menu = page.locator('.el-menu-item').filter({ hasText: /^\s*角色授权\s*$/ });
    await expect(menu).toHaveCount(1);
    for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
      if (await menu.isVisible()) break;
      await parent.locator(':scope > .el-submenu__title').hover();
    }
    stage = 'role';
    const [roles, catalog] = await Promise.all([page.waitForResponse(is(list)), page.waitForResponse(is(tree)), menu.click()]);
    await page.mouse.move(950, 150);
    const root = page.locator('.smRoleGrant:visible');
    const row = root.locator('.treeList-aside tr.el-table__row');
    await expect(row).toHaveCount(1);
    // 原版被选中后在角色名下追加复制按钮，角色名已在响应中逐字校验。
    await expect(row).toContainText(name);
    const result = await catalog.json();
    check(!blocked && roles.ok() && catalog.ok() && result.code === 0 && Array.isArray(result.data.rows));
    const items = flatten(result.data.rows);
    note('tree', { roleMatches: 1, queryRoleId: String(catalog.request().postDataJSON().roleId), http: catalog.status(), code: result.code,
      present: modules.map(m => ({ module: m.code, matches: items.filter(v => v.code === m.code).length })) });
    for (const m of modules) {
      stage = m.code + '-locate';
      const matches = items.filter(v => v.code === m.code);
      if (matches.length !== 1) {
        note(m.code + '-missing', { matches: matches.length, verified: false });
        continue;
      }
      const item = matches[0];
      check(/^[1-9]\d*$/.test(String(item.id)) && item.name && !item.children?.length &&
        Number(item.unSelectAll) === Number(!grant?.selected) && Number(item.selectAll) === 0);
      const { button, ui } = await detailButton(page, root, item);
      stage = m.code + '-open';
      requestBody = 'type=1&roleId=' + roleId + '&moduleId=' + item.id;
      note(m.code + '-input', { ui, module: item.code, title: item.name, moduleId: String(item.id), endpoint: detail,
        requestBody, sourceOnly: m });
      const [response] = await Promise.all([page.waitForResponse(is(detail)), button.click()]);
      await page.mouse.move(950, 150);
      const body = await response.json();
      check(!blocked && response.ok() && body.code === 0 && !requestBody && Array.isArray(body.data) && body.data.length);
      const grants: Grant[] = body.data;
      if (grant) {
        check(item.code === 'baEmployee' && String(item.id) === '34' && item.name === '员工档案');
        const queries = grants.filter(g => g.grantCode === 'query');
        const enabled = grants.filter(g => Number(g.selected) === 1);
        note('detail', { controls: grants.length, query: queries.length, checked: enabled.map(g => g.grantCode),
          namesMatch: item.name === '员工档案', linked: grants.some(g => !!g.roleModuleId) });
        check(queries.length === 1 && enabled.length === Number(grant.selected) &&
          grants.every(g => Number(g.selected) === Number(grant.selected && g.grantCode === 'query') &&
            (!g.roleModuleId || String(g.roleModuleId) === grant.link)));
        const modal = root.locator('.el-dialog.edit-dialog-big:visible');
        await expect(modal.locator('.el-dialog__header')).toContainText(item.name);
        const boxes = modal.locator('.tabs-detail label.el-checkbox');
        await expect(boxes).toHaveCount(grants.length);
        await expect(boxes.locator('input:checked')).toHaveCount(enabled.length);
        const captions = (await boxes.allInnerTexts()).map(text => text.trim());
        const expected = queries[0].name.trim();
        // 部署版档案 query 和 salaryQuery 同名。同一明细页按实际响应顺序渲染，另由发送端锁定精确授权码。
        const index = grants.indexOf(queries[0]);
        const codes = grants.map(g => g.grantCode);
        note('query-control', { expected, captions, codes, index });
        check(expected === '查询' && index >= 0 && codes.includes('salaryQuery') && new Set(codes).size === grants.length &&
          grants.every((g, i) => !g.tabName && captions[i] === g.name.trim()));
        const query = boxes.nth(index);
        await expect(query).toHaveCount(1);
        stage = 'employee-' + grant.action;
        check(!blocked);
        await grant.run(page, modal, query);
        verified++;
        continue;
      }
      check(grants.every(g => typeof g.grantCode === 'string' && g.grantCode && !g.roleModuleId && String(g.selected) === '0'));
      const codes = grants.map(g => g.grantCode);
      note(m.code + '-response', { http: response.status(), code: body.code, selected: 0, grants: codes });
      stage = m.code + '-ui';
      const modal = root.locator('.el-dialog.edit-dialog-big:visible');
      await expect(modal.locator('.el-dialog__header')).toContainText(item.name);
      const boxes = modal.locator('.tabs-detail label.el-checkbox');
      await expect(boxes).toHaveCount(grants.length);
      await expect(boxes.locator('input:checked')).toHaveCount(0);
      const mainActions = grants.filter(g => /^(edit|add|new|create|insert|update|modify|save)$/i.test(g.grantCode)
        || /^(新增|新建|添加|修改|编辑|保存)$/.test(g.name));
      for (const g of mainActions) {
        check(g.name && typeof g.name === 'string');
        const tab = g.tabName || 'detail';
        const pane = modal.locator('.el-tab-pane').filter({ has: page.getByText(g.name, { exact: true }) });
        const target = pane.locator('label.el-checkbox').filter({ has: page.getByText(g.name, { exact: true }) });
        if (!await target.isVisible()) {
          check(/^[\w\u4e00-\u9fff.-]+$/.test(tab));
          await modal.locator('[role=tab][id="tab-' + tab + '"]').click();
        }
        await expect(target).toBeVisible();
        await expect(target.locator('input[type=checkbox]')).not.toBeChecked();
      }
      const edit = mainActions.filter(g => g.grantCode === 'edit');
      const add = mainActions.filter(g => /^(add|new|create|insert)$/i.test(g.grantCode) || /^(新增|新建|添加)$/.test(g.name));
      const change = mainActions.filter(g => /^(edit|update|modify|save)$/i.test(g.grantCode) || /^(修改|编辑|保存)$/.test(g.name));
      const split = add.some(g => change.some(h => g.grantCode !== h.grantCode));
      const shared = !add.length && edit.length === 1;
      note(m.code + '-ui', { module: item.code, moduleId: String(item.id), controls: await boxes.count(),
        actions: mainActions.map(g => ({ code: g.grantCode, label: g.name, tab: g.tabName || 'detail' })),
        sharedEdit: shared, splitActions: split, verified: shared || split, checked: 0, writes: 0 });
      await modal.locator('.el-dialog__headerbtn:visible').filter({ has: page.locator('.el-icon-close') }).click();
      await modal.waitFor({ state: 'hidden' });
      if (shared || split) verified++;
    }
    stage = 'complete';
    note('complete', { verified, details: reads, blocked, writes: grant?.writes() ?? 0 });
    check(!blocked && verified === modules.length && reads === modules.length);
  } catch (error) {
    const lines = [...String((error as Error).stack).matchAll(/legacy-split.spec.ts:(\d+):/g)].map(m => m[1]);
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'interrupted', stage, lines, verified, reads, blocked, writes: grant?.writes() ?? 0 }));
    throw Error('旧站空角色授权检查未通过，阶段 ' + stage);
  } finally {
    await ctx?.close();
  }
}
