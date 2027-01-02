import { expect, test, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { admin, api, site } from './context';
import { base, design, fields } from './annual-draft-contract';

const target = site + '/#/business/annual/plan/list';
const login = '/admin/login', feedback = '/admin/support/feedback/page';
const support = [login, login + '/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/32220', '/admin/support/tableColumn/32221',
  fields + '/extensions', base + '/extensions', design];
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const hash = (input: string) => createHash('sha256').update(input).digest('hex');
const button = (root: Locator, text: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...text].join('\\s*') + '\\s*$') });
const note = (stepId: string, facts: object) => console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, ...facts }));
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('设计试填环境、读取范围或字段状态异常');
}

// 只在年度企划第 3 版的空布局试填。应用规则仅改抽屉草稿，不发布、不保存业务数据。
test('DV-02 空列表设计的正则、数值边界、系统必填和放弃草稿', async ({ browser }, info) => {
  const env = process.env;
  check(!info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless &&
    info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off' &&
    !env.DEBUG && !env.PWDEBUG && env.TEST_RUN_DIR && env.BASE_URL === site && env.QA_DI_REF_DEV === 'verified-original-di-plus');
  const ctx = await admin(browser, 1366);
  const page = await ctx.newPage();
  let failed = false, stage = 'load', active = 0, last = Date.now(), version = '', session = '';
  let designs = 0, baseline = '', schemas = 0, lists = 0;
  const stop = () => { failed = true; };
  ctx.on('page', stop);
  page.on('dialog', d => { stop(); void d.dismiss().catch(() => {}); });
  page.on('download', d => { stop(); void d.cancel().catch(() => {}); });
  page.on('filechooser', stop);
  page.on('pageerror', stop);
  await ctx.route('**/*', async route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), p = url.pathname, q = url.searchParams;
    let tracked = false;
    try {
      check(!failed && req.frame() === page.mainFrame() && !req.redirectedFrom() && !req.postDataBuffer() &&
        !url.username && !url.password && !url.hash);
      if (url.origin === site && method === 'GET' && asset.test(p)) return await route.continue();
      check(url.origin === api && q.size === new Set(q.keys()).size &&
        (method === 'GET' || method === 'OPTIONS' && req.headers()['access-control-request-method'] === 'GET'));
      if (p === base + '/page' || p === feedback) {
        check(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''));
        if (p === feedback) { q.set('startDate', '2000-01-01'); q.set('endDate', '2000-01-01'); }
        else q.set('keyword', 'DEMO-DV-02-EMPTY');
      } else if (p === fields + '/references' || p === '/admin/pageFields/productCategory/references') {
        check(q.size === 1 && ['list', 'detail'].includes(q.get('view') ?? ''));
      } else check(!url.search && (support.includes(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
      if (method === 'OPTIONS') return await route.continue({ url: url.href });
      active++; tracked = true;
      const headers = await req.allHeaders();
      check(['fetch','xhr'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)));
      const auth = headers.authorization;
      check(auth && /^Bearer [^\s,]+$/.test(auth) && (!session || hash(auth) === session));
      session = hash(auth);
      const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
      try {
        check(response.status() === 200 && response.url() === url.href);
        const { code, data } = await response.json();
        check(code === 0);
        if (p === login) {
          check(data.id === '1' && data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion &&
            (!version || version === String(data.permissionVersion)));
          version = String(data.permissionVersion);
        } else if (p === login + '/permission-version') check(version && String(data) === version);
        else if (p === base + '/page' || p === feedback) {
          check(data.list.length === 0 && Number(data.total) === 0);
          if (p !== feedback) lists++;
        } else if (p.endsWith('/references')) check(data.rows.length === 0);
        else if (p === fields + '/extensions') {
          check(data.revision === 3 && data.fields.length === 0);
          schemas++;
        } else if (p === design) {
          check(version && data.page.revision === 3 && data.page.fields.length === 0 && data.page.actions.length === 0 &&
            !data.page.removed?.length && data.usedFields.length === 0);
          const digest = hash(JSON.stringify(data.page));
          check(!baseline || baseline === digest);
          baseline = digest;
          designs++;
        }
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch {
      if (!failed) note('DV-02-block', { stage, method, path: url.origin === api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(p)
        ? p.replace(/\d+/g, '#') : 'resource' });
      stop();
      await route.abort('blockedbyclient').catch(() => {});
    } finally { if (tracked) { active--; last = Date.now(); } }
  });
  async function quiet() {
    await expect.poll(() => !failed && !!version && lists > 0 && schemas > 0 && !active && Date.now() - last > 450,
      { timeout: 30_000 }).toBe(true);
    check(page.url() === target && ctx.pages().length === 1);
  }
  const tools = page.locator('.table-operate-block .company-tools:visible');
  const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('编辑页面', { exact: true }) });
  const form = drawer.locator('.design-form:visible');
  const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('.rule-editor:visible') });
  const apply = button(modal, '应用规则');
  const sample = modal.getByPlaceholder('输入测试值，不会写入业务数据');
  const message = modal.locator('.trial [role="status"]');
  const rule = form.locator('button[aria-label$="值校验"]');
  async function open() {
    for (const title of ['公司页面设计','字段管理']) {
      const n = designs;
      await Promise.all([page.waitForResponse(r => r.url() === api + design && r.request().method() === 'GET'),
        button(tools, title).click()]);
      await quiet();
      check(designs === n + 1);
    }
    await expect(drawer).toContainText('暂无动态字段');
  }
  async function add(name: string, kind: '文本' | '数值') {
    await button(drawer, '新增字段').click();
    const input = form.getByPlaceholder('例如 IP', { exact: true });
    await expect(input).toHaveValue('');
    await input.fill(name);
    if (kind === '数值') await form.locator('.ant-radio-wrapper').filter({ hasText: kind }).click();
    await expect(form.locator('.ant-radio-wrapper-checked')).toHaveText(kind);
    await rule.click();
    await expect(modal).toContainText(name + ' · 值校验');
    await expect(modal.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    await expect(apply).toBeDisabled();
  }
  async function trial(value: string, expected: string) {
    await sample.fill(value);
    await expect(message).toHaveText(expected);
    note('DV-02-sample', { stage, value, expected, observed: await message.innerText() });
  }
  try {
    await page.goto(target, { waitUntil: 'domcontentloaded' });
    await quiet();
    await open();
    stage = 'pattern';
    await add('演练款号', '文本');
    const pattern = modal.getByPlaceholder('例如 [A-Z]{2}-[0-9]{4}');
    await pattern.fill('(');
    await expect(message).toHaveText('正则无效，请检查括号和 RE2 语法');
    await expect(apply).toBeDisabled();
    await pattern.fill('[A-Z]{2}-[0-9]{4}');
    await trial('KH-0023', '验证通过');
    await trial('XKH-0023', '格式不符合要求');
    await modal.getByPlaceholder('留空时自动说明原因').fill('款号应为两位大写字母和四位数字');
    await trial('kh-0023', '款号应为两位大写字母和四位数字');
    await apply.click();
    await expect(modal).toHaveCount(0);
    await expect(rule).toContainText('已设校验');
    stage = 'number';
    await add('演练数量', '数值');
    const bounds = modal.locator('.bounds input');
    await bounds.nth(0).fill('11');
    await bounds.nth(1).fill('10');
    await expect(message).toHaveText('下限不能大于上限');
    await expect(apply).toBeDisabled();
    await bounds.nth(0).fill('-2.5');
    const scale = modal.getByPlaceholder('不限，填 0 表示只允许整数');
    await scale.fill('2');
    await scale.press('Tab');
    await trial('-2.51', '数值不能小于 -2.5');
    for (const value of ['-2.5','0','10']) await trial(value, '验证通过');
    await trial('10.01', '数值不能大于 10');
    await trial('0.001', '最多保留 2 位小数');
    await trial('1.25', '验证通过');
    await apply.click();
    await expect(modal).toHaveCount(0);
    await expect(rule).toContainText('已设校验');
    stage = 'locked';
    await drawer.getByRole('tab', { name: '主字段校验' }).click();
    const fixed = drawer.locator('.rule-row:visible').filter({ has: page.locator('.system-rule') });
    await expect(fixed).toHaveCount(4);
    for (const [i, label] of ['企划名称','年度','季节','企划额度'].entries()) {
      await expect(fixed.nth(i)).toContainText(label);
      await expect(fixed.nth(i).locator('.system-rule')).toHaveText('系统必填');
      await expect(fixed.nth(i).getByRole('checkbox')).toHaveCount(0);
    }
    note('DV-02-locked', { locked: 4, editableRequired: 0, invalidPatternBlocked: true, reversedBoundsBlocked: true });
    stage = 'discard';
    await button(drawer, '取消').click();
    const confirm = page.locator('.ant-modal-confirm:visible');
    await expect(confirm).toContainText('放弃未发布的页面修改？');
    await button(confirm, '放弃').click();
    await expect(drawer).toHaveCount(0);
    await button(tools, '退出设计').click();
    await open();
    await button(drawer, '取消').click();
    await expect(drawer).toHaveCount(0);
    await button(tools, '退出设计').click();
    await quiet();
    check(designs === 4 && !failed);
    note('DV-02-complete', { actor: '开发测试管理员', revision: 3, schemas, lists, designs, baseline,
      unchanged: true, fields: 0, writes: 0 });
  } catch (error) {
    const frames = [...String((error as Error).stack).matchAll(/design-validation\.spec\.ts:(\d+):/g)].map(m => m[1]);
    note('DV-02-stopped', { stage, designs, schemas, lists, failed, frames });
    throw Error('设计试填验收停止，核对阶段与匿名回执');
  } finally { await ctx.close(); }
});
