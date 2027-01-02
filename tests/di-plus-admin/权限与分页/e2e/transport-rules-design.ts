import { expect, type BrowserContext, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

type Codes = { textCode: string; numberCode: string };
type Step = 'publish' | 'remove';
type Witness = (step: Step, phase: 'sent' | 'ack', facts: Record<string, unknown>) => void | Promise<void>;
const batch = 'DEMO-DV-0102A';
const target = site + '/#/business/basic/transport/list';
const login = '/admin/login', feedback = '/admin/support/feedback/page';
const base = '/admin/basic/transport', fields = '/admin/pageFields/basicTransport';
const design = '/admin/system/pageDesign/basicTransport', schema = fields + '/extensions';
const support = [login, login + '/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/30021', base + '/extensions', schema, design];
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const timeout = 35_000;
const defaults = { anchor: 'record', searchable: true, inList: true, active: true, required: false, serverValidate: true };
const columns = [
  { ...defaults, name: '演练款号0102A', kind: 'TEXT',
    rule: { kind: 'TEXT', pattern: '[A-Z]{2}-[0-9]{4}', serverValidate: true } },
  { ...defaults, name: '演练数量0102A', kind: 'NUMBER',
    rule: { kind: 'NUMBER', min: '1', max: '10', scale: 2, serverValidate: true } },
] as const;
const button = (root: Locator, title: string) => root.locator('button:visible')
  .filter({ hasText: new RegExp('^\\s*' + [...title].join('\\s*') + '\\s*$') });
const note = (stepId: string, facts: object) => console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, ...facts }));
function check(ok: unknown): asserts ok {
  if (!ok) throw Object.assign(Error('运输方式页面设计环境、范围或定义核验失败'), { issue: 'dv-design' });
}

function keys(codes?: Codes) {
  const pair = [codes?.textCode, codes?.numberCode];
  check(pair[0] !== pair[1] && pair.every(c => typeof c === 'string' && /^ext_[1-9]\d{15,18}$/.test(c)
    && BigInt(c.slice(4)) < 2n ** 63n));
  return pair;
}

function blank(appearance: unknown) {
  if (appearance == null) return true;
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  return typeof appearance === 'object' && !Array.isArray(appearance) && Object.entries(appearance).every(([key, item]) =>
    lists.includes(key) ? same(item, []) : ['aliases', 'flows', 'valueRules'].includes(key) ? same(item, {}) :
      key === 'preset' && item == null);
}

function layout(page: any, revision: number) {
  check(page?.revision === revision && blank(page.appearance) && same(page.actions, []) &&
    Object.keys(page).every(key => ['revision', 'fields', 'appearance', 'actions', 'removed'].includes(key)));
}

function payload(page: any, step: Step, codes?: Codes) {
  layout(page, step === 'publish' ? 0 : 1);
  check(same(page.fields, step === 'publish' ? columns : []) &&
    same(page.removed ?? [], step === 'publish' ? [] : keys(codes)));
}

// 设计稿和运行时权限分别核验。只接受本批两列，允许 Java 在未设置的可选值上返回 null。
function inspect(data: any, runtime: boolean, revision: number, codes?: Codes) {
  const page = runtime ? data : data?.page;
  if (runtime) {
    check(page?.revision === revision && blank(page.appearance) && same(page.buttons, []) && same(page.staffFilters ?? [], []));
  } else {
    layout(page, revision);
    check(same(page.removed ?? [], []) && same(data.usedFields, []));
  }
  check(Array.isArray(page.fields) && page.fields.length === (revision === 1 ? 2 : 0));
  if (revision !== 1) return codes;
  const pair = page.fields.map((entry: any, i: number) => {
    if (runtime) check(entry?.create === true && entry.edit === true && same(entry.options, []));
    const { code, dictionary, rule, ...rest } = runtime ? entry.field : entry;
    const expected = columns[i];
    const clean = Object.fromEntries(Object.entries(rule).filter(([, value]) => value !== null));
    check(dictionary == null && same({ ...rest, rule: clean }, expected));
    return code;
  });
  const current = { textCode: pair[0], numberCode: pair[1] };
  check(same(keys(codes ?? current), pair));
  return current;
}

