import { test, type BrowserContext, type Request, type Response } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

const publicConfig = 'noLoginController/getDefalutTenantCode';
const list = 'smRole/listPage';
const prices = 'smRoleModule/getRolePrice';
const update = 'smRoleModule/updateRolePrice';
const fields = 'smParameterValue/getTenantField';
const shell = new Set([
  publicConfig, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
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


// 同一空角色四次独立动作。每次都由 check_price.py 在独立库核对成员、授权和操作日志。
const name = 'DEMO-RA-0101C';
const target = '2712';
const steps = {
  preview: ['created', 0, 0], grant: ['created', 0, 0], revoke: ['grant', 1, 0],
  restore: ['revoke', 1, 1], clear: ['restore', 2, 1],
} as const;
type Step = keyof typeof steps;
function verifyReceipt(step: Step) {
  const file = realpathSync(process.env.DI_OLD_PRICE_RECEIPT!);
  check(path.dirname(file) === realpathSync(path.resolve(__dirname,
    '../../../../../output/playwright/legacy-schema-20270101-231638-+0900')));
  check(/^price-receipt-\d{8}-\d{6}-\d{6}\.json$/.test(path.basename(file)));
  const age = Date.now() - statSync(file).mtimeMs;
  check(age >= 0 && age <= 180000);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const [before, grants, revokes] = steps[step];
  check(data.ok === true && data.stage === before && data.rolePrefix === name && data.priceAccess === true
    && data.loginMatches === 1 && data.ctx.isolated === 1 && data.ctx.ro === 1 && data.ctx.is_cy === 1
    && data.roles.length === 1 && data.priceAudit.grants === grants && data.priceAudit.revokes === revokes
    && data.priceAudit.actorMatches === grants + revokes);
  const row = data.roles[0];
  check(row.name === name && row.roleId === target && row.actorMatch === 1 && row.members === 0
    && row.children === 0 && row.deleteAudit === 0 && row.moduleGrants.length === 0 && row.reportGrants === 0
    && row.dataGrants === 0 && row.sm_role_print === 0 && row.sm_role_depot === 0 && row.sm_role_produce_node === 0
    && row.sm_role_sample_node === 0 && row.priceGrants === grants - revokes
    && JSON.stringify(row.priceTypes) === (grants === revokes ? '[]' : '[3]'));
}

test('YZ-PRICE 独立测试站空角色，单步核验成品价权限', async ({ browser }, info) => {
  const step = process.env.DI_OLD_PRICE_STEP as Step;
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const note = (stepId: string, values: object) => {
    const record = { stepId, step, at: new Date().toISOString(), account: '旧站专用测试岗', ...values };
    writeFileSync(path.join(out, 'price-' + stepId + '.json'), JSON.stringify(record), { flag: 'wx' });
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity';
  let ctx: BrowserContext | undefined;
  let sent: Request | undefined;
  let armed = false;
  let blocked = 0;
  try {
    check(Object.hasOwn(steps, step) && process.env.DI_ROLE_BATCH === name && process.env.DI_OLD_ROLE_ID === target);
    check(step === 'preview' ? !process.env.DI_OLD_APPLY : process.env.DI_OLD_APPLY === name + '/price/' + step);
    verifyReceipt(step);
    const initial = steps[step][1] - steps[step][2];
    const expected = 1 - initial;
    const body = 'roleId=' + target;
    const writeBody = body + '&priceType=3&isChecked=' + expected;
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR);
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked++; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8500);
    const urlFor = (name: string) => base + '/smagar/' + name;
    await ctx.route('**/*', async route => {
      const req = route.request();
      const u = new URL(req.url());
      const key = u.pathname.startsWith('/smagar/') ? u.pathname.substring(8) : '';
      try {
        check(u.origin === base && !u.username && !u.password && !req.redirectedFrom());
        const get = req.method() === 'GET';
        if (get && !u.search && (key === 'mes/undefined' || key === 'mes/icons/indexundefined.jpg')) {
          return await route.abort();
        }
        const asset = get && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json)|(?:icons|assets|static)\/[\w@./+-]+\.(?:png|svg|webp))$/.test(key);
        const post = req.method() === 'POST' && req.frame() === page.mainFrame() && !u.search;
        const read = (get || req.method() === 'POST') && shell.has(key);
        if (key === update) {
          check(post && step !== 'preview' && armed && !blocked && !sent && req.postData() === writeBody
            && /^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers()['content-type']));
          verifyReceipt(step);
          sent = req;
          armed = false;
          note('sent', { priceType: 3, checked: expected, writes: 1 });
        } else {
          check(asset || read || (post && (key === list || key === 'smRoleModule/getTreePage'
            || (key === prices && req.postData() === body))));
        }
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        try {
          check(res.status() < 300 || res.status() >= 400);
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch {
        if (!page.isClosed()) {
          blocked++;
          console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'blocked', method: req.method(),
            key: /^[a-zA-Z]+\/[a-zA-Z]+$/.test(key) ? createHash('sha256').update(key).digest('hex').slice(0, 12) : 'other' }));
        }
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    const is = (key: string) => (r: Response) => r.url() === urlFor(key) && r.request().method() === 'POST';
    const open = async (phase: 'before' | 'after', checked: number) => {
      stage = phase + '-menu';
      await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
      const menu = page.locator('.el-menu-item').filter({ hasText: /^\s*角色授权\s*$/ });
      await menu.waitFor({ state: 'attached' });
      for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
        if (await menu.isVisible()) break;
        await parent.locator(':scope > .el-submenu__title').hover();
      }
      stage = phase + '-list';
      const [response] = await Promise.all([page.waitForResponse(is(list)), menu.click()]);
      await page.mouse.move(950, 150);
      const roles = await response.json();
      check(response.ok() && roles.code === 0 && Array.isArray(roles.data.rows));
      const found = roles.data.rows.filter((row: { name: string; id: number }) =>
        row.name.startsWith(name) || String(row.id) === target);
      check(found.length === 1 && found[0].name === name && String(found[0].id) === target
        && !found[0].parentId && !found[0].menuGroupCodes && !found[0].menuGroupCodeList?.length);
      stage = phase + '-select';
      const root = page.locator('.smRoleGrant:visible');
      const row = root.locator('.treeList-aside tr.el-table__row').filter({ hasText: new RegExp('^\\s*' + name + '\\s*$') });
      await row.click();
      stage = phase + '-price';
      const [data] = await Promise.all([page.waitForResponse(is(prices)), root.locator('#tab-priceAuthority').click()]);
      const result = await data.json();
      check(data.ok() && data.request().postData() === body && result.code === 0 && Array.isArray(result.data.rows));
      const rows = result.data.rows;
      check(rows.length === 4 && rows.every((r: { priceType: number; checked: number }, i: number) =>
        String(r.priceType) === String(i + 1) && String(r.checked) === String(i === 2 ? checked : 0)));
      stage = phase + '-checkbox';
      const priceRow = root.locator('#price-tableList .el-table__body-wrapper tr').filter({ has: page.getByText('成品价', { exact: true }) });
      const checkbox = priceRow.locator('label.el-checkbox');
      await checkbox.waitFor({ state: 'visible' });
      const input = checkbox.locator('input[type=checkbox]');
      check(await input.isEnabled() && await input.isChecked() === Boolean(checked) && !blocked);
      note(phase, { uniqueRole: true, noMembers: true, otherPrices: 0, priceType: 3, checked, enabled: true, writes: Number(!!sent) });
      return checkbox;
    };
    const checkbox = await open('before', initial);
    if (step === 'preview') return;
    stage = 'submit';
    armed = true;
    const [result] = await Promise.all([page.waitForResponse(r => r.request() === sent), checkbox.click()]);
    check(sent && result.ok() && (await result.json()).code === 0 && !blocked);
    stage = 'refresh';
    await page.goto('about:blank');
    await open('after', expected);
  } catch {
    throw Error('旧站价格权限核查未通过，阶段 ' + stage + '，已放行写请求数 ' + Number(!!sent));
  } finally {
    armed = false;
    await ctx?.close().catch(() => {});
  }
});
