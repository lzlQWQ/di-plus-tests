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

const batch = 'DEMO-SR-0102A';
const supplier = '/admin/partner/supplier';
const child = supplier + '-address';
const source = 'partnerSupplier', target = source + 'Address';
const layout = '/admin/system/pageDesign/' + source;
const workspace = '/admin/pageFields/' + source;
const field = { name: '交货标识0102A', kind: 'TEXT', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
const addressName = '成品发货点0102A';
const writes = {
  add: ['PUT', layout], 'create-role': ['POST', roles], 'create-viewer': ['POST', users],
  'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'], login: ['POST', '/admin/login'],
  'supplier-a': ['POST', supplier], 'address-a': ['POST', child], 'supplier-b': ['POST', supplier], 'address-b': ['POST', child],
  revoke: ['PUT', fields], restore: ['PUT', fields],
  'clear-a': ['PUT', workspace + '/values'], 'clear-b': ['PUT', workspace + '/values'],
  'disable-address-b': ['PUT', child + '/disabled'], 'disable-address-a': ['PUT', child + '/disabled'],
  'disable-supplier-b': ['PUT', supplier + '/status'], 'disable-supplier-a': ['PUT', supplier + '/status'],
  logout: ['DELETE', '/admin/login'], 'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'], remove: ['PUT', layout],
} as const;
type Step = keyof typeof writes;
type Entry = { key: 'A' | 'B'; code: string; name: string; address: string; text: string;
  id: string; row: string; version: 0 | 1 | 2; stopped: boolean };
const commands = [
  ...['query', 'detail', 'create', 'update', 'disable'].map(k => 'partner:supplier:' + k),
  ...['query', 'add', 'disabled'].map(k => 'partner:supplieraddress:' + k),
];
const validId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id);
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

type State = 'none' | 'static' | 'full';
function fieldPlan(code: string, state: State) {
  const base = [
    [source, 'code', true], [source, 'name', true], [source, 'supplierType', true],
    [source, 'status', true], [source, 'checkState', false],
    [target, 'supplierId', false], [target, 'name', false], [target, 'linkAddress', false],
    [target, 'disabledFlag', true], [target + 'Create', 'supplierId', true],
    [target + 'Create', 'name', true], [target + 'Create', 'linkAddress', true],
    [source, code, true], [source, code + '_new', true],
  ] as const;
  return base.map(([resourceCode, fieldCode, editable]) => {
    const canView = state === 'full' || state === 'static' && !fieldCode.startsWith('ext_');
    return { resourceCode, fieldCode, canView, canEdit: canView && editable };
  });
}

// 保守拒绝任何金融或联系记录键，即使其值为空；只检查键名，不打印意外响应。
function rejectProtectedKeys(row: unknown) {
  if (!row || typeof row !== 'object') return;
  for (const key of Object.keys(row)) {
    check(!/^(bank|pay|aliPay|account|payment|credit|enterpriseTax|invoice|tax|finance|contact|phone|email|otherContacts|linkName|linkTel|wechat|fax|qq)/i.test(key),
      '响应中出现合同外字段，禁止交给浏览器');
    rejectProtectedKeys(Reflect.get(row, key));
  }
}

