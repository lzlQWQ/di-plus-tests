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

const batch = 'DEMO-WH-0102A';
const warehouse = '/admin/basic/warehouse', tree = warehouse + '/tree';
const child = '/admin/basic/location', childFields = '/admin/pageFields/basicLocation';
const source = 'basicWarehouse', target = 'basicLocation';
const rootId = '1';
const layout = '/admin/system/pageDesign/' + source;
const workspace = '/admin/pageFields/' + source;
const field = { name: '分拣标识0102A', kind: 'TEXT', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
const childName = '验收勿用分拣库位0102A';
const writes = {
  add: ['PUT', layout], 'create-role': ['POST', roles], 'create-viewer': ['POST', users],
  'warehouse-a': ['POST', warehouse], 'location-a': ['POST', child],
  'warehouse-b': ['POST', warehouse], 'location-b': ['POST', child],
  'begin-ranges': ['PUT', roles + '/dataScope'], 'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'],
  login: ['POST', '/admin/login'], hide: ['PUT', layout], show: ['PUT', layout],
  revoke: ['PUT', fields], restore: ['PUT', fields], logout: ['DELETE', '/admin/login'],
  'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields], 'retire-ranges': ['PUT', roles + '/dataScope'],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
  'clear-a': ['PUT', workspace + '/values'], 'clear-b': ['PUT', workspace + '/values'],
  'disable-location-b': ['PUT', child + '/status'], 'disable-location-a': ['PUT', child + '/status'],
  'disable-warehouse-b': ['PUT', warehouse], 'disable-warehouse-a': ['PUT', warehouse],
  remove: ['PUT', layout],
} as const;
type Step = keyof typeof writes;
type Entry = { key: 'A' | 'B'; code: string; name: string; childCode: string; text: string;
  id: string; row: string; version: 0 | 1 | 2; stopped: boolean };
const commands = ['basic:warehouse:query', 'basic:location:query'];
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
    [source, 'code'], [source, 'name'], [source, code],
    [target, 'code'], [target, 'name'], [target, 'warehouseId'],
  ] as const;
  return base.map(([resourceCode, fieldCode]) => ({
    resourceCode, fieldCode, canView: state === 'full' || state === 'static' && fieldCode !== code,
    canEdit: false,
  }));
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
const publications: Step[] = ['add', 'hide', 'show', 'remove'];
const menuPlan = ['563', '717', '718', '728', '774'];
const scopeHash = '356DC08485BC78D090DEE1B041B271804B8F0584CE4FA9A8DBB6D19F9181A7F5';

function phaseState(index: number) {
  const done = (step: Step) => steps.indexOf(step) <= index;
  const version = (name: 'a' | 'b') => done(`disable-warehouse-${name}`) ? 2 : done(`clear-${name}`) ? 1 : 0;
  const rights: State = !done('begin-fields') || done('retire-fields') ? 'none' : done('revoke') && !done('restore') ? 'static' : 'full';
  return {
    revision: publications.filter(done).length, rights,
    created: done('create-viewer'), disabled: done('disable-viewer'), detached: done('unbind-viewer'),
    signedIn: done('login') && !done('logout'), versionA: version('a'), versionB: version('b'),
    stoppedA: done('disable-location-a'), stoppedB: done('disable-location-b'),
  };
}

