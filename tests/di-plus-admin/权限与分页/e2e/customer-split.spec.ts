import { test, expect, type BrowserContext, type Page, type Locator, type Response, type Request } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const roles = '/admin/role';
const fields = roles + '/field-permissions';
const roleList = roles + '/list';
const users = '/admin/user';
const userPage = users + '/page';

const batch = 'DEMO-CS-0102A';
const resource = '/admin/customer';
const layout = '/admin/system/pageDesign/customer';
const workspace = '/admin/pageFields/customer';
const customer = { code: batch + '-C', name: '晨岸织物商行0102A' };
const address = '晨岸路八号二号库房';
const H1 = '东区集货', H2 = '西区集货', L1 = '一号交接口', L2 = '二号交接口';
const headField = { name: '交付区0102A', anchor: 'record', kind: 'TEXT', searchable: true,
  inList: true, active: true, required: false, serverValidate: true };
const lineField = { ...headField, name: '交接点0102A', anchor: 'rows.addresses' };
const writes = {
  'add-head': ['PUT', layout], 'add-line': ['PUT', layout], 'create-role': ['POST', roles], 'create-viewer': ['POST', users],
  'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'], login: ['POST', '/admin/login'],
  'create-customer': ['POST', resource], 'head-fields': ['PUT', fields], 'edit-head': ['PUT', workspace + '/values'],
  'line-fields': ['PUT', fields], 'edit-line': ['PUT', resource], 'both-fields': ['PUT', fields], clear: ['PUT', resource],
  logout: ['DELETE', '/admin/login'], 'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
  'remove-line': ['PUT', layout], 'remove-head': ['PUT', layout], 'disable-customer': ['PUT', resource + '/status'],
} as const;
type Step = keyof typeof writes;
type State = 'none' | 'create' | 'head' | 'line' | 'both';
type Key = { resourceCode: string; fieldCode: string };
const grants = { query: '649', create: '650', update: '651' };
const menuIds = ['563', '648', ...Object.values(grants)];
const commands = Object.keys(grants).map(k => 'customer:archive:' + k);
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
function receipt(file: string) {
  const stat = lstatSync(file);
  check(stat.isFile() && stat.nlink === 1, '回执来源异常');
  return JSON.parse(readFileSync(file, 'utf8'));
}

// 只在首办的专属运行目录保留当前阶段所需材料。明文不进入命令行、见证或输出。
function protectedText(input: string, protect: boolean) {
  const command = '$s=[Console]::In.ReadToEnd();' + (protect ?
    '[Console]::Write((ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)))' :
    '[Console]::Write([System.Net.NetworkCredential]::new("",(ConvertTo-SecureString $s)).Password)');
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { input, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1_000_000 });
  check(result.status === 0 && !result.stderr && result.stdout.trim(), '同用户保护存储不可用');
  return result.stdout;
}

function witnessKey(table: string, id: string) {
  return createHash('sha256').update(JSON.stringify([table, ['id'], [['integer', id]]])).digest('hex').toUpperCase();
}

const steps = Object.keys(writes) as Step[];
const publications: Step[] = ['add-head', 'add-line', 'remove-line', 'remove-head'];
const business: Step[] = ['create-customer', 'edit-head', 'edit-line', 'clear', 'disable-customer'];

function phaseState(index: number) {
  const done = (step: Step) => steps.indexOf(step) <= index;
  const rights: State = !done('begin-fields') || done('retire-fields') ? 'none' : done('both-fields') ? 'both'
    : done('line-fields') ? 'line' : done('head-fields') ? 'head' : 'create';
  return { revision: 3 + publications.filter(done).length, version: business.filter(done).length - 1, rights,
    created: done('create-viewer'), disabled: done('disable-viewer'), detached: done('unbind-viewer'),
    signedIn: done('login') && !done('logout') };
}