test('SR-212 两条同名供应商地址按父主键引用、撤权和复授', async ({ browser }, info) => {
  test.setTimeout(2_300_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');

  const apply = process.env.DI_ROLE_APPLY === batch;
  const archive = path.resolve(__dirname, '../../../../../output/playwright/supplier-0102-55', batch);
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  check(process.env.DI_ROLE_BATCH === batch && process.env.BASE_URL === site && process.env.TEST_RUN_DIR &&
    !process.env.DEBUG && !process.env.PWDEBUG && !existsSync(archive) &&
    (apply ? process.env.DI_ROLE_WITNESS_DIR === archive && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' :
      !process.env.DI_ROLE_APPLY && process.env.DI_SR_PRECHECK === batch), '只接受本批显式预检或独立见证的实办');
  check(!lstatSync(path.dirname(archive)).isSymbolicLink(), '见证目录不得为链接');
  const before = JSON.parse(readFileSync(path.join(path.dirname(archive), 'before.json'), 'utf8'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === 0 &&
    before.tlsPinned && before.activeDemo === 0 && before.automationEmpty === true &&
    before.collisionCount === 0 && before.activeHooks === 0 && before.queued === 0, '本批只读核对未通过');

  const username = batch + '-U', realName = '林昀', phone = '199' + '1005'.padStart(8, '0');
  const payload = { roleName: '供方地址核对岗0102A', roleCode: batch, remark: '供方地址核验 ' + batch };
  const steps = Object.keys(writes);
  let revision = 0, fieldCode = '', rights: State = 'none';
  let active: Entry | undefined;
  const a: Entry = { key: 'A', code: batch + '-A', name: '晨杉纺织厂0102A', text: '东侧卸货口',
    address: '海石路五号仓库', id: '', row: '', version: 0, stopped: false };
  const b: Entry = { key: 'B', code: batch + '-B', name: '云沐纺织厂0102B', text: '西侧卸货口',
    address: '江北路八号仓库', id: '', row: '', version: 0, stopped: false };
  const own = () => ({ supplierA: a.id, supplierB: b.id, addressA: a.row, addressB: b.row });
  type Menu = { id: string; parentId?: string; contextMenuId?: string; webPerms?: string; apiPerms?: string };
  let menus: Menu[] = [], menuIds: string[] = [];
  const leaf = new Map<string, string>();
  const seen: { id: string; value: string }[] = [];
  let roleId = '', userId = '', departmentId = '', departmentName = '', identity = '', initial = '';
  let sent = 0, locked = false, created = false, disabled = false, detached = false, signedIn = false;
  let progress = 'preflight', pending: Write | undefined, awaitingRead: Step | undefined;
  const ctx = await admin(browser, 1366);
  const ordinary = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block',
    locale: 'zh-CN', viewport: { width: 1366, height: 900 } });
  await ordinary.routeWebSocket('**/*', socket => socket.close());
  const page = await ctx.newPage(), manager = await ctx.newPage(), viewer = await ordinary.newPage();

  const root = (p: Page) => p.locator('.partner-supplier-page:visible');
  const panel = viewer.locator('section.record-panel:visible').filter({ has: viewer.locator('.supplier-form-footer') });
  const embedded = viewer.locator('.delivery-embedded:visible');
  const addressPanel = viewer.locator('section.record-panel:visible').filter({ has: viewer.locator('.delivery-grid') }).last();
  const cell = () => panel.locator('.inline-item[data-field="' + fieldCode + '"] input');
  const dialog = (p: Page) => p.locator('.ant-modal-confirm:visible');
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const guard = () => check(!locked && !pending, '出现未准入请求或写入结果未明，停止后续操作');

  function evidence(key: string, facts: object) {
    const row = { batch, roleId, userId, ...own(), fieldCode, revision, at: new Date().toISOString(), ...facts };
    for (const dir of [runDir, archive]) {
      check(apply && !lstatSync(dir).isSymbolicLink(), '证据目录未确认');
      writeFileSync(path.join(dir, key + '.json'), JSON.stringify(row) + '\n', { flag: 'wx' });
    }
    note(key, { ...row, actor: /^(login|logout|supplier-|address-|clear-|disable-address|disable-supplier)/.test(key) ? '专属普通成员' : '原开发库测试管理员' });
  }

  async function verified(step: Step, facts: object = {}) {
    guard();
    check(awaitingRead === step, '回读顺序错位');
    evidence(step + '-read', { step, phase: 'read', verified: true, ...facts });
    const file = path.join(archive, step + '-checkpoint.json');
    await expect.poll(() => existsSync(file), { timeout: 80_000 }).toBe(true);
    check(!lstatSync(file).isSymbolicLink(), '回执路径异常');
    const witness = JSON.parse(readFileSync(file, 'utf8'));
    check(witness.step === step && witness.batch === batch && witness.verified === true, '独立见证失败');
    awaitingRead = undefined;
  }

  function checkLayout(doc: any, rev: number, submitting = false) {
    const effective = rev + Number(submitting);
    check(doc.revision === rev && Array.isArray(doc.fields) && isDeepStrictEqual(doc.actions, []) && noAppearance(doc.appearance)
      && Object.keys(doc).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k))
      && isDeepStrictEqual(doc.removed ?? [], submitting && effective === 2 ? [fieldCode] : []), '布局或删除范围不符');
    const present = effective === 1;
    check(doc.fields.length === Number(present), '临时列数量异常');
    if (!present) return;
    const { code, dictionary, rule, ...attrs } = doc.fields[0];
    check(!dictionary && !rule && isDeepStrictEqual(attrs, { ...field, searchable: effective === 1 })
      && (submitting && rev === 0 ? !code : /^ext_[1-9]\d{15,18}$/.test(code) && (!fieldCode || fieldCode === code)),
    '仅允许本批父档可选文本列');
  }

  function checkRow(x: Entry, row: any, address: boolean) {
    rejectProtectedKeys(row);
    if (address) {
      check(validId(x.row) && row.id === x.row && row.supplierId === x.id && row.name === addressName &&
        row.supplierName === x.code + ' · ' + x.name && row.linkAddress === x.address && row.version === Number(x.stopped)
        && row.disabledFlag === x.stopped, '地址与所属供方或版本不符');
    } else {
      check(validId(x.id) && row.id === x.id && row.code === x.code && row.name === x.name && row.supplierType === 1
        && row.version === x.version && row.extensionVersion === 0 && row.status === Number(x.version !== 2)
        && row.checkState === 0, '供方主键、归属、状态或版本不符');
    }
    if (rights === 'static') {
      const raw = JSON.stringify(row);
      check(![fieldCode, field.name, a.text, b.text].some(value => raw.includes(value)), '撤权后仍有动态资料');
    }
  }

  // 未获字段权时，前端可以不请求引用。此时仍须通过详情请求及实际界面核对归属。
  function checkProjection(x: Entry | undefined, url: URL, projection: any) {
    const q = url.searchParams;
    const id = q.get('ids');
    const isParent = url.pathname === workspace + '/references';
    const shown = isParent && rights === 'full';
    check(Array.isArray(projection.columns) && Array.isArray(projection.rows), '引用响应异常');
    if (!shown) {
      check(!projection.columns.length && !projection.rows.length, '未分配的引用列不应返回');
      return;
    }
    check(isDeepStrictEqual(projection.columns, [{ code: fieldCode, label: field.name }]), '来源可见列不符');
    if (!x || !id) {
      check(!projection.rows.length, '空键不应返回任何一行');
      return;
    }
    check(x.id === id && projection.rows.every((r: any) => r.id === id), '引用必须按供应商主键返回');
    if (!x.version) {
      check(isDeepStrictEqual(projection.rows, [{ id: x.id, values: { [fieldCode]: x.text } }]), '供应商动态值或主键不符');
      if (q.get('view') === 'detail') seen.push({ id, value: x.text });
    } else check(projection.rows.every((r: any) => !r.values?.[fieldCode]), '清退后引用值未清空');
  }

  type Key = { resourceCode: string; fieldCode: string };
  function normalizeBody(step: Step, body: any) {
    if (writes[step][1] === roles + '/menu') {
      for (const key of ['beforeMenuIdList', 'menuIdList']) {
        check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
        body[key] = body[key].map(String).sort();
      }
    }
    if (writes[step][1] === fields) body.changes.sort((a: Key, b: Key) =>
      (a.resourceCode + '/' + a.fieldCode).localeCompare(b.resourceCode + '/' + b.fieldCode));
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

  function operator(step: Step) {
    if (writes[step][1] === layout) return manager;
    return /^(login|logout|supplier-|address-|clear-|disable-address|disable-supplier)/.test(step) ? viewer : page;
  }

  function validateWrite(request: Request, at: Page) {
    const ticket = pending;
    check(apply && !locked && ticket && !ticket.sent && !awaitingRead &&
      request.method() === ticket.method && new URL(request.url()).pathname === ticket.path &&
      request.headers().origin === site && ticket.step === steps[sent], '不在本次操作计划内');
    const step = ticket.step;
    check(operator(step) === at && (at !== viewer || step === 'login' || signedIn), '操作身份不符');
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

        const feedback = at !== viewer && path === '/admin/support/feedback/page';
        const x = at === viewer ? active : undefined;
        const isBusiness = at !== page && (path === layout || path.startsWith('/admin/partner/') || path.startsWith('/admin/pageFields/'));
        // 设计页的空表也会自动请求其他档案的列。拒绝非必要请求，不伪造分类及关联选项。
        if (at !== page && ['GET','OPTIONS'].includes(method) &&
          (/^\/admin\/(partner\/supplier\/category\/(tree|configuration)|pageFields\/partnerSupplierCategory\/(extensions|references))$/.test(path)
            || at === manager && /^\/admin\/pageFields\/(basicCurrency|basicCompany|basicCovenant|basicCountry|supplySubject)\/references$/.test(path)
            || path.endsWith('/options') || path === '/admin/srm/relation/page')) {
          note('blocked-options', { path, sent: false });
          return await route.abort('blockedbyclient');
        }
        if (method === 'OPTIONS' && (support || role || feedback || path === pending?.path || isBusiness)) return await route.continue();
        check(['fetch','xhr'].includes(request.resourceType()), '非原生业务请求');
        if (method === 'GET' && support) return await route.continue();
        if (method === 'GET' && role && path === '/admin/menu/list') {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          try {
            const result = await response.json();
            check(result.code === 0 && Array.isArray(result.data), '未取得菜单元数据');
            menus = result.data;
            await route.fulfill({ response });
          } finally { await response.dispose(); }
          return;
        }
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

        if (isBusiness && method === 'GET') {
          check(at === manager || x && signedIn, '未确认普通岗和供方阶段');
          const isChild = path === child + '/page' || path === child + '/' + x?.row || path.startsWith(workspace + 'Address/');
          const base = isChild ? workspace + 'Address' : workspace;
          const id = x && (isChild ? x.row : x.id);
          if (isChild) check(x?.id && at === viewer, '仅普通岗可查看本批地址');
          if (path === supplier + '/page' || path === child + '/page') {
            check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), '仅允许首屏');
            if (isChild) {
              check(q.size === 3 && x && q.get('supplierId') === x.id, '仅可访问本批供方的内嵌地址页');
            } else {
              const code = x?.code ?? batch + '-NO-ARCHIVE';
              check([...q.keys()].every(k => ['pageNum', 'pageSize', 'keyword'].includes(k)) &&
                (!q.get('keyword') || q.get('keyword') === code), '禁止其他供方检索');
              q.set('keyword', code);
              q.set('headerFilters[0].field', 'code');
              q.set('headerFilters[0].value', code);
            }
          } else if (path === base + '/page') {
            check(id && q.size === 2 && q.get('ids') === id && ['1','150'].includes(q.get('size') ?? ''), '动态值超出本批');
          } else if (path === base + '/references') {
            check(['detail', 'list'].includes(q.get('view') ?? '') && q.size === 1 + Number(q.has('ids')) &&
              (!q.has('ids') || id && q.get('ids') === id), '引用来源主键不符');
          } else if (!url.search && path === supplier + '/configuration') return await route.continue();
          else if (!url.search && path === layout && at === manager) return await route.continue();
          else check(!url.search && (path === base + '/extensions' || id && path === (isChild ? child : supplier) + '/' + id),
            '其他业务访问未批准');
          const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0 });
          try {
            const reply = await response.json();
            check(response.status() === 200 && reply.code === 0, '业务回读失败');
            const data = reply.data;
            if (path === base + '/extensions') {
              if (isChild || rights === 'static' && x) check(data.fields.length === 0, '空布局或撤权后出现未授权字段');
              if (isChild) check(data.revision === 0, '地址布局版本发生变化');
            } else {
              rejectProtectedKeys(data);
              if (path === base + '/references') checkProjection(x, url, data);
              else if (path === base + '/page') {
                check(data.rows?.length === 1 && data.rows[0].id === id, '动态值归属不符');
                if (rights === 'static') check(!JSON.stringify(data).includes(fieldCode), '撤权后仍有来源列');
              } else if (path.endsWith('/page')) {
                check(Array.isArray(data.list) && Number(data.total) === data.list.length &&
                  data.list.length === Number(!!id), '列表含其他记录或本批记录缺失');
                if (x && id) checkRow(x, data.list[0], isChild);
              } else {
                check(x, '禁止读取旧档');
                checkRow(x, data, isChild);
              }
            }
            await route.fulfill({ response });
          } finally { await response.dispose(); }
          return;
        }
        check(!url.search && method !== 'GET', '不允许其他请求');
        validateWrite(request, at);
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25000 });
        try {
          check(response.status() === 200, '写入状态未确认');
          if (at === viewer && x && path !== '/admin/login') {
            const result = await response.json();
            check(result.code === 0 && pending?.sent === request, '本批业务未成功');
            if (method === 'POST') {
              check(validId(result.data) && !Object.values(own()).includes(result.data) &&
                ![identity,userId,roleId].includes(result.data), '未取得本批新主键');
              if (path === supplier && !x.id) x.id = result.data;
              else if (path === child && !x.row) x.row = result.data;
              else throw Error('创建归属不符');
            } else if (path === workspace + '/values') x.version = 1;
            else if (path === child + '/disabled') x.stopped = true;
            else if (path === supplier + '/status') x.version = 2;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/supplier-key\.spec\.ts:(\d+):\d+/g)].slice(0, 5).map(m => m[1]) : [];
        note('guarded', {lines,progress, sent, awaitingRead });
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
    note(step + '-intent', { method, path, batch, roleId, userId, ...own(), fieldCode,
      actor: at === viewer ? '专属普通成员' : '管理员', ...(step === 'create-viewer' ? { department: '管理员所属部门' } : { body }) });
    const ticket: Write = { step, method, path, body };
    pending = ticket;
    const [response] = await Promise.all([at.waitForResponse(r => r.request() === ticket.sent), action.click()]);
    const result = await data(response);

    if (step === 'create-role') {
      check(validId(result) && result !== identity, '未取得本批角色主键');
      roleId = result;
    }
    if (step === 'create-viewer') {
      check(typeof result === 'string' && result.length > 5, '未取得临时测试口令');
      initial = result;
      created = true;
    }
    if (step === 'disable-viewer') disabled = true;
    if (step === 'unbind-viewer') detached = true;
    if (step === 'login' || step === 'logout') signedIn = step === 'login';
    evidence(step + '-ack', { step, phase: 'ack', status: response.status(), code: 0 });
    awaitingRead = step;
    pending = undefined;
    return step === 'create-viewer' ? undefined : result;
  }

  const keyOf = (entry: Key) => entry.resourceCode + '.' + entry.fieldCode;
  function verifyFields(data: Permissions, state: State) {
    check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段角色不符');
    const expected = fieldPlan(fieldCode, state);
    const found: string[] = [];
    for (const { resourceCode, fields } of data.fieldGroups) for (const item of fields) {
      const key = keyOf({ resourceCode, fieldCode: item.fieldCode });
      const rule = expected.find(entry => keyOf(entry) === key);
      if (rule) found.push(key);
      check(item.canView === !!rule?.canView && item.canEdit === !!rule?.canEdit, '本批字段范围不符');
    }
    check(sameSet(found, expected.map(keyOf)), '目标字段数量不符');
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
    verifyFields(await inspect('字段权限', fields, true), 'none');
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

  async function setFields(step: 'begin-fields' | 'retire-fields' | 'revoke' | 'restore') {
    progress = step + '-form';
    const granting = step === 'begin-fields' || step === 'restore';
    const next = granting ? 'full' : step === 'revoke' ? 'static' : 'none';
    if (signedIn) await viewer.goto('about:blank');
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), rights);
    const previous = fieldPlan(fieldCode, rights);
    const expected = fieldPlan(fieldCode, next);
    const changes = [];
    for (const item of granting ? expected : [...expected].reverse()) {
      const { resourceCode, fieldCode: code } = item;
      const prior = previous.find(row => keyOf(row) === keyOf(item))!;
      const before = { canView: prior.canView, canEdit: prior.canEdit };
      const after = { canView: item.canView, canEdit: item.canEdit };
      if (isDeepStrictEqual(before, after)) continue;
      const isCreate = code === fieldCode + '_new';
      const field = isCreate ? fieldCode : code;
      await tab.getByPlaceholder('搜索模块、字段或编码').fill(resourceCode + ' ' + field);
      const actions = isCreate ? ['create'] : granting ? ['view','edit'] : ['edit','view'];
      for (const action of actions) {
        if (action === 'edit' && !before.canEdit && !after.canEdit) continue;
        const box = tab.locator('[data-resource="' + resourceCode + '"][data-field="' + field + '"][data-action="' + action + '"]');
        const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
        if (await input.isChecked() !== granting) await box.click();
        await expect(input).toBeChecked({ checked: granting });
      }
      changes.push({ resourceCode, fieldCode: code, before, after });
    }
    const save = button(tab, '保存');
    verifyFields(await submit(step, { roleId, changes }, save), next);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), next);
    rights = next;
    if (step === 'revoke' || step === 'restore') {
      await projection(a, granting);
      await projection(b, granting);
      await verified(step, { parents: ['A', 'B'], ...(granting ? { projected: true, routeProof: true } : { denied: true }) });
    } else await verified(step, { fields: expected.filter(f => f.canView).map(keyOf) });
  }

  function resolveMenus() {
    const result = new Set<string>();
    function include(id: string) {
      if (id === '0' || !id || result.has(id)) return;
      const nodes = menus.filter(m => String(m.id) === id);
      check(nodes.length === 1 && /^[1-9]\d*$/.test(id), '菜单祖先或主键不唯一');
      const node = nodes[0];
      for (const key of [node.apiPerms, node.webPerms]) {
        if (key?.includes(':')) check(commands.includes(key), '菜单祖先带有额外权限');
      }
      result.add(id);
      if (node.parentId) include(String(node.parentId));
      if (node.contextMenuId) include(String(node.contextMenuId));
    }
    for (const key of commands) {
      const matched = menus.filter(m => m.apiPerms === key || m.webPerms === key);
      check(matched.length === 1, '未取得唯一权限点');
      const id = String(matched[0].id);
      leaf.set(key, id);
      include(id);
    }
    check(!menuIds.length || sameSet([...result], menuIds), '菜单目录变化');
    menuIds = [...result];
  }

  async function menu(step: 'begin-menu' | 'retire-menu') {
    progress = step + '-form';
    const endpoint = roles + '/menu/' + roleId;

    const beforeMenuIdList = step === 'begin-menu' ? [] : menuIds;
    const menuIdList = step === 'retire-menu' ? [] : menuIds;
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
      for (const [command, id] of leaf) {
        if (beforeMenuIdList.includes(id) === menuIdList.includes(id)) continue;
        await search.fill(command);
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

    await verified(step, { menuIds: menuIdList });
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

    const expected = fieldPlan(fieldCode, rights).filter(f => f.canView);
    const granted = [];
    for (const grant of info.fieldPermissions) {
      if (!grant.canView && !grant.canEdit) continue;
      const rule = expected.find(row => keyOf(row) === keyOf(grant));
      check(rule && grant.canView === true && grant.canEdit === rule.canEdit, '普通成员字段边界不符');
      granted.push(keyOf(grant));
    }
    check(sameSet(granted, expected.map(keyOf)), '普通成员字段授权不完整');
  }

  function read(p: Page, target: string) {
    return p.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === target).then(data);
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

    await verified('login', { administrator: false, menuIds, fields: fieldPlan(fieldCode, rights).map(keyOf) });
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

  async function enter(p: Page, x?: Entry) {
    guard();
    progress = (x?.key ?? 'manager') + '-catalog-' + revision + '-' + rights;
    await p.goto('about:blank');
    if (p === viewer) active = x;
    const [user, rows, schema] = await Promise.all([
      read(p, '/admin/login'), read(p, supplier + '/page'), read(p, workspace + '/extensions'),
      p.goto(site + '/#/business/partner/supplier/list', { waitUntil: 'domcontentloaded' }),
    ]);
    if (p === viewer) viewerIdentity(user);
    else check(user.administratorFlag && user.id === identity && user.departmentId === departmentId, '管理员身份不符');
    const visible = revision === 1 && (p === manager || rights === 'full');
    check(schema.revision === revision && schema.fields.length === Number(visible), '布局版本或字段数不符');
    if (visible) {
      const f = schema.fields[0];
      check(f.edit && f.field.code === fieldCode && f.field.name === field.name && f.field.anchor === 'record'
        && f.field.searchable && f.field.inList, '父档动态字段或修改权不符');
    }
    const main = root(p).locator('.supplier-main');
    check(rows.list.length === Number(!!x?.id), '供方唯一性未确认');
    const keyword = main.locator('input[placeholder^="编码 / 名称 / 简称"]');
    await keyword.fill(x?.code ?? batch + '-NO-ARCHIVE');
    const [explicit] = await Promise.all([read(p, supplier + '/page'), button(main, '查询').click()]);
    check(explicit.list.length === Number(!!x?.id), '供方复查失败');
    await expect(main.locator('tr.ant-table-row:visible')).toHaveCount(Number(!!x?.id));
    guard();
    return main;
  }

  async function design(step: 'add' | 'remove') {
    const main = await enter(manager);
    progress = step + '-editor';
    const tools = main.locator('.company-tools:visible');
    for (const label of ['公司页面设计', '字段管理']) {
      const [result] = await Promise.all([read(manager, layout), button(tools, label).click()]);
      checkLayout(result.page, revision);
    }
    const drawer = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
    const name = drawer.getByPlaceholder('例如 IP');
    if (step === 'add') {
      await button(drawer, '新增字段').click();
      await name.fill(field.name);
      await expect(drawer.getByRole('checkbox', { name: '允许筛选' })).toBeChecked();
    } else {
      check(!signedIn && disabled && detached && rights === 'none' && [a,b].every(x => x.stopped && x.version === 2),
        '清退前不移除定义');
      await expect(name).toHaveValue(field.name);
      await button(drawer, '删除字段').click();
      await expect(dialog(manager)).toContainText(field.name);
      await button(dialog(manager), '确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    }
    const save = button(drawer, '发布页面');
    await expect(save).toBeEnabled();
    guard();
    if (!apply) return;
    const [result] = await Promise.all([read(manager, layout), submit(step, { revision, operation: step }, save)]);
    revision++;
    checkLayout(result.page, revision);
    if (step === 'add') fieldCode = result.page.fields[0].code;
    await expect(save).toBeEnabled();
    await enter(manager);
    await verified(step, { empty: step === 'remove' });
    await manager.goto('about:blank');
  }

  const row = (list: Locator, id: string) => list.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');
  async function selectSingle(list: Locator, id: string) {
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(1);
    const box = row(list, id).locator('.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(list.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
    await expect(box).toBeChecked();
  }

  async function openSupplier(x: Entry) {
    const main = await enter(viewer, x);
    progress = 'open-' + x.key + '-' + rights;
    const code = row(main, x.id).getByText(x.code, { exact: true });
    const [detail] = await Promise.all([read(viewer, supplier + '/' + x.id), code.click()]);
    checkRow(x, detail, false);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('tab', { name: '供应商地址', exact: true })).toBeVisible();
    if (rights === 'full') await expect(cell()).toHaveValue(x.version ? '' : x.text);
    else {
      await expect(cell()).toHaveCount(0);
      await expect(panel).not.toContainText(field.name);
    }
    guard();
  }

  async function saveSupplier(x: Entry, clear: boolean) {
    const step = clear ? x === a ? 'clear-a' : 'clear-b' : x === a ? 'supplier-a' : 'supplier-b';
    if (clear) {
      await openSupplier(x);
      check(!x.version && x.row && !x.stopped, '仅允许清空本批启用记录');
      await cell().clear();
    } else {
      const main = await enter(viewer, x);
      await button(main, '新建').click();
      await panel.getByPlaceholder('留空由系统自动生成 PS 编码').fill(x.code);
      await panel.getByPlaceholder('请输入供应商名称').fill(x.name);
      await cell().fill(x.text);
    }
    const body = clear ? { id: x.id, version: 0, revision: 1, values: { [fieldCode]: [] } }
      : { code: x.code, name: x.name, supplierType: 1, extensions: { [fieldCode]: [x.text] } };
    const [detail] = await Promise.all([
      viewer.waitForResponse(r => r.request().method() === 'GET' && !!x.id && new URL(r.url()).pathname === supplier + '/' + x.id).then(data),
      submit(step, body, button(panel.locator('.supplier-form-footer'), '保存')),
    ]);
    checkRow(x, detail, false);
    await expect(cell()).toHaveValue(clear ? '' : x.text);
    await viewer.waitForLoadState('networkidle');
    await openSupplier(x);
    await verified(step, { version: x.version, cleared: clear });
  }

  async function addresses(x: Entry) {
    await openSupplier(x);
    const [result] = await Promise.all([
      read(viewer, child + '/page'), panel.getByRole('tab', { name: '供应商地址', exact: true }).click(),
    ]);
    await expect(embedded).toBeVisible();
    check(result.list.length === Number(!!x.row), '未读到本供方的地址列表');
    if (x.row) await expect(row(embedded, x.row)).toContainText(addressName);
    return result.list[0];
  }

  const control = (field: string) => addressPanel.locator('[data-change-field="' + field + '"]')
    .locator('input:visible,textarea:visible');
  async function confirmParent(x: Entry) {
    await expect(control('supplierId')).toBeDisabled();
    await expect(control('supplierId')).toHaveValue(x.name);
  }

  async function projection(x: Entry, visible: boolean) {
    await addresses(x);
    progress = 'reference-' + x.key + '-' + rights;
    await selectSingle(embedded, x.row);
    const n = seen.length;
    const [detail] = await Promise.all([read(viewer, child + '/' + x.row), button(embedded, '详情').click()]);
    checkRow(x, detail, true);
    await confirmParent(x);
    await expect(control('name')).toHaveValue(addressName);
    await expect(control('linkAddress')).toHaveValue(x.address);
    const values = addressPanel.locator('[data-change-field="supplierId"] .source-values.inline');
    if (visible) {
      await expect(values.locator('.source-label')).toHaveText('供应商·' + field.name);
      await expect(values.locator('.source-text')).toHaveText(x.text);
      check(seen.slice(n).some(entry => entry.id === x.id && entry.value === x.text), '未取得基于当前父键的真实详情引用');
    } else {
      await viewer.waitForLoadState('networkidle');
      await expect(values).toHaveCount(0);
      for (const value of [field.name, a.text, b.text]) await expect(addressPanel).not.toContainText(value);
      check(seen.length === n, '撤权后引用未隐藏');
    }
    guard();
  }

  async function createAddress(x: Entry) {
    const step = x === a ? 'address-a' : 'address-b';
    await addresses(x);
    await button(embedded, '新建').click();
    await confirmParent(x);
    await control('name').fill(addressName);
    await control('linkAddress').fill(x.address);
    await submit(step, { supplierId: x.id, name: addressName, linkAddress: x.address },
      addressPanel.locator('[data-design-button="保存"]'));
    await expect(row(embedded, x.row)).toContainText(addressName);
    await viewer.waitForLoadState('networkidle');
    await projection(x, true);
    await verified(step, { projected: true, routeProof: true, parents: [x.key] });
  }

  async function stopAddress(x: Entry) {
    const step = x === a ? 'disable-address-a' : 'disable-address-b';
    await addresses(x);
    await selectSingle(embedded, x.row);
    await button(embedded, '停用').click();
    await expect(dialog(viewer)).toContainText('确认停用 1 条记录？');
    await submit(step, { id: x.row, version: 0, disabledFlag: true }, button(dialog(viewer), '停用'));
    await dialog(viewer).waitFor({ state: 'hidden' });
    await viewer.waitForLoadState('networkidle');
    checkRow(x, await addresses(x), true);
    check(x.stopped, '地址未停用');
    await verified(step, { disabled: true, version: 1 });
  }

  async function stopSupplier(x: Entry) {
    const step = x === a ? 'disable-supplier-a' : 'disable-supplier-b';
    check(x.stopped && x.version === 1, '先清空动态值和停用地址');
    const main = await enter(viewer, x);
    await selectSingle(main, x.id);
    await button(main, '停用').click();
    await expect(dialog(viewer)).toContainText('确认停用选中的 1 条供应商档案？');
    await submit(step, { targets: [{ id: x.id, version: 1, extensionVersion: 0 }], status: 0 }, button(dialog(viewer), '确定'));
    await dialog(viewer).waitFor({ state: 'hidden' });
    await viewer.waitForLoadState('networkidle');
    await enter(viewer, x);
    check(Number(x.version) === 2, '供方未停用');
    await verified(step, { disabled: true, version: x.version });
  }

  try {
    await routes(ctx);
    await routes(ordinary);
    check(!(await open()).length, '角色已占用');
    await newMember(true);
    if (apply) {
      check(!existsSync(path.join(runDir, 'add-sent.json')), '禁止重放');
      mkdirSync(runDir, { recursive: true });
      mkdirSync(archive);
    }
    await design('add');
    if (!apply) {
      check(!sent && !locked, '预检存在写入或越界读取');
      note('precheck', { batch, unique: true, parentDraft: true, sent });
      return;
    }
    await createRole();
    resolveMenus();
    await setFields('begin-fields');
    await menu('begin-menu');
    await login();
    for (const x of [a,b]) {
      await saveSupplier(x, false);
      await createAddress(x);
    }
    await setFields('revoke');
    await setFields('restore');
    for (const x of [a,b]) await saveSupplier(x, true);
    for (const x of [b,a]) await stopAddress(x);
    for (const x of [b,a]) await stopSupplier(x);
    await logout();
    await menu('retire-menu');
    await setFields('retire-fields');
    await retireMember();
    await design('remove');
    guard();
    check(sent === steps.length && !awaitingRead && !signedIn && disabled && detached && revision === 2 &&
      [a,b].every(x => x.version === 2 && x.stopped), '操作、证据或清退不完整');
    note('completed', { ...own(), userId, roleId, fieldCode, sent, revision, disabled: true, detached: true });
  } catch (error) {
    const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/supplier-key\.spec\.ts:(\d+):\d+/g)]
      .slice(0, 4).map(match => match[1]) : [];
    // 清退与所有发布均依赖逐笔回读。未知状态由独立见证核实，禁止自动补发或跳过前置。
    note('interrupted', { batch, progress, lines, sent, locked, pending: pending?.step, awaitingRead, signedIn, disabled,
      detached, ...own(), roleId, userId, fieldCode, revision });
    throw Error('停止后续动作，按本批见证核账再清退，禁止重放。阶段 ' + progress);
  } finally {
    initial = '';
    await Promise.all([ordinary.close(), ctx.close()]);
  }
});
