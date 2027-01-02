import { expect, test } from '@playwright/test';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const field = 'ext_2136287174608289793', dictionary = 'demo_dynamic_ip';
const sample = [
  { id: '860723000000302', code: 'DEMO-KH-03', version: 1, option: '860723000000275', label: '示例 IP 004', value: 'IP-004' },
  { id: '860723000000303', code: 'DEMO-KH-04', version: 3, option: '860723000000371', label: '示例 IP 100', value: 'IP-100' },
];
const list = '/admin/product/item/page', schema = '/admin/product/item/extensions';
const allowed = new Set([schema, '/admin/login', '/admin/login/permission-version',
  '/admin/support/message/unread-count', '/admin/support/dict/data/list', '/admin/support/tableColumn/30008',
  '/admin/pageFields/productItem/extensions', '/admin/pageFields/sampleQuote/extensions',
  '/admin/product/category/tree', '/admin/product/category/list', '/admin/system/pageDesign/productItem',
  '/admin/product/style/options', '/admin/product/color/options', '/admin/product/size-group/options']);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('款号与字典预检或查询结果不符');
}

test('DF-205 两款字典条件并集与款号交集', async ({ browser }, info) => {
  const width = Number(process.env.DI_WIDTH ?? 1366);
  check([1366, 1024, 390].includes(width) && info.config.workers === 1 && !info.retry &&
    !info.project.retries && process.env.TEST_RUN_DIR);
  scenarioRunDir(path.resolve(__dirname, '..'));
  const ctx = await admin(browser, width), page = await ctx.newPage();
  const host = page.locator('.product-catalog:visible'), form = host.locator('form.query-form:visible');
  const input = form.getByPlaceholder('款号 / 款名', { exact: true });
  const toggle = form.locator('button[aria-expanded]').filter({ hasText: '扩展筛选' });
  const fieldBox = form.locator('.extra-filters .ant-form-item').filter({ has: page.locator('label').filter({ hasText: /IP/ }) });
  const selector = fieldBox.locator('.ant-select:visible');
  const rows = host.locator('tr.ant-table-row:visible');
  let stage = 'open', current = sample[0], direct = false, denied = '', logged = false, options = false;
  let ids: string[] = [];
  let reads = 0, limited = 0, writes = 0;
  function note(stepId: string, facts: object = {}) {
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, stage, width, account: '原开发库管理员', field,
      code: current.code, ids, reads, limited, writes, ...facts }));
  }
  try {
    page.on('pageerror', () => { denied ||= 'page'; });
    page.on('download', () => { denied ||= 'download'; });
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url()), q = u.searchParams, p = u.pathname, method = req.method();
      try {
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!writes && !denied && !req.redirectedFrom() && req.frame() === page.mainFrame() && !u.username && !u.password);
        if (method === 'GET' && req.resourceType() === 'image') return await route.abort('blockedbyclient');
        if (method === 'GET' && u.origin === site &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p)) {
          return await route.continue();
        }
        check(u.origin === api && q.size === new Set(q.keys()).size);
        if (p.startsWith('/admin/support/file/')) return await route.abort('blockedbyclient');
        const item = current, submitted = direct, expected = [...ids];
        if (p === list) {
          check(logged && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
            [...q.keys()].every(k => ['keyword', 'pageNum', 'pageSize', 'extensionFilter', 'designFlag'].includes(k)));
          if (!submitted) {
            check(!q.get('keyword') && !q.has('extensionFilter'));
            q.set('keyword', item.code);
          }
          check(q.get('keyword') === item.code);
          if (expected.length) {
            const f = JSON.parse(q.get('extensionFilter') || '{}');
            check(Object.keys(f).length === 1 && Array.isArray(f[field]) &&
              JSON.stringify([...f[field]].sort()) === JSON.stringify([...expected].sort()));
          } else check(!q.has('extensionFilter'));
        } else if (p === '/admin/support/feedback/page' || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)) {
          return await route.abort('blockedbyclient');
        } else check(!q.size && allowed.has(p));
        const response = await route.fetch({ url: u.href, maxRedirects: 0, maxRetries: 0, timeout: 25000 });
        try {
          check(response.ok());
          if (method === 'GET') {
            const { code, data } = await response.json();
            check(code === 0);
            if (p === '/admin/login') {
              check(data.administratorFlag && !data.disabledFlag);
              logged = true;
            } else if (p === schema) {
              const group = data.fields.filter((f: any) => f.field.code === field);
              check(data.revision === 7 && group.length === 1);
              const { field: def, options: choices } = group[0];
              check(def.kind === 'SINGLE' && def.active && def.inList && def.searchable && def.dictionary === dictionary &&
                choices.length === 100 && new Set(choices.map((v: any) => v.id)).size === 100);
              for (const item of sample) check(choices.some((v: any) =>
                v.id === item.option && v.label === item.label && v.code === item.value));
              options = true;
            } else if (p === list) {
              if (!submitted) limited++;
              else {
                const count = Number(!expected.length || expected.includes(item.option));
                check(Number(data.total) === count && data.list.length === count);
                if (count) {
                  const row = data.list[0];
                  check(row.id === item.id && row.code === item.code && row.version === item.version &&
                    JSON.stringify(row.extensions?.[field]) === JSON.stringify([item.option]));
                }
                reads++;
              }
            }
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        if (!page.isClosed() && !denied) note('request-blocked', { kind: req.resourceType(), local: u.origin === site, api: u.origin === api, parent: p.match(/^\/admin\/[a-zA-Z]+\/[a-zA-Z]+\//)?.[0] });
        if (!page.isClosed()) denied ||= u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'resource';
        await route.abort().catch(() => {});
      }
    });
    async function choose(i: number) {
      stage = 'select-' + i;
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      const ref = sample[i];
      const box = selector.locator('input[role=combobox]');
      note('choose-' + i, { option: ref.option, text: ref.label, key: ref.value });
      note('control-' + i, { inputs: await box.count(), selects: await form.locator('.extra-filters .ant-select:visible').count(),
        text: await form.locator('.extra-filters label').filter({ hasText: /IP/ }).count(), open: await toggle.getAttribute('aria-expanded') });
      const area = selector.locator('.ant-select-selector');
      const size = await area.boundingBox();
      check(size && size.width > 45);
      await area.click({ position: { x: size.width - 30, y: size.height - 10 } });
      await expect(box).toBeFocused();
      await page.keyboard.insertText(ref.value);
      await expect(box).toHaveValue(ref.value);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option:visible')
        .filter({ hasText: ref.label + ' · ' + ref.value }).click();
      await box.press('Escape');
      ids.push(ref.option);
    }
    async function run(i: number, part: string) {
      current = sample[i];
      stage = part;
      const count = Number(!ids.length || ids.includes(current.option));
      const before = reads;
      note('before-' + part, { count });
      await input.fill(current.code);
      direct = true;
      await Promise.all([page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === list, { timeout: 12000 }),
        form.locator('button[type=submit]').filter({ hasText: '查询' }).click()]);
      direct = false;
      await expect(rows).toHaveCount(count);
      if (count) {
        const row = host.locator('tr.ant-table-row[data-row-key="' + current.id + '"]');
        const value = row.getByText(current.label, { exact: true });
        await value.scrollIntoViewIfNeeded();
        await expect(value).toBeVisible();
        check(!(await row.innerText()).includes(current.option));
      }
      check(!denied && options && reads === before + 1 && ctx.pages().length === 1);
      note('verified-' + part, { count, label: count ? current.label : null });
    }
    note('start', { dictionary, sample });
    await page.goto(site + '/#/business/product/item/list', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => options && logged && limited > 0, { timeout: 15000 }).toBe(true);
    await page.waitForLoadState('networkidle');
    check(!denied);
    await run(0, 'initial');
    await choose(0);
    await run(0, 'match');
    await run(1, 'miss');
    await choose(1);
    await run(1, 'union-last');
    await run(0, 'union-first');
    stage = 'reset';
    ids = [];
    const before = limited;
    await form.locator('button:visible').filter({ hasText: '重置' }).click();
    await expect.poll(() => limited).toBeGreaterThan(before);
    await expect(input).toHaveValue('');
    check(!(await toggle.innerText()).includes('(1)'));
    await run(1, 'cleared');
    check(!denied && !writes && reads === 6);
    note('completed');
  } catch (error) {
    note('blocked', { denied, lines: [...String((error as Error).stack).matchAll(/dictionary-filter\.spec\.ts:(\d+):/g)].map(m => m[1]) });
    throw Error('款号字典交叉筛选未完成 ' + stage);
  } finally { await ctx.close(); }
});
