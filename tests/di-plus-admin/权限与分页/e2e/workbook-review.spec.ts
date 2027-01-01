import { test, expect, type Page, type Locator, type Response, type Request } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const roles = '/admin/role';
const fields = roles + '/field-permissions';
const roleList = roles + '/list';
const users = '/admin/user';
const userPage = users + '/page';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const batch = 'DEMO-WR-0101A';
const resource = '/admin/customer';
const layout = '/admin/system/pageDesign/customer';
const workspace = '/admin/pageFields/customer';
const customer = { code: batch + '-C', name: '云栖棉品商行0101A' };
const address = '东江路十七号三号库房';
const text = '东侧卸货口';
const field = { name: '收货明细核验0101A', anchor: 'rows.addresses', kind: 'TEXT', searchable: true,
  inList: true, active: true, required: false, serverValidate: true };
const writes = {
  'create-customer': ['POST', resource], add: ['PUT', layout], 'create-role': ['POST', roles],
  'create-viewer': ['POST', users], 'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'],
  login: ['POST', '/admin/login'], revoke: ['PUT', roles + '/menu'], restore: ['PUT', roles + '/menu'],
  touch: ['PUT', layout], logout: ['DELETE', '/admin/login'], 'retire-menu': ['PUT', roles + '/menu'],
  'retire-fields': ['PUT', fields], 'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
  remove: ['PUT', layout], 'disable-customer': ['PUT', resource + '/status'],
} as const;
type Step = keyof typeof writes;
const grants = { query: '649', update: '651', export: '661', import: '660' };
const menuIds = ['563', '648', ...Object.values(grants)];
const commands = Object.keys(grants).map(k => 'customer:archive:' + k);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id);
const filename = 'shipping-0101A.xlsx';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const checksum = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
const sameSet = (a: string[], b: string[]) => isDeepStrictEqual([...a].sort(), [...b].sort());
const localAsset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;

const readable = new Set([
  '/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/department/tree', '/admin/dataScope/list',
  '/admin/menu/list', '/admin/support/tableColumn/31171', '/admin/support/tableColumn/10001',
  '/admin/department/options', '/admin/position/list', roleList,
]);
type Role = { id: string; roleCode: string; roleName: string; remark: string };
type Permissions = { roleId: string; fieldGroups: { resourceCode: string;
  fields: { fieldCode: string; canView: boolean; canEdit: boolean }[] }[] };
type Write = { step: Step; method: string; path: string; body: object; sent?: Request };
type Department = { id: string; departmentName: string; children?: Department[] };

function flatten(nodes: Department[]): Department[] {
  return nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}

function note(stepId: string, data: Record<string, unknown>) {
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, actor: '原开发库测试管理员', ...data }));
}

function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}

