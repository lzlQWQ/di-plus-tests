import { test, expect, type BrowserContext, type Request } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

const config = 'noLoginController/getDefalutTenantCode';
const fields = 'smParameterValue/getTenantField';
const list = 'baItem/listPage';
const reads = new Set([
  config, fields, 'noLoginController/getLangsSetting', 'smTenantModule/isModuleGranted',
  'smUser/getUserParams', 'smUser/getUserMenuAndGroup', 'smMenuGroup/listPage',
  'baItemCatgory/getTreePage', 'baDictValue/getListForOptionsByDictCodes',
  'apsProducePeriod/listPage', 'baSeriesCategory/getListForOptions', 'baSetBooks/listPage',
]);
type Item = { id: number | string; isDesign: number; code: string; itemField1: string; itemField2: string };
type Ticket = { code?: string; first?: string; second?: string; request?: Request };

function check(value: unknown): asserts value {
  if (!value) throw Error('未满足核验条件');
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

test('YZ-AND-205 旧站款号与扩展栏交集', async ({ browser }, info) => {
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  let stage = 'identity', sent = 0, verified = 0, unsafe = false;
  const note = (stepId: string, values: object) => {
    const event = { stepId, stage, account: '旧站专用测试岗', at: new Date().toISOString(), ...values };
    events.push(event);
    console.log('[TEST_CONTEXT]', JSON.stringify(event));
  };
  const blocked = { preferences: 0, assets: 0, external: 0, redirect: 0, websocket: 0, other: 0, unexpectedList: 0 };
  let ctx: BrowserContext | undefined;
  let pending: Ticket | undefined;
  let labels: string[] = [];
  let tree: string | undefined, size: number | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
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
    page.setDefaultTimeout(9500);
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
        const asset = req.method() === 'GET' && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json))$/.test(key);
        const read = ['POST', 'GET'].includes(req.method()) && reads.has(key);
        if (key === list) {
          const ticket = pending;
          if (!ticket || ticket.request || unsafe) {
            blocked.unexpectedList++;
            return await route.abort();
          }
          check(req.method() === 'POST' && !u.search && req.headers().origin === base &&
            /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          const matches = (body.code || '') === (ticket.code || '') &&
            (body.itemField1 || '') === (ticket.first || '') && (body.itemField2 || '') === (ticket.second || '');
          const sameTree = !!body.treeid && (!tree || tree === body.treeid);
          const formal = String(body.isDesign) === '0';
          note('request-' + (sent + 1), { matches, sameTree, formal, firstPage: body.pageNO === 1,
            size: Number(body.pageSize), filtered: !!ticket.code, ext1: !!ticket.first, ext2: !!ticket.second });
          check(matches && sameTree && formal && body.pageNO === 1 && [50, 100, 200, 500, 1000].includes(body.pageSize)
            && (!size || size === body.pageSize) && !body.name && (sent === 0 || ticket.code));
          tree = body.treeid;
          size = body.pageSize;
          ticket.request = req;
          sent++;
        } else if (!asset && !read) {
          // 切换下拉字段时旧页会尝试保存个人列偏好，所有保存均在送达前拒绝。
          if (key === 'smUser/saveUserParams') blocked.preferences++;
          else if (['image', 'media', 'font'].includes(req.resourceType())) blocked.assets++;
          else blocked.other++;
          return await route.abort('blockedbyclient');
        }
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        try {
          if (res.status() >= 300 && res.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (key === fields || key === 'smUser/getUserMenuAndGroup') {
            const meta = await res.json();
            note(key, { status: res.status(), code: Number(meta.code) });
            check(res.ok() && meta.code === 0 && meta.data);
            if (key === fields) labels = [meta.data.itemField1, meta.data.itemField2];
          }
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
      } catch (err) {
        if (!page.isClosed()) {
          unsafe = true;
          note('request-error', { lines: [...String((err as Error).stack).matchAll(/legacy-intersection\.spec\.ts:(\d+):/g)].map(m => m[1]) });
        }
        await route.abort().catch(() => {});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(config), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    await conf.dispose();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    note('before', { viewport: [1920, 1080], mode: '原生只读分页', expected: '两款分别命中、交换扩展条件空、恢复原键', match: 'AND LIKE' });
    stage = 'menu';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    const menu = page.locator('.el-menu-item').filter({ hasText: /^\s*款号档案\s*$/ });
    await menu.waitFor({ state: 'attached' });
    for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
      if (await menu.isVisible()) break;
      await parent.locator(':scope > .el-submenu__title').hover();
    }
    const header = page.locator('.list-header:visible .query-form:visible').filter({ has: page.locator('.smQueryItem') });
    const query = header.locator('button:visible').filter({ hasText: /^\s*查\s*询\s*$/ });
    const code = header.locator('.el-form-item').filter({ has: page.locator('label').filter({ hasText: /^\s*款号[：:*\s]*$/ }) }).locator('.bill-input input:visible');
    const grid = page.locator('.list-table:visible');
    const rows = grid.locator('.vxe-body--row:visible');
    const initial: Ticket = {};
    pending = initial;
    const [automatic] = await Promise.all([
      page.waitForResponse(r => r.request() === initial.request, { timeout: 2800 }).catch(() => null),
      menu.click(),
    ]);
    await page.mouse.move(950, 150);
    let res = automatic;
    if (!res) {
      check(!unsafe && await query.count() === 1);
      if (initial.request) res = await initial.request.response();
      else [res] = await Promise.all([page.waitForResponse(r => r.request() === initial.request), query.click()]);
    }
    check(res);
    pending = undefined;
    stage = 'samples';
    const payload = await res.json();
    check(!unsafe && res.status() === 200 && payload.code === 0 && Array.isArray(payload.data?.rows));
    const source: Item[] = payload.data.rows;
    const valid = (v: string) => typeof v === 'string' && !!v && v === v.trim() && v.length <= 100 && !/[%_\\\r\n]/.test(v);
    const candidates = source.filter(a => Number(a.isDesign) === 0 && /^[1-9]\d*$/.test(String(a.id)) &&
      (typeof a.id === 'string' || Number.isSafeInteger(a.id)) && [a.code, a.itemField1, a.itemField2].every(valid) &&
      !source.some(b => b !== a && b.code?.toLowerCase().includes(a.code.toLowerCase())));
    // 同一页优先选两栏都能排除对方的款。某栏若为公共值，另一栏仍须能排除两款。
    const distinct = (a: string, b: string) => !a.toLowerCase().includes(b.toLowerCase()) && !b.toLowerCase().includes(a.toLowerCase());
    const pairs = candidates.flatMap((a, i) => candidates.slice(i + 1).map(b => ({
      a, b, one: distinct(a.itemField1, b.itemField1), two: distinct(a.itemField2, b.itemField2),
    }))).filter(p => String(p.a.id) !== String(p.b.id) && (p.one || p.two));
    const pair = pairs.find(p => p.one && p.two) || pairs[0];
    note('baseline', { status: res.status(), code: payload.code, count: source.length, eligible: candidates.length,
      distinctFirst: pair?.one, distinctSecond: pair?.two, labels: labels.length });
    check(pair && labels.length === 2 && labels.every(v => typeof v === 'string' && v.trim()) && labels[0] !== labels[1]);
    const { a, b } = pair;
    await rows.first().waitFor();
    const controls = header.locator('.el-col').filter({ has: page.locator('.el-select.bill-input-label') });
    const value = (i: number) => controls.nth(i).locator('.smQueryItem .bill-input-input input:visible');
    stage = 'columns';
    for (const i of [0, 1]) {
      const input = controls.nth(i).locator('.bill-input-label input:visible');
      await input.click();
      const dropdown = page.locator('.el-select-dropdown:visible');
      await dropdown.waitFor();
      const options = dropdown.locator('li.el-select-dropdown__item');
      // baItemList.created 在 43 个固定项后顺序追加 itemField1…36，标签取创建时的快照。
      // 即使下拉仍为旧标签，也必须先按 DOM 位置选中，再由路由核验原生 JSON 字段键和值。
      const position = 43 + i;
      const count = await options.count();
      const option = options.nth(position);
      const shown = count === 79 ? (await option.textContent())?.trim() : '';
      const tenantLabelMatches = shown === labels[i].trim();
      const field = 'itemField' + (i + 1);
      note('options-' + (i + 1), { groups: await dropdown.count(), count, ordinal: position + 1, field,
        tenantLabelMatches, defaultLabel: shown === ['自定义一', '自定义二'][i], keyAsLabel: shown === field });
      check(count === 79 && shown);
      await option.click();
      await dropdown.waitFor({ state: 'hidden' });
      await value(i).waitFor();
      check((await input.inputValue()).trim() === shown && await value(i).inputValue() === '');
      note('column-' + (i + 1), { field, tenantLabelMatches, selectedLabelMatches: true, textInput: true });
    }
    const run = async (id: string, target: Item, first?: Item, second?: Item, expected = 1) => {
      stage = id;
      const alias = (item?: Item) => item ? (item === a ? 'A' : 'B') : '空';
      const ticket: Ticket = { code: target.code, first: first?.itemField1, second: second?.itemField2 };
      const changeCode = await code.inputValue() !== target.code;
      note(id + '-input', { codeSample: alias(target), field1: alias(first), field2: alias(second),
        action: changeCode ? '输入款号并失焦' : '点查询', expected });
      for (const [i, text] of [ticket.first || '', ticket.second || ''].entries()) {
        const field = value(i);
        if (await field.inputValue() !== text) {
          await field.fill(text);
          await field.blur();
        }
        check(await field.inputValue() === text);
      }
      if (changeCode) await code.fill(target.code);
      check(await code.inputValue() === target.code && !unsafe);
      pending = ticket;
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request() === ticket.request, { timeout: 17500 }),
        changeCode ? code.blur() : query.click(),
      ]);
      pending = undefined;
      const result = await response.json();
      const records: Item[] = result.data?.rows;
      const same = expected === 1 && records?.length === 1 && String(records[0].id) === String(target.id) &&
        records[0].code === target.code && Number(records[0].isDesign) === 0 &&
        records[0].itemField1 === target.itemField1 && records[0].itemField2 === target.itemField2;
      note(id + '-response', { http: response.status(), code: Number(result.code), count: records?.length,
        totalMatches: result.data?.total === expected, sameIdAndValues: expected ? same : undefined });
      check(!unsafe && response.status() === 200 && result.code === 0 && result.data.total === expected &&
        Array.isArray(records) && records.length === expected && (!expected || same));
      await expect(rows).toHaveCount(expected);
      if (expected) {
        await expect.poll(() => rows.locator('td:visible').evaluateAll((cells, match) =>
          cells.some(cell => cell.textContent?.trim() === match), target.code)).toBe(true);
      } else {
        await grid.locator('.vxe-table--empty-content:visible,.vxe-table--empty-placeholder:visible').first().waitFor();
      }
      check(await code.inputValue() === target.code && await value(0).inputValue() === (ticket.first || '') &&
        await value(1).inputValue() === (ticket.second || ''));
      note(id + '-verified', { ordinal: ++verified, rendered: expected, inputsRetained: true });
    };
    await run('A-code', a);
    await run('A-both', a, a, a);
    if (pair.one) await run('A-wrong-first', a, b, a, 0);
    if (pair.two) await run('A-wrong-second', a, a, b, 0);
    await run('A-restore', a, a, a);
    await run('B-code', b);
    await run('B-both', b, b, b);
    await run('B-cross', b, a, a, 0);
    await run('B-restore', b, b, b);
    await run('B-clear-fields', b);
    check(!unsafe && sent === verified + 1 && blocked.unexpectedList === 0);
    stage = 'complete';
  } catch (err) {
    note('failure', { lines: [...String((err as Error).stack).matchAll(/legacy-intersection\.spec\.ts:(\d+):/g)].map(m => m[1]) });
    throw Error('旧站款号与扩展栏交集未通过，阶段 ' + stage);
  } finally {
    if (ctx) await ctx.close().catch(() => { unsafe = true; });
    note('end', { sent, verified, blocked, unsafe, businessWrites: 0 });
    writeFileSync(path.join(out, 'legacy-intersection.json'), JSON.stringify(events), { flag: 'wx' });
    check(!unsafe);
  }
});
