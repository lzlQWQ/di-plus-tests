import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
const batch = 'DEMO-PC-204';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserMenuAndGroup', 'smMenuGroup/listPage',
]);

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
test('YZ-204 旧站用户列表只读核对个人表格参数、取消与重开', async ({ browser }, info) => {
  test.setTimeout(160_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, userList: 0, preferences: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', verified = 0, unsafe = false;
  let authorized = false, moduleRead = false, query = false, edit = false;
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_COLUMNS === batch && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
      info.project.use.headless && info.project.use.video === 'off' && info.project.use.screenshot === 'off' && info.project.use.trace === 'off');
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da'
      && new URL(base).port === '30085');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked.websocket++; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.on('dialog', async d => { if (d.type() !== 'alert' || verified) unsafe = true; await d.dismiss(); });
    ctx.on('page', () => { unsafe = true; });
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
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        const params = new URLSearchParams(req.postData() ?? '');
        const preference = key === 'smUser/getUserParams' && req.method() === 'POST' && !u.search &&
          [...params.keys()].every(k => ['moduleCodes', 'useLang', 'isShowLoading'].includes(k)) &&
          params.getAll('moduleCodes').length === 1 && params.get('moduleCodes')!.split(',')
            .every(code => /^(smTheme|mainVue(?:cn)?|smUser|smTableParamSet)$/.test(code));
        // 只读取本人的表格参数。禁止自动首屏用户列表、个人资料、通知、历史版本和写回。
        if (!asset && !boot && !preference) {
          if (key === 'smUser/listPage') blocked.userList++;
          else if (key === 'smUser/saveUserParams') blocked.preferences++;
          else {
            blocked.other++;
            if (key !== 'smUser/getUserPrints' && /(save|insert|update|delete|submit|add|export|remove|upload|print|recover|copy|import)/i.test(key)) unsafe = true;
          }
          return await route.abort('blockedbyclient');
        }
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        try {
          if (res.status() >= 300 && res.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (key === 'smUser/getUserMenuAndGroup') {
            const data = await res.json();
            note('menu', { status: res.status(), code: Number(data.code) });
            check(res.status() === 200 && data.code === 0);
            type Group = { menus?: { menuName: string; moduleCode: string; menuUrl: string }[]; subGroups?: Group[] };
            const count = (groups: Group[]): number => groups.reduce((total,g) => total + count(g.subGroups ?? []) +
              (g.menus ?? []).filter(m => m.menuName?.trim() === '用户列表' &&
                (m.moduleCode === 'smUser' || /smUserList/.test(m.menuUrl))).length, 0);
            check(count(data.data.rows) === 1);
            authorized = true;
          }
          if (preference && params.get('moduleCodes') === 'smUser') {
            const data = await res.json();
            check(authorized && res.status() === 200 && data.code === 0 && data.data?.smUser);
            const grants = new Set(String(data.data.smUser.grantCodes ?? '').split(','));
            query = grants.has('query');
            edit = grants.has('edit');
            moduleRead = true;
            note('my-settings', { status: 200, code: 0, query, edit });
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch {
        if (!page.isClosed()) unsafe = true;
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('before', { batch, expected: '用户列表的列表设置中核对现有字段与勾选，取消并重开。禁止读取用户与保存。' });
    const entry = urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data));
    stage = 'menu';
    await page.goto(entry, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => authorized).toBe(true);
    await locate(page, { title: '用户列表' });
    stage = 'toolbar';
    await expect.poll(() => moduleRead).toBe(true);
    const header = page.locator('.list-header:visible').filter({has:page.locator('.el-radio-group:visible')});
    const settings = header.locator('button:visible').filter({hasText:/^\s*列表设置\s*$/});
    await expect(settings).toHaveCount(1);
    const addVisible = await header.locator('button:visible .el-icon-plus').count();
    const searchVisible = await header.locator('button:visible').filter({hasText:/^\s*查\s*询\s*$/}).count();
    note('toolbar', { query, edit, addVisible, searchVisible, settings: 1 });
    check(!unsafe && addVisible === Number(edit) && searchVisible === Number(query));
    const dialog = page.locator('.el-dialog.smTableParamSet:visible');
    const pane = dialog.locator('[id="pane-tableField"]:visible');
    const rows = pane.locator('.vxe-table--main-wrapper .vxe-body--row:visible');
    const flags = rows.locator('.el-checkbox.list-input input[type="checkbox"]');
    let baseline = '';
    for (const round of [1,2]) {
      stage = 'settings-' + round;
      await settings.click();
      await expect(dialog).toHaveCount(1);
      await expect(dialog.locator(':scope > .el-dialog__header:visible')).toContainText('列表设置');
      await expect(pane).toBeVisible();
      await expect(rows.first()).toBeVisible();
      await expect.poll(() => flags.count()).toBeGreaterThan(1);
      const state = async () => flags.evaluateAll(nodes => nodes.map(n => (n as HTMLInputElement).checked));
      const values = await state();
      const names = await rows.allTextContents();
      check(names.length === values.length && values.some(Boolean) && !unsafe);
      const current = JSON.stringify({ names, values });
      if (!baseline) baseline = current;
      check(current === baseline);
      const footer = dialog.locator(':scope > .el-dialog__footer:visible');
      await expect(footer.locator('button:visible').filter({ hasText: /^\s*保\s*存\s*$/ })).toHaveCount(1);
      await footer.locator('button:visible').filter({ hasText: /^\s*取\s*消\s*$/ }).click();
      await expect(dialog).toHaveCount(0);
      check(!unsafe);
      verified++;
      note(stage, { displayed: values.length, checked: values.filter(Boolean).length,
        unchecked: values.filter(x => !x).length, sameOnReopen: round === 2, cancelled: true });
    }
    check(verified === 2 && !unsafe);
    stage = 'complete';
  } catch (e) {
    const lines = [...String((e as Error).stack).matchAll(/legacy-columns.spec.ts:(\d+):/g)].map(m=>m[1]);
    note('interrupted',{stage,lines});
    throw Error('旧站列表设置只读核对未通过，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end',{stage,verified,blocked,unsafe,businessWrites:0, userReads:0});
    writeFileSync(path.join(out,'legacy-columns.json'),JSON.stringify(events),{flag:'wx'});
    check(!unsafe);
  }
});
