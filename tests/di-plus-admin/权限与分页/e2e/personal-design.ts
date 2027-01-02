import { expect, type BrowserContext, type Locator, type Request } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

const batch = 'DEMO-PC-0102A';
const target = site + '/#/business/product/size-group/list';
const layout = '/admin/system/pageDesign/productSizeGroup';
const workspace = '/admin/pageFields/productSizeGroup';
const schema = workspace + '/extensions';
const catalog = '/admin/product/size-group';
const textField = { name: '组列核验0102A', kind: 'TEXT', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
const metadata = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/30006', '/admin/support/tableColumn/30007',
  '/admin/pageFields/productSize/extensions', schema, layout]);
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const timeout = 35_000;
type Step = 'publish' | 'unpublish';
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
type Ids = { roleId: string; userId: string; fieldCode: string };

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('尺码组公司列核验失败，' + reason);
}
function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}
function validCode(code: string) {
  return typeof code === 'string' && /^ext_[1-9]\d{15,18}$/.test(code) && BigInt(code.slice(4)) < 2n ** 63n;
}
function emptyAppearance(value: unknown) {
  if (value == null) return true;
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  const maps = ['aliases', 'flows', 'valueRules'];
  return typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([key, v]) =>
    lists.includes(key) ? same(v, []) : maps.includes(key) ? same(v, {}) : key === 'preset' && v == null);
}
function publishedField(f: any, expected: string): string {
  check(f && validCode(f.code) && (!expected || f.code === expected) && f.dictionary == null && f.rule == null
    && Object.entries(textField).every(([key, value]) => f[key] === value), '回读列与本批定义不符');
  return f.code;
}

function inspectLayout(draft: any, revision: number, fieldCode: string, submitting = false) {
  check(draft && draft.revision === revision && Array.isArray(draft.fields) && same(draft.actions, [])
    && emptyAppearance(draft.appearance)
    && Object.keys(draft).every(k => ['revision','fields','actions','appearance','removed'].includes(k)), '原稿修订或布局异常');
  const present = submitting ? revision === 6 : revision === 7;
  check(draft.fields.length === Number(present) && same(draft.removed ?? [], submitting && !present ? [fieldCode] : []),
    '变更涉及其他字段');
  if (!present) return '';
  if (!submitting) return publishedField(draft.fields[0], fieldCode);
  check(same(draft.fields[0], textField), '仅允许本批可选文本列');
  return '';
}

// 首屏只查本批空结果，不读历史尺码组或组内尺码，组档案接口无写入通道。
function narrow(url: URL) {
  const p = url.pathname, q = url.searchParams;
  const keys = (...allowed: string[]) => [...q.keys()].every(k => allowed.includes(k));
  const first = () => q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '');
  if (p === catalog + '/page' || p === catalog + '/list') {
    check((p.endsWith('/page') ? keys('pageNum', 'pageSize', 'keyword') && first() : keys('keyword'))
      && (!q.get('keyword') || q.get('keyword') === batch), '组查询超出本批');
    q.set('keyword', batch);
  } else if (p === '/admin/support/feedback/page') {
    check(keys('pageNum', 'pageSize') && first(), '反馈查询异常');
    q.set('startDate','2000-01-01');
    q.set('endDate','2000-01-01');
  } else if (p === workspace + '/references') {
    check(keys('view', 'ids') && q.get('view') === 'list' && !q.get('ids'), '不允许读取指定组的引用');
  } else {
    check(!url.search && (metadata.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)), '不允许的读路径');
  }
}

