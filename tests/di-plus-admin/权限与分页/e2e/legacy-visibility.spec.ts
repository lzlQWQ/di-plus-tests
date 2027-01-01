import { test, type BrowserContext, type Response } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const list = 'baItem/listPage';
const detail = 'baItem/getFormDetailById';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserParams', 'smUser/getUserMenuAndGroup', 'tsTenant/get',
  'smNoPermissionsController/getUserStoreList', 'smCustReport/getTodoListReport',
  'smMenuGroup/listPage', 'smNotice/getUserNotice', 'smNoPermissionsController/getNoticeChargePage',
]);
type Item = { id: number | string; code: string; itemField1: string; itemField2: string; isDesign: number };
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

test('YZ-VIS 旧站款号档案非空扩展字段，列表与详情只读对照', async ({ browser }, info) => {
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const notes: Record<string, unknown>[] = [];
  const note = (stepId: string, values: object) => {
    const record = { stepId, account: '旧站专用测试岗', at: new Date().toISOString(), ...values };
    notes.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity';
  let ctx: BrowserContext | undefined;
  const blocked = { resources: 0, external: 0, websocket: 0, other: 0, redirect: 0 };
  const observed: Record<string, number> = {};
  let target = '';
  let labels: string[] = [];
  let unsafe = false;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR);
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked.websocket++; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8500);
    const urlFor = (name: string) => base + '/smagar/' + name;
    await ctx.route('**/*', async route => {
      const req = route.request();
      try {
        const u = new URL(req.url());
        if (u.origin !== base || u.username || u.password || req.redirectedFrom()) {
          blocked.external++;
          return await route.abort();
        }
        const key = u.pathname.startsWith('/smagar/') ? u.pathname.substring(8) : '';
        const asset = req.method() === 'GET' && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json)|(?:icons|assets|static)\/[\w@./+-]+\.(?:png|svg|webp))$/.test(key);
        const read = (req.method() === 'POST' || req.method() === 'GET') && shell.has(key);
        const data = req.method() === 'POST' && !u.search && req.frame() === page.mainFrame() &&
          (key === list || key === 'baItemCatgory/getTreePage' || key === 'baDictValue/getListForOptionsByDictCodes'
            || key === 'apsProducePeriod/listPage' || key === 'baSeriesCategory/getListForOptions'
            || key === 'baSetBooks/listPage' || (key === detail && target && req.postData() === 'id=' + target));
        if (!asset && !read && !data) {
          if (['image', 'font', 'other'].includes(req.resourceType())) blocked.resources++;
          else {
            blocked.other++;
            // 仅保留固定控制器路由的摘要，供离线核查读操作白名单。
            if (/^[a-zA-Z]+\/[a-zA-Z]+$/.test(key)) {
              const tag = 'denied-' + createHash('sha256').update(key).digest('hex').slice(0,12);
              observed[tag] = (observed[tag] ?? 0) + 1;
            }
          }
          return await route.abort();
        }
        // 只透传真实响应，禁止跟随跨站或站内重定向。
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        try {
          if (res.status() >= 300 && res.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (!asset) observed[key] = (observed[key] ?? 0) + 1;
          if (key === fields) {
            const meta = await res.json();
            check(res.ok() && meta.code === 0 && meta.data);
            labels = [meta.data.itemField1, meta.data.itemField2];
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
    note('before', { width: 1920, height: 1080, mode: '只读，复用独立测试站会话', expected: '列表两项有值，打开同一款核对详情' });
    stage = 'menu';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    const menus = page.locator('.el-menu-item').filter({ hasText: /^\s*款号档案\s*$/ });
    const menu = menus.first();
    await menu.waitFor({ state: 'attached' });
    for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
      if (await menu.isVisible()) break;
      await parent.locator(':scope > .el-submenu__title').hover();
    }
    note('menu', { entries: await menus.count(), selectedIndex: 0 });
    stage = 'list';
    const is = (key: string) => (r: Response) => r.url() === urlFor(key) && r.request().method() === 'POST';
    const [first] = await Promise.all([page.waitForResponse(is(list), { timeout: 2800 }).catch(() => null), menu.click()]);
    await page.mouse.move(950, 150);
    let listRes = first;
    if (!listRes) {
      const query = page.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
      const all = page.locator('.treeList-aside:visible,.tree-table:visible').getByText('全部', { exact: true });
      note('query', { buttons: await query.count(), allNodes: await all.count() });
      const button = await all.count() ? all.first() : query.last();
      [listRes] = await Promise.all([page.waitForResponse(is(list)), button.click()]);
    }
    const payload = await listRes.json();
    check(listRes.ok() && payload.code === 0 && Array.isArray(payload.data?.rows));
    const rows: Item[] = payload.data.rows;
    const candidates = rows.filter(row => Number(row.isDesign) === 0 && row.code && [row.itemField1,row.itemField2].every(v => typeof v === 'string' && v.trim()));
    note('list', { http: listRes.status(), result: 0, count: rows.length, bothPresentFormal: candidates.length });
    stage = 'row';
    const cells = page.locator('.tableList tr td:visible, .list-table tr td:visible');
    await cells.first().waitFor();
    const found = await cells.evaluateAll((nodes, codes) => {
      const values = nodes.map(node => node.textContent?.trim());
      for (let i=0;i<codes.length;i++) {
        const cell = values.indexOf(codes[i]);
        if (cell >= 0) return { candidate: i, cell };
      }
    }, candidates.map(row => row.code));
    check(found);
    const row = candidates[found.candidate];
    target = String(row.id);
    check(/^[1-9]\d*$/.test(target) && Number.isSafeInteger(Number(target)));
    note('choose', { rowOrdinal: rows.indexOf(row) + 1, isFormal: true, input: '双击可见款号单元格' });
    stage = 'detail';
    const [detailRes] = await Promise.all([page.waitForResponse(is(detail)), cells.nth(found.cell).dblclick()]);
    const result = await detailRes.json();
    const form = result.data?.formMap;
    check(detailRes.ok() && result.code === 0 && form && String(form.id) === target);
    const same = [form.itemField1 === row.itemField1, form.itemField2 === row.itemField2];
    note('detail', { http: detailRes.status(), result: 0, sameId: true, sameFields: same });
    check(same.every(Boolean));
    stage = 'controls';
    const input = page.locator('.el-form-item:visible input:visible, .el-form-item:visible textarea:visible');
    await input.first().waitFor();
    check(labels.length === 2 && labels.every(v => typeof v === 'string' && v.trim()));
    const expected = [row.itemField1, row.itemField2];
    const find = () => input.evaluateAll((nodes, args) => {
      const norm = (text?: string | null) => text?.replace(/[\s*：:]/g, '');
      return args.expected.map((value,i) => {
        const label = (n: Element) => norm(n.closest('.el-form-item')?.querySelector('label')?.textContent) === norm(args.labels[i]);
        const same = (n: Element) => (n as HTMLInputElement).value === value;
        return { label: nodes.some(label), present: nodes.some(same), index: nodes.findIndex(n => label(n) && same(n)) };
      });
    }, { expected, labels });
    let controls = await find();
    for (let i=0; i<15 && controls.some(v => v.index < 0); i++) {
      await page.waitForTimeout(120);
      controls = await find();
    }
    note('controls', { controls, openInputs: await input.count() });
    for (const entry of controls) {
      check(entry.index >= 0);
      const field = input.nth(entry.index);
      await field.scrollIntoViewIfNeeded();
      check(await field.isVisible() && await field.inputValue() === expected[controls.indexOf(entry)]);
    }
    check(!unsafe);
    stage = 'complete';
  } catch {
    throw new Error('旧站只读核查未通过，阶段 ' + stage);
  } finally {
    if (ctx) {
      for (const page of ctx.pages()) await page.close().catch(() => { unsafe = true; });
      await ctx.close().catch(() => { unsafe = true; });
    }
    note('end', { stage, observed, blocked, transportIssue: unsafe });
    writeFileSync(path.join(out, 'visibility.json'), JSON.stringify(notes), { flag: 'wx' });
    check(!unsafe);
  }
});
