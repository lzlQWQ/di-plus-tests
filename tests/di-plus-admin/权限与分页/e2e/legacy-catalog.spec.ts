import { test, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { batch, sample } from './sku-contract';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'baDictValue/getListForOptionsByDictCodes', 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserParams', 'smUser/getUserMenuAndGroup', 'tsTenant/get',
  'smNoPermissionsController/getUserStoreList', 'smCustReport/getTodoListReport',
  'smMenuGroup/listPage', 'smNotice/getUserNotice', 'smNoPermissionsController/getNoticeChargePage',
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

// 旧站 BaSkuDAO.getPage 仅 itemCodeAccurate 对款号使用等号。普通 itemCode 为模糊查询。
// 只允许两次受控输入，每个页面各一次检索每个完整值。禁止借商品名称或旧款号作替代样本。
const codes = [sample.code, sample.code.slice(0, -1) + (sample.code.endsWith('Z') ? 'Y' : 'Z')];
const screens = [
  { title: '价格管理', path: 'pmSkuPrice/listPage', headers: ['品牌', '成本单价', '出货价'] },
  { title: '条码管理', path: 'baSku/listPage', headers: [] },
] as const;
type Screen = typeof screens[number];
type Ticket = { screen: Screen; code: string; request?: Request; passed?: boolean };
const exactLabel = /^款号\s*[*＊]\s*[：:]?$/;
const known = ['款号', '品牌', '品牌编码', '条码', '色号', '颜色', '尺码', '尺码名称', '吊牌价', '出货价', '成本单价'];

function validate(body: Record<string, unknown>, code: string) {
  // 即使前端偏好为“不分页”也不代改查询。后端遇到未传或非正分页将全量返回。
  check(body.itemCodeAccurate === code && codes.includes(code) && body.pageNO === 1 &&
    ['string','number'].includes(typeof body.pageSize) && /^(50|100|200|500|1000)$/.test(String(body.pageSize)));
  for (const [key, value] of Object.entries(body)) {
    if (['itemCodeAccurate', 'pageNO', 'pageSize'].includes(key)) continue;
    if (value == null || value === '' || Array.isArray(value) && !value.length) continue;
    if (key === 'sortName' && value === 'id' || key === 'sortOrder' && value === 'asc') continue;
    if (key === 'isChanged' && typeof value === 'boolean') continue;
    if (key === 'showSubItem' && [0,1,'0','1',true,false].includes(value as number)) continue;
    if (key === 'priceState' && ['0', '1', '-1', 0, 1, -1].includes(value as number)) continue;
    if (key === 'multiSortOrder' && typeof value === 'object' && !Array.isArray(value) &&
      Object.entries(value).every(([part, fields]) =>
        ['fieldList', 'detailFieldList', 'treeFieldList', 't1FieldList', 't2FieldList'].includes(part) &&
        Array.isArray(fields) && !fields.length)) continue;
    throw Error('精确查询带其他条件');
  }
}

async function locate(page: Page, screen: Screen) {
  const menu = page.locator('.el-menu-item').filter({ hasText: new RegExp('^\\s*' + screen.title + '\\s*$') });
  await menu.waitFor({ state: 'attached' });
  await expect(menu).toHaveCount(1);
  for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
    if (await menu.isVisible()) break;
    await parent.locator(':scope > .el-submenu__title').hover();
  }
  await menu.click();
  await page.mouse.move(950, 150);
  const form = page.locator('.list-header:visible .query-form:visible');
  await expect(form).toHaveCount(1);
  const table = form.locator('xpath=../..').locator('.vxeTable-style:visible');
  await expect(table).toHaveCount(1);
  const query = form.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
  await expect(query).toBeEnabled();
  if (screen === screens[0]) {
    const input = form.locator('.el-form-item:visible').filter({ has: page.locator('label').filter({ hasText: exactLabel }) })
      .locator('input:visible');
    await expect(input).toHaveCount(1);
    return { input, query, table };
  }
  // 条码页通过下拉选中“款号*”。该组合输入在 change 时才同步至 queryItem。
  const select = form.locator('.el-select.bill-input-label:visible').first();
  await select.click();
  const option = page.locator('.el-select-dropdown:visible .el-select-dropdown__item:visible').filter({ hasText: exactLabel });
  await expect(option).toHaveCount(1);
  await option.click();
  await expect(select.locator('input')).toHaveValue(exactLabel);
  const input = select.locator('..').locator('.smQueryItem .bill-input-input input:visible');
  await expect(input).toHaveCount(1);
  return { input, query, table };
}

