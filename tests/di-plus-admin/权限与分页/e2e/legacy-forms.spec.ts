import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
const batch = 'DEMO-MP-0102A';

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
test('YZ-FORM-020 旧站尺码组和品牌建档填写、放弃与重开', async ({ browser }, info) => {
  test.setTimeout(160_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, unqualified: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', verified = 0, unsafe = false;
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_FORMS === batch && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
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
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        if (!asset && !boot) {
          if (['baSizeGroup/listPage','baSizeGroupList/listPage','baBrand/listPage'].includes(key)) blocked.unqualified++;
          else blocked.other++;
          if (/(save|insert|update|delete|submit|add|export|remove|upload|print)/i.test(key)) unsafe = true;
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
    note('before', { batch, expected: '只加载导航和公用参数，不读取业务列表，不保存' });
    const entry = urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data));
    for (const [title, code, name] of [['尺码组档案','MP0102A','松蓝复核组'],['品牌档案','MP0102B','溪石试样']]) {
      stage = title + '-menu';
      if (verified) await page.goto('about:blank');
      await page.goto(entry, { waitUntil:'domcontentloaded' });
      await locate(page, {title});
      const isGroup = title === '尺码组档案';
      const add = isGroup ? page.locator('.treeList-aside:visible .treeList-header button:visible').first() :
        page.locator('.list-header:visible button:visible').filter({has:page.locator('.el-icon-plus')});
      await expect(add).toHaveCount(1);
      await expect(add).toHaveText(/新\s*(增|建)|添\s*加/);
      for (const fill of [true,false]) {
        stage = title + (fill ? '-fill' : '-reopen');
        await add.click();
        const modal = page.locator('.edit-dialog:visible');
        await expect(modal).toHaveCount(1);
        const fields = modal.locator('.el-form-item:visible');
        const labels = (await fields.locator('.el-form-item__label').allTextContents()).map(t=>t.replace(/[\s:*：]/g,''));
        check(labels.length >= 2 && /编码|代码|编号/.test(labels[0]) && /名称/.test(labels[1]));
        if (isGroup) check(labels.length === 2);
        const text = fields.locator('input:visible');
        await expect(text.nth(0)).toBeEditable();
        await expect(text.nth(1)).toBeEditable();
        await expect(text.nth(0)).toHaveValue('');
        await expect(text.nth(1)).toHaveValue('');
        const personControls = await modal.locator('[class*="user-select"]:visible,[class*="employee-select"]:visible').count();
        check(!personControls && !labels.some(l=>/复核人|员工|用户|人员|负责人/.test(l)));
        note(stage,{ visibleFields:labels.length, personControls, initiallyEmpty:true, input:fill ? {code,name} : null });
        if (fill) {
          await text.nth(0).fill(code); await text.nth(1).fill(name);
          await expect(text.nth(0)).toHaveValue(code);
          await expect(text.nth(1)).toHaveValue(name);
        }
        await modal.locator('button:visible').filter({hasText:/^\s*取\s*消\s*$/}).click();
        await expect(modal).toHaveCount(0);
        check(!unsafe);
        verified++;
      }
    }
    check(verified === 4 && !unsafe);
    stage = 'complete';
  } catch (e) {
    const lines = [...String((e as Error).stack).matchAll(/legacy-forms.spec.ts:(\d+):/g)].map(m=>m[1]);
    note('interrupted',{stage,lines});
    throw Error('旧站建档弃稿未通过，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end',{stage,verified,blocked,unsafe,businessWrites:0});
    writeFileSync(path.join(out,'legacy-forms.json'),JSON.stringify(events),{flag:'wx'});
    check(!unsafe);
  }
});
