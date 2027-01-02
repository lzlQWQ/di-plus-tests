import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
type Sample = {
  warehouseId: string; warehouseCode: string; warehouseName: string; keyword?: string;
  locationId: string; locationCode: string; locationName: string;
};
type Ticket = { path: typeof treePath | typeof locationPath; parent: Sample; child?: Sample; request?: Request; passed?: boolean };

function samples(): [Sample, Sample] {
  const input = JSON.parse(process.env.DI_OLD_LOCATION_PAIR ?? 'null');
  check(Array.isArray(input) && input.length === 2);
  const text = (v: unknown): v is string => typeof v === 'string' && v === v.trim() && !!v &&
    v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v);
  const literal = (v: unknown) => text(v) && !/[%_\\,，]/.test(v);
  for (const w of input) {
    check(w && Object.keys(w).every(k => ['warehouseId','warehouseCode','warehouseName','keyword',
      'locationId','locationCode','locationName'].includes(k)));
    check([w.warehouseId,w.locationId].every(id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)));
    check([w.warehouseCode,w.warehouseName,w.locationCode].every(text) && literal(w.locationName));
    check(literal(w.keyword ?? w.warehouseCode));
    const word = (w.keyword ?? w.warehouseCode).toLowerCase();
    check([w.warehouseCode,w.warehouseName].some(v => v.toLowerCase().includes(word)));
  }
  const [a,b] = input;
  check(a.warehouseId !== b.warehouseId && a.locationId !== b.locationId);
  for (const [w, other] of [[a,b],[b,a]]) {
    check(!other.locationName.toLowerCase().includes(w.locationName.toLowerCase()));
    check(![other.warehouseCode,other.warehouseName].some(v => v.toLowerCase().includes((w.keyword ?? w.warehouseCode).toLowerCase())));
  }
  return [a,b];
}
function sameId(raw: unknown, expected: string) {
  return (typeof raw === 'string' || Number.isSafeInteger(raw)) && String(raw) === expected;
}
function confirmRows(ticket: Ticket, result: any) {
  const {parent, child} = ticket;
  const rows = result?.data?.rows;
  const count = !child || child === parent ? 1 : 0;
  check(result?.code === 0 && Array.isArray(rows) && rows.length === count && result.data.total === count);
  if (!count) return;
  const row = rows[0];
  if (!child) {
    check(sameId(row.id, parent.warehouseId) && row.name === parent.warehouseName && row.code === parent.warehouseCode &&
      String(row.parentId) !== '-1' && Number(row.state) === 1 && (row.children == null || Array.isArray(row.children) && !row.children.length));
  } else {
    check(sameId(row.warehouseId, parent.warehouseId) && row.warehouseCode === parent.warehouseCode &&
      row.warehouseName === parent.warehouseName && sameId(row.id, child.locationId) &&
      row.name === child.locationName && row.code === child.locationCode && Number(row.state) === 1);
  }
}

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
test('YZ-LOC-212 旧站仓库和库位父子一致、跨仓排除及恢复，零写入', async ({ browser }, info) => {
  test.setTimeout(210_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, tree: 0, location: 0, writes: 0 };
  let stage = 'identity', verified = 0, unsafe = false;
  let pending: Ticket | undefined;
  let selected: Sample | undefined;
  let sent = 0, pageSize = 0, granted = false, menuReady = false;
  let ctx: BrowserContext | undefined;
  function note(action: string, facts: Record<string, number> = {}) {
    const record = { stepId: action, action, ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  try {
    // 禁止失败报告自动附带无障碍快照。入参和接口内容仅在内存中核对。
    check(process.env.PLAYWRIGHT_NO_COPY_PROMPT === '1' && !process.env.PW_TEST_DEBUG_REPORTERS && !process.env.PLAYWRIGHT_DEBUG);
    const [a,b] = samples();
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
    ctx.on('page', () => { unsafe = true; });
    page.on('download', file => { unsafe = true; void file.cancel().catch(() => {}); });
    page.on('dialog', dialog => { note('dialog', { alert: Number(dialog.type()==='alert'), initial: Number(!sent && !pending) }); if (dialog.type() !== 'alert' || sent || pending) unsafe = true; void dialog.dismiss().catch(() => {}); });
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
          // 禁止首次全树、未选仓加载、联动自动查询和重复发包。只接受本次按钮对应的一个请求。
          if (unsafe || !ticket || ticket.request || key !== ticket.path) {
            if (tree) blocked.tree++;
            else blocked.location++;
            return await route.abort('blockedbyclient');
          }
          check(granted && menuReady && req.method() === 'POST' && !u.search && req.headers().origin === base &&
            ['fetch', 'xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(JSON.stringify(body) === req.postData());
          const {parent, child} = ticket;
          if (tree) {
            const expected: Record<string, unknown> = {
              warehouse: parent.keyword ?? parent.warehouseCode, produceUnit: '', sortName: '', isCheckWarehouses: 1,
              isChanged: false, isCheckProduceUnit: 1, locationIsEmptyBox: '0', isFilterCompany: true,
            };
            note('tree-parameters', { codeMatches: Number(body.warehouse === expected.warehouse),
              company: Number(body.isFilterCompany === true), warehouse: Number(body.isCheckWarehouses === 1),
              unit: Number(body.isCheckProduceUnit === 1), count: Object.keys(body).length,
              differing: Object.keys(body).filter(k => !Object.hasOwn(expected,k) || body[k] !== expected[k]).length });
            check(!child && body.warehouse === expected.warehouse && body.isCheckWarehouses === 1 &&
              body.isCheckProduceUnit === 1 && body.isFilterCompany === true &&
              Object.keys(body).every(k => Object.hasOwn(expected, k) && body[k] === expected[k]));
          } else {
            check(child && selected === parent && body.name === child.locationName && sameId(body.warehouseId, parent.warehouseId) &&
              body.pageNO === 1 && [50, 100, 200, 500, 1000].includes(body.pageSize) && (!pageSize || body.pageSize === pageSize) &&
              ['', 'id'].includes(body.sortName) &&
              Object.keys(body).every(k => ['name','warehouseId','pageNO','pageSize','sortName','sortOrder'].includes(k) &&
                (k !== 'sortOrder' || ['', 'asc', 'desc'].includes(body[k]))));
            pageSize = body.pageSize;
          }
          ticket.request = req;
          sent++;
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
            check(res.status() === 200 && data.code === 0);
            menuReady = true;
          }
          if (preferences && params.get('moduleCodes')!.split(',').includes('baWarehouse')) {
            const data = await res.json();
            check(res.status() === 200 && data.code === 0 && String(data.data?.baWarehouse?.grantCodes ?? '').split(',').includes('query'));
            granted = true;
          }
          if (business) {
            check(res.status() === 200 && ticket?.request === req && ticket === pending);
            confirmRows(ticket, await res.json());
            ticket.passed = true;
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch (e) {
        note('guard', { line: Number(String((e as Error).stack).match(/legacy-location-parent[.]spec[.]ts:(\d+)/g)?.at(-1)?.split(':')[1] || 0) });
        if (!page.isClosed()) unsafe = true;
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('start');
    stage = 'menu';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    await locate(page, { title: '仓库档案' });
    const aside = page.locator('.treeList-aside:visible');
    const tree = aside.locator('.tree-table:visible .vxe-body--row:visible');
    const table = page.locator('#locationtableList:visible');
    const rows = table.locator('.el-table__body-wrapper .el-table__row:visible');
    const parentBar = aside.locator('.list-header:visible');
    const childBar = page.locator('.list-header:visible').filter({
      has: page.locator('.query-form .el-form-item__label').filter({ hasText: /名称/ }),
    });
    const control = (bar: typeof aside) => bar.locator('.el-form-item:visible').first();
    const query = (bar: typeof aside) => bar.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
    const warehouse = control(parentBar).locator('input:visible');
    const name = control(childBar).locator('input:visible');
    const alias = (w: Sample) => w === a ? 'A' : 'B';
    const clean = () => check(!unsafe && granted && menuReady && !blocked.writes && ctx?.pages().length === 1 &&
      new URL(page.url()).origin === base);
    await expect.poll(() => blocked.tree > 0 && menuReady && granted, { timeout: 20000 }).toBe(true);
    await expect(control(parentBar).locator('.el-form-item__label')).toHaveText(/仓库/);
    await expect(control(childBar).locator('.el-form-item__label')).toHaveText(/名称/);
    check(await warehouse.inputValue() === '' && await name.inputValue() === '');
    note('initial-tree-blocked');
    async function submit(ticket: Ticket, bar: typeof aside) {
      clean();
      check(!pending);
      pending = ticket;
      const [res] = await Promise.all([
        page.waitForResponse(r => r.request() === ticket.request, { timeout: 20_000 }),
        query(bar).click(),
      ]);
      check(res.status() === 200 && ticket.passed && pending === ticket);
      pending = undefined;
      clean();
    }
    // 避免把原文拼入选择器、断言描述或失败信息。旧页标题为 名称【编码】。
    async function marked(parent: Sample, click: boolean) {
      check(await warehouse.inputValue() === (parent.keyword ?? parent.warehouseCode));
      await expect(tree).toHaveCount(1);
      const spans = tree.locator('td span:visible:not(:has(span))');
      const text = parent.warehouseName + '【' + parent.warehouseCode + '】';
      const indexes = async () => (await spans.allTextContents()).flatMap((v,i) => v.trim() === text ? [i] : []);
      await expect.poll(async () => (await indexes()).length).toBe(1);
      const label = spans.nth((await indexes())[0]);
      if (click) await label.click();
      await expect(tree.locator('hr.tree-line')).toHaveCount(1);
      check((await label.textContent())?.trim() === text && await label.locator('xpath=ancestor::td[1]').locator('hr.tree-line').count() === 1);
    }
    async function select(parent: Sample) {
      stage = 'parent-' + alias(parent);
      clean();
      selected = undefined;
      const word = parent.keyword ?? parent.warehouseCode;
      await warehouse.fill(word);
      await warehouse.blur();
      check(await warehouse.inputValue() === word);
      await submit({ path: treePath, parent }, parentBar);
      await marked(parent, true);
      clean();
      selected = parent;
      note(stage, { matched: 1 });
    }
    async function locateChild(parent: Sample, child: Sample, retain: boolean) {
      stage = (parent === child ? 'match-' : 'exclude-') + alias(parent) + '-' + alias(child);
      clean();
      check(selected === parent);
      await marked(parent, false);
      if (!retain) {
        await name.fill(child.locationName);
        await name.blur();
      }
      check(await name.inputValue() === child.locationName);
      await submit({ path: locationPath, parent, child }, childBar);
      const matched = Number(parent === child);
      await expect(table).toBeVisible();
      await expect(rows).toHaveCount(matched);
      if (matched) {
        await expect.poll(async () => {
          const cells = (await rows.locator('td .cell').allTextContents()).map(v => v.trim());
          return cells.includes(child.locationCode) && cells.includes(child.locationName);
        }).toBe(true);
      } else {
        await expect(table.locator('.el-table__empty-text:visible')).toBeVisible();
      }
      await marked(parent, false);
      check(await name.inputValue() === child.locationName);
      clean();
      verified++;
      note(stage, { matched, excluded: 1 - matched });
    }
    await select(a);
    await locateChild(a, a, false);
    await select(b);
    await locateChild(b, a, true);
    await locateChild(b, b, false);
    await select(a);
    await locateChild(a, b, true);
    await locateChild(a, a, false);
    check(sent === 8 && verified === 5 && !pending);
    clean();
    stage = 'complete';
  } catch (e) {
    note('interrupted-' + stage, { line: Number(String((e as Error).stack).match(/legacy-location-parent[.]spec[.]ts:(\d+)/)?.[1] || 0),
      call: Number(String((e as Error).stack).match(/legacy-location-parent[.]spec[.]ts:(\d+)/g)?.at(1)?.split(':')[1] || 0),
      unsafe: Number(unsafe), pages: ctx?.pages().length || 0 });
    throw Error('旧站父仓库位只读核对未通过，阶段 ' + stage);
  } finally {
    await ctx?.close().catch(() => { unsafe = true; });
    note(!unsafe && stage === 'complete' ? 'complete' : 'stopped',
      { sent, verified, excludedInitialTree: blocked.tree, excludedAutoLocation: blocked.location, blockedWrites: blocked.writes });
    writeFileSync(path.join(out, 'legacy-location-parent.json'), JSON.stringify(events), { flag: 'wx' });
    check(!unsafe && blocked.writes === 0);
  }
});
