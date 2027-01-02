import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

const batch = 'DEMO-AL-208';
const publicConfig = 'noLoginController/getDefalutTenantCode';
const menuPath = 'smUser/getUserMenuAndGroup';
const shell = new Set([publicConfig, 'smParameterValue/getTenantField', 'noLoginController/getLangsSetting',
  'smTenantModule/isModuleGranted']);
const restricted = [
  ['baProviderAddress', '供应商地址档案', 'baProviderAddress'],
  ['apsZqh', '企划单', 'apsZqh'],
  ['apsZqhPlan', '企划分配', 'apsZqhAllocat'],
  ['apsZqhBoard', '企划看板', 'apsZqhBoard'],
  ['apsZqhDesignerTask', '设计师任务', 'apsZqhDesignerTask'],
  ['apsZqhDesignerTasksEx', '新设计师任务', 'apsDesignerTasksEx'],
] as const;
type Menu = { menuName?: string; menuUrl?: string; moduleCode?: string };
type Group = { menus?: Menu[]; subGroups?: Group[] };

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

// 旧端主菜单将组和子组的 menus 展开。模块编码和组件名并非总是相同。
function menuFacts(groups: Group[]) {
  function flatten(nodes: Group[]): Menu[] {
    check(Array.isArray(nodes));
    return nodes.flatMap(g => {
      check(g && (!g.menus || Array.isArray(g.menus)));
      return [...(g.menus ?? []), ...flatten(g.subGroups ?? [])];
    });
  }
  const menus = flatten(groups);
  const title = (m: Menu) => String(m.menuName ?? '').replace(/\s/g, '');
  const target = (m: Menu) => String(m.menuUrl ?? '').split(/[?#]/)[0].split(/[:/]/).pop()!.replace(/\.vue$/i, '');
  const employees = menus.filter(m => title(m) === '员工档案');
  const controls = employees.filter(m => /^baEmployee(?:List(?:Hr|Ai)?)?$/i.test(target(m)) || m.moduleCode === 'baEmployee');
  const absent = restricted.map(([module, name, component]) => {
    const aliases = [module.toLowerCase(),component.toLowerCase()];
    return { module, name, matches: menus.filter(m => title(m) === name || aliases.includes(target(m).toLowerCase()) ||
      aliases.includes(String(m.moduleCode ?? '').toLowerCase())).length };
  });
  return { employee: controls.length, employeeTitles: employees.length,
    supplier: menus.filter(m => title(m) === '供应商档案').length,
    item: menus.filter(m => title(m) === '款号档案').length, absent };
}

async function revealEmployeeMenu(page: Page) {
  const menu = page.locator('.el-menu-item').filter({ hasText: /^\s*员工档案\s*$/ });
  await menu.waitFor({ state: 'attached' });
  await expect(menu).toHaveCount(1);
  for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
    if (await menu.isVisible()) break;
    await parent.locator(':scope > .el-submenu__title').hover();
  }
  await expect(menu).toBeVisible();
}

test('YZ-AL-208 旧站测试岗企划分配与供应商地址菜单边界', async ({ browser }, info) => {
  test.setTimeout(100_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, business: 0, preferences: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), batch, account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', unsafe = false, received = 0;
  const menus: ReturnType<typeof menuFacts>[] = [];
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_ANNUAL === batch && !process.env.DI_ROLE_APPLY && !process.env.DI_UA_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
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
    page.setDefaultTimeout(12_000);
    const urlFor = (name: string) => base + '/smagar/' + name;
    ctx.on('page', extra => { unsafe = true; void extra.close().catch(()=>{}); });
    page.on('download', download => { unsafe = true; void download.cancel().catch(()=>{}); });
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
          params.get('moduleCodes')!.split(',').every(code => /^(smTheme|mainVue(?:cn)?)$/.test(code));
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        if (key === menuPath) {
          check(req.method()==='POST' && !u.search && req.headers().origin===base &&
            ['xhr','fetch'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(body && ['101','102'].includes(String(body.code)));
          received++;
        } else if (!asset && !boot && !preferences) {
          // 只需要主菜单。禁止自动加载业务列表、个人资料、部门树、通知及偏好回写。
          if (key === 'smUser/saveUserParams') blocked.preferences++;
          else if (/^(?:apsZqh\w*|apsDesignerTasks\w*|baEmployee\w*|baItem\w*|depot)\//i.test(key)) blocked.business++;
          else blocked.other++;
          return await route.abort('blockedbyclient');
        }
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        try {
          if (response.status() >= 300 && response.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (key === menuPath) {
            const body = await response.json();
            check(response.status() === 200 && body.code === 0 && Array.isArray(body.data?.rows) && body.data.rows.length);
            const facts = menuFacts(body.data.rows);
            note('authorized-menu', { path: menuPath, status: 200, code: 0, ...facts });
            check(facts.employee === 1 && facts.employeeTitles === 1 && facts.absent.every(x => x.matches === 0));
            menus.push(facts);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (err) {
        if (!page.isClosed()) {
          unsafe = true;
          note('request-error', { lines: lines(err) });
        }
        await route.abort().catch(()=>{});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('before', { expected: '员工档案可见，企划及设计师任务五项、供应商地址档案无入口。只展开菜单，禁止进入业务页。' });
    stage = '主菜单';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    await expect.poll(() => menus.length, { timeout: 25000 }).toBeGreaterThan(0);
    check(!unsafe);
    stage = '可见菜单对照';
    await revealEmployeeMenu(page);
    const entries = page.locator('.el-menu-item');
    const item = await entries.filter({ hasText: /^\s*款号档案\s*$/ }).count();
    const supplierEntries = await entries.filter({ hasText: /^\s*供应商档案\s*$/ }).count();
    check(item === menus[0].item && supplierEntries === menus[0].supplier && supplierEntries === 1);
    note('control', { employeeVisible: true, supplierEntries, itemEntries: item, openedPages: 0 });
    stage = '企划菜单核对';
    for (const [module, name] of restricted) {
      const count = await entries.filter({ hasText: new RegExp('^\\s*' + name + '\\s*$') }).count();
      note('menu-check', { module, name, domMatches: count });
      check(count === 0);
    }
    check(!unsafe && received === menus.length && ctx.pages().length===1 && new URL(page.url()).hash.startsWith('#/main'));
    stage = 'complete';
  } catch (err) {
    note('interrupted', { stage, lines: lines(err) });
    throw Error('旧站企划菜单核验中止，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end', { stage, received, verified: menus.length, blocked, unsafe, businessReads: 0, businessWrites: 0,
      limitation: '只核当前岗授权菜单及原生菜单项。未进入企划、分配、设计师或人员页面，未验证导入、换版、批注和撤授权。' });
    writeFileSync(path.join(out, 'legacy-annual.json'), JSON.stringify(events), {flag:'wx'});
    check(!unsafe);
  }
});

function lines(err: unknown) {
  return [...String((err as Error)?.stack).matchAll(/legacy-annual\.spec\.ts:(\d+):/g)].map(m => m[1]);
}
