import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
const batch = 'DEMO-WH-211';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserMenuAndGroup', 'smMenuGroup/listPage',
]);
const treePath = 'baWarehouse/getTreePage';
const locationPath = 'baLocation/listPage';
type Ticket = { path: string; marker: string; request?: Request; passed?: boolean };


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
test('YZ-LOC-211 旧站仓库和库位唯一词空查及未选父仓提示', async ({ browser }, info) => {
  test.setTimeout(160_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, tree: 0, location: 0, writes: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', verified = 0, unsafe = false;
  let pending: Ticket | undefined;
  let sent = 0;
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_WH === batch && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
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
          params.get('moduleCodes')!.split(',').every(code => /^(smTheme|mainVue(?:cn)?|baWarehouse|baLocation)$/.test(code));
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        const tree = key === treePath;
        const business = tree || key === locationPath;
        const ticket = pending;
        if (business) {
          // 首次加载仓库树、空树自动发出的无仓库位请求均不得出站。
          if (unsafe || !ticket || ticket.request || key !== ticket.path) {
            if (tree) blocked.tree++;
            else blocked.location++;
            return await route.abort();
          }
          check(req.method() === 'POST' && !u.search && req.headers().origin === base &&
            ['fetch', 'xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(JSON.stringify(body) === req.postData());
          // 后端使用 LIKE。仅放行本次输入的完整随机词，无通配符，无条件改写。
          if (tree) {
            const expected: Record<string, unknown> = {
              warehouse: ticket.marker, produceUnit: '', sortName: '', isCheckWarehouses: 1,
              isChanged: false, isCheckProduceUnit: 1, locationIsEmptyBox: '0', isFilterCompany: true,
            };
            check(body.warehouse === ticket.marker && body.isFilterCompany === true &&
              Object.keys(body).every(k => Object.hasOwn(expected, k) && body[k] === expected[k]));
          } else {
            check(body.name === ticket.marker && body.warehouseId === null && body.pageNO === 1 &&
              [50, 100, 200, 500, 1000].includes(body.pageSize) && ['', 'id'].includes(body.sortName) &&
              Object.keys(body).every(k => ['name', 'warehouseId', 'pageNO', 'pageSize', 'sortName', 'sortOrder'].includes(k) && (k !== 'sortOrder' || ['', 'asc', 'desc'].includes(body[k]))));
          }
          ticket.request = req;
          note('sent-' + ++sent, { path: key, marker: ticket.marker, field: tree ? 'warehouse' : 'name',
            pageNO: body.pageNO, pageSize: body.pageSize, original: true, match: 'LIKE' });
        } else if (!asset && !boot && !preferences) {
          blocked.other++;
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
          if (key === 'smUser/getUserMenuAndGroup') {
            const data = await res.json();
            note('menu', { status: res.status(), code: Number(data.code) });
            check(res.ok() && data.code === 0);
          }
          if (business) {
            check(res.status() === 200 && ticket?.request === req && ticket === pending);
            const data = await res.json();
            check(data.code === 0 && data.data?.total === 0 && Array.isArray(data.data.rows) && !data.data.rows.length);
            ticket.passed = true;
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
    note('before', { batch, expected: '仓库和库位各一次带唯一词的零行查询，新增时提示选择上级和仓库' });
    stage = '仓库档案入口';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    await locate(page, { title: '仓库档案' });
    const aside = page.locator('.treeList-aside:visible');
    const screens = [
      { title: '仓库', path: treePath, toolbar: aside.locator('.list-header:visible'), label: /仓库/,
        table: aside.locator('.tree-table:visible'), row: '.vxe-body--row:visible',
        empty: '.vxe-table--empty-content:visible,.vxe-table--empty-placeholder:visible', prompt: /选[择取].{0,6}(上级|父级|父节点)/ },
      { title: '库位', path: locationPath, toolbar: page.locator('.list-header:visible').filter({ has: page.locator('.query-form .el-form-item__label').filter({ hasText: /名称/ }) }), label: /名称/,
        table: page.locator('#locationtableList:visible'), row: '.el-table__body-wrapper .el-table__row:visible',
        empty: '.el-table__empty-text:visible', prompt: /选[择取].{0,6}仓库/ },
    ];
    await expect.poll(() => blocked.tree).toBeGreaterThan(0);
    for (const screen of screens) {
      stage = screen.title + '唯一词输入';
      const field = screen.toolbar.locator('.el-form-item:visible').first();
      await expect(field.locator('.el-form-item__label')).toHaveText(screen.label);
      const input = field.locator('input:visible');
      const query = screen.toolbar.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
      const marker = batch + '-' + randomUUID().replaceAll('-', '').toUpperCase();
      await expect(input).toHaveValue('');
      await input.fill(marker);
      await input.blur();
      await expect(input).toHaveValue(marker);
      stage = screen.title + '空查';
      check(!unsafe && !pending);
      const ticket: Ticket = { path: screen.path, marker };
      pending = ticket;
      const previous = blocked.location;
      const [result] = await Promise.all([
        page.waitForResponse(res => res.request() === ticket.request, { timeout: 20_000 }),
        query.click(),
      ]);
      check(result.status() === 200 && ticket.passed && !unsafe);
      pending = undefined;
      if (screen.path === treePath) await expect.poll(() => blocked.location).toBeGreaterThan(previous);
      await expect(screen.table).toBeVisible();
      await expect(screen.table.locator(screen.row)).toHaveCount(0);
      await expect(screen.table.locator(screen.empty).first()).toBeVisible();
      await expect(input).toHaveValue(marker);
      note('verified-' + ++verified, { stage, path: screen.path, marker, http: 200, businessCode: 0, rows: 0, total: 0, emptyGrid: true });
    }
    for (const screen of screens) {
      stage = screen.title + '新增前置提示';
      const add = screen.toolbar.locator('button:visible').filter({ has: page.locator('.el-icon-plus') });
      const prompt = page.locator('.el-message--error:visible .el-message__content').filter({ hasText: screen.prompt });
      const modal = page.locator('.edit-dialog:visible,.el-dialog:visible');
      await expect(add).toHaveCount(1);
      await expect(add).toHaveText(/新\s*(增|建)|添\s*加/);
      await expect(prompt).toHaveCount(0);
      await expect(modal).toHaveCount(0);
      check(!unsafe);
      await add.click();
      await expect(prompt).toBeVisible();
      await expect(modal).toHaveCount(0);
      check(!unsafe);
      note('verified-' + ++verified, { stage, matched: screen.path === treePath ? '选择上级' : '选择仓库', opened: false });
    }
    check(sent === 2 && verified === 4 && !unsafe);
    stage = 'complete';
  } catch (e) {
    const lines = [...String((e as Error).stack).matchAll(/legacy-wh\.spec\.ts:(\d+):/g)].map(m => m[1]);
    note('interrupted', { stage, lines });
    throw Error('旧站仓库与库位核验未通过，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end', { stage, sent, verified, blocked, unsafe, businessWrites: 0,
      limitation: '未确认专用旧站父仓，未满足非空对照，未验填稿取消，未模拟数据或改写请求' });
    writeFileSync(path.join(out, 'legacy-wh.json'), JSON.stringify(events), { flag: 'wx' });
    check(!unsafe);
  }
});
