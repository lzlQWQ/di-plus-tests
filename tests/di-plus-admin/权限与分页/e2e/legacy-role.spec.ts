import { expect, test, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';

const reads = new Set(['noLoginController/getDefalutTenantCode', 'noLoginController/getLangsSetting',
  'smTenantModule/isModuleGranted', 'smUser/getUserParams', 'smUser/getUserMenuAndGroup',
  'tsTenant/get', 'smNoPermissionsController/getUserStoreList', 'smParameterValue/getTenantField',
  'smCustReport/getTodoListReport', 'smMenuGroup/listPage', 'smRole/listPage', 'smRoleUser/listPage',
  'smNotice/getUserNotice', 'smNoPermissionsController/getNoticeChargePage']);
const prefix = '/smagar/';
const role = prefix + 'smRole/';
const steps = ['preview', 'create', 'duplicate', 'rename', 'delete'] as const;
type Row = { id: string | number; name: string; orderId: number; tenantId?: number; parentId?: number };
function guard(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

test('YZ-ROLE 旧测试站空角色生命周期，每次仅执行指定一步', async ({ browser }, info) => {
  const step = process.env.DI_OLD_ROLE_STEP;
  const name = process.env.DI_ROLE_BATCH ?? '';
  const target = process.env.DI_OLD_ROLE_ID;
  const file = process.env.DI_OLD_STATE;
  const base = process.env.DI_OLD_ORIGIN;
  guard(base && file && step && steps.some(value => step === value), '请指定已核实的独立测试站、测试态和动作');
  const origin = new URL(base);
  guard(origin.origin === base && origin.port === '30085' && /^192\.168\.\d+\.\d+$/.test(origin.hostname),
    '仅用于独立内网 30085');
  guard(/^DEMO-RA-[A-Z0-9]{5,9}$/.test(name), '批次格式不符');
  guard(!info.retry && !info.project.retries && info.config.workers === 1, '禁止并行或自动重试');
  const edit = step === 'rename' || step === 'delete';
  // 价格回收有独立的主键及撤权凭据，保留该角色原名以便核对同一组审计。
  const priceRole = name === 'DEMO-RA-0101C' && step === 'delete';
  function requireCleared() {
    if (!priceRole) return;
    const file = realpathSync(process.env.DI_OLD_PRICE_RECEIPT ?? '');
    const age = Date.now() - statSync(file).mtimeMs;
    guard(path.dirname(file) === realpathSync(path.resolve(__dirname, '../../../../../output/playwright/legacy-schema-20270101-231638-+0900'))
      && /^price-receipt-\d{8}-\d{6}-\d{6}\.json$/.test(path.basename(file)) && age >= 0 && age < 180000, '请重新核对清退凭据');
    const proof = JSON.parse(readFileSync(file, 'utf8'));
    const row = proof.roles?.[0];
    guard(proof.stage === 'clear' && proof.ok === true && proof.checks.unlinked === true
      && proof.roles.length === 1 && row.name === name && row.roleId === target && !row.members && !row.priceGrants
      && proof.priceAudit.grants === 2 && proof.priceAudit.revokes === 2, '必须先回收全部成品价权限');
  }
  requireCleared();
  const changed = priceRole ? name : name + '-B';
  if (step !== 'preview') guard(process.env.DI_OLD_APPLY === name + '/' + step, '动作未启用');
  if (step !== 'create' && step !== 'preview') guard(target && /^[1-9]\d*$/.test(target), '缺少本批已核主键');
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const note = (stage: string, values: object) => {
    const record = { stepId: step + '-' + stage, at: new Date().toISOString(), name, account: '旧站测试岗', ...values };
    writeFileSync(path.join(out, step + '-' + stage + '.json'), JSON.stringify(record), { flag: 'wx' });
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  const saved = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))'],
    { input: readFileSync(file), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 48_000_000 });
  guard(!saved.status && !saved.stderr && saved.stdout.trim(), '测试态不可用');
  let access;
  try { access = JSON.parse(Buffer.from(saved.stdout.trim(), 'base64').toString()); }
  catch { throw Error('测试态格式不匹配'); }
  guard(access.origin === base && access.state.origins.length === 1 && access.state.origins[0].origin === base
    && access.state.cookies.every((c: {domain: string}) => c.domain === origin.hostname), '会话来源不匹配');
  const ctx = await browser.newContext({ storageState: access.state, locale: 'zh-CN', viewport: { width: 1920, height: 1080 },
    serviceWorkers: 'block', acceptDownloads: false });
  let sent: Request | undefined;
  let armed = false;
  let detail: Record<string, unknown> | undefined;
  let blocked = 0;
  const page = await ctx.newPage();
  try {
    await ctx.routeWebSocket('**/*', socket => socket.close());
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [k, v] of Object.entries(session)) sessionStorage.setItem(k, v);
    }, { site: base, session: access.session });
    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      if (url.origin === base && !url.username && !url.password && !req.redirectedFrom()) {
        if (req.method() === 'GET' && /^\/smagar\/mes\/(?:index\.html|[\w@%./+-]+\.(?:js|css|webp|png|svg|woff2?|ttf|ico|json))$/.test(p)) {
          return route.continue();
        }
        if (['GET', 'POST'].includes(req.method()) && p.startsWith(prefix) && reads.has(p.slice(prefix.length))) return route.continue();
        if (req.method() === 'POST' && !url.search && req.frame() === page.mainFrame()) {
          if (edit && p === role + 'get' && req.postData() === 'id=' + target) return route.continue();
          if (armed && !sent && !blocked) {
            let allowed = step === 'delete' && p === role + 'delete' && req.postData() === 'ids=' + target;
            if (p === role + 'save' && ['create', 'duplicate', 'rename'].includes(step)) {
              const body = req.postDataJSON();
              const expected = edit ? { ...detail, name: changed } : { menuGroupCodeList: [], name };
              allowed = isDeepStrictEqual(body, expected);
            }
            if (allowed) {
              requireCleared();
              sent = req;
              armed = false;
              note('sent', { method: 'POST', action: p, target, value: edit ? changed : name });
              return route.continue();
            }
          }
        }
      }
      if (url.origin === base && req.method() === 'GET' && !url.search &&
        ((p === '/smagar/mes/undefined' && req.resourceType() === 'other') ||
          (p === '/smagar/mes/icons/indexundefined.jpg' && req.resourceType() === 'image'))) {
        // 旧首页会请求两个缺省资源，始终在浏览器内拦下。
        return route.abort();
      }
      blocked++;
      console.log('[TEST_CONTEXT]', { stepId: 'blocked', local: url.origin === base, type: req.resourceType(),
        route: /^\/smagar\/[a-zA-Z]+\/[a-zA-Z]+$/.test(p) ? p : 'other', method: req.method() });
      return route.abort();
    });
    const conf = await ctx.request.post(base + '/smagar/noLoginController/getDefalutTenantCode', { form: {}, maxRedirects: 0 });
    const tenant = await conf.json();
    guard(tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data), '默认企业不可用');
    await page.goto(base + '/smagar/mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data), { waitUntil: 'domcontentloaded' });
    const menu = page.locator('.el-menu-item').filter({ hasText: /^\s*角色设置\s*$/ });
    await expect(menu).toHaveCount(1);
    const parents = menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]');
    for (const parent of await parents.all()) {
      if (await menu.isVisible()) break;
      await parent.locator(':scope > .el-submenu__title').hover();
    }
    const listResult = async () => {
      const res = await page.waitForResponse(r => new URL(r.url()).pathname === role + 'listPage');
      const body = await res.json();
      guard(res.ok() && body.code === 0 && Array.isArray(body.data?.rows), '角色列表无有效响应');
      return (body.data.rows as Row[]).filter(row => row.name?.startsWith(name));
    };
    const [rows] = await Promise.all([listResult(), menu.click()]);
    await page.mouse.move(950, 150);
    const root = page.locator('.treeList-aside:visible');
    const list = root.locator('tr.el-table__row');
    const row = list.filter({ hasText: new RegExp('^\\s*' + (step === 'delete' ? changed : name) + '(?:\\s*删除)?\\s*$') });
    await expect(list.first()).toBeVisible();
    const fresh = step === 'create' || step === 'preview';
    guard(fresh ? rows.length === 0 : rows.length === 1 && String(rows[0].id) === target &&
      rows[0].name === (step === 'delete' ? changed : name), '目标不是本次唯一测试角色');
    note('before', { matching: rows.length, target, width: 1920, expected: step });
    const dialog = page.locator('.el-dialog.edit-dialog:visible');
    const input = dialog.locator('input:visible').first();
    let submit = dialog.getByRole('button', { name: /保\s*存/ });
    if (!edit) {
      await root.locator('.treeList-header').getByRole('button', { name: /新\s*增/ }).click();
      await input.fill(name);
      if (step === 'preview') {
        await dialog.getByRole('button', { name: /取\s*消/ }).click();
        await expect(dialog).toBeHidden();
        guard(!blocked && !sent, '试填期间出现意外请求');
        note('read', { writes: 0, cancelled: true });
        return;
      }
    } else if (step === 'rename') {
      await expect(row).toHaveCount(1);
      await row.click();
      await expect(row.getByRole('button', { name: /删\s*除/ })).toBeVisible();
      const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === role + 'get'), row.locator('td .cell').dblclick({ position: { x: 28, y: 9 } })]);
      const body = await response.json();
      guard(body.code === 0 && String(body.data?.id) === target && body.data.name === name && !body.data.parentId
        && !body.data.menuGroupCodes && !body.data.menuGroupCodeList?.length, '不得编辑其他角色或带入授权');
      detail = body.data;
      await expect(input).toHaveValue(name);
      await input.fill(changed);
    } else {
      await row.click();
      await row.getByRole('button', { name: /删\s*除/ }).click();
      const confirm = page.locator('.el-message-box:visible');
      await expect(confirm).toContainText('删除');
      submit = confirm.getByRole('button', { name: /^确\s*[认定]$/ });
      await expect(submit).toBeVisible();
    }
    guard(!blocked && !sent, '出现非预期请求');
    armed = true;
    const [response] = await Promise.all([page.waitForResponse(r => r.request() === sent, { timeout: 6500 }), submit.click()]);
    const body = await response.json();
    const duplicate = step === 'duplicate' && /角色已经存在/.test(body.msg ?? '');
    const id = target ?? String(body.data?.id ?? '');
    note('ack', { http: response.status(), code: body.code, duplicate, id: /^\d+$/.test(id) ? id : undefined });
    guard(response.ok() && (step === 'duplicate' ? duplicate && body.code === 1 : body.code === 0), '业务回执不符，请先核库');
    if (step === 'create') {
      await page.locator('.el-message-box:visible').getByRole('button', { name: /取\s*消/ }).click();
    } else if (step === 'duplicate') {
      await expect(page.locator('.el-message:visible').filter({ hasText: '角色已经存在' })).toBeVisible();
      await dialog.getByRole('button', { name: /取\s*消/ }).click();
    }
    await expect(dialog).toBeHidden();
    const [after] = await Promise.all([listResult(), root.getByRole('button', { name: /刷\s*新/ }).click()]);
    guard(step === 'delete' ? !after.length : after.length === 1 && String(after[0].id) === id &&
      after[0].name === (step === 'rename' ? changed : name), '操作后角色列表不符');
    guard(sent && !blocked, '实际请求与预期不符');
    note('read', { matching: after.length, id, duplicate, blocked });
  } finally { await ctx.close(); }
});