function noAppearance(value: any) {
  if (value == null) return true;
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  const maps = ['aliases', 'flows', 'valueRules'];
  return Object.entries(value).every(([key, val]) => lists.includes(key) ? isDeepStrictEqual(val, []) :
    maps.includes(key) ? isDeepStrictEqual(val, {}) : key === 'preset' && val == null);
}
function checkUpload(request: Request, bytes: Buffer) {
  const match = /^multipart\/form-data;\s*boundary=([-0-9A-Za-z]{12,96})$/i.exec(request.headers()['content-type'] ?? '');
  check(match, '导入结构不符');
  const start = Buffer.from('--' + match[1] + '\r\nContent-Disposition: form-data; name="file"; filename="' +
    filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n');
  const end = Buffer.from('\r\n--' + match[1] + '--\r\n');
  check(request.postDataBuffer()?.equals(Buffer.concat([start, bytes, end])), '浏览器导入文件必须与已核对的单一工作簿逐字节相符');
}

function workbook(source: Buffer, expected: string[][]) {
  check(source.length > 500 && source.length < 524288 && source.subarray(0, 2).toString() === 'PK', '未取得原生导出文件');
  // 不重造工作簿。核对全部原始文本和长主键，唯一可变单元格为本批地址的 H2。
  const transform = String.raw`
import io, json, sys, zipfile
from openpyxl import load_workbook
raw = sys.stdin.buffer.read()
expected, value = json.loads(sys.argv[1])
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    assert len(z.infolist()) < 100 and sum(x.file_size for x in z.infolist()) < 2**22
    assert not any('externalLinks' in k or 'vbaProject' in k for k in z.namelist())
book = load_workbook(io.BytesIO(raw), keep_links=False)
def verify(b):
    s = b.active
    assert len(b.sheetnames)==1 and s.max_row==2 and s.max_column==8 and not s.merged_cells
    assert not any(c.data_type=='f' or c.hyperlink or c.comment for row in s for c in row)
    assert [[c.value if c.value is not None else '' for c in row] for row in s] == expected
verify(book)
book.active["H2"] = expected[1][7] = value
out = io.BytesIO()
book.save(out)
verify(load_workbook(io.BytesIO(out.getvalue()), keep_links=False))
sys.stdout.buffer.write(out.getvalue())
`;
  const result = spawnSync('python', ['-E', '-P', '-B', '-X', 'utf8', '-c', transform, JSON.stringify([expected, text])],
    { input: source, windowsHide: true, timeout: 20000, maxBuffer: 1048576 });
  check(result.status === 0 && result.stdout.length > 500, '明细主键、值或版本核验失败');
  return result.stdout;
}

test('WB-207 WB-208 客户收货地址，单撤导入权及异端换版阻止填稿', async ({ browser }, info) => {
  test.setTimeout(900_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');

  const apply = process.env.DI_ROLE_APPLY === batch;
  const archive = path.resolve(__dirname, '../../../../../output/playwright/workbook-review-0101-55', batch);
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  check(process.env.DI_ROLE_BATCH === batch && process.env.BASE_URL === site && process.env.TEST_RUN_DIR &&
    !process.env.DEBUG && !process.env.PWDEBUG && !existsSync(archive) &&
    (apply ? process.env.DI_ROLE_WITNESS_DIR === archive && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' :
      !process.env.DI_ROLE_APPLY && process.env.DI_WR_PRECHECK === batch), '只接受本批显式预检或独立见证的实办');
  check(!lstatSync(path.dirname(archive)).isSymbolicLink(), '见证目录不得为链接');
  const before = JSON.parse(readFileSync(path.join(path.dirname(archive), 'before.json'), 'utf8'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === 0 &&
    before.collisionCount === 0 && before.activeHooks === 0 && before.queued === 0, '本批只读核对未通过');
  check(spawnSync('python', ['-E', '-P', '-B', '-c', 'import openpyxl'], { windowsHide: true, timeout: 10000 }).status === 0,
    '工作簿读取组件不可用');
  const username = batch + '-U', realName = '林旭', phone = '199' + '1003'.padStart(8, '0');
  const payload = { roleName: '客户地址核对岗0101A', roleCode: batch, remark: '客户地址授权演练 ' + batch };
  const steps = Object.keys(writes);
  let customerId = '', addressId = '', fieldCode = '', revision = 0;
  let roleId = '', userId = '', departmentId = '', departmentName = '', identity = '', initial = '';
  let sent = 0, locked = false, created = false, disabled = false, detached = false, signedIn = false;
  let progress = 'preflight', pending: Write | undefined, awaitingRead: Step | undefined;
  const ctx = await admin(browser, 1366);
  const ordinary = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block',
    locale: 'zh-CN', viewport: { width: 1366, height: 900 } });
  await ordinary.routeWebSocket('**/*', socket => socket.close());
  const page = await ctx.newPage(), manager = await ctx.newPage(), viewer = await ordinary.newPage();
  const fullFields = () => ['code', 'name', 'checkState', 'status', 'addresses', 'shippingAddress', fieldCode];
  const editable = (key: string) => key === fieldCode || key === 'addresses';
  const detail = () => resource + '/' + customerId;
  const previewPath = () => detail() + '/row-fields/import';
  const exportPath = () => detail() + '/row-fields/export';
  let review: { file: Buffer; label: string; sent?: Request } | undefined;
  const counts = { exports: 0, previews: 0, denials: 0 };
  let exporting = false;
  const customerList = (p: Page) => p.locator('.customer-archive-page:visible');
  const panel = (p: Page) => p.locator('section.record-panel:visible').filter({ has: p.locator('.customer-form-footer') });
  const sheet = (p: Page) => panel(p).locator('.address-sheet:visible');
  const cell = () => sheet(viewer).locator('tbody input[aria-label="' + field.name + '"]');
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const guard = () => check(!locked && !pending, '出现未准入请求或写入结果未明，停止后续操作');

  function evidence(key: string, facts: object) {
    const row = { batch, roleId, userId, customerId, addressId, fieldCode, revision, at: new Date().toISOString(), ...facts };
    for (const dir of [runDir, archive]) {
      check(apply && !lstatSync(dir).isSymbolicLink(), '证据目录未确认');
      writeFileSync(path.join(dir, key + '.json'), JSON.stringify(row) + '\n', { flag: 'wx' });
    }
    note(key, { ...row, actor: /^(login|logout|preview|check|export)/.test(key) ? '专属普通成员' : '原开发库测试管理员' });
  }

  async function verified(step: Step, facts: object = {}) {
    guard();
    check(awaitingRead === step, '回读顺序错位');
    evidence(step + '-read', { step, phase: 'read', verified: true, ...counts, ...facts });
    const file = path.join(archive, step + '-checkpoint.json');
    await expect.poll(() => existsSync(file), { timeout: 25000 }).toBe(true);
    check(!lstatSync(file).isSymbolicLink(), '回执路径异常');
    const witness = JSON.parse(readFileSync(file, 'utf8'));
    check(witness.step === step && witness.batch === batch && witness.verified === true, '独立见证失败');
    awaitingRead = undefined;
  }

  function checkLayout(doc: any, rev: number, submitting = false) {
    const effective = rev + Number(submitting);
    check(doc.revision === rev && Array.isArray(doc.fields) && isDeepStrictEqual(doc.actions, []) && noAppearance(doc.appearance)
      && Object.keys(doc).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k))
      && isDeepStrictEqual(doc.removed ?? [], submitting && effective === 3 ? [fieldCode] : []), '布局或删除范围不符');
    const present = effective === 1 || effective === 2;
    check(doc.fields.length === Number(present), '临时列数量异常');
    if (!present) return;
    const { code, dictionary, rule, ...attrs } = doc.fields[0];
    check(!dictionary && !rule && isDeepStrictEqual(attrs, { ...field, searchable: effective === 1 })
      && (submitting && rev === 0 ? !code : /^ext_[1-9]\d{15,18}$/.test(code) && (!fieldCode || fieldCode === code)),
    '仅允许操作本批字段；换版只允许取消筛选');
  }

  function checkCustomer(row: any, full = false) {
    check(validId(row.id) && row.name === customer.name && row.code === customer.code &&
      (customerId ? row.id === customerId : pending?.step === 'create-customer' && pending.sent) &&
      row.checkState === 0 && (row.version === 0 && row.status === 1 || row.version === 1 && row.status === 0),
    '客户归属、版本或状态不符');
    if (!full) return;
    const line = row.addresses?.[0];
    check(row.addresses.length === 1 && validId(line.id) && (!addressId || addressId === line.id)
      && line.shippingAddress === address && !line.preferred && !Object.keys(line.rowExtensions ?? {}).length,
    '地址明细、原值或归属变化');
    addressId = line.id;
  }

  function normalizeBody(step: Step, body: any) {
    if (writes[step][1] === roles + '/menu') {
      for (const key of ['beforeMenuIdList', 'menuIdList']) {
        check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
        body[key] = body[key].map(String).sort();
      }
    }
    if (writes[step][1] === fields) body.changes.sort((a: { fieldCode: string }, b: { fieldCode: string }) => a.fieldCode.localeCompare(b.fieldCode));
    return body;
  }

  function allowRead(url: URL) {
    const path = url.pathname;
    const q = url.searchParams;
    if (readable.has(path) || /^\/admin\/(?:role\/menu|support\/helpDoc\/list)\/\d+$/.test(path)) return !url.search;
    if (userId && path === users + '/' + userId) return !url.search;
    if (userId && path === users + '/direct-permissions') return q.size === 1 && q.get('userId') === userId;
    if (path === '/admin/basic/warehouse/tree' && userId && q.get('userId') === userId)
      return q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
    if (!roleId) return false;
    if (path === roles + '/dataScope/list/' + roleId) return !url.search;
    if (q.get('roleId') !== roleId) return false;
    if (path === fields) return q.size === 1;
    if (path === roles + '/user/page') return q.size === 3 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '');
    return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
  }

  async function data(response: Response) {
    check(response.status() === 200 && response.headers()['content-type']?.includes('application/json'), '接口未返回正常 JSON');
    const body = await response.json();
    check(body.code === 0, '业务未成功，先核对结果，禁止重试');
    return body.data;
  }

  function get(path: string, id?: string) {
    return page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.pathname === path && (!id || url.searchParams.get('roleId') === id);
    }, { timeout: 30_000 }).then(data);
  }

  function validateWrite(request: Request, at: Page) {
    const ticket = pending;
    check(apply && !locked && ticket && !ticket.sent && !awaitingRead &&
      request.method() === ticket.method && new URL(request.url()).pathname === ticket.path &&
      request.headers().origin === site && ticket.step === steps[sent], '不在本次操作计划内');
    const step = ticket.step;
    check(at === (['login', 'logout'].includes(step) ? viewer : [resource, layout, resource + '/status'].includes(ticket.path)
      ? manager : page), '操作身份不符');
    if (step === 'logout') check(!request.postData() && signedIn, '退出请求异常');
    else {
      const body = request.postDataJSON();
      check(/^application\/json\b/i.test(request.headers()['content-type'] ?? '') && JSON.stringify(body) === request.postData(), '请求体不规范');
      if (step === 'login') {
        check(!request.headers().authorization && typeof body.password === 'string' && body.password.length > 5
          && body.password !== initial && isDeepStrictEqual({ ...body, password: '' },
            { username, password: '', emailCode: '', captchaCode: '', captchaUuid: '', loginDevice: 1 }), '普通成员登录参数不符');
      } else if (ticket.path === layout) checkLayout(body, revision, true);
      else {
        if (step === 'create-customer') {
          for (const key of ['isParentCompany', 'delayDays', 'isSingleCode', 'isSubGenMps', 'isFactoryAudit', 'isUseRfid',
            'isSelfFactory', 'workshopOffline']) if (body[key] === 0) delete body[key];
        }
        check(isDeepStrictEqual(normalizeBody(step, body), normalizeBody(step, ticket.body)), '请求载荷超出批准范围');
      }
    }
    ticket.sent = request;
    sent++;
    evidence(step + '-sent', { step, phase: 'sent', method: ticket.method, path: ticket.path });
  }

  async function routes(owner: typeof ctx) {
    await owner.route('**/*', async route => {
      const request = route.request(), method = request.method(), url = new URL(request.url());
      const path = url.pathname, q = url.searchParams;
      try {
        const at = request.frame().page();
        check([page, manager, viewer].includes(at) && at.mainFrame() === request.frame() && !request.redirectedFrom()
          && !url.username && !url.password && [site, api].includes(url.origin), '来源不符');
        if (method === 'GET' && url.origin === site && localAsset.test(path)) return await route.continue();
        check(url.origin === api && new Set(q.keys()).size === q.size, '仅允许原开发接口');
        const support = !url.search && (['/admin/login', '/admin/login/permission-version', '/admin/login/two-factor',
          '/admin/support/message/unread-count', '/admin/support/dict/data/list'].includes(path) ||
          /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(path));
        const role = at === page && (allowRead(url) || path === userPage);
        const docs = at !== page && (!url.search && ([resource + '/configuration', workspace + '/extensions',
          resource + '/extensions'].includes(path) || at === manager && path === layout || customerId && path === detail()) ||
          path === resource + '/page' || path === workspace + '/references' || path === workspace + '/page');
        const book = at === viewer && customerId && addressId && q.size === 1 && q.get('section') === 'addresses';
        const feedback = at !== viewer && path === '/admin/support/feedback/page';
        if (at !== page && (method === 'GET' || method === 'OPTIONS') &&
          /^\/admin\/(?:[^?]*\/(?:options|selectOptions)|department\/tree|user\/page|product\/brand\/page|basic\/warehouse\/tree|pageFields\/productBrand\/references)$/.test(path)) {
          note('blocked-options', { actor: at === viewer ? '专属普通成员' : '管理员', path, sent: false });
          return await route.abort('blockedbyclient');
        }
        if (method === 'OPTIONS' && (support || role || docs || feedback || path === pending?.path ||
          book && (path === exportPath() || path === previewPath()))) return await route.continue();
        check(['fetch', 'xhr'].includes(request.resourceType()), '禁止其他来源的请求');
        if (method === 'GET' && support) return await route.continue();
        if (method === 'GET' && role && path !== userPage) return await route.continue();
        if (method === 'GET' && path === userPage && role) {
          const q = url.searchParams;
          check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '')
            && [...q.keys()].every(k => ['keyword', 'disabledFlag', 'pageNum', 'pageSize'].includes(k))
            && new Set(q.keys()).size === q.size, '只允许本批首屏员工查询');
          if (!q.get('keyword')) q.set('keyword', username);
          check([username, realName, phone].includes(q.get('keyword') ?? ''), '仅允许按本批查重');
          const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0 });
          try {
            const body = await response.json();
            check(response.status() === 200 && body.code === 0 && Array.isArray(body.data.list)
              && Number(body.data.total) === body.data.list.length && body.data.list.length <= 1, '员工查询异常或姓名有冲突');
            const item = body.data.list[0];
            if (item) {
              check((created || pending?.step === 'create-viewer' && pending.sent) && item.username === username && item.realName === realName
                && item.departmentId === departmentId && item.administratorFlag === false
                && typeof item.id === 'string' && /^[1-9]\d{15,18}$/.test(item.id) && item.id !== identity && item.id !== roleId
                && (!userId || item.id === userId), '员工查重或归属不通过');
              userId = item.id;
            }
            await route.fulfill({ response });
          } finally { await response.dispose(); }
          return;
        }
        if (method === 'GET' && feedback) {
          check(url.searchParams.size === 2 && url.searchParams.get('pageNum') === '1' && url.searchParams.has('pageSize'), '反馈范围未确认');
          url.searchParams.set('startDate', '2000-01-01');
          url.searchParams.set('endDate', '2000-01-01');
          return await route.continue({ url: url.href });
        }
        if (method === 'GET' && docs) {
          if (path === resource + '/page') {
            check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '')
              && [...q.keys()].every(k => ['pageNum', 'pageSize', 'code'].includes(k))
              && (!q.get('code') || q.get('code') === customer.code), '客户筛选不符');
            q.set('code', customer.code);
          } else if (path === workspace + '/page') {
            check(customerId && q.size === 2 && q.get('ids') === customerId && q.get('size') === '1', '只能读取本客户扩展字段');
          } else if (path === workspace + '/references') {
            check([...q.keys()].every(k => ['ids', 'view'].includes(k)) && ['list', 'detail'].includes(q.get('view') ?? '')
              && (!q.get('ids') || customerId && q.get('ids') === customerId), '只允许本批引用');
          } else if (path !== detail()) return await route.continue();
          const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0 });
          try {
            const reply = await response.json();
            check(response.status() === 200 && reply.code === 0, '客户查询失败');
            if (path === resource + '/page') {
              check(Array.isArray(reply.data.list) && reply.data.list.length <= 1 &&
                Number(reply.data.total) === reply.data.list.length, '禁止将其他客户传入页面');
              reply.data.list.forEach((row: any) => checkCustomer(row));
            } else if (path === detail()) checkCustomer(reply.data, true);
            else if (path === workspace + '/page') check(reply.data.rows?.length === 1 && reply.data.rows[0].id === customerId, '扩展主键不符');
            await route.fulfill({ response });
          } finally { await response.dispose(); }
          return;
        }
        if (book && method === 'GET' && path === exportPath() && exporting) exporting = false;
        else if (book && method === 'POST' && path === previewPath() && review && !review.sent && !locked) {
          checkUpload(request, review.file);
          review.sent = request;
          evidence(review.label + '-sent', { method, path, sha256: checksum(review.file) });
        } else {
          check(!url.search && method !== 'GET', '未授权访问');
          validateWrite(request, at);
        }
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25_000 });
        try {
          check(response.status() === 200, '操作返回异常');
          // 客户提交一返回，列表和详情就会并发回读。先从真回包绑定唯一新主键，再将回包交给界面。
          if (path === resource && method === 'POST') {
            const result = await response.json();
            check(pending?.step === 'create-customer' && !customerId && result.code === 0 &&
              validId(result.data) && result.data !== identity, '客户创建回执不符');
            customerId = result.data;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        locked = true;
        note('deny', { batch, method, path: url.origin === api ? path.replace(/\d{6,}/g, ':id').slice(0, 80) : '非接口资源', type: request.resourceType() });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

  }

  async function submit(step: Step, body: object, action: Locator) {
    guard();
    const [method, path] = writes[step];
    const at = action.page();
    check(apply && identity && steps[sent] === step && !awaitingRead, '写入次序不符');
    if (at === page && roleId && step !== 'create-viewer') await expect(current).toHaveText(payload.roleName);
    progress = step;
    note(step + '-intent', { method, path, batch, roleId, userId, customerId, addressId, fieldCode,
      actor: at === viewer ? '专属普通成员' : '管理员', ...(step === 'create-viewer' ? { department: '管理员所属部门' } : { body }) });
    const ticket: Write = { step, method, path, body };
    pending = ticket;
    const [response] = await Promise.all([at.waitForResponse(r => r.request() === ticket.sent), action.click()]);
    const result = await data(response);
    if (step === 'create-customer' || step === 'create-role') {
      check(validId(result) && result !== identity && (step === 'create-role' ? result !== customerId : result === customerId),
        '未取得本批新主键');
      if (step === 'create-role') roleId = result;
      else customerId = result;
    }
    if (step === 'create-viewer') {
      check(typeof result === 'string' && result.length > 5, '未取得临时测试口令');
      initial = result;
      created = true;
    }
    if (step === 'disable-viewer') disabled = true;
    if (step === 'unbind-viewer') detached = true;
    if (at === viewer) signedIn = step === 'login';
    evidence(step + '-ack', { step, phase: 'ack', status: response.status(), code: 0 });
    awaitingRead = step;
    pending = undefined;
    return step === 'create-viewer' ? undefined : result;
  }

  function verifyFields(data: Permissions, active: boolean) {
    check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段角色不符');
    const found: string[] = [];
    for (const group of data.fieldGroups) for (const entry of group.fields) {
      const target = group.resourceCode === 'customer' && fullFields().includes(entry.fieldCode);
      if (target) found.push(entry.fieldCode);
      check(entry.canView === (active && target) && entry.canEdit === (active && target && editable(entry.fieldCode)),
        '本批字段范围不符');
    }
    check(sameSet(found, fullFields()), '目标字段数量不符');
  }

  async function open() {
    const [user, items] = await Promise.all([
      get('/admin/login'), get(roleList),
      page.goto(site + '/#/system/role/index', { waitUntil: 'domcontentloaded' }),
    ]);
    check(user.administratorFlag === true && user.disabledFlag === false && typeof user.id === 'string'
      && user.permissionVersion && (!identity || identity === user.id) && typeof user.departmentId === 'string'
      && (!departmentId || departmentId === user.departmentId), '启用的测试管理员身份未确认');
    identity = user.id;
    departmentId = user.departmentId;
    check(Array.isArray(items), '角色列表未返回');
    await page.getByPlaceholder('搜索角色名称或编码').fill(batch);
    return (items as Role[]).filter(r => r.roleCode?.toUpperCase() === batch || r.roleName === payload.roleName);
  }

  async function selectOwned() {
    await page.goto('about:blank');
    const found = await open();
    check(found.length === 1 && found[0].id === roleId && found[0].roleName === payload.roleName
      && found[0].roleCode === batch && found[0].remark === payload.remark, '新角色身份或唯一性核对失败');
    const row = list.locator('tr.ant-table-row:visible[data-row-key="' + roleId + '"]');
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(1);
    await expect(row).toContainText(payload.roleName);
    await row.click();
    await expect(current).toHaveText(payload.roleName);
  }

  async function inspect(heading: string, path: string, byId = false) {
    guard();
    await expect(current).toHaveText(payload.roleName);
    await setting.getByRole('tab', { name: heading, exact: true }).click();
    const refresh = button(tab, heading === '员工列表' ? '查询' : '刷新');
    await expect(refresh).toBeEnabled();
    await expect(tab.locator('.ant-spin-spinning,.ant-btn-loading')).toHaveCount(0, { timeout: 20_000 });
    const [result] = await Promise.all([get(path, byId ? roleId : undefined), refresh.click()]);
    await expect(current).toHaveText(payload.roleName);
    return result;
  }

  async function checkEmptyRole() {
    const members = await inspect('员工列表', roles + '/user/page', true);
    check(['0', 0].includes(members.total) && members.list?.length === 0, '角色已有成员，停止授权');
    const menu = await inspect('功能权限', roles + '/menu/' + roleId);
    check(menu.roleId === roleId && menu.selectedMenuId?.length === 0, '角色已有菜单授权');
    const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
    check(Array.isArray(scopes) && scopes.length === 0, '角色已有数据范围授权');
    verifyFields(await inspect('字段权限', fields, true), false);
  }

  async function openUsers() {
    await page.goto('about:blank');
    const [user, departments] = await Promise.all([
      get('/admin/login'), get('/admin/department/options'), get(userPage),
      page.goto(site + '/#/system/user/index', { waitUntil: 'domcontentloaded' }),
    ]);
    check(user.administratorFlag === true && user.disabledFlag === false && user.id === identity
      && user.departmentId === departmentId && user.permissionVersion, '员工页管理员身份不符');
    const all = flatten(departments);
    const match = all.filter(d => d.id === departmentId);
    check(match.length === 1 && match[0].departmentName, '无法定位管理员所属部门');
    departmentName = match[0].departmentName;
    check(all.filter(d => d.departmentName === departmentName).length === 1, '存在同名部门');
    const form = page.locator('.query-form:visible').filter({ has: page.getByPlaceholder('姓名/手机号/登录账号') });
    const allStates = form.locator('.ant-radio-button-wrapper').filter({ hasText: '全部' });
    if (!await allStates.locator('input').isChecked()) {
      await Promise.all([get(userPage), allStates.click()]);
    }
    return form;
  }

  async function queryUser(form: Locator, keyword: string) {
    const input = form.getByPlaceholder('姓名/手机号/登录账号');
    await input.fill(keyword);
    const [response] = await Promise.all([
      page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === userPage && url.searchParams.get('keyword') === keyword && r.request().method() === 'GET';
      }), input.press('Enter'),
    ]);
    check(!new URL(response.url()).searchParams.has('disabledFlag'), '全部状态查重未生效');
    const result = await data(response);
    check(Array.isArray(result.list) && Number(result.total) === result.list.length, '用户查询结果不完整');
    return result.list;
  }

  async function newMember(preview: boolean) {
    check(/^1[3-9]\d{9}$/.test(phone), '必须从已核验的测试批提供合成号码');
    const form = await openUsers();
    for (const key of [username, realName, phone]) {
      check((await queryUser(form, key)).length === 0, '测试账号、姓名或手机已占用');
    }
    // 新增自动刷新时，只允许精确按测试登录名查询。
    await queryUser(form, username);
    const [catalog] = await Promise.all([get(roleList), button(page.locator('.user-container'), '添加成员').click()]);
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入登录名') });
    await panel.getByPlaceholder('请输入登录名').fill(username);
    await panel.getByPlaceholder('请输入姓名').fill(realName);
    await panel.getByPlaceholder('请输入手机号').fill(phone);
    const department = panel.locator('[data-change-field="departmentId"] .ant-select');
    await department.locator('.ant-select-selector').click();
    await department.locator('input').fill(departmentName);
    const option = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible');
    await option.first().waitFor({ state: 'visible' });
    const index = await option.evaluateAll((nodes, label) => nodes.findIndex(n => n.textContent?.trim() === label), departmentName);
    check(index >= 0, '未找到当前部门');
    await option.nth(index).click();
    const role = panel.locator('[data-change-field="roleIdList"] .ant-select');
    await role.locator('.ant-select-selector').click();
    await role.locator('input').fill(payload.roleName);
    const matches = (catalog as Role[]).filter(r => r.roleCode === batch || r.roleName === payload.roleName);
    const choice = page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="' + payload.roleName + '"]');
    if (preview) {
      check(!matches.length, '批号已占用');
      await expect(choice).toHaveCount(0);
      guard();
      note('member-preview', { batch, department: '管理员所属部门', collisions: 0, writes: sent });
      return;
    }
    check(matches.length === 1 && matches[0].id === roleId && matches[0].roleName === payload.roleName
      && matches[0].roleCode === batch, '角色选项与创建回执不符');
    await choice.click();
    await panel.getByPlaceholder('请输入姓名').focus();
    await expect(role.locator('.ant-select-selection-item')).toHaveCount(1);
    await submit('create-viewer', { departmentId, realName, username, phone, disabledFlag: false, roleIdList: [roleId] }, button(panel, '保存'));
    // 管理员收到初始口令后立即切离，不读取或记录弹窗正文。
    await page.locator('.ant-modal:visible').last().waitFor({ state: 'visible' });
    await expect.poll(() => !!userId, { timeout: 15_000 }).toBe(true);
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    await verifyUser(false, true);
    await selectOwned();
    await verifyMember(false);
    await verified('create-viewer', { department: '管理员所属部门', administrator: false, bound: true, disabled: false });
  }

  async function verifyUser(isDisabled: boolean, bound: boolean) {
    const found = await queryUser(await openUsers(), username);
    check(found.length === 1 && found[0].id === userId && found[0].username === username && found[0].realName === realName
      && found[0].departmentId === departmentId && found[0].administratorFlag === false && found[0].disabledFlag === isDisabled
      && isDeepStrictEqual(found[0].roleIdList, bound ? [roleId] : []), '成员属性或角色回读不符');
    if (!bound || !isDisabled) {
      const root = page.locator('.user-container');
      await selectRow(root);
      const [info] = await Promise.all([get(users + '/direct-permissions'), button(root, '个人授权').click()]);
      const direct = info.directPermissions;
      check(info.userId === userId && direct.menuIdList.length === 0 && direct.dataScopeItemList.length === 0
        && direct.fieldPermissions.length === 0, '个人授权不为空');
    }
  }

  async function verifyMember(isDisabled: boolean) {
    const members = await inspect('员工列表', roles + '/user/page', true);
    const item = members.list?.[0];
    check(Number(members.total) === 1 && members.list.length === 1 && item.id === userId && item.realName === realName
      && item.username === username && item.administratorFlag !== true && item.disabledFlag === isDisabled, '角色绑定或成员状态变化');
  }

  async function selectRow(root: Locator) {
    const box = root.locator('tr.ant-table-row:visible[data-row-key="' + userId + '"] .ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(root.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
  }

  async function retireMember() {
    await verifyMember(false);
    await selectRow(tab);
    await button(tab, '禁用').click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    check((await dialog.innerText()).includes('禁用账号') && (await dialog.innerText()).includes(realName), '停用确认对象不符');
    await submit('disable-viewer', { id: userId }, button(dialog, '禁用'));
    await dialog.waitFor({ state: 'hidden' });
    await verifyMember(true);
    await verified('disable-viewer', { disabled: true, bound: true });
    await selectRow(tab);
    await button(tab, '移除').click();
    check((await dialog.innerText()).includes('移除角色成员') && (await dialog.innerText()).includes(realName), '解绑确认对象不符');
    await submit('unbind-viewer', { userId, roleId }, button(dialog, '确定'));
    await dialog.waitFor({ state: 'hidden' });
    await checkEmptyRole();
    await verifyUser(true, false);
    await verified('unbind-viewer', { disabled: true, bound: false, members: 0, direct: 0, grants: 0 });
  }

  async function createRole() {
    await page.goto('about:blank');
    check(!(await open()).length, '角色已存在');
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(0);
    await button(list, '新建').click();
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入角色名称') });
    await panel.getByPlaceholder('请输入角色名称').fill(payload.roleName);
    await panel.getByPlaceholder('请输入角色编码').fill(batch);
    await panel.getByPlaceholder('请输入角色备注').fill(payload.remark);
    await expect(button(panel, '保存')).toBeEnabled();
    guard();
    await submit('create-role', payload, button(panel, '保存'));
    note('created', { batch, roleId });
    await expect(panel).toContainText('角色详情');
    await selectOwned();
    await checkEmptyRole();
    await verified('create-role', { members: 0, grants: 0 });
    await newMember(false);

  }

  async function setFields(active: boolean) {
    const step = active ? 'begin-fields' : 'retire-fields';
    progress = step + '-form';
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), !active);
    const changes = [];
    for (const fieldCode of fullFields()) {
      const status = (has: boolean) => ({ canView: has, canEdit: has && editable(fieldCode) });
      const before = status(!active), after = status(active);
      await tab.getByPlaceholder('搜索模块、字段或编码').fill('customer ' + fieldCode);
      const actions = active ? ['view', 'edit'] : ['edit', 'view'];
      for (const action of actions) {
        if (action === 'edit' && !editable(fieldCode)) continue;
        const box = tab.locator('[data-resource="customer"][data-field="' + fieldCode + '"][data-action="' + action + '"]');
        const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
        if (await input.isChecked() !== active) await box.click();
        await expect(input).toBeChecked({ checked: active });
      }
      changes.push({ resourceCode: 'customer', fieldCode, before, after });
    }
    const save = button(tab, '保存');
    verifyFields(await submit(step, { roleId, changes }, save), active);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), active);
    await verified(step, { fields: active ? fullFields() : [], edit: active ? fullFields().filter(editable) : [] });
  }

  async function menu(step: 'begin-menu' | 'revoke' | 'restore' | 'retire-menu') {
    progress = step + '-form';
    const endpoint = roles + '/menu/' + roleId;
    const restricted = menuIds.filter(id => id !== grants.import);
    const beforeMenuIdList = step === 'begin-menu' ? [] : step === 'restore' ? restricted : menuIds;
    const menuIdList = step === 'retire-menu' ? [] : step === 'revoke' ? restricted : menuIds;
    const assertMenu = async (ids: string[]) => {
      const result = await inspect('功能权限', endpoint);
      check(result.roleId === roleId && sameSet(result.selectedMenuId.map(String), ids), '菜单与批准的权限点不符');
    };
    await verifyMember(false);
    await assertMenu(beforeMenuIdList);
    const dialog = page.locator('.ant-modal-confirm:visible');
    if (step === 'retire-menu') {
      await button(tab, '清空全部功能').click();
      await expect(dialog).toContainText(payload.roleName);
      await button(dialog, '清空草稿').click();
      await dialog.waitFor({ state: 'hidden' });
    } else {
      const search = tab.locator('input[placeholder^="搜索菜单"]');
      for (const [command, id] of Object.entries(grants)) {
        if (beforeMenuIdList.includes(id) === menuIdList.includes(id)) continue;
        await search.fill('customer:archive:' + command);
        const box = tab.locator('input[type=checkbox][value="' + id + '"]');
        await expect(box).toHaveCount(1);
        if (await box.isChecked() !== menuIdList.includes(id)) await box.click();
        await expect(box).toBeChecked({ checked: menuIdList.includes(id) });
      }
      await search.fill('');
    }
    await button(tab, '保存').click();
    await expect(dialog).toContainText(payload.roleName);
    await submit(step, { roleId, beforeMenuIdList, menuIdList }, button(dialog, '保存'));
    await dialog.waitFor({ state: 'hidden' });
    await assertMenu(menuIdList);
    if (step === 'revoke') await confirmReview('revoke');
    await verified(step, { menuIds: menuIdList, canImport: menuIdList.includes(grants.import),
      ...(step === 'revoke' ? { denied: true, unchanged: true } : {}) });
  }

  function viewerIdentity(info: any) {
    check(info.id === userId && info.username === username && info.realName === realName && info.departmentId === departmentId
      && info.disabledFlag === false && info.administratorFlag === false && info.permissionVersion &&
      (info.roleIdList == null || isDeepStrictEqual(info.roleIdList, [roleId])), '普通登录身份不符');
    const perms = new Set<string>();
    for (const point of info.menuList) for (const key of [point.webPerms, point.apiPerms]) {
      if (typeof key === 'string' && key.includes(':')) perms.add(key);
    }
    check(sameSet([...perms], commands), '普通角色菜单边界不符');
    const granted = [];
    for (const grant of info.fieldPermissions) {
      if (!grant.canView && !grant.canEdit) continue;
      check(grant.resourceCode === 'customer' && grant.canView === true && grant.canEdit === editable(grant.fieldCode),
        '普通成员字段边界不符');
      granted.push(grant.fieldCode);
    }
    check(sameSet(granted, fullFields()), '普通成员字段授权不完整');
  }

  function read(p: Page, target: string) {
    return p.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === target).then(data);
  }

  async function enter(p: Page, active = true) {
    guard();
    progress = (p === viewer ? 'viewer' : 'manager') + '-catalog-' + revision;
    await p.goto('about:blank');
    const [user, rows, schema] = await Promise.all([
      read(p, '/admin/login'), read(p, resource + '/page'), read(p, workspace + '/extensions'),
      p.goto(site + '/#/business/customer/list', { waitUntil: 'domcontentloaded' }),
    ]);
    if (p === viewer) viewerIdentity(user);
    else check(user.administratorFlag && user.id === identity && user.departmentId === departmentId, '管理员身份不符');
    check(schema.revision === revision && schema.fields.length === Number(revision === 1 || revision === 2), '布局版本或字段数不符');
    if (schema.fields.length) {
      const f = schema.fields[0];
      check(f.edit && f.field.code === fieldCode && f.field.name === field.name && f.field.anchor === field.anchor
        && f.field.searchable === (revision === 1), '动态字段或修改权不符');
    }
    check(rows.list.length === Number(!!customerId), '客户唯一性未确认');
    const code = customerList(p).getByPlaceholder('客户编码', { exact: true });
    await code.fill(customer.code);
    const [explicit] = await Promise.all([read(p, resource + '/page'), code.press('Enter')]);
    check(explicit.list.length === Number(!!customerId), '客户复查失败');
    if (!customerId) return;
    const row = explicit.list[0];
    checkCustomer(row);
    check(row.status === Number(active) && row.version === Number(!active), '主档启停或版本不一致');
    const selected = customerList(p).locator('tr.ant-table-row:visible[data-row-key="' + customerId + '"]');
    await expect(selected).toContainText(customer.code);
    const input = selected.locator('.ant-checkbox-input');
    if (!await input.isChecked()) await input.locator('xpath=ancestor::label[1]').click();
    await expect(customerList(p).locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
  }

  async function showSheet(p: Page) {
    await panel(p).getByRole('tab', { name: /^收货地址/ }).click();
    await expect(sheet(p)).toBeVisible();
  }

  async function openDetail(p: Page) {
    await enter(p);
    const [row] = await Promise.all([read(p, detail()), button(customerList(p), '详情').click()]);
    checkCustomer(row, true);
    check(row.version === 0, '已保存客户发生变化');
    await showSheet(p);
    if (p === viewer) {
      await expect(cell()).toBeEditable();
      await expect(cell()).toHaveValue('');
      await expect(button(sheet(p), '明细 Excel')).toBeEnabled();
    }
  }

  async function prepareCustomer() {
    await enter(manager);
    progress = 'customer-form';
    const form = panel(manager);
    await button(customerList(manager), '新建').click();
    await form.getByPlaceholder('留空由系统自动生成 CU 编号', { exact: true }).fill(customer.code);
    await form.getByPlaceholder('请输入客户名称（必填）').fill(customer.name);
    await showSheet(manager);
    await button(sheet(manager), '新增地址').click();
    await sheet(manager).getByPlaceholder('请输入详细收货地址').fill(address);
    await expect(sheet(manager).getByPlaceholder('请输入详细收货地址')).toHaveValue(address);
    await expect(button(sheet(manager), '新增列')).toBeEnabled();
    await expect(button(form.locator('.customer-form-footer'), '保存')).toBeEnabled();
    if (!apply) {
      const [original] = await Promise.all([read(manager, layout), button(sheet(manager), '新增列').click()]);
      checkLayout(original.page, 0);
      check(original.usedFields?.length === 0, '客户列存在占用');
      const drawer = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
      await drawer.getByPlaceholder('例如 IP').fill(field.name);
      await expect(drawer.getByRole('checkbox', { name: '允许筛选' })).toBeChecked();
      await expect(button(drawer, '发布页面')).toBeEnabled();
    }
    guard();
    note('customer-draft', { batch, ...customer, address, field, sent });
  }

  async function createCustomer() {
    await submit('create-customer', { ...customer, addresses: [{ shippingAddress: address }] },
      button(panel(manager).locator('.customer-form-footer'), '保存'));
    await expect(panel(manager)).toHaveAttribute('aria-label', '编辑客户档案 · ' + customer.name);
    await expect.poll(() => !!addressId).toBe(true);
    await openDetail(manager);
    await verified('create-customer', { version: 0, rows: 1, checked: false });
  }

  async function publish(step: 'add' | 'touch' | 'remove') {
    if (step !== 'add') await openDetail(manager);
    progress = step + '-editor';
    const [original] = await Promise.all([read(manager, layout),
      button(sheet(manager), step === 'add' ? '新增列' : '列设置').click()]);
    checkLayout(original.page, revision);
    const drawer = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
    const name = drawer.getByPlaceholder('例如 IP');
    if (step === 'add') await name.fill(field.name);
    else await expect(name).toHaveValue(field.name);
    if (step === 'touch') {
      const toggle = drawer.getByRole('checkbox', { name: '允许筛选' });
      await expect(toggle).toBeChecked();
      await toggle.uncheck();
      await expect(toggle).not.toBeChecked();
    }
    if (step === 'remove') {
      check(!signedIn && disabled && detached, '清退前不移除定义');
      await button(drawer, '删除明细列').click();
      const modal = manager.locator('.ant-modal-confirm:visible');
      await expect(modal).toContainText(field.name);
      await button(modal, '确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    }
    const save = button(drawer, '发布页面');
    const [result] = await Promise.all([read(manager, layout), submit(step, { revision, operation: step }, save)]);
    revision++;
    checkLayout(result.page, revision);
    if (step === 'add') fieldCode = result.page.fields[0].code;
    await expect(save).toBeEnabled();
    if (step === 'touch') await confirmReview('touch');
    await enter(manager);
    await verified(step, { empty: step === 'remove', ...(step === 'touch' ? { denied: true, unchanged: true, searchable: false } : {}) });
  }

  async function disableCustomer() {
    guard();
    const modal = manager.locator('.ant-modal-confirm:visible');
    await button(customerList(manager), '停用').click();
    await expect(modal).toContainText('确认对选中的 1 条客户档案执行停用');
    await submit('disable-customer', { targets: [{ id: customerId, version: 0 }], status: 0 }, button(modal, '确定'));
    await modal.waitFor({ state: 'hidden' });
    await enter(manager, false);
    await verified('disable-customer', { disabled: true, version: 1 });
  }

  async function login() {
    progress = 'login-form';
    const p = viewer;
    const [twoFactor] = await Promise.all([
      p.waitForResponse(r => new URL(r.url()).pathname === '/admin/login/two-factor' && r.request().method() === 'GET').then(data),
      p.goto(site + '/#/login', { waitUntil: 'domcontentloaded' }),
    ]);
    await p.getByPlaceholder('请输入用户名').waitFor();
    check(twoFactor === false && new URL(p.url()).hash.startsWith('#/login')
      && !(await p.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count()), '遇到额外认证要求，停止登录');
    await p.getByPlaceholder('请输入用户名').fill(username);
    try {
      await p.getByPlaceholder('请输入密码').fill(initial);
      viewerIdentity(await submit('login', {}, p.locator('.login-form button.btn')));
    } finally { initial = ''; }
    await p.waitForURL(url => !url.hash.startsWith('#/login'));

    await verified('login', { administrator: false, menuIds, fields: fullFields() });
  }

  async function logout() {
    await viewer.bringToFront();
    check(signedIn, '普通身份已失效');
    await viewer.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await submit('logout', {}, viewer.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }));
    await viewer.waitForURL(url => url.hash.startsWith('#/login'));
    await viewer.getByPlaceholder('请输入用户名').waitFor();
    await verified('logout', { loggedOut: true });
    await viewer.close();
  }

  async function exportFile() {
    progress = 'export-' + revision;
    await button(sheet(viewer), '明细 Excel').click();
    exporting = true;
    const [result, download] = await Promise.all([
      viewer.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === exportPath()),
      viewer.waitForEvent('download'),
      viewer.getByText('导出已保存的动态列', { exact: true }).click(),
    ]);
    check(!exporting && result.status() === 200 && download.suggestedFilename().endsWith('.xlsx'), '未收到真实明细导出');
    const source = await result.body();
    const file = workbook(source, [
      ['模块', '明细分组', '页面版本', '记录主键', '记录版本', '明细主键', '原行序及识别信息（只读）', field.name + ' [' + fieldCode + ']'],
      ['customer', 'addresses', String(revision), customerId, '0', addressId, '1', ''],
    ]);
    counts.exports++;
    evidence(progress, { source: checksum(source), prepared: checksum(file), changed: 'H2', value: text });
    return file;
  }

  const dialog = () => viewer.locator('.ant-modal-confirm:visible').filter({ hasText: '将 1 条明细填入草稿' });
  const patch = () => ({ [addressId]: { [fieldCode]: [text] } });
  type Review = 'revoke' | 'touch' | 'current';
  let file: Buffer;
  async function beginReview(label: Review) {
    guard();
    progress = 'preview-' + label;
    await expect(cell()).toHaveValue('');
    const ticket: NonNullable<typeof review> = { file, label: progress };
    review = ticket;
    await button(sheet(viewer), '明细 Excel').click();
    note(progress + '-intent', { actor: '专属普通成员', customerId, addressId, fieldCode, revision, value: text, sha256: checksum(file) });
    const [picker] = await Promise.all([
      viewer.waitForEvent('filechooser'), viewer.getByText('导入到当前草稿', { exact: true }).click(),
    ]);
    const [response] = await Promise.all([
      viewer.waitForResponse(r => r.request() === ticket.sent), picker.setFiles({ name: filename, mimeType: mime, buffer: file }),
    ]);
    check(isDeepStrictEqual(await data(response), patch()), '首轮预览的主键或导入值有误');
    await expect(dialog()).toHaveCount(1);
    await expect(cell()).toHaveValue('');
    counts.previews++;
    evidence(progress + '-read', { code: 0, unchanged: true, sha256: checksum(file), value: text });
    review = undefined;
  }

  async function confirmReview(label: Review) {
    guard();
    progress = 'check-' + label;
    const ticket: NonNullable<typeof review> = { file, label: progress };
    review = ticket;
    const target = dialog();
    await expect(target).toHaveCount(1);
    await viewer.bringToFront();
    const local = viewer.getByText('草稿或权限已变化，请重新导入', { exact: true });
    await button(target, '填入草稿').click();
    await expect(target).toHaveCount(0);
    let code: number | undefined;
    if (ticket.sent) {
      const response = await ticket.sent.response();
      check(response?.status() === 200, '二次复核响应未确认');
      const result = await response.json();
      code = result.code;
      if (label === 'current') {
        check(code === 0 && isDeepStrictEqual(result.data, patch()), '新模板复核未得到预期值');
        counts.previews++;
      } else {
        check(label === 'revoke' ? code === 30005 : code === 30001 && result.msg === '记录或布局版本不符，请重新导出',
          '二次复核未因预定原因拒绝');
        counts.denials++;
      }
    } else {
      check(label !== 'current', '正向对照没有二次请求');
      await expect(local).toBeVisible();
    }
    await expect(cell()).toHaveValue(label === 'current' ? text : '');
    guard();
    evidence(progress + '-read', { sha256: checksum(file), code, serverChecked: !!ticket.sent, unchanged: label !== 'current' });
    review = undefined;
  }

  try {
    await routes(ctx);
    await routes(ordinary);
    check(!(await open()).length, '角色已占用');
    await newMember(true);
    await prepareCustomer();
    if (!apply) {
      check(!sent && !locked, '预检存在写入或越界读取');
      note('precheck', { batch, unique: true, addressDraft: true, sent });
      return;
    }
    check(!existsSync(path.join(runDir, 'create-customer-sent.json')), '禁止重放');
    mkdirSync(runDir, { recursive: true });
    mkdirSync(archive);
    await createCustomer();
    await publish('add');
    await createRole();
    await setFields(true);
    await menu('begin-menu');
    await login();
    await openDetail(viewer);
    file = await exportFile();
    await beginReview('revoke');
    await menu('revoke');
    await menu('restore');
    await openDetail(viewer);
    await beginReview('touch');
    await publish('touch');
    await openDetail(viewer);
    file = await exportFile();
    await beginReview('current');
    await confirmReview('current');
    await cell().press('Escape');
    await button(viewer.locator('body'), '不保存并关闭').click();
    await expect(panel(viewer)).toHaveCount(0);
    await openDetail(viewer);
    await button(panel(viewer).locator('.customer-form-footer'), '取消').click();
    await expect(panel(viewer)).toHaveCount(0);
    await logout();
    await menu('retire-menu');
    await setFields(false);
    await retireMember();
    await publish('remove');
    await disableCustomer();
    guard();
    check(sent === steps.length && !awaitingRead && !signedIn && disabled && detached && revision === 3 &&
      counts.exports === 2 && counts.previews === 4, '操作、证据或清退不完整');
    note('completed', { customerId, addressId, userId, roleId, fieldCode, sent, revision, ...counts, customerDisabled: true });
  } catch (error) {
    const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/workbook-review\.spec\.ts:(\d+):\d+/g)]
      .slice(0, 4).map(match => match[1]) : [];
    // 清退与所有发布均依赖逐笔回读。未知状态由独立见证核实，禁止自动补发或跳过前置。
    note('interrupted', { batch, progress, lines, sent, locked, pending: pending?.step, awaitingRead, signedIn, disabled,
      detached, customerId, addressId, roleId, userId, fieldCode, revision, ...counts });
    throw Error('停止后续动作，按本批见证核账再清退，禁止重放。阶段 ' + progress);
  } finally {
    initial = '';
    await Promise.all([ordinary.close(), ctx.close()]);
  }
});