test('CS-201 客户主表与收货地址动态字段分开授权新增及修改', async ({ browser }, info) => {
  test.setTimeout(2_300_000);
  check(info.retry === 0 && info.project.repeatEach === 1 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');

  const apply = process.env.DI_ROLE_APPLY === batch;
  const archive = path.resolve(__dirname, '../../../../../output/playwright/customer-0102-55', batch);
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  const resume = process.env.DI_CS_RESUME as Step | undefined;
  const temp = path.resolve(__dirname, '../temp');
  check(process.env.DI_ROLE_BATCH === batch && process.env.BASE_URL === site && process.env.TEST_RUN_DIR &&
    path.dirname(runDir) === temp && /^attempt-[\w.+-]+$/.test(path.basename(runDir)) &&
    !process.env.DEBUG && !process.env.PWDEBUG && existsSync(archive) === !!resume &&
    (apply ? !process.env.DI_CS_PRECHECK && process.env.DI_ROLE_WITNESS_DIR === archive && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' :
      !resume && !process.env.DI_ROLE_APPLY && process.env.DI_CS_PRECHECK === batch), '只接受本批显式预检或独立见证的实办');
  check(lstatSync(path.dirname(archive)).isDirectory(), '见证目录不得为链接');
  const before = receipt(path.join(path.dirname(archive), 'before.json'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === 3 &&
    before.tlsPinned && before.activeDemo === 0 && before.automationEmpty === true && before.collisionCount === 0 &&
    before.activeHooks === 0 && before.queued === 0, '客户分权预检不通过');
  const username = batch + '-U', realName = '林涧', phone = '19900001012';
  const payload = { roleName: '客户分权岗0102A', roleCode: batch, remark: '客户分权 ' + batch };
  let customerId = '', addressId = '', headCode = '', lineCode = '', revision = 3, version = -1, rights: State = 'none';
  let roleId = '', userId = '', departmentId = '', departmentName = '', identity = '', initial = '';
  let sent = 0, locked = false, created = false, disabled = false, detached = false, signedIn = false;
  let progress = 'preflight', pending: Write | undefined, awaitingRead: Step | undefined;
  const recovery = process.env.DI_CS_RECOVERY_DIR || runDir;
  const start = path.join(recovery, 'cs-start.dpapi'), session = path.join(recovery, 'cs-session.dpapi');
  const marker = (step: Step, phase: string) => path.join(archive, step + '-' + phase + '.json');
  const dbFile = (step: Step) => path.join(path.dirname(archive), 'db-' + step + '.json');
  const snapshot = () => ({ revision, version, rights, created, disabled, detached, signedIn });
  const own = () => ({ roleId, userId, customerId, addressId, headCode, lineCode });
  function protect(file: string, content: object) {
    const value = Buffer.from(JSON.stringify({ batch, site, roleId, ...content })).toString('base64');
    const cipher = protectedText(value, true);
    check(protectedText(cipher, false) === value, '保护材料回读失败');
    writeFileSync(file, cipher, { flag: 'wx' });
  }
  function restoreProtected(file: string) {
    const stat = lstatSync(file);
    check(stat.isFile() && stat.nlink === 1, '本批恢复材料不可用');
    const value = protectedText(readFileSync(file, 'utf8'), false);
    const record = JSON.parse(Buffer.from(value, 'base64').toString());
    check(record.batch === batch && record.site === site && record.roleId === roleId, '恢复材料归属不符');
    return record;
  }

  // 仅接续显式指定的最后一笔已核实操作。任何孤立回执、失败或证据缺口都要求先独立查账。
  const pendingRead = process.env.DI_CS_READ_ACK;
  function resumePrefix() {
    check(!pendingRead || (resume === 'login' && pendingRead === 'create-customer'), '仅允许独立核库确认过的客户创建回读');
    const count = resume ? steps.indexOf(resume) + 1 : 0;
    if (resume) {
      check(count > 0 && count < steps.length && lstatSync(archive).isDirectory() && recovery !== runDir &&
        path.dirname(recovery) === temp && /^attempt-[\w.+-]+$/.test(path.basename(recovery)) && lstatSync(recovery).isDirectory() &&
        isDeepStrictEqual(receipt(path.join(recovery, 'add-head-sent.json')), receipt(marker('add-head', 'sent'))),
      '接续必须使用本批首办目录及最后一笔已核实步骤');
    } else check(!process.env.DI_CS_RECOVERY_DIR && !existsSync(start) && !existsSync(session), '首办不得复用恢复材料');

    const names = ['headCode','lineCode','roleId','userId','customerId','addressId'] as const;
    const starts: Step[] = ['add-head','add-line','create-role','create-viewer','create-customer','create-customer'];
    const ids = new Map<string,string>();
    let lastTime = 0;
    for (const [index, step] of steps.entries()) {
      const phases = ['sent', 'ack', 'read', 'checkpoint'];
      check(phases.every(phase => !existsSync(path.join(runDir, step + '-' + phase + '.json'))), '本轮目录已有回执');
      if (index === count && step === pendingRead) {
        const dispatch = receipt(marker(step, 'sent')), ack = receipt(marker(step, 'ack'));
        check(step === 'create-customer' && !customerId && !addressId && validId(ack.customerId) &&
          dispatch.phase === 'sent' && dispatch.method === 'POST' && dispatch.path === resource &&
          ack.phase === 'ack' && ack.status === 200 && ack.code === 0 &&
          Date.parse(dispatch.at) >= lastTime && Date.parse(ack.at) >= Date.parse(dispatch.at) &&
          !existsSync(marker(step, 'read')) && !existsSync(marker(step, 'checkpoint')) && !existsSync(dbFile(step)) &&
          [dispatch, ack].every(d => d.step === step && d.batch === batch && d.revision === revision && d.userId === userId &&
            d.roleId === roleId && d.headCode === headCode && d.lineCode === lineCode && d.addressId === '' &&
            isDeepStrictEqual(d, receipt(path.join(recovery, step + '-' + d.phase + '.json')))) &&
          dispatch.customerId === '' && dispatch.version === -1 && ack.version === 0, '创建回执不全或已回读');
        customerId = ack.customerId;
        version = 0;
        awaitingRead = step;
        sent++;
        continue;
      }
      if (index >= count) {
        check(phases.every(phase => !existsSync(marker(step, phase)) && !existsSync(marker(step, phase) + '.tmp')) &&
          !existsSync(dbFile(step)), '后续步骤已有在途或落地证据，禁止重放');
        continue;
      }
      const [sentDoc, ack, result, witness] = phases.map(phase => receipt(marker(step, phase)));
      const db = receipt(dbFile(step));
      const state = phaseState(index);
      check([sentDoc, ack, result, witness, db].every(doc => doc.batch === batch && doc.step === step)
        && sentDoc.phase === 'sent' && sentDoc.method === writes[step][0] && sentDoc.path === writes[step][1]
        && ack.phase === 'ack' && ack.status === 200 && ack.code === 0 && result.phase === 'read' && result.verified === true
        && witness.verified === true && db.actorMatches === true && db.readOnly === true
        && db.disabled === state.disabled && db.bound === (state.created && !state.detached)
        && db.revision === state.revision && result.revision === state.revision
        && db.version === state.version && result.version === state.version
        && db.values === (state.version >= 0 && state.version < 3 ? 2 : 0)
        && isDeepStrictEqual(result.state, state), '历史应答、回读、核库或阶段不符');
      for (const time of [sentDoc.at, ack.at, result.at, db.observedAt]) {
        check(typeof time === 'string' && Date.parse(time) >= lastTime, '历史回执时间线不符');
        lastTime = Date.parse(time);
      }
      for (const [i, name] of names.entries()) {
        const id = result[name];
        const expected = i < 2 ? /^ext_[1-9]\d{15,18}$/.test(id) : validId(id);
        check(index >= steps.indexOf(starts[i]) ? expected && (!ids.has(name) || ids.get(name) === id) : id === '',
          '接续资源编号与阶段不符');
        if (id) ids.set(name, id);
      }
      check(new Set(ids.values()).size === ids.size && [sentDoc,ack].every(doc => names.every(name =>
        doc[name] === '' || doc[name] === result[name])), '历史主键重复或发生变化');
      for (const [table, id] of [['role', result.roleId], ['user', result.userId], ['customer_archive', result.customerId]]) {
        check(isDeepStrictEqual(db.keys[table], id ? [witnessKey(table, id)] : undefined), '独立核库的主键归属不符');
      }
      check(db.addressKey === (result.addressId ? witnessKey('customer_address', result.addressId) : ''), '地址主键归属不符');
      if (step === 'logout') check(result.loggedOut === true, '缺少退出回读');
      if (step === 'begin-menu') check(sameSet(result.menuIds, menuIds), '历史菜单越界');
      ({ roleId, userId, customerId, addressId, headCode, lineCode } = result);
      ({ revision, version, rights, created, disabled, detached, signedIn } = state);
      sent++;
    }
  }
  resumePrefix();
  let storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  if (created && sent <= steps.indexOf('login')) {
    initial = restoreProtected(start).initial;
    check(typeof initial === 'string' && initial.length > 5 && !existsSync(session), '临时登录材料阶段错误');
  } else if (signedIn) {
    const saved = restoreProtected(session);
    check(saved.userId === userId && !existsSync(start) && saved.storageState.cookies.length === 0 &&
      saved.storageState.origins.length === 1 && saved.storageState.origins[0].origin === site, '普通会话不属于本批');
    storageState = saved.storageState;
  } else check(!existsSync(start) && !existsSync(session), '当前阶段不得残留登录材料');
  const ctx = await admin(browser, 1366);
  const ordinary = await browser.newContext({ acceptDownloads: false, storageState, serviceWorkers: 'block',
    locale: 'zh-CN', viewport: { width: 1366, height: 900 } });
  await ordinary.routeWebSocket('**/*', socket => socket.close());
  const page = await ctx.newPage(), manager = await ctx.newPage(), viewer = await ordinary.newPage();
  const detail = () => resource + '/' + customerId;
  const customerList = (p: Page) => p.locator('.customer-archive-page:visible');
  const panel = (p: Page) => p.locator('section.record-panel:visible').filter({ has: p.locator('.customer-form-footer') });
  const sheet = (p: Page) => panel(p).locator('.address-sheet:visible');
  const head = (p: Page) => panel(p).locator('.inline-item[data-field="' + headCode + '"] input:visible');
  const line = (p: Page) => sheet(p).locator('tbody input[aria-label="' + lineField.name + '"]:visible');
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const guard = () => check(!locked && !pending, '出现未准入请求或写入结果未明，停止后续操作');

  function evidence(key: string, facts: object) {
    const row = { batch, ...own(), revision, version, at: new Date().toISOString(), ...facts };
    for (const dir of [runDir, archive]) {
      check(apply && lstatSync(dir).isDirectory(), '证据目录未确认');
      const file = path.join(dir, key + '.json');
      check(!existsSync(file), '已有同名回执，禁止重放');
      writeFileSync(file + '.tmp', JSON.stringify(row) + '\n', { flag: 'wx' });
      renameSync(file + '.tmp', file);
    }
    note(key, { ...row, actor: /^(login|logout|create-customer|edit-|clear)/.test(key) ? '专属普通成员' : '原开发库测试管理员' });
  }

  async function verified(step: Step, facts: object = {}) {
    guard();
    check(awaitingRead === step, '回读顺序错位');
    check(steps[sent - 1] === step && isDeepStrictEqual(snapshot(), phaseState(sent - 1)), '回读状态与阶段不符');
    if (step === 'logout') {
      check(restoreProtected(session).userId === userId, '会话材料非本批');
      unlinkSync(session);
    }
    evidence(step + '-read', { step, phase: 'read', verified: true, ...facts, state: snapshot() });
    const file = path.join(archive, step + '-checkpoint.json');
    await expect.poll(() => existsSync(file), { timeout: 80_000 }).toBe(true);
    const witness = receipt(file);
    check(witness.step === step && witness.batch === batch && witness.verified === true, '独立见证失败');
    awaitingRead = undefined;
  }


  function checkLayout(doc: any, rev: number, submitting = false) {
    const effective = rev + Number(submitting);
    const drop = !submitting ? [] : effective === 6 ? [lineCode] : effective === 7 ? [headCode] : [];
    check(doc.revision === rev && Array.isArray(doc.fields) && isDeepStrictEqual(doc.actions, []) && noAppearance(doc.appearance)
      && Object.keys(doc).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k))
      && isDeepStrictEqual(doc.removed ?? [], drop), '布局或移除范围不符');
    const wanted = effective === 5 ? [headField, lineField] : effective === 4 || effective === 6 ? [headField] : [];
    check(rev >= 3 && effective <= 7 && doc.fields.length === wanted.length, '客户定义数量不符');
    for (const field of wanted) {
      const rows = doc.fields.filter((item: any) => item.anchor === field.anchor);
      check(rows.length === 1, '字段归属错误');
      const { code, dictionary, rule, ...attrs } = rows[0];
      const head = field === headField;
      const assigned = head ? headCode : lineCode;
      const adding = submitting && effective === (head ? 4 : 5);
      check(!dictionary && !rule && isDeepStrictEqual(attrs, field) &&
        (adding ? !code : /^ext_[1-9]\d{15,18}$/.test(code) && (!assigned || code === assigned)) &&
        (!code || code !== (head ? lineCode : headCode)), '仅允许本批客户和地址的两个可选字段');
    }
  }

  function checkCustomer(row: any, full = false) {
    check(validId(customerId) && row.id === customerId && row.name === customer.name && row.code === customer.code &&
      row.checkState === 0 && row.version === version && row.status === Number(version < 4), '客户主键、版本或状态不符');
    if (!full) return;
    const line = row.addresses?.[0];
    const expected = version < 3 ? { [lineCode]: [version === 2 ? L2 : L1] } : {};
    check(row.addresses?.length === 1 && validId(line.id) && (!addressId || addressId === line.id) &&
      ![identity, userId, roleId, customerId].includes(line.id) && line.shippingAddress === address && !line.preferred &&
      isDeepStrictEqual(line.rowExtensions ?? {}, expected), '地址行、动态值或归属变化');
    addressId = line.id;
  }

  function normalizeBody(step: Step, body: any) {
    if (writes[step][1] === roles + '/menu') {
      for (const key of ['beforeMenuIdList', 'menuIdList']) {
        check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
        body[key] = body[key].map(String).sort();
      }
    }
    if (writes[step][1] === fields) body.changes.sort((a: {resourceCode: string; fieldCode: string}, b: typeof a) =>
      a.resourceCode.localeCompare(b.resourceCode) || a.fieldCode.localeCompare(b.fieldCode));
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

  function validateWrite(request: Request, at: Page) {
    const ticket = pending;
    check(apply && !locked && ticket && !ticket.sent && !awaitingRead &&
      request.method() === ticket.method && new URL(request.url()).pathname === ticket.path &&
      request.headers().origin === site && ticket.step === steps[sent], '不在本次操作计划内');
    const step = ticket.step;
    check(at === (['login', 'logout', 'create-customer', 'edit-head', 'edit-line', 'clear'].includes(step) ? viewer :
      [layout, resource + '/status'].includes(ticket.path)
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
        const writeVersion = { 'create-customer': -1, 'edit-head': 0, 'edit-line': 1, clear: 2 } as const;
        if (step in writeVersion) {
          check(signedIn && version === writeVersion[step as keyof typeof writeVersion] && revision === 5 &&
            rights === ['create', 'head', 'line', 'both'][version + 1], '客户单据与分权阶段不符');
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
        const feedback = at !== viewer && path === '/admin/support/feedback/page';
        if (at !== page && (method === 'GET' || method === 'OPTIONS') &&
          /^\/admin\/(?:[^?]*\/(?:options|selectOptions)|department\/tree|user\/page|product\/brand\/page|basic\/warehouse\/tree|pageFields\/productBrand\/references)$/.test(path)) {
          note('blocked-options', { actor: at === viewer ? '专属普通成员' : '管理员', path, sent: false });
          return await route.abort('blockedbyclient');
        }
        if (method === 'OPTIONS' && (support || role || docs || feedback || path === pending?.path)) return await route.continue();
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
            check(customerId && q.size === 2 && q.get('ids') === customerId && ['1', '150'].includes(q.get('size') ?? ''), '只能读取本客户扩展字段');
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
        check(!url.search && method !== 'GET', '未授权访问');
        validateWrite(request, at);
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25_000 });
        try {
          check(response.status() === 200, '操作返回异常');
          // 客户提交一返回，列表和详情就会并发回读。先从真回包绑定唯一新主键，再将回包交给界面。
          if (path === resource && method === 'POST') {
            const result = await response.json();
            check(pending?.step === 'create-customer' && !customerId && result.code === 0 &&
              validId(result.data) && result.data !== identity, '客户创建回执不符');
            check(![roleId, userId].includes(result.data) && version === -1, '客户标识已存在');
            customerId = result.data;
            version = 0;
          } else if (path === users && method === 'POST') {
            const result = await response.json();
            check(pending?.step === 'create-viewer' && pending.sent === request && !created && result.code === 0 &&
              typeof result.data === 'string' && result.data.length > 5, '新建成员未确认');
            protect(start, { initial: result.data });
            initial = result.data;
          } else if ([resource, workspace + '/values', resource + '/status'].includes(path)) {
            const result = await response.json();
            check(pending?.sent === request && result.code === 0 &&
              pending.step === ['edit-head', 'edit-line', 'clear', 'disable-customer'][version], '客户保存未确认');
            version++;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        const lines = error instanceof Error ? Array.from((error.stack ?? '').matchAll(/customer-split\.spec\.ts:(\d+):/g), m => m[1]) : [];
        locked = true;
        note('deny', { batch, method, lines, path: url.origin === api ? path.replace(/\d{6,}/g, ':id').slice(0, 80) : '非接口资源', type: request.resourceType() });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });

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

  async function submit(step: Step, body: object, action: Locator) {
    guard();
    const [method, path] = writes[step];
    const at = action.page();
    check(apply && identity && steps[sent] === step && !awaitingRead, '写入次序不符');
    if (at === page && roleId && step !== 'create-viewer') await expect(current).toHaveText(payload.roleName);
    progress = step;
    note(step + '-intent', { method, path, batch, ...own(), revision, version,
      actor: at === viewer ? '专属普通成员' : '管理员', ...(step === 'create-viewer' ? { department: '管理员所属部门' } : { body }) });
    const ticket: Write = { step, method, path, body };
    pending = ticket;
    const [response] = await Promise.all([at.waitForResponse(r => r.request() === ticket.sent), action.click()]);
    const result = await data(response);

    if (step === 'create-customer') check(validId(result) && result === customerId, '本批客户新主键不符');
    if (step === 'create-role') {
      check(validId(result) && result !== identity, '未取得本批角色主键');
      roleId = result;
    }
    if (step === 'create-viewer') {
      check(initial && result === initial, '浏览器创建应答与保护材料不符');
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

  function fieldPlan(state: State) {
    const enabled = state !== 'none';
    const plan = (resourceCode: string, fieldCode: string, edit: boolean, view = enabled) =>
      ({ resourceCode, fieldCode, canView: view, canEdit: view && edit });
    return [
      ...['code','name','addresses'].map(key => plan('customer', key, true)),
      ...['shippingAddress','status','checkState'].map(key => plan('customer', key, false)),
      ...['addresses','shippingAddress'].map(key => plan('customerCreate', key, true)),
      plan('customer', headCode, state === 'head' || state === 'both'),
      plan('customer', lineCode, state === 'line' || state === 'both'),
      ...[headCode,lineCode].map(code => plan('customer', code + '_new', true, state === 'create')),
    ];
  }
  const keyOf = (entry: Key) => entry.resourceCode + '.' + entry.fieldCode;
  function verifyFields(data: Permissions, state: State) {
    check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段角色不符');
    const expected = fieldPlan(state);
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

  async function disableMember() {
    await verifyMember(false);
    await selectRow(tab);
    await button(tab, '禁用').click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    check((await dialog.innerText()).includes('禁用账号') && (await dialog.innerText()).includes(realName), '停用确认对象不符');
    await submit('disable-viewer', { id: userId }, button(dialog, '禁用'));
    await dialog.waitFor({ state: 'hidden' });
    await verifyMember(true);
    await verified('disable-viewer', { disabled: true, bound: true });
  }

  async function unbindMember() {
    check(disabled && !detached, '仅可解绑已停用且仍有角色关系的本批成员');
    await verifyMember(true);
    const dialog = page.locator('.ant-modal-confirm:visible');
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
  }

  type FieldStep = 'begin-fields' | 'head-fields' | 'line-fields' | 'both-fields' | 'retire-fields';
  async function setFields(step: FieldStep) {
    progress = step + '-form';
    const next = phaseState(steps.indexOf(step)).rights;
    if (signedIn) await viewer.goto('about:blank');
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), rights);
    const previous = fieldPlan(rights);
    const expected = fieldPlan(next);
    const changes = [];
    for (const item of next === 'none' ? [...expected].reverse() : expected) {
      const { resourceCode, fieldCode } = item;
      const prior = previous.find(row => keyOf(row) === keyOf(item))!;
      const before = { canView: prior.canView, canEdit: prior.canEdit };
      const after = { canView: item.canView, canEdit: item.canEdit };
      if (isDeepStrictEqual(before, after)) continue;
      const create = fieldCode.endsWith('_new');
      const base = create ? fieldCode.slice(0, -4) : fieldCode;
      await tab.getByPlaceholder('搜索模块、字段或编码').fill(resourceCode + ' ' + base);
      const actions = create ? ['create'] : after.canView ? ['view', 'edit'] : ['edit', 'view'];
      for (const action of actions) {
        if (action === 'edit' && before.canEdit === after.canEdit) continue;
        const target = action === 'view' ? after.canView : after.canEdit;
        const box = tab.locator('[data-resource="' + resourceCode + '"][data-field="' + base + '"][data-action="' + action + '"]');
        const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
        if (await input.isChecked() !== target) await box.click();
        await expect(input).toBeChecked({ checked: target });
      }
      changes.push({ resourceCode, fieldCode, before, after });
    }
    const save = button(tab, '保存');
    verifyFields(await submit(step, { roleId, changes }, save), next);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), next);
    rights = next;
    if (signedIn) {
      if (step === 'head-fields') await newDraftDenied();
      await openDetail();
    }
    await verified(step, { fields: expected.filter(f => f.canView).map(keyOf),
      edit: expected.filter(f => f.canEdit).map(keyOf), ...(signedIn ? controlFacts() : {}),
      ...(step === 'head-fields' ? { createDenied: true, draftDiscarded: true } : {}) });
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

    const expected = fieldPlan(rights).filter(f => f.canView);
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
    // 登录应答与会话状态已确认。后续客户的界面核验若被中断，不重复登录。
    const { origins } = await viewer.context().storageState();
    const origin = origins.find(o => o.origin === site);
    check(origin && origin.localStorage.some(item => item.name.endsWith(':user_token') && item.value), '普通会话未建立');
    protect(session, { userId, storageState: { cookies: [], origins: [origin] } });
    check(restoreProtected(start).initial, '初始材料非本批');
    unlinkSync(start);
    await enter(viewer);
    await verified('login', { administrator: false, menuIds, fields: fieldPlan(rights).filter(f => f.canView).map(keyOf) });
  }

  async function logout() {
    await viewer.bringToFront();
    check(signedIn, '普通身份已失效');
    if (await panel(viewer).count()) {
      await button(panel(viewer).locator('.customer-form-footer'), '取消').click();
      await expect(panel(viewer)).toHaveCount(0);
    }
    await viewer.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await submit('logout', {}, viewer.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }));
    await viewer.waitForURL(url => url.hash.startsWith('#/login'));
    await viewer.getByPlaceholder('请输入用户名').waitFor();
    await verified('logout', { loggedOut: true });
    await viewer.close();
  }

  const headValue = () => version === 0 ? H1 : version === 1 || version === 2 ? H2 : '';
  const lineValue = () => version === 0 || version === 1 ? L1 : version === 2 ? L2 : '';
  const controlFacts = () => ({ headValue: headValue(), lineValue: lineValue(),
    headEditable: rights === 'head' || rights === 'both', lineEditable: rights === 'line' || rights === 'both' });
  const save = (p: Page) => button(panel(p).locator('.customer-form-footer'), '保存');

  async function enter(p: Page) {
    guard();
    progress = (p === viewer ? 'viewer' : 'manager') + '-catalog-' + revision;
    await p.goto('about:blank');
    const [user, rows, schema] = await Promise.all([
      read(p, '/admin/login'), read(p, resource + '/page'), read(p, workspace + '/extensions'),
      p.goto(site + '/#/business/customer/list', { waitUntil: 'domcontentloaded' }),
    ]);
    if (p === viewer) viewerIdentity(user);
    else check(user.administratorFlag && user.id === identity && user.departmentId === departmentId, '管理员身份不符');
    const definitions = [
      ...(revision >= 4 && revision <= 6 ? [{ field: headField, code: headCode, edit: controlFacts().headEditable }] : []),
      ...(revision === 5 ? [{ field: lineField, code: lineCode, edit: controlFacts().lineEditable }] : []),
    ];
    check(schema.revision === revision && schema.fields.length === definitions.length, '客户布局版本或动态字段数不符');
    for (const d of definitions) {
      const match = schema.fields.find((f: any) => f.field.code === d.code);
      check(match && match.edit === (p === manager || d.edit) && match.create === (p === manager || rights === 'create') &&
        Object.entries(d.field).every(([k,v]) => match.field[k] === v), '客户动态字段的新增或修改权限不符');
    }
    check(rows.list.length === Number(!!customerId), '客户唯一性未确认');
    const code = customerList(p).getByPlaceholder('客户编码', { exact: true });
    await code.fill(customer.code);
    const [explicit] = await Promise.all([read(p, resource + '/page'), code.press('Enter')]);
    check(explicit.list.length === Number(!!customerId), '客户复查失败');
    if (!customerId) return;
    const row = explicit.list[0];
    checkCustomer(row);
    check(row.version === version && row.status === Number(version < 4), '客户状态或版本不符');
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

  async function newPanel(p: Page) {
    await enter(p);
    await button(customerList(p), '新建').click();
    await expect(panel(p)).toHaveAttribute('aria-label', '新建客户档案');
    await expect(save(p)).toBeEnabled();
  }

  async function design(step: 'add-head' | 'add-line' | 'remove-line' | 'remove-head') {
    const adding = step.startsWith('add-'), addressField = step.endsWith('-line');
    const field = addressField ? lineField : headField;
    if (!adding) check(disabled && detached && !signedIn && version === 3 && rights === 'none', '未清退前禁止撤栏');
    await newPanel(manager);
    progress = step + '-editor';
    if (addressField) await showSheet(manager);
    const launch = addressField ? button(sheet(manager), adding ? '新增列' : '列设置') :
      button(panel(manager).locator('.inline-fields:visible'), adding ? '＋ 新增字段' : '字段设置');
    const [original] = await Promise.all([read(manager, layout), launch.click()]);
    checkLayout(original.page, revision);
    check(original.usedFields?.length === 0, '客户设计字段尚有数据');
    const drawer = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
    const name = drawer.getByPlaceholder('例如 IP');
    if (adding) {
      await name.fill(field.name);
      await expect(drawer.getByRole('checkbox', { name: '允许筛选' })).toBeChecked();
      if (!addressField) await expect(drawer.getByRole('checkbox', { name: '列表显示' })).toBeChecked();
    } else {
      await expect(name).toHaveValue(field.name);
      await button(drawer, addressField ? '删除明细列' : '删除字段').click();
      const modal = manager.locator('.ant-modal-confirm:visible');
      await expect(modal).toContainText(field.name);
      await button(modal, '确认删除').click();
      await expect(drawer).toContainText('待删除 1 项');
    }
    const publish = button(drawer, '发布页面');
    await expect(publish).toBeEnabled();
    note(step + '-draft', { field, adding, revision });
    guard();
    if (!apply) return;
    const [result] = await Promise.all([read(manager, layout), submit(step, { revision, operation: step }, publish)]);
    revision++;
    checkLayout(result.page, revision);
    if (adding) {
      const code = result.page.fields.find((f: any) => f.anchor === field.anchor)?.code;
      check(/^ext_[1-9]\d{15,18}$/.test(code) && (!addressField || code !== headCode), '本批动态字段标识异常');
      if (addressField) lineCode = code;
      else headCode = code;
    }
    await expect(publish).toBeEnabled();
    await enter(manager);
    await manager.goto('about:blank');
    await verified(step, { empty: revision === 7, anchor: field.anchor, adding });
  }

  async function readControls() {
    const controls = controlFacts();
    await expect(panel(viewer)).toHaveAttribute('aria-label', '编辑客户档案 · ' + customer.name);
    await expect(save(viewer)).toBeEnabled();
    await panel(viewer).getByRole('tab', { name: '基本资料', exact: true }).click();
    await expect(panel(viewer).getByPlaceholder('请输入客户编码', { exact: true })).toHaveValue(customer.code);
    await expect(panel(viewer).getByPlaceholder('请输入客户名称（必填）')).toHaveValue(customer.name);
    await expect(head(viewer)).toHaveValue(controls.headValue);
    await expect(head(viewer)).toBeEnabled({ enabled: controls.headEditable });
    await showSheet(viewer);
    await expect(sheet(viewer).locator('tbody tr.ant-table-row:visible')).toHaveCount(1);
    await expect(sheet(viewer).locator('tbody')).toContainText(address);
    await expect(sheet(viewer).getByPlaceholder('请输入详细收货地址')).toHaveCount(0);
    await expect(button(sheet(viewer), '新增地址')).toHaveCount(0);
    await expect(line(viewer)).toHaveValue(controls.lineValue);
    await expect(line(viewer)).toBeEnabled({ enabled: controls.lineEditable });
    note('controls-' + rights + '-v' + version, { actor: '专属普通成员', customerId, addressId, ...controls });
  }

  async function openDetail() {
    await enter(viewer);
    progress = 'viewer-detail-' + rights + '-v' + version;
    const [row, value] = await Promise.all([
      read(viewer, detail()),
      viewer.waitForResponse(r => {
        const url = new URL(r.url());
        return r.request().method() === 'GET' && url.pathname === workspace + '/page' &&
          url.searchParams.get('ids') === customerId && url.searchParams.get('size') === '1';
      }).then(data),
      button(customerList(viewer), '详情').click(),
    ]);
    checkCustomer(row, true);
    const entry = value.rows?.[0];
    check(row.version === version && row.addresses[0].id === addressId && value.rows.length === 1 &&
      entry.id === customerId && entry.version === version && isDeepStrictEqual(entry.extensions ?? {}, headValue() ? { [headCode]: [headValue()] } : {})
      && isDeepStrictEqual(row.addresses[0].rowExtensions ?? {}, lineValue() ? { [lineCode]: [lineValue()] } : {}),
    '客户详情或扩展值未按原主子键、版本回读');
    await readControls();
  }

  async function newDraftDenied() {
    await newPanel(viewer);
    await expect(head(viewer)).toBeDisabled();
    await expect(head(viewer)).toHaveValue('');
    await showSheet(viewer);
    await button(sheet(viewer), '新增地址').click();
    await sheet(viewer).getByPlaceholder('请输入详细收货地址').fill(address);
    await expect(line(viewer)).toBeDisabled();
    await expect(line(viewer)).toHaveValue('');
    await button(panel(viewer).locator('.customer-form-footer'), '取消').click();
    await button(viewer.locator('body'), '不保存并关闭').click();
    await expect(panel(viewer)).toHaveCount(0);
    guard();
    note('create-denied', { actor: '专属普通成员', address, headEditable: false, lineEditable: false, discarded: true });
  }

  async function saveCustomer(step: 'create-customer' | 'edit-head' | 'edit-line' | 'clear') {
    let body: object;
    if (step === 'create-customer') {
      check(rights === 'create' && version === -1 && !customerId && !addressId, '禁止重复创建客户');
      await newPanel(viewer);
      await panel(viewer).getByPlaceholder('留空由系统自动生成 CU 编号', { exact: true }).fill(customer.code);
      await panel(viewer).getByPlaceholder('请输入客户名称（必填）').fill(customer.name);
      await expect(head(viewer)).toBeEditable();
      await head(viewer).fill(H1);
      await showSheet(viewer);
      await button(sheet(viewer), '新增地址').click();
      await sheet(viewer).getByPlaceholder('请输入详细收货地址').fill(address);
      await expect(line(viewer)).toBeEditable();
      await line(viewer).fill(L1);
      body = { ...customer, extensions: { [headCode]: [H1] },
        addresses: [{ shippingAddress: address, rowExtensions: { [lineCode]: [L1] } }] };
    } else {
      await openDetail();
      check(validId(addressId) && validId(customerId) && version === phaseState(sent - 1).version, '修改前版本不符');
      const headOnly = step === 'edit-head', clear = step === 'clear';
      if (headOnly || clear) {
        await panel(viewer).getByRole('tab', { name: '基本资料', exact: true }).click();
        await head(viewer).fill(clear ? '' : H2);
        await expect(head(viewer)).toHaveValue(clear ? '' : H2);
      }
      if (!headOnly) {
        await showSheet(viewer);
        await line(viewer).fill(clear ? '' : L2);
        await expect(line(viewer)).toHaveValue(clear ? '' : L2);
      }
      body = headOnly ? { id: customerId, version, revision, values: { [headCode]: [H2] } } :
        { id: customerId, version, addresses: [{ id: addressId, rowExtensions: { [lineCode]: clear ? [] : [L2] } }],
          ...(clear ? { extensions: { [headCode]: [] } } : {}) };
    }
    const [row, result] = await Promise.all([
      viewer.waitForResponse(r => !!customerId && r.request().method() === 'GET' && new URL(r.url()).pathname === detail()).then(data),
      submit(step, body, save(viewer)),
    ]);
    checkCustomer(row, true);
    check(row.version === phaseState(sent - 1).version && row.version === version && validId(addressId) &&
      (step !== 'edit-head' || result === 1), '保存后自动回读版本、地址键或行数不符');
    await readControls();
    await openDetail();
    await verified(step, { rows: 1, ...controlFacts() });
  }

  async function disableCustomer() {
    check(version === 3 && revision === 7 && detached && disabled && !signedIn, '停用客户前尚未清退');
    await enter(manager);
    guard();
    const modal = manager.locator('.ant-modal-confirm:visible');
    await button(customerList(manager), '停用').click();
    await expect(modal).toContainText('确认对选中的 1 条客户档案执行停用');
    await submit('disable-customer', { targets: [{ id: customerId, version }], status: 0 }, button(modal, '确定'));
    await modal.waitFor({ state: 'hidden' });
    await enter(manager);
    await verified('disable-customer', { disabled: true });
  }
  async function confirmResume() {
    if (roleId) {
      await selectOwned();
      if (!created || detached) {
        if (revision === 5) await checkEmptyRole();
        else check(detached && disabled && rights === 'none', '撤栏前清退状态不符');
      } else {
        await verifyMember(disabled);
        verifyFields(await inspect('字段权限', fields, true), rights);
        const result = await inspect('功能权限', roles + '/menu/' + roleId);
        const assigned = sent > steps.indexOf('begin-menu') && sent <= steps.indexOf('retire-menu');
        check(result.roleId === roleId && sameSet(result.selectedMenuId.map(String), assigned ? menuIds : []), '历史菜单与回读不符');
        const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
        check(Array.isArray(scopes) && !scopes.length, '本批角色出现未批准的数据范围');
      }
    } else check(!(await open()).length, '当前阶段角色不应存在');
    if (signedIn) {
      if (customerId) await openDetail();
      else await enter(viewer);
    }
    guard();
    note('resume', { batch, resume, sent, ...own(), ...snapshot() });
  }

  try {
    await routes(ctx);
    await routes(ordinary);
    if (resume) {
      mkdirSync(runDir, { recursive: true });
      await confirmResume();
      if (pendingRead === 'create-customer') {
        check(validId(addressId) && witnessKey('customer_address', addressId) === process.env.DI_CS_ADDRESS_KEY,
          '地址主键与独立核账不符');
        await verified('create-customer', { rows: 1, ...controlFacts(), resumedRead: true });
      }
    }
    else {
      check(!(await open()).length, '本批角色已存在');
      await newMember(true);
      await page.goto('about:blank');
      if (!apply) {
        await design('add-head');
        await design('add-line');
        guard();
        check(!sent && !awaitingRead && !existsSync(archive), '预检不能包含写入');
        note('prechecked', { batch, revision, writes: sent, submissions: 0 });
        return;
      }
      mkdirSync(runDir, { recursive: true });
      mkdirSync(archive);
    }
    const actions: Record<Step, () => Promise<void>> = {
      'add-head': () => design('add-head'), 'add-line': () => design('add-line'),
      'create-role': createRole, 'create-viewer': () => newMember(false),
      'begin-fields': () => setFields('begin-fields'), 'begin-menu': () => menu('begin-menu'), login,
      'create-customer': () => saveCustomer('create-customer'),
      'head-fields': () => setFields('head-fields'), 'edit-head': () => saveCustomer('edit-head'),
      'line-fields': () => setFields('line-fields'), 'edit-line': () => saveCustomer('edit-line'),
      'both-fields': () => setFields('both-fields'), clear: () => saveCustomer('clear'), logout,
      'retire-menu': () => menu('retire-menu'), 'retire-fields': () => setFields('retire-fields'),
      'disable-viewer': disableMember, 'unbind-viewer': unbindMember,
      'remove-line': () => design('remove-line'), 'remove-head': () => design('remove-head'),
      'disable-customer': disableCustomer,
    };
    for (const step of steps.slice(sent)) {
      guard();
      check(steps[sent] === step && !awaitingRead && isDeepStrictEqual(snapshot(), phaseState(sent - 1)), '办前状态偏移');
      await actions[step]();
      check(sent === steps.indexOf(step) + 1 && !awaitingRead, '本步必须已独立核验');
    }
    guard();
    check(sent === steps.length && !awaitingRead && !signedIn && disabled && detached && revision === 7 && version === 4,
      '本批清退未完整核验');
    note('completed', { batch, ...own(), ...snapshot(), sent });
  } catch (error) {
    const lines = error instanceof Error ?
      [...(error.stack ?? '').matchAll(/customer-split\.spec\.ts:(\d+):\d+/g)].slice(0,4).map(match => match[1]) : [];
    note('interrupted', { batch, progress, lines, sent, locked, pending: pending?.step, awaitingRead, ...own(), ...snapshot() });
    throw Error('停止后续动作，按本批见证核账再清退，禁止重放。阶段 ' + progress);
  } finally {
    initial = '';
    await Promise.all([ordinary.close(), ctx.close()]);
  }
});