// 每步使用独立的原开发管理员上下文。列表只读空集，唯一写口必须由本次抽屉发布按钮触发。
export function createTransportDesign(ctx: BrowserContext, witness: Witness) {
  let started = false, failed = false, draining = false, active = 0, last = Date.now();
  let stage = 'init', sent = false, ack = false, armed = false;
  let designs = 0, schemas = 0, lists = 0, version = '', session = '';
  const stop = () => { failed = true; };

  async function run(step: Step | 'preflight', owned?: Codes) {
    const env = process.env;
    const approved = () => env.DI_DV_BATCH === batch && env.DI_DV_APPLY === batch &&
      env.DI_DV_WAIT_CHECKPOINT === '1' && !env.DI_DV_PREFLIGHT && env.QA_DI_REF_DEV === 'verified-original-di-plus';
    check(site === 'http://127.0.0.1:18300' && api === 'http://127.0.0.1:8300' &&
      !started && !ctx.pages().length && !env.DEBUG && !env.PWDEBUG && env.BASE_URL === site &&
      env.QA_DI_REF_DEV === 'verified-original-di-plus' && (step === 'preflight' || approved()));
    started = true;
    const initial = step === 'remove' ? 1 : 0;
    if (step === 'remove') keys(owned);
    let codes = owned;
    const page = await ctx.newPage();
    ctx.on('page', stop);
    page.on('dialog', d => { stop(); void d.dismiss().catch(() => {}); });
    page.on('download', d => { stop(); void d.cancel().catch(() => {}); });
    page.on('filechooser', stop);
    page.on('pageerror', stop);
    await ctx.route('**/*', async route => {
      const req = route.request(), method = req.method(), url = new URL(req.url()), p = url.pathname, q = url.searchParams;
      // 最终页面已回读。停止新发的权限轮询，等已发送的读取完成后关闭上下文。
      if (draining && url.origin === api && method === 'GET' && p === login + '/permission-version' && !url.search) {
        return await route.abort('aborted').catch(() => {});
      }
      let tracked = false;
      try {
        check(!failed && req.frame() === page.mainFrame() && !req.redirectedFrom() &&
          !url.username && !url.password && !url.hash && (method === 'PUT' || !req.postDataBuffer()));
        if (url.origin === site && method === 'GET' && asset.test(p)) return await route.continue();
        check(url.origin === api && new Set(q.keys()).size === q.size);
        const verb = method === 'OPTIONS' ? req.headers()['access-control-request-method'] : method;
        if (verb === 'PUT') {
          check(armed && !sent && step !== 'preflight' && p === design && !url.search && page.url() === target &&
            designs === 2 && version && session && approved());
        } else {
          check(verb === 'GET');
          if (p === base + '/page' || p === feedback) {
            check(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''));
            if (p === feedback) { q.set('startDate', '2000-01-01'); q.set('endDate', '2000-01-01'); }
            else q.set('keyword', batch + '-EMPTY');
          } else if (p === fields + '/references') {
            check(q.size === 1 && ['list', 'detail'].includes(q.get('view') ?? ''));
          } else check(!url.search && (support.includes(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
        }
        if (method === 'OPTIONS') return await route.continue({ url: url.href });
        active++; tracked = true;
        const headers = await req.allHeaders();
        check(['fetch', 'xhr'].includes(req.resourceType()) && !req.isNavigationRequest() &&
          !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)));
        const auth = headers.authorization;
        check(auth && /^Bearer [^\s,]+$/.test(auth));
        const digest = createHash('sha256').update(auth).digest('hex');
        check(!session || digest === session);
        session = digest;
        if (method === 'PUT') {
          check(armed && !sent && !failed && step !== 'preflight' && headers.origin === site &&
            /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']));
          const raw = req.postDataBuffer(), body = req.postDataJSON();
          check(raw && raw.length < 4096 && raw.equals(Buffer.from(JSON.stringify(body))));
          payload(body, step, codes);
          armed = false; sent = true;
          await witness(step, 'sent', { method, path: p, revision: initial });
          check(!failed && page.url() === target && designs === 2 && approved());
        }
        const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          check(response.status() === 200 && response.url() === url.href &&
            response.headers()['content-type']?.includes('application/json'));
          const { code, data } = await response.json();
          check(code === 0);
          if (method === 'PUT') {
            check(step !== 'preflight' && sent && !ack && data == null);
            await witness(step, 'ack', { status: response.status(), code });
            ack = true;
          } else if (p === login) {
            check(data.id === '1' && data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion &&
              (!version || version === String(data.permissionVersion)));
            version = String(data.permissionVersion);
          } else if (p === login + '/permission-version') check(version && String(data) === version);
          else if (p === base + '/page' || p === feedback) {
            check(same(data.list, []) && Number(data.total) === 0);
            if (p !== feedback) lists++;
          } else if (p.endsWith('/references')) check(same(data.rows, []));
          else if (p === schema || p === base + '/extensions' || p === design) {
            check(p !== design || version);
            codes = inspect(data, p !== design, initial + Number(ack), codes);
            if (p === schema) schemas++;
            else if (p === design) designs++;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        if (!failed) note('DV-transport-block', { step, stage, method, path: url.origin === api &&
          /^\/admin\/[a-zA-Z0-9/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'resource' });
        stop();
        await route.abort('blockedbyclient').catch(() => {});
      } finally { if (tracked) { active--; last = Date.now(); } }
    });

    const root = page.locator('.product-catalog:visible');
    const tools = root.locator('.table-operate-block .company-tools:visible');
    const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('编辑页面', { exact: true }) });
    const choices = drawer.locator('.field-list[role="listbox"] .field-choice[role="option"]');
    const form = drawer.locator('.design-form:visible');
    const input = form.getByPlaceholder('例如 IP', { exact: true });
    const rule = form.locator('button[aria-label$="值校验"]');
    const modal = page.locator('.ant-modal:visible').filter({ has: page.locator('.rule-editor:visible') });
    const submit = button(drawer, '发布页面');

    async function quiet(ready: () => boolean = () => true) {
      await expect.poll(() => {
        if (failed) return true;
        return !!version && lists > 0 && schemas > 0 && !active && Date.now() - last > 450 && ready();
      }, { timeout }).toBe(true);
      check(!failed && page.url() === target && ctx.pages().length === 1);
    }
    async function view(present: boolean) {
      await expect(root.getByPlaceholder('运输方式 / 备注')).toHaveValue('');
      await expect(button(tools, '公司页面设计')).toBeEnabled({ timeout });
      await expect(root.locator('tr.ant-table-row:visible, .ant-alert-error:visible')).toHaveCount(0);
      await expect(root.locator('thead th:visible').first()).toBeVisible();
      for (const col of columns) {
        await expect(root.locator('thead th:visible').filter({ hasText: col.name })).toHaveCount(Number(present), { timeout });
      }
      await expect(page.locator('.ant-modal:visible, .ant-drawer-content:visible')).toHaveCount(0);
    }
    async function inspectForm(index: number, saved: boolean) {
      const col = columns[index];
      await expect(choices.locator('strong').filter({ hasText: col.name })).toHaveText(col.name);
      await expect(choices.filter({ hasText: col.name })).toHaveAttribute('aria-selected', 'true');
      await expect(input).toHaveValue(col.name);
      await expect(form.locator('.ant-radio-wrapper-checked')).toHaveText(col.kind === 'TEXT' ? '文本' : '数值');
      await expect(form.locator('.ant-select-selection-item:visible')).toHaveText('主记录 · 动态字段');
      for (const name of ['允许筛选', '列表显示', '必填']) {
        await expect(form.getByRole('checkbox', { name, exact: true })).toBeChecked({ checked: name !== '必填' });
      }
      await expect(form.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
      await expect(rule).toContainText('已设校验');
      await expect(button(form, saved ? '删除字段' : '移除未发布字段')).toBeEnabled();
    }
    async function add(index: number) {
      const col = columns[index];
      await button(drawer, '新增字段').click();
      await expect(input).toHaveValue('');
      await input.fill(col.name);
      if (col.kind === 'NUMBER') await form.locator('.ant-radio-wrapper').filter({ hasText: '数值' }).click();
      await rule.click();
      await expect(modal).toContainText(col.name + ' · 值校验');
      await expect(modal.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
      const apply = button(modal, '应用规则');
      await expect(apply).toBeDisabled();
      if (col.kind === 'TEXT') {
        await modal.getByPlaceholder('例如 [A-Z]{2}-[0-9]{4}').fill(col.rule.pattern);
      } else {
        const bounds = modal.locator('.bounds input');
        await bounds.nth(0).fill(col.rule.min);
        await bounds.nth(1).fill(col.rule.max);
        const scale = modal.getByPlaceholder('不限，填 0 表示只允许整数');
        await scale.fill(String(col.rule.scale));
        await scale.press('Tab');
      }
      await expect(modal.getByPlaceholder('留空时自动说明原因')).toHaveValue('');
      await apply.click();
      await expect(modal).toHaveCount(0);
      await inspectForm(index, false);
    }
    async function savedFields(remove: boolean) {
      await expect(choices.locator('strong')).toHaveText(columns.map(c => c.name));
      for (const [i, col] of columns.entries()) {
        await choices.filter({ hasText: col.name }).click();
        await inspectForm(i, true);
        if (!remove) continue;
        await button(form, '删除字段').click();
        const confirm = page.locator('.ant-modal-confirm:visible');
        await expect(confirm).toContainText('删除「' + col.name + '」？');
        await button(confirm, '确认删除').click();
        await expect(confirm).toHaveCount(0);
        await expect(drawer).toContainText('待删除 ' + (i + 1) + ' 项');
        await expect(choices).toHaveCount(columns.length - i - 1);
      }
    }
    try {
      stage = 'load';
      await page.goto(target, { waitUntil: 'domcontentloaded' });
      await quiet();
      await view(step === 'remove');
      for (const label of ['公司页面设计', '字段管理']) {
        stage = label;
        const prior = designs;
        await button(tools, label).click();
        await quiet(() => designs > prior);
        check(designs === prior + 1);
      }
      await expect(submit).toBeEnabled({ timeout });
      await expect(button(drawer, '新增字段')).toBeEnabled();
      if (step !== 'remove') await expect(drawer).toContainText('暂无动态字段');
      if (step !== 'preflight') {
        stage = 'draft';
        if (step === 'publish') {
          for (const index of columns.keys()) await add(index);
          await expect(choices.locator('strong')).toHaveText(columns.map(c => c.name));
        } else await savedFields(true);
        await quiet();
        check(!sent && designs === 2);
        const before = schemas;
        stage = 'submit';
        armed = true;
        await submit.click();
        await quiet(() => ack && designs > 2 && schemas > before);
        check(sent && ack && !armed && Number(designs) === 3 && codes);
        stage = 'read';
        await expect(submit).toBeEnabled({ timeout });
        await expect(drawer.locator('.ant-alert-warning:visible')).toHaveCount(0);
        if (step === 'publish') await savedFields(false);
        else await expect(drawer).toContainText('暂无动态字段');
      }
      stage = 'exit';
      await button(drawer, '取消').click();
      await expect(drawer).toHaveCount(0);
      await button(tools, '退出设计').click();
      await quiet();
      await view(step === 'publish');
      draining = true;
      await quiet();
      check(!failed && sent === (step !== 'preflight') && ack === sent && designs === 2 + Number(ack));
      note('DV-transport-design', { step, designs, lists, schemas, writes: Number(sent), revision: initial + Number(ack) });
      return codes;
    } catch (error) {
      const frames = [...String((error as Error).stack).matchAll(/transport-rules-design\.ts:(\d+):/g)].map(m => m[1]);
      note('DV-transport-stopped', { step, stage, designs, lists, schemas, sent, ack, failed, frames });
      throw Object.assign(Error('运输方式设计核验停止，请核对本批匿名回执'), { issue: 'dv-design' });
    } finally { armed = false; }
  }

  return {
    async preflight() { await run('preflight'); },
    async publish(): Promise<Codes> {
      const codes = await run('publish');
      check(codes);
      return codes;
    },
    async remove(codes: Codes) { await run('remove', codes); },
    async close() {
      await ctx.close();
      check(!failed && !active && !armed);
    },
  };
}