export async function createColumnDesign(ctx: BrowserContext, ids: Ids, witness: Witness) {
  check(!ctx.pages().length && process.env.BASE_URL === site, '需要独立管理员上下文和正式开发入口');
  let started = false, blocked = false;
  const page = await ctx.newPage();
  const main = page.locator('.product-catalog:visible').filter({ has: page.getByPlaceholder('组编码 / 名称') });
  const tools = main.locator('.company-tools:visible');
  const drawer = page.locator('.ant-drawer-content:visible').filter({ has: page.getByText('编辑页面', { exact: true }) });
  const publish = button(drawer, '发布页面');
  let revision = 6, original = '', armed: Step | undefined, sent: Request | undefined;
  let actor = false, lists = 0, schemas = 0, drafts = 0, acknowledged = false;
  let editorCode = '', runtimeCode = '', editorRead = false, runtimeRead = false;
  ctx.on('page', () => { blocked = true; });
  function ready() {
    check(!blocked && !page.isClosed() && page.url() === target && actor && lists > 0 && schemas > 0 && drafts === 2,
      '身份、原稿或请求范围异常');
    check(ids.fieldCode === original && (revision === 6 ? !original : revision === 7 && validCode(original)), '本批编码发生变化');
  }

  await ctx.route('**/*', async route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), p = url.pathname;
    try {
      check(!blocked && !url.username && !url.password && !url.hash && !req.redirectedFrom()
        && req.frame() === page.mainFrame(), '请求来源异常');
      if (method === 'GET' && url.origin === site && asset.test(p)) return await route.continue();
      check(url.origin === api && new Set(url.searchParams.keys()).size === url.searchParams.size, '接口或参数异常');
      const step = armed;
      if (method === 'OPTIONS') {
        if (req.headers()['access-control-request-method'] === 'PUT') {
          check(step && p === layout && !url.search && process.env.DI_ROLE_APPLY === batch, '意外写入预检');
        } else narrow(new URL(url));
        return await route.continue();
      }
      check(['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest(), '请求类型异常');
      const after = acknowledged;
      const expected = revision + Number(after);
      if (method === 'GET') {
        check(!req.postDataBuffer(), '读请求不能带正文');
        narrow(url);
      } else {
        ready();
        check(step && method === 'PUT' && p === layout && !url.search && !sent && !after && process.env.DI_ROLE_APPLY === batch
          && req.headers().origin === site && /^application\/json\b/i.test(req.headers()['content-type'] || ''),
          '不允许的写入或重复提交');
        const body = req.postDataJSON();
        check(JSON.stringify(body) === req.postData(), '发布正文不规范');
        inspectLayout(body, revision, original, true);
        sent = req;
        await witness(step, 'sent', { method, path: p });
        ready();
        check(armed === step && process.env.DI_ROLE_APPLY === batch, '写入许可变化');
      }
      const res = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
      try {
        check(res.status() === 200, 'HTTP 状态异常');
        const { code, data } = await res.json();
        check(code === 0, '接口返回异常');
        if (method === 'PUT') {
          check(step && sent === req, '发布回执无法关联');
          await witness(step, 'ack', { status: 200, code });
          acknowledged = true;
        } else if (p === '/admin/login') {
          check(data.id === '1' && data.administratorFlag === true && data.disabledFlag === false
            && data.permissionVersion, '管理员身份不符');
          actor = true;
        } else if (p === catalog + '/page' || p === catalog + '/list' || p === '/admin/support/feedback/page') {
          const rows = Array.isArray(data) ? data : data.list;
          check(same(rows, []) && (Array.isArray(data) || Number(data.total) === 0), '查询并非空结果');
          if (p === catalog + '/page') lists++;
        } else if (p === workspace + '/references') {
          check(same(data.rows, []), '出现了组引用');
        } else if (p === schema) {
          check(data.revision === expected && Array.isArray(data.fields) && data.fields.length === Number(expected === 7),
            '运行时字段数或修订不符');
          if (expected === 7) {
            const entry = data.fields[0];
            check(entry.edit === true && entry.create === true, '管理员字段权限不符');
            const current = publishedField(entry.field, original);
            check(!runtimeCode || current === runtimeCode, '运行时编码变化');
            runtimeCode = current;
          }
          if (!after) schemas++;
        } else if (p === layout) {
          check(actor && Array.isArray(data.usedFields) && data.usedFields.length === 0, '设计稿含已使用的字段');
          const current = inspectLayout(data.page, expected, original);
          if (after) {
            check(!editorCode || current === editorCode, '设计稿编码变化');
            editorCode = current;
          } else drafts++;
        }
        await route.fulfill({ response: res });
        if (after && p === layout) editorRead = true;
        if (after && p === schema) runtimeRead = true;
      } finally { await res.dispose(); }
    } catch {
      blocked = true;
      await route.abort('blockedbyclient').catch(() => {});
    }
  });

  const waitRead = (path: string) => page.waitForResponse(r => r.request().method() === 'GET'
    && r.url().split('?')[0] === api + path, { timeout });
  async function prepare(removing: boolean) {
    check(!started && !blocked && process.env.DI_ROLE_BATCH === batch, '上下文或批次不符');
    started = true;
    original = ids.fieldCode;
    revision = removing ? 7 : 6;
    check(removing ? validCode(original) : original === '', '初始编码不符');
    await Promise.all([waitRead('/admin/login'), waitRead(schema), waitRead(catalog + '/page'),
      page.goto(target, { waitUntil: 'domcontentloaded' })]);
    await expect(main).toBeVisible({ timeout });
    for (const name of ['尺码组 · 公司页面设计', '字段管理']) {
      await Promise.all([waitRead(layout), button(tools, name).click()]);
    }
    ready();
    const input = drawer.getByPlaceholder('例如 IP', { exact: true });
    if (!removing) {
      await button(drawer, '新增字段').click();
      await input.fill(textField.name);
      await expect(input).toHaveValue(textField.name);
      await expect(drawer.locator('.design-form .ant-radio-wrapper-checked')).toHaveText('文本');
      await expect(button(drawer, '移除未发布字段')).toBeVisible();
    } else {
      check(runtimeCode === original, '运行时编码不匹配');
      await expect(input).toHaveValue(textField.name);
      await button(drawer, '删除字段').click();
      const confirm = page.locator('.ant-modal-confirm:visible');
      await expect(confirm).toContainText(textField.name);
      await button(confirm, '确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    }
    await expect(publish).toBeEnabled();
    ready();
  }

  async function preflight(): Promise<void> {
    check(!process.env.DI_ROLE_APPLY, '只读预检不应携带写入许可');
    await prepare(false);
    check(!armed && !sent && !acknowledged, '预检发生了提交');
  }

  async function step(key: Step): Promise<void> {
    check((key === 'publish' || key === 'unpublish') && process.env.DI_ROLE_APPLY === batch, '未授权的步骤');
    await prepare(key === 'unpublish');
    armed = key;
    try {
      await Promise.all([page.waitForResponse(r => r.request() === sent, { timeout }),
        waitRead(layout), waitRead(schema), publish.click()]);
    } finally { armed = undefined; }
    await expect.poll(() => blocked || (editorRead && runtimeRead), { timeout }).toBe(true);
    await expect(publish).toBeEnabled();
    ready();
    check(sent && acknowledged && editorRead && runtimeRead, '未完成发布后的双重回读');
    if (key === 'publish') {
      check(validCode(editorCode) && editorCode === runtimeCode, '设计稿与运行时编码不一致');
      ids.fieldCode = editorCode;
    } else {
      check(editorCode === '' && ids.fieldCode === original, '撤列回读不符');
    }
    await witness(key, 'read', { verified: true, revision: revision + 1, fieldCode: ids.fieldCode,
      fields: key === 'publish' ? [textField] : [], emptyAppearance: true });
  }

  return { preflight, step };
}