test('WH-211 同名库位按仓库主键回显，核验公司列显隐、撤权与复授', async ({ browser }, info) => {
  test.setTimeout(2_300_000);
  check(info.retry === 0 && info.project.repeatEach === 1 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');

  const apply = process.env.DI_ROLE_APPLY === batch;
  const archive = path.resolve(__dirname, '../../../../../output/playwright/warehouse-0102-55', batch);
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  const resume = process.env.DI_WH_RESUME as Step | undefined;
  const temp = path.resolve(__dirname, '../temp');
  check(process.env.DI_ROLE_BATCH === batch && process.env.BASE_URL === site && process.env.TEST_RUN_DIR &&
    path.dirname(runDir) === temp && /^attempt-[\w.+-]+$/.test(path.basename(runDir)) &&
    !process.env.DEBUG && !process.env.PWDEBUG && existsSync(archive) === !!resume &&
    (apply ? !process.env.DI_WH_PRECHECK && process.env.DI_ROLE_WITNESS_DIR === archive && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' :
      !resume && !process.env.DI_ROLE_APPLY && process.env.DI_WH_PRECHECK === batch), '只接受本批显式预检或独立见证的实办');
  check(lstatSync(path.dirname(archive)).isDirectory(), '见证目录不得为链接');
  const before = receipt(path.join(path.dirname(archive), 'before.json'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === 0 &&
    before.otherActiveAllWarehouses === 3 && before.warehouseScopeHash === scopeHash && before.recentActivity === 0 &&
    before.rootChecked && before.onlyRootMatch && before.tlsPinned && before.activeDemo === 0 && before.automationEmpty === true &&
    before.collisionCount === 0 && before.activeHooks === 0 && before.queued === 0, '本批只读核对未通过');

  const username = batch + '-U', realName = '林泉', phone = '199' + '1006'.padStart(8, '0');
  const payload = { roleName: '仓位核对岗0102A', roleCode: batch, remark: '仓位核验 ' + batch };
  let revision = 0, fieldCode = '', rights: State = 'none';
  let active: Entry | undefined;
  const a: Entry = { key: 'A', code: batch + '-A', name: '验收勿用晨杉仓0102A', text: '东侧分拣口',
    childCode: batch + '-LA', id: '', row: '', version: 0, stopped: false };
  const b: Entry = { key: 'B', code: batch + '-B', name: '验收勿用云沐仓0102B', text: '西侧分拣口',
    childCode: batch + '-LB', id: '', row: '', version: 0, stopped: false };
  const own = () => ({ warehouseA: a.id, warehouseB: b.id, locationA: a.row, locationB: b.row });
  const title = (x: Entry) => x.name + '【' + x.code + '】';
  type Menu = { id: string; parentId?: string; contextMenuId?: string; webPerms?: string; apiPerms?: string };
  let menus: Menu[] = [], menuIds: string[] = [];
  const leaf = new Map<string, string>();
  const seen: { id: string; value: string }[] = [];
  let roleId = '', userId = '', departmentId = '', departmentName = '', identity = '', initial = '';
  let sent = 0, locked = false, created = false, disabled = false, detached = false, signedIn = false;
  let progress = 'preflight', pending: Write | undefined, awaitingRead: Step | undefined;
  const recovery = process.env.DI_WH_RECOVERY_DIR || runDir;
  const start = path.join(recovery, 'wh-start.dpapi'), session = path.join(recovery, 'wh-session.dpapi');
  const marker = (step: Step, phase: string) => path.join(archive, step + '-' + phase + '.json');
  const dbFile = (step: Step) => path.join(path.dirname(archive), 'db-' + step + '.json');
  const snapshot = () => ({ revision, rights, created, disabled, detached, signedIn,
    versionA: a.version, versionB: b.version, stoppedA: a.stopped, stoppedB: b.stopped });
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
  function resumePrefix() {
    const count = resume ? steps.indexOf(resume) + 1 : 0;
    if (resume) {
      check(count > 0 && count < steps.length && lstatSync(archive).isDirectory() && recovery !== runDir &&
        path.dirname(recovery) === temp && /^attempt-[\w.+-]+$/.test(path.basename(recovery)) && lstatSync(recovery).isDirectory() &&
        isDeepStrictEqual(receipt(path.join(recovery, 'add-sent.json')), receipt(marker('add', 'sent'))),
      '接续必须使用本批首办目录及最后一笔已核实步骤');
    } else check(!process.env.DI_WH_RECOVERY_DIR && !existsSync(start) && !existsSync(session), '首办不得复用恢复材料');

    const names = ['roleId', 'userId', 'warehouseA', 'locationA', 'warehouseB', 'locationB'] as const;
    const ids = new Map<string, string>();
    let lastTime = 0, lastLayout = '', firstLayout = '';
    for (const [index, step] of steps.entries()) {
      const phases = ['sent', 'ack', 'read', 'checkpoint'];
      check(phases.every(phase => !existsSync(path.join(runDir, step + '-' + phase + '.json'))), '本轮目录已有回执');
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
        && witness.verified === true && db.actorMatches === true && db.readOnly === true && db.noOtherGrants === true
        && db.scope.warehouseScopeHash === scopeHash && db.scope.otherActiveAllWarehouses === 3
        && db.unexpectedLinks === 0 && db.disabled === state.disabled && db.bound === (state.created && !state.detached)
        && isDeepStrictEqual(db.oldRows, before.oldRows) && db.revision === state.revision && result.revision === state.revision
        && isDeepStrictEqual(result.state, state), '历史应答、回读、核库或阶段不符');
      for (const time of [sentDoc.at, ack.at, result.at, db.observedAt]) {
        check(typeof time === 'string' && Date.parse(time) >= lastTime, '历史回执时间线不符');
        lastTime = Date.parse(time);
      }
      if (!fieldCode) fieldCode = result.fieldCode;
      check(/^ext_[1-9]\d{15,18}$/.test(fieldCode) && result.fieldCode === fieldCode, '临时字段身份异常');
      for (const [i, name] of names.entries()) {
        const id = result[name];
        check(index > i ? validId(id) && (!ids.has(name) || ids.get(name) === id) : id === '', '资源主键与接续阶段不符');
        if (id) ids.set(name, id);
      }
      check(new Set(ids.values()).size === ids.size, '跨档案主键冲突');
      for (const doc of [sentDoc, ack]) {
        check(names.every(name => !doc[name] || doc[name] === result[name]) &&
          (!doc.fieldCode || doc.fieldCode === fieldCode), '已发送资源标识冲突');
      }
      for (const [table, keys] of [['role', [result.roleId]], ['user', [result.userId]],
        ['basic_warehouse', [result.warehouseA, result.warehouseB]], ['basic_location', [result.locationA, result.locationB]]] as const) {
        check(isDeepStrictEqual(db.keys[table] ?? [], keys.filter(Boolean).map(id => witnessKey(table, id))), '历史主键与核库不符');
      }
      check(db.values === Number(!!result.warehouseA && !state.versionA) + Number(!!result.warehouseB && !state.versionB),
        '历史动态值数量异常');
      if (!index) firstLayout = db.layoutHash;
      check(firstLayout && (publications.includes(step) || lastLayout === db.layoutHash)
        && (step !== 'hide' || firstLayout !== db.layoutHash) && (step !== 'show' || firstLayout === db.layoutHash),
      '历史公司布局异常');
      lastLayout = db.layoutHash;
      if (['login', 'hide', 'show', 'restore'].includes(step)) {
        check(result.projected && result.routeProof && isDeepStrictEqual(result.parents, ['A','B']), '缺少两仓引用证据');
        if (step === 'hide' || step === 'show') check(result.detailVisible && result.listVisible === (step === 'show'), '列可见性不符');
      }
      if (step === 'revoke') check(result.denied === true, '缺少撤权证据');
      if (step === 'logout') check(result.loggedOut === true, '缺少退出回读');
      if (step === 'begin-menu') check(sameSet(result.menuIds, menuPlan), '历史菜单越界');
      roleId = result.roleId;
      userId = result.userId;
      Object.assign(a, { id: result.warehouseA, row: result.locationA, version: state.versionA, stopped: state.stoppedA });
      Object.assign(b, { id: result.warehouseB, row: result.locationB, version: state.versionB, stopped: state.stoppedB });
      ({ revision, rights, created, disabled, detached, signedIn } = state);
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

  const left = (p: Page) => p.locator('.warehouse-list:visible');
  const right = (p: Page) => p.locator('section.locations:visible');
  const panel = (p: Page) => p.locator('section.record-panel:visible').filter({ has: p.locator('.archive-form') });
  const control = (p: Page, key: string) => panel(p).locator('[data-change-field="' + key + '"] input:visible');
  const cell = () => panel(manager).locator('.inline-item[data-field="' + fieldCode + '"] input');
  const dialog = (p: Page) => p.locator('.ant-modal-confirm:visible');
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const guard = () => check(!locked && !pending, '出现未准入请求或写入结果未明，停止后续操作');

  function evidence(key: string, facts: object) {
    const row = { batch, roleId, userId, ...own(), fieldCode, revision, at: new Date().toISOString(), ...facts };
    for (const dir of [runDir, archive]) {
      check(apply && lstatSync(dir).isDirectory(), '证据目录未确认');
      const file = path.join(dir, key + '.json');
      check(!existsSync(file), '已有同名回执，禁止重放');
      writeFileSync(file + '.tmp', JSON.stringify(row) + '\n', { flag: 'wx' });
      renameSync(file + '.tmp', file);
    }
    note(key, { ...row, actor: /^(login|logout)/.test(key) ? '专属普通成员' : '原开发库测试管理员' });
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
    check(doc.revision === rev && Array.isArray(doc.fields) && isDeepStrictEqual(doc.actions, []) && noAppearance(doc.appearance)
      && Object.keys(doc).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k))
      && isDeepStrictEqual(doc.removed ?? [], submitting && effective === 4 ? [fieldCode] : []), '布局或删除范围不符');
    const present = effective > 0 && effective < 4;
    check(doc.fields.length === Number(present), '临时列数量异常');
    if (!present) return;
    const { code, dictionary, rule, ...attrs } = doc.fields[0];
    check(!dictionary && !rule && isDeepStrictEqual(attrs, { ...field, inList: effective !== 2 })
      && (submitting && rev === 0 ? !code : /^ext_[1-9]\d{15,18}$/.test(code) && (!fieldCode || fieldCode === code)),
    '仅允许本批父档可选文本列');
  }

  function checkRow(x: Entry, row: any, location: boolean, ordinary: boolean) {
    const expected = location ? x.row : x.id;
    check(validId(expected) && row.id === expected && row.version === (location ? Number(x.stopped) : x.version),
      '主键或版本不符');
    if (location) {
      check(row.warehouseId === x.id && row.code === x.childCode && row.name === childName &&
        row.warehouseName === x.name && row.warehouseCode === x.code, '库位与所属仓库不符');
      check(!row.customerIds?.length && !row.accessoryIds?.length && !row.customers?.length && !row.accessories?.length,
        '本批库位不允许有其他关联');
    } else {
      check(ordinary ? row.type == null && row.warehouseType == null : row.type === 20 && row.warehouseType === 1,
        '仓库类型或普通岗字段范围不符');
      check(!row.root && row.code === x.code && row.name === x.name &&
        (ordinary ? row.parentId == null : String(row.parentId) === rootId), '仓库归属或身份不符');
    }
    check(ordinary ? row.enabled == null : row.enabled === (location ? !x.stopped : x.version < 2), '启用状态或字段权限不符');
  }

  // 库位页及库位详情均按所属仓库的详情引用。取消列表显示只影响列表，字段权对两处都有效。
  function checkProjection(x: Entry | undefined, url: URL, result: any, ordinary: boolean) {
    const id = url.searchParams.get('ids'), detail = url.searchParams.get('view') === 'detail';
    // 发布后编辑器和列表并行回读，首次新增的列编码可能先从空表头返回。
    // 仅管理员固定根可以在此阶段无数据地预读。实档和普通账号仍逐键核实。
    if (!x && !ordinary && url.pathname === workspace + '/references') {
      check((!id || id === rootId) && isDeepStrictEqual(result.rows, []) && Array.isArray(result.columns) &&
        (result.columns.length === 0 || result.columns.length === 1 && result.columns[0].label === field.name &&
          /^ext_[1-9]\d{15,18}$/.test(result.columns[0].code) && (!fieldCode || result.columns[0].code === fieldCode)),
      '固定根预读范围超出本批');
      return;
    }
    const allowed = url.pathname === workspace + '/references' && revision > 0 && revision < 4 &&
      (!ordinary || rights === 'full') && (detail || revision !== 2);
    check(isDeepStrictEqual(result.columns, allowed ? [{ code: fieldCode, label: field.name }] : []) &&
      Array.isArray(result.rows), '引用列与字段授权或公司设置不符');
    if (!allowed || !id || id === rootId) {
      check(result.rows.length === 0, '无权、无键或固定根不应有来源值');
      return;
    }
    check(x && x.id === id, '引用键不在本批当前仓库');
    if (x.version === 0) {
      check(isDeepStrictEqual(result.rows, [{ id, values: { [fieldCode]: x.text } }]), '父键引用与专属值不符');
      if (ordinary && detail) seen.push({ id, value: x.text });
    } else check(result.rows.every((r: any) => r.id === id && !r.values?.[fieldCode]), '已清退的源值仍出现');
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
    if (step === 'login' || step === 'logout') return viewer;
    return [warehouse, child, layout, workspace + '/values', child + '/status'].includes(writes[step][1]) ? manager : page;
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
        const x = active;
        const isBusiness = at !== page && (path === layout || path.startsWith(warehouse + '/') || path.startsWith(child + '/') ||
          path.startsWith(workspace + '/') || path.startsWith(childFields + '/'));
        // 禁止由空下拉自动读取调入仓、客户、公司、物料等关联信息。
        if (at === manager && ['GET', 'OPTIONS'].includes(method) &&
          (path === tree && q.get('purpose') === 'transfer' ||
            ['/admin/customer/options', '/admin/basic/company/options', '/admin/department/options'].includes(path) ||
            path === '/admin/material/accessory/page' || /^\/admin\/pageFields\/(customer|basicCompany|materialAccessory)\/references$/.test(path))) {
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
          const limited = at === viewer;
          check(at === manager || limited && signedIn && x?.id, '仓库访问身份未确认');
          const ownIds = new Set([...(limited ? [] : [rootId]), ...(x?.id ? [x.id] : [])]);
          const isChild = path.startsWith(child + '/') || path.startsWith(childFields + '/');
          const base = isChild ? childFields : workspace;
          const ids = (q.get('ids') ?? '').split(',').filter(Boolean);
          const id = x && (isChild ? x.row : x.id);
          if (path === tree) {
            const word = x?.id ? x.code : 'Warehouse';
            check(!q.size || q.size === 1 && q.get('warehouse') === word, '仓库树仅可查固定根或当前新仓');
            q.set('warehouse', word);
          } else if (path === child + '/page') {
            check(x?.id && q.size === 4 && q.get('warehouseId') === x.id && q.get('pageNum') === '1' &&
              /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') && q.get('order') === 'code', '仅可查本仓直属库位首屏');
          } else if (path === base + '/page') {
            check(!isChild && ids.length > 0 && ids.every(id => ownIds.has(id)) && q.size === 2 &&
              ['1','150'].includes(q.get('size') ?? ''), '动态记录键越界');
          } else if (path === base + '/references') {
            check(['list', 'detail'].includes(q.get('view') ?? '') && q.size === 1 + Number(q.has('ids')) &&
              (isChild ? !ids.length : ids.length <= 1 && ids.every(id => ownIds.has(id))), '引用主键越界');
          } else if (path === layout && !url.search && at === manager) return await route.continue();
          else check(!url.search && (path === base + '/extensions' || id && path === (isChild ? child : warehouse) + '/' + id),
            '禁止其他仓库或库位操作');
          const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0 });
          try {
            const reply = await response.json();
            check(response.status() === 200 && reply.code === 0, '仓库或库位回读失败');
            const data = reply.data;
            if (limited && rights === 'static') {
              const raw = JSON.stringify(data);
              check(![fieldCode, field.name, a.text, b.text].some(value => raw.includes(value)), '撤权后仍收到动态资料');
            }
            if (path === tree) {
              check(Array.isArray(data) && data.length === ownIds.size && sameSet(data.map(r => String(r.id)), [...ownIds]),
                '仓库树存在意外归属');
              const root = data.find(r => String(r.id) === rootId);
              if (!limited) check(root?.root === true && root.code === 'Warehouse' && root.name === '仓库' &&
                root.enabled === true && root.parentId == null, '固定根异常');
              if (x?.id) checkRow(x, data.find(r => r.id === x.id), false, limited);
            } else if (path === base + '/extensions') {
              if (isChild) check(data.revision === 0 && !data.fields.length, '库位布局已变化');
            } else if (path === base + '/references') checkProjection(x, url, data, limited);
            else if (path === base + '/page') {
              check(Array.isArray(data.rows) && data.rows.every((r: any) => ids.includes(String(r.id))), '动态值回读越界');
              if (x && ids.includes(x.id)) {
                const record = data.rows.find((r: any) => r.id === x.id);
                check(record?.version === x.version && (x.version ?
                  !record.extensions?.[fieldCode]?.length : isDeepStrictEqual(record.extensions?.[fieldCode], [x.text])),
                '仓库动态值或记录版本不符');
              }
            } else if (path === child + '/page') {
              check(x && Array.isArray(data.list) && Number(data.total) === data.list.length &&
                data.list.length === Number(!!x.row), '直属库位数量不符');
              if (x.row) checkRow(x, data.list[0], true, limited);
            } else {
              check(x, '禁止查看旧档');
              checkRow(x, data, isChild, limited);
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
          // 管理员创建成员后，先保护一次性材料，再把真实响应交给网页。
          // 即使页面刷新或后续回读失败，也不能补发创建请求。
          if (at === page && path === users && method === 'POST') {
            const result = await response.json();
            check(result.code === 0 && pending?.step === 'create-viewer' && pending.sent === request &&
              typeof result.data === 'string' && result.data.length > 5 && !created, '临时成员创建未确认');
            protect(start, { initial: result.data });
            initial = result.data;
          }
          if (at === manager && x && [warehouse, child, child + '/status', workspace + '/values'].includes(path)) {
            const result = await response.json();
            check(result.code === 0 && pending?.sent === request, '本批业务未成功');
            if (method === 'POST') {
              check(validId(result.data) && !Object.values(own()).includes(result.data) &&
                ![identity,userId,roleId].includes(result.data), '未取得本批新主键');
              if (path === warehouse && !x.id) x.id = result.data;
              else if (path === child && !x.row) x.row = result.data;
              else throw Error('创建归属不符');
            } else if (path === workspace + '/values') x.version = 1;
            else if (path === child + '/status') x.stopped = true;
            else if (path === warehouse) x.version = 2;
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/warehouse-key\.spec\.ts:(\d+):\d+/g)].slice(0, 5).map(m => m[1]) : [];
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

  const ownWarehouses = () => [a.id, b.id].sort((u, v) => u.length - v.length || u.localeCompare(v));
  async function inspectRanges(assigned: boolean) {
    const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
    check(Array.isArray(scopes) && scopes.length === Number(assigned), '仓库数据范围数量不符');
    if (assigned) {
      const r = scopes[0];
      check(r.dataScopeType === 301 && r.viewType === 4 && !r.departmentIds?.length &&
        !r.invalidWarehouseIds?.length && sameSet(r.warehouseIds, ownWarehouses()), '必须仅本次两仓查询范围');
    }
  }

  async function setRanges(enabled: boolean) {
    const step = enabled ? 'begin-ranges' : 'retire-ranges';
    const warehouseIds = ownWarehouses();
    const scopes = [{ dataScopeType: 301, viewType: 4, departmentIds: [], warehouseIds }];
    progress = step + '-form';
    await verifyMember(false);
    await inspectRanges(!enabled);
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    await search.fill('仓库查询');
    const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="301"]');
    await expect(row).toContainText('仓库查询');
    const select = row.locator('.ant-select[data-scope-choice]:visible').first();
    await select.locator('.ant-select-selector').click();
    const option = page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible');
    const choice = enabled ? '指定仓库' : '未设置';
    await option.filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
    await expect(select).toContainText(choice);
    if (enabled) {
      const multi = row.locator('.ant-select-multiple:visible');
      await multi.locator('.ant-select-selector').click();
      for (const x of [a, b]) {
        await multi.locator('input').fill(x.code);
        await option.filter({ hasText: title(x) }).click();
        await expect(multi).toContainText(title(x));
      }
      await multi.locator('input').press('Escape');
      await expect(multi.locator('.ant-select-selection-item')).toHaveCount(2);
    }
    await search.fill('');
    const save = button(tab, '保存');
    await submit(step, { roleId, beforeDataScopeItemList: enabled ? [] : scopes, dataScopeItemList: enabled ? scopes : [] }, save);
    await expect(save).toBeDisabled();
    await inspectRanges(enabled);
    await verified(step, { ranges: enabled ? scopes : [] });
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
      const field = code;
      await tab.getByPlaceholder('搜索模块、字段或编码').fill(resourceCode + ' ' + field);
      const actions = ['view'];
      for (const action of actions) {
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
    check(sameSet([...result], menuPlan), '仓库库位查询及祖先菜单不符');
    menuIds = [...result];
  }

  async function menu(step: 'begin-menu' | 'retire-menu') {
    progress = step + '-form';
    await inspect('功能权限', roles + '/menu/' + roleId);
    resolveMenus();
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
    // 登录应答与会话状态已确认。后续两仓的界面核验若被中断，不重复登录。
    const { origins } = await viewer.context().storageState();
    const origin = origins.find(o => o.origin === site);
    check(origin && origin.localStorage.some(item => item.name.endsWith(':user_token') && item.value), '普通会话未建立');
    protect(session, { userId, storageState: { cookies: [], origins: [origin] } });
    check(restoreProtected(start).initial, '初始材料非本批');
    unlinkSync(start);
    await projection(a, true);
    await projection(b, true);
    await verified('login', { administrator: false, menuIds, fields: fieldPlan(fieldCode, rights).map(keyOf),
      projected: true, routeProof: true, parents: ['A','B'] });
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
    progress = (x?.key ?? 'root') + '-catalog-' + revision + '-' + rights;
    await p.goto('about:blank');
    active = x;
    const [user, initialRows, schema] = await Promise.all([
      read(p, '/admin/login'), read(p, tree), read(p, workspace + '/extensions'),
      p.goto(site + '/#/business/basic/warehouse/list', { waitUntil: 'domcontentloaded' }),
    ]);
    if (p === viewer) viewerIdentity(user);
    else check(user.administratorFlag && user.id === identity && user.departmentId === departmentId, '管理员身份不符');
    const visible = revision > 0 && revision < 4 && (p === manager || rights === 'full');
    check(schema.revision === revision && schema.fields.length === Number(visible), '仓库布局版本或字段数不符');
    if (visible) {
      const item = schema.fields[0], f = item.field;
      check(item.edit === (p === manager) && f.code === fieldCode && f.name === field.name && f.anchor === 'record' &&
        f.inList === (revision !== 2) && f.active && !f.required && f.kind === 'TEXT', '本批列设置或字段权不符');
    }
    const main = left(p);
    const word = x?.id ? x.code : 'Warehouse';
    // 新仓保存后会带着上一次查询自动刷新。只在已知主键后填写筛选框，
    // 否则界面会保留固定根的编码，导致新建记录不再属于当前筛选。
    let rows = initialRows;
    if (x?.id) {
      await main.getByPlaceholder('编码 / 名称').fill(word);
      [rows] = await Promise.all([read(p, tree), button(main, '查询').click()]);
    }
    const rowId = x?.id || rootId;
    const label = x?.id ? title(x) : '仓库【Warehouse】';
    check(rows.some((r: any) => String(r.id) === rowId && r.matched), '仓库未命中目标');
    await expect(row(main, rowId)).toContainText(label);
    await p.waitForLoadState('networkidle');
    if (x?.id) {
      await expect(right(p).locator('.warehouse-caption')).toContainText(title(x));
      const body = row(main, rowId);
      if (visible && revision !== 2 && !x.version) await expect(body).toContainText(x.text);
      else await expect(body).not.toContainText(x.text);
      if (p === viewer) {
        const headers = main.locator('th:visible').filter({ hasText: field.name });
        if (visible && revision !== 2) await expect(headers.first()).toBeVisible();
        else await expect(headers).toHaveCount(0);
      }
      if (x.row) {
        const current = row(right(p), x.row);
        await expect(current).toContainText(x.childCode);
        await expect(current).toContainText(childName);
      }
    }
    guard();
    return main;
  }

  async function design(step: 'add' | 'hide' | 'show' | 'remove') {
    if (signedIn) await viewer.goto('about:blank');
    const main = await enter(manager);
    progress = step + '-editor';
    const tools = main.locator('.company-tools:visible');
    for (const label of ['仓库 · 公司页面设计', '字段管理']) {
      const [result] = await Promise.all([read(manager, layout), button(tools, label).click()]);
      checkLayout(result.page, revision);
    }
    const drawer = manager.locator('.ant-drawer-content:visible').filter({ has: manager.getByText('编辑页面', { exact: true }) });
    const name = drawer.getByPlaceholder('例如 IP');
    if (step === 'add') {
      await button(drawer, '新增字段').click();
      await name.fill(field.name);
      await expect(drawer.getByRole('checkbox', { name: '允许筛选' })).toBeChecked();
      await expect(drawer.getByRole('checkbox', { name: '列表显示' })).toBeChecked();
    } else if (step === 'hide' || step === 'show') {
      check(signedIn && rights === 'full', '核对公司列时须保留普通角色授权');
      await expect(name).toHaveValue(field.name);
      const listed = drawer.getByRole('checkbox', { name: '列表显示' });
      await expect(listed).toBeChecked({ checked: step === 'hide' });
      await listed.locator('xpath=ancestor::label[1]').click();
      await expect(listed).toBeChecked({ checked: step === 'show' });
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
    await manager.goto('about:blank');
    if (step === 'hide' || step === 'show') {
      await projection(a, true);
      await projection(b, true);
      await verified(step, { listVisible: step === 'show', detailVisible: true,
        projected: true, routeProof: true, parents: ['A','B'] });
    } else await verified(step, { empty: step === 'remove' });
  }

  const row = (list: Locator, id: string) => list.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');
  async function selectSingle(list: Locator, id: string) {
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(1);
    const box = row(list, id).locator('.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(list.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
    await expect(box).toBeChecked();
  }

  async function sourceLabel(root: Locator, x: Entry, visible: boolean) {
    const source = root.locator('.source-values');
    if (visible) {
      await expect(source.locator('.source-label')).toHaveText('所属仓库·' + field.name);
      await expect(source.locator('.source-text')).toHaveText(x.text);
      await expect(root).not.toContainText((x === a ? b : a).text);
    } else {
      await expect(source).toHaveCount(0);
      for (const value of [field.name, a.text, b.text]) await expect(root).not.toContainText(value);
    }
  }

  async function projection(x: Entry, visible: boolean) {
    const n = seen.length;
    await enter(viewer, x);
    progress = 'reference-' + x.key + '-' + rights + '-' + revision;
    const locations = right(viewer);
    await sourceLabel(locations, x, visible);
    if (visible) check(seen.slice(n).some(r => r.id === x.id && r.value === x.text), '未实见直属库位父键引用请求');
    await selectSingle(locations, x.row);
    const before = seen.length;
    const [detail] = await Promise.all([read(viewer, child + '/' + x.row), button(locations, '详情').click()]);
    checkRow(x, detail, true, true);
    await expect(control(viewer, 'warehouseId')).toHaveValue(title(x));
    await expect(control(viewer, 'name')).toHaveValue(childName);
    await expect(control(viewer, 'code')).toHaveValue(x.childCode);
    for (const key of ['warehouseId','name','code']) await expect(control(viewer, key)).toBeDisabled();
    await expect(button(panel(viewer), '保存')).toHaveCount(0);
    await viewer.waitForLoadState('networkidle');
    await sourceLabel(panel(viewer), x, visible);
    if (visible) check(seen.slice(before).some(r => r.id === x.id && r.value === x.text), '未实见库位详情父键引用请求');
    else check(seen.length === n, '撤权后仍有来源值');
    await button(panel(viewer), '关闭').click();
    await panel(viewer).waitFor({ state: 'hidden' });
    guard();
  }

  const warehouseDefaults = {
    type: 20, warehouseType: 1, enabled: true, imsDistinguishStock: true, isAddStock: true,
    cardAgainIn: false, isNegative: false, includingTax: false, apsOrder: false, orderMateClose: false,
    imsInOutCount: false, isTransit: false, isAutoAllot: false, imsOrderClose: false, imsStockDiffOrder: false,
    genBillDefaultPrice: false, isExtractStock: false, notReserveStock: false, isDict: false,
    emptyBoxUnbindLocation: false,
  };

  async function warehouseForm(x: Entry) {
    const main = await enter(manager, x);
    const creating = !x.id;
    if (creating) {
      await row(main, rootId).getByText('仓库【Warehouse】', { exact: true }).click();
      await button(main, '新建').click();
      await control(manager, 'code').fill(x.code);
      await control(manager, 'name').fill(x.name);
      const type = panel(manager).locator('[data-change-field="type"] .ant-select');
      await type.locator('.ant-select-selector').click();
      await type.locator('input').fill('工作站');
      await manager.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible')
        .filter({ hasText: /^\s*工作站\s*$/ }).click();
    } else {
      const [detail] = await Promise.all([read(manager, warehouse + '/' + x.id), button(main, '详情').click()]);
      checkRow(x, detail, false, false);
      await expect(control(manager, 'code')).toHaveValue(x.code);
      await expect(control(manager, 'name')).toHaveValue(x.name);
      await expect(cell()).toHaveValue(x.version ? '' : x.text);
    }
    await expect(panel(manager).locator('[data-change-field="type"] .ant-select-selection-item')).toHaveText('工作站');
    await expect(control(manager, 'parentId')).toHaveValue('仓库【Warehouse】');
    await expect(control(manager, 'enabled')).toBeChecked({ checked: x.version < 2 });
    await expect(button(panel(manager), '保存')).toBeEnabled();
    guard();
  }

  async function storeRecord(x: Entry, step: Step, body: object, location: boolean) {
    const [detail] = await Promise.all([
      manager.waitForResponse(r => {
        const id = location ? x.row : x.id;
        return !!id && r.request().method() === 'GET' && new URL(r.url()).pathname === (location ? child : warehouse) + '/' + id;
      }).then(data),
      submit(step, body, panel(manager).locator('[data-design-button="保存"]')),
    ]);
    checkRow(x, detail, location, false);
    await expect(control(manager, 'code')).toHaveValue(location ? x.childCode : x.code);
    await expect(button(panel(manager), '保存')).toBeEnabled();
    await manager.waitForLoadState('networkidle');
    if (!location) await expect(cell()).toHaveValue(x.version ? '' : x.text);
    await enter(manager, x);
    await manager.goto('about:blank');
    await verified(step, { version: location ? 0 : x.version, cleared: x.version > 0, disabled: x.version === 2 });
  }

  async function createWarehouse(x: Entry) {
    check(!x.id && !x.row && revision === 1, '本批未处于初建状态');
    await warehouseForm(x);
    await cell().fill(x.text);
    await storeRecord(x, x === a ? 'warehouse-a' : 'warehouse-b', { ...warehouseDefaults, parentId: rootId,
      code: x.code, name: x.name, extensions: { [fieldCode]: [x.text] } }, false);
  }

  async function createLocation(x: Entry) {
    check(validId(x.id) && !x.row && revision === 1 && !x.version, '仅可为本批已回读的新仓创建一个库位');
    await enter(manager, x);
    await button(right(manager), '新建').click();
    await expect(control(manager, 'warehouseId')).toHaveValue(title(x));
    await control(manager, 'code').fill(x.childCode);
    await control(manager, 'name').fill(childName);
    await sourceLabel(panel(manager), x, true);
    await storeRecord(x, x === a ? 'location-a' : 'location-b', {
      warehouseId: x.id, name: childName, code: x.childCode, enabled: true,
      isEmptyBox: false, replenishEmptyBox: false, boxBackToWarehouse: false, customerIds: [], accessoryIds: [],
    }, true);
  }

  async function clear(x: Entry) {
    check(detached && disabled && rights === 'none' && revision === 3 && !x.version && !x.stopped, '清值前置不符');
    await warehouseForm(x);
    await cell().clear();
    await storeRecord(x, x === a ? 'clear-a' : 'clear-b',
      { id: x.id, version: 0, revision: 3, values: { [fieldCode]: [] } }, false);
  }

  async function closeLocation(x: Entry) {
    const step = x === a ? 'disable-location-a' : 'disable-location-b';
    check(x.version === 1 && !x.stopped, '停用库位前必须先清值');
    await enter(manager, x);
    const locations = right(manager);
    await selectSingle(locations, x.row);
    await button(locations, '批量停用').click();
    const modal = manager.locator('.ant-modal:visible').filter({ hasText: '批量停用' });
    await expect(modal).toContainText('已选 1 个库位');
    await expect(modal).toContainText(childName);
    await submit(step, { warehouseId: x.id, rows: [{ id: x.row, version: 0 }], enabled: false }, button(modal, '确定'));
    await modal.waitFor({ state: 'hidden' });
    await manager.waitForLoadState('networkidle');
    await enter(manager, x);
    await expect(row(right(manager), x.row)).toContainText('停用');
    await manager.goto('about:blank');
    await verified(step, { disabled: true, version: 1 });
  }

  async function closeWarehouse(x: Entry) {
    check(x.version === 1 && x.stopped, '停用仓库前必须先清值并停用库位');
    await warehouseForm(x);
    await control(manager, 'enabled').locator('xpath=ancestor::label[1]').click();
    await expect(control(manager, 'enabled')).not.toBeChecked();
    await storeRecord(x, x === a ? 'disable-warehouse-a' : 'disable-warehouse-b', { id: x.id, version: 1, enabled: false }, false);
  }

  try {
    await routes(ctx);
    await routes(ordinary);
    if (resume) {
      if (roleId) {
        await selectOwned();
        if (!created || detached) await checkEmptyRole();
        else {
          await verifyMember(disabled);
          verifyFields(await inspect('字段权限', fields, true), rights);
          const result = await inspect('功能权限', roles + '/menu/' + roleId);
          resolveMenus();
          const assigned = sent > steps.indexOf('begin-menu') && sent <= steps.indexOf('retire-menu');
          check(result.roleId === roleId && sameSet(result.selectedMenuId.map(String), assigned ? menuIds : []), '接续角色菜单变化');
          const scoped = sent > steps.indexOf('begin-ranges') && sent <= steps.indexOf('retire-ranges');
          await inspectRanges(scoped);
        }
      } else check(!(await open()).length, '接续前批号已占用');
      if (signedIn) {
        const visible = snapshot().rights === 'full';
        await projection(a, visible);
        await projection(b, visible);
      }
      guard();
      note('resume', { batch, resume, next: steps[sent], ...own(), roleId, userId, fieldCode, ...snapshot() });
    } else {
      check(!(await open()).length, '角色已占用');
      await newMember(true);
      if (!apply) {
        await warehouseForm(a);
        await manager.waitForLoadState('networkidle');
        guard();
        await manager.goto('about:blank');
        await design('add');
        check(!sent && !locked, '预检存在写入或越界读取');
        note('precheck', { batch, unique: true, parentDraft: true, type: 20, sent });
        return;
      }
      mkdirSync(runDir, { recursive: true });
      mkdirSync(archive);
    }
    const actions: Record<Step, () => Promise<void>> = {
      add: () => design('add'),
      'create-role': createRole,
      'create-viewer': () => newMember(false),
      'warehouse-a': () => createWarehouse(a),
      'location-a': () => createLocation(a),
      'warehouse-b': () => createWarehouse(b),
      'location-b': () => createLocation(b),
      'begin-ranges': () => setRanges(true),
      'begin-fields': () => setFields('begin-fields'),
      'begin-menu': () => menu('begin-menu'),
      login,
      hide: () => design('hide'),
      show: () => design('show'),
      revoke: () => setFields('revoke'),
      restore: () => setFields('restore'),
      logout,
      'retire-menu': () => menu('retire-menu'),
      'retire-fields': () => setFields('retire-fields'),
      'retire-ranges': () => setRanges(false),
      'disable-viewer': disableMember,
      'unbind-viewer': unbindMember,
      'clear-a': () => clear(a),
      'clear-b': () => clear(b),
      'disable-location-b': () => closeLocation(b),
      'disable-location-a': () => closeLocation(a),
      'disable-warehouse-b': () => closeWarehouse(b),
      'disable-warehouse-a': () => closeWarehouse(a),
      remove: () => design('remove'),
    };
    for (const step of steps.slice(sent)) {
      guard();
      check(steps[sent] === step && !awaitingRead, '未取得前一步完整回执');
      await actions[step]();
      check(sent === steps.indexOf(step) + 1 && !awaitingRead, '步骤漏发或缺少独立回执');
    }
    guard();
    check(sent === steps.length && !awaitingRead && !signedIn && disabled && detached && revision === 4 &&
      [a,b].every(x => x.version === 2 && x.stopped), '操作、证据或清退不完整');
    note('completed', { ...own(), userId, roleId, fieldCode, sent, revision, disabled: true, detached: true });
  } catch (error) {
    const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/warehouse-key\.spec\.ts:(\d+):\d+/g)]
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