test('YZ-CATALOG-209 旧测试站价格及条码管理精确筛选两个专属长款号，仅验空结果', async ({ browser }, info) => {
  test.setTimeout(160_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, unqualified: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', sent = 0, verified = 0, unsafe = false;
  let ctx: BrowserContext | undefined;
  let pending: Ticket | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_CATALOG === batch && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
      info.project.use.headless && info.project.use.video === 'off' && info.project.use.screenshot === 'off' && info.project.use.trace === 'off');
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da'
      && new URL(base).port === '30085');
    check(new Set(codes).size === 2 && codes.every(code => code.startsWith(batch + '-K-') && /^[-A-Z0-9]{64}$/.test(code)));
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
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        const catalog = screens.some(screen => key === screen.path);
        const ticket = pending;
        if (catalog) {
          if (unsafe || !ticket || ticket.request || key !== ticket.screen.path || req.method() !== 'POST' || u.search) {
            blocked.unqualified++;
            return await route.abort();
          }
          check(['fetch', 'xhr'].includes(req.resourceType()) && req.headers().origin === base &&
            /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(JSON.stringify(body) === req.postData());
          try { validate(body, ticket.code); } catch {
            note('refused-query', { path: key, exact: body.itemCodeAccurate === ticket.code, first: body.pageNO === 1,
              bounded: /^(50|100|200|500|1000)$/.test(String(body.pageSize)),
              keys: Object.keys(body).filter(k=>/^[a-zA-Z]{1,32}$/.test(k) && body[k] != null && body[k] !== ''),
              descending: body.sortOrder === 'desc', byId: body.sortName === 'id' });
            throw Error('超出精确分页范围');
          }
          ticket.request = req;
          sent++;
          note('sent-' + sent, { path: key, itemCodeAccurate: ticket.code, pageNO: body.pageNO, pageSize: body.pageSize,
            priceState: body.priceState, showSubItem: body.showSubItem, original: true });
        } else if (!asset && !boot) {
          blocked.other++;
          return await route.abort();
        }
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        try {
          if (res.status() >= 300 && res.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (catalog) {
            check(res.ok() && res.status() === 200 && ticket?.request === req && ticket === pending);
            const body = await res.json();
            // 在交给浏览器前核准零行，遇到异样不把旧资料交给页面或写入证据。
            check(body.code === 0 && body.data?.total === 0 && Array.isArray(body.data.rows) && !body.data.rows.length);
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
    note('before', { batch, width: 1920, height: 1080, expected: '仅原生精确分页，每次零命中', codes });
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });

    for (const screen of screens) {
      stage = screen.title + '-menu';
      const { input, query, table } = await locate(page, screen);
      stage = screen.title + '-headers';
      const headers = table.locator('.vxe-table--header-wrapper th:visible');
      await headers.first().waitFor();
      const visible = async () => {
        const actual = (await headers.allTextContents()).map(t => t.replace(/\s+/g, ''));
        return known.filter(label => actual.includes(label));
      };
      const required = ['款号', '条码', '颜色', '吊牌价', ...screen.headers];
      const matched = (names: string[]) => required.every(h => names.includes(h)) &&
        (names.includes('尺码') || names.includes('尺码名称'));
      await expect.poll(async () => matched(await visible()), { timeout: 8_000 }).toBe(true).catch(() => {});
      const columns = await visible();
      note(stage, { columns, precise: '款号*', required });
      check(!unsafe && matched(columns));
      for (const code of codes) {
        stage = screen.title + '-input';
        note(stage, { input: code, expected: 0 });
        await input.fill(code);
        await input.blur();
        check(!unsafe && await input.inputValue() === code);
        stage = screen.title + '-page';
        const ticket: Ticket = { screen, code };
        pending = ticket;
        const [result] = await Promise.all([
          page.waitForResponse(res => res.request() === ticket.request, { timeout: 20_000 }),
          query.click(),
        ]);
        check(result.status() === 200 && ticket.passed && !unsafe);
        pending = undefined;
        stage = screen.title + '-empty';
        await expect(table.locator('.vxe-body--row:visible')).toHaveCount(0);
        await expect(table.locator('.vxe-table--empty-content:visible,.vxe-table--empty-placeholder:visible').first()).toBeVisible();
        check(await input.inputValue() === code && matched(await visible()) && !unsafe);
        note('verified-' + ++verified, { path: screen.path, code, http: 200, businessCode: 0, rows: 0, total: 0, emptyGrid: true });
      }
    }
    check(sent === 4 && verified === 4 && !unsafe);
    stage = 'complete';
  } catch {
    throw Error('旧站精确空查未通过，已停止。阶段 ' + stage);
  } finally {
    if (ctx) {
      for (const page of ctx.pages()) await page.close().catch(() => { unsafe = true; });
      await ctx.close().catch(() => { unsafe = true; });
    }
    note('end', { stage, blocked, sent, verified, unsafe, businessWrites: 0 });
    writeFileSync(path.join(out, 'legacy-catalog.json'), JSON.stringify(events), { flag: 'wx' });
    check(!unsafe);
  }
});
