import { test, expect, type Browser, type Page, type Locator, type Response, type Request } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';
import { check, sample, stages, plan, productReads, resources, saveGuard, type FieldMap, type Stage as AxisStage } from './axis-boundary';
import { taskFilter } from './task-filter';
import { taskAssignment } from './task-assignment';
import { nameOnly, taskBatch, taskPerson, taskGrants, taskStages, isTaskStage, type TaskStage } from './task-profile';
type Stage = AxisStage | TaskStage;
import { hold, exerciseAxis } from './axis-page';

const native: {
  preflight(browser: Browser): Promise<Record<string, number>>;
  intact(): void;
  sibling(page: Page): Promise<Page>;
} = require('./axis-native.cjs');

const roles = '/admin/role';
const fields = roles + '/field-permissions';
const roleList = roles + '/list';
const users = '/admin/user';
const userPage = users + '/page';
const axisWrites = {
  'create-role': ['POST', roles], 'create-viewer': ['POST', users],
  'begin-ranges': ['PUT', roles + '/dataScope'], 'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'],
  login: ['POST', '/admin/login'],
  'color-field-fields': ['PUT', fields], 'back-color-field-fields': ['PUT', fields],
  'size-field-fields': ['PUT', fields], 'back-size-field-fields': ['PUT', fields],
  'color-query-menu': ['PUT', roles + '/menu'], 'back-color-query-menu': ['PUT', roles + '/menu'],
  'size-query-menu': ['PUT', roles + '/menu'], 'back-size-query-menu': ['PUT', roles + '/menu'],
  'saved-fields': ['PUT', fields], 'saved-menu': ['PUT', roles + '/menu'], logout: ['DELETE', '/admin/login'],
  'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields], 'retire-ranges': ['PUT', roles + '/dataScope'],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
} as const;
const writes = {
  ...axisWrites,
  'create-task': ['POST','/admin/order/task'], 'cancel-task': ['PUT','/admin/order/task/cancellations'],
  'noName-fields': axisWrites['begin-fields'], 'nameBack-fields': axisWrites['begin-fields'],
  'noDirectory-menu': axisWrites['begin-menu'], 'directoryBack-menu': axisWrites['begin-menu'],
  'noTarget-fields': axisWrites['begin-fields'], 'targetBack-fields': axisWrites['begin-fields'],
} as const;
type Step = keyof typeof writes;
const fullTaskSteps: Step[] = ['create-role','create-viewer','begin-fields','begin-menu','create-task','login',
  'noName-fields','nameBack-fields','noDirectory-menu','directoryBack-menu','noTarget-fields','targetBack-fields',
  'logout','cancel-task','retire-menu','retire-fields','disable-viewer','unbind-viewer'];
const taskSteps = nameOnly ? [...fullTaskSteps.slice(0,8),...fullTaskSteps.slice(12)] : fullTaskSteps;
const scopeNames = ['颜色档案', '尺码组', '尺码档案', '款号档案'];
const ranges = scopeNames.map((_, i) => ({ dataScopeType: 105 + i, viewType: 1, departmentIds: [] }));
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

function note(stepId: string, data: Record<string, unknown>) {
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, actor: '原开发库测试管理员', ...data }));
}

function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}

function verifyFields(data: Permissions, roleId: string, expected: FieldMap) {
  check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段返回角色不符');
  const found: FieldMap = {};
  for (const group of data.fieldGroups) for (const field of group.fields) {
    const key = group.resourceCode + '.' + field.fieldCode;
    if (field.canView || field.canEdit) {
      check(!found[key] && field.canView, '字段重复或不可查看');
      found[key] = { canView: field.canView, canEdit: field.canEdit };
    }
  }
  check(isDeepStrictEqual(found, expected), '字段授权与权限档不一致');
}

function normalizeBody(step: Step, body: any) {
  if (step.endsWith('-menu')) {
    for (const key of ['beforeMenuIdList', 'menuIdList']) {
      check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
      body[key] = body[key].map(String).sort();
    }
  }
  if (writes[step][1] === fields) {
    const key = (row: { resourceCode: string; fieldCode: string }) => row.resourceCode + '.' + row.fieldCode;
    body.changes.sort((a: Parameters<typeof key>[0], b: Parameters<typeof key>[0]) => key(a).localeCompare(key(b)));
  }
  if (step.endsWith('-ranges')) {
    for (const key of ['beforeDataScopeItemList', 'dataScopeItemList']) {
      body[key].sort((a: typeof ranges[number], b: typeof ranges[number]) => a.dataScopeType - b.dataScopeType);
    }
  }
  return body;
}

async function exercise(browser: Browser, taskMode: boolean) {
  const apply = process.env.DI_AXIS_PRECHECK !== '1';
  const batch = process.env.DI_ROLE_BATCH ?? '';
  const retest = batch === 'DEMO-AX-0102C';
  const duplicate = retest || batch === 'DEMO-AX-0102B';
  check((taskMode ? batch === taskBatch && !process.env.DI_AXIS_RETIRE && (!nameOnly || !process.env.DI_TASK_RESUME) : duplicate || batch === 'DEMO-AX-0102A') && (apply ? process.env.DI_ROLE_APPLY === batch : !process.env.DI_ROLE_APPLY)
    && process.env.TEST_RUN_DIR
    && !process.env.DEBUG && !process.env.PWDEBUG, '本次只接受已独立预检的新窗口');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  const archive = process.env.DI_ROLE_WITNESS_DIR;
  const waitCheckpoint = process.env.DI_ROLE_WAIT_CHECKPOINT === '1';
  check(waitCheckpoint && archive && path.basename(path.dirname(archive)) === (taskMode ? nameOnly ? 'task-name-0102-55' : 'task-self-0102-55' : retest ? 'axis-retest-0102-55' : duplicate ? 'axis-real-0102-55' : 'axis-0102-55'),
    '必须指定独立窗口并启用逐笔见证');
  if (duplicate) {
    const hash = createHash('sha256').update(readFileSync(path.join(path.dirname(archive), retest ? '0023-plan.json' : '0021-plan.json'))).digest('hex').toUpperCase();
    check(hash === (retest ? 'C24A69B1A3995B655A82729D432CC3CBE3672F90097989FA4F28993F5E7642BB' : '4201146EFA035E126ECDBD6D05DF8B3C7DF2DBD71B3C84CF2BBF6C5F375E99BC') && hash === process.env.DI_AXIS_DUPLICATE,
      '同码新增专用计划未通过校验');
  }
  if (taskMode) {
    const raw = readFileSync(path.join(path.dirname(archive), nameOnly ? '0026-plan.json' : '0024-plan.json'));
    const hash = createHash('sha256').update(raw).digest('hex').toUpperCase();
    check(hash === (nameOnly ? '473C80B1C6F5372741F19578E35AACFB1B416F38E2A93C02B3199D26725598BF' :
      'CB3D3C88CB4419CAD36B3C4CEFD9EB5EDDCCF7F52EF356DEFA43434D367FBA91'), '任务演练限定窗口');
    const document = JSON.parse(raw.toString('utf8'));
    check(hash === process.env.DI_TASK_PLAN && document.batch === batch && document.number === (nameOnly ? 26 : 24)
      && isDeepStrictEqual(document.steps, taskSteps) && !Object.keys(document.tables).length
      && !document.layouts.length && !document.mps && isDeepStrictEqual(document.members.roles,[batch]), '本人筛选核对计划不符');
  }
  const username = batch + '-U';
  const realName = taskMode ? taskPerson : retest ? '韩栎' : duplicate ? '梁栩' : '秦沫';
  const phone = process.env.DI_ROLE_SYNTHETIC_PHONE ?? '';
  check(phone === '199' + (taskMode ? nameOnly ? '1029' : '1024' : retest ? '1023' : duplicate ? '1021' : '1004').padStart(8, '0'), '本批合成号码不匹配');
  const steps = taskMode ? taskSteps : Object.keys(axisWrites);
  const grants = (stage: Stage) => {
    check(isTaskStage(stage) === taskMode, '不同业务的授权不可混用');
    return isTaskStage(stage) ? taskGrants(stage) : plan(stage);
  };
  let userId = '', departmentId = '', departmentName = '';
  let created = false, disabled = false, detached = false;
  const failedChecks: string[] = [];
  let awaitingRead: Step | undefined;
  const payload = taskMode
    ? { roleName:'任务本人核对岗' + batch.slice(-5), roleCode:batch, remark:'任务本人筛选演练 ' + batch }
    : { roleName: '款色款码核对岗' + batch.slice(-5), roleCode: batch, remark: '款色款码引用演练 ' + batch };
  const ctx = await admin(browser, 1366);
  const page = await ctx.newPage();
  let roleId = '';
  let pending: Write | undefined;
  let sent = 0;
  let locked = false;
  let initial = '';
  let progress = 'preflight';
  const ordinary = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN',
    viewport: { width: 1366, height: 900 } });
  await ordinary.routeWebSocket('**/*', socket => socket.close());
  let identity = '';
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const guard = () => check(!locked && !pending, '出现未准入请求或写入结果未明，停止后续操作');

  function receipt(step: Step, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) {
    const row = { step, phase, batch, roleId, userId, at: new Date().toISOString(), ...facts };
    for (const dir of archive ? [runDir, archive] : [runDir]) {
      check(!lstatSync(dir).isSymbolicLink(), '证据目录不能使用链接');
      writeFileSync(path.join(dir, step + '-' + phase + '.json'), JSON.stringify(row) + '\n', { flag: 'wx' });
    }
    note(step + '-' + phase, { ...row, actor: (step === 'login' || step === 'logout') && !facts.interrupted ? '专属普通成员' : '原开发库测试管理员' });
  }

  async function verified(step: Step, facts: Record<string, unknown>) {
    guard();
    check(awaitingRead === step, '回读步骤不匹配');
    receipt(step, 'read', { verified: true, ...facts });
    awaitingRead = undefined;
    guard();
    if (waitCheckpoint && archive) {
      // 外部只读校验器自行观察，不从测试进程启动命令或接收业务指令。
      const file = path.join(archive, step + '-checkpoint.json');
      try {
        await expect.poll(() => existsSync(file), { timeout: 270_000 }).toBe(true);
        check(!lstatSync(file).isSymbolicLink(), '回执路径异常');
        const result = JSON.parse(readFileSync(file, 'utf8'));
        check(result.step === step && result.batch === batch && result.verified === true, '独立核对未通过');
        note(step + '-checkpoint', { batch, verified: true });
      } catch {
        failedChecks.push(step);
        note(step + '-checkpoint', { batch, verified: false });
        throw Error('独立见证未通过，不再继续写入');
      }
    }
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

  async function submit(step: Step, body: object, save: Locator) {
    guard();
    check(apply && identity && process.env.DI_ROLE_APPLY === batch, '写入前置条件不足');
    check(!awaitingRead && steps[sent] === step, '前一步未完整回读或步骤顺序错误');
    if (roleId && step !== 'create-viewer') await expect(current).toHaveText(payload.roleName);
    progress = step;
    note(step + '-intent', { batch, roleId, userId, ...(step === 'create-viewer' ? { department: '管理员所属部门', role: batch } :
      step === 'create-role' ? payload : { body }) });
    const ticket: Write = { step, body, method: writes[step][0], path: writes[step][1] };
    pending = ticket;
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request() === ticket.sent, { timeout: 30_000 }), save.click(),
    ]);
    const result = await data(response);
    if (step === 'create-role') {
      check(typeof result === 'string' && /^[1-9]\d{15,18}$/.test(result) && result !== identity, '未确认新增角色 ID');
      roleId = result;
    }
    if (step === 'create-viewer') {
      check(typeof result === 'string' && result.length > 5, '初始凭据未确认');
      initial = result;
      created = true;
    }
    if (step === 'disable-viewer') disabled = true;
    if (step === 'unbind-viewer') detached = true;
    receipt(step, 'ack', { status: response.status(), code: 0 });
    awaitingRead = step;
    pending = undefined;
    // 仅持有到本批首次登录，禁止写入回执或日志。
    return step === 'create-viewer' ? undefined : result;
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
    if (taskMode) {
      await page.bringToFront();
      await page.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'));
    }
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
    verifyFields(await inspect('字段权限', fields, true), roleId, {});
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

  let currentMenu: string[] = [];
  let currentFields: FieldMap = {};
  async function setMenu(step: Step, stage?: Stage) {
    const target = stage ? grants(stage) : { ids: [], leaves: {} };
    const endpoint = roles + '/menu/' + roleId;
    const matches = async (ids: string[]) => {
      const data = await inspect('功能权限', endpoint);
      check(data.roleId === roleId && sameSet(data.selectedMenuId.map(String), ids), '菜单回读与计划不符');
    };
    await verifyMember(false);
    await matches(currentMenu);
    const search = tab.locator('input[placeholder^="搜索菜单"]');
    const dialog = page.locator('.ant-modal-confirm:visible');
    if (currentMenu.length) {
      await button(tab, '清空全部功能').click();
      await expect(dialog).toContainText(payload.roleName);
      await button(dialog, '清空草稿').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    for (const [command, id] of Object.entries(target.leaves)) {
      await search.fill(command);
      const box = tab.locator('input[type=checkbox][value="' + id + '"]');
      await expect(box).toHaveCount(1);
      if (!(await box.isChecked())) await box.click();
      await expect(box).toBeChecked();
    }
    await search.fill('');
    const save = button(tab, '保存');
    await save.click();
    await expect(dialog).toContainText(payload.roleName);
    await submit(step, { roleId, beforeMenuIdList: currentMenu, menuIdList: target.ids }, button(dialog, '保存'));
    await dialog.waitFor({ state: 'hidden' });
    await expect(save).toBeDisabled();
    await matches(target.ids);
    currentMenu = target.ids;
    await verifyStage(step, stage, { menuIds: target.ids, commands: Object.keys(target.leaves) });
  }

  async function setRanges(active: boolean) {
    const step = active ? 'begin-ranges' : 'retire-ranges';
    async function inspectRanges(enabled: boolean) {
      const rows = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
      check(Array.isArray(rows) && rows.length === (enabled ? 4 : 0), '数据范围条数异常');
      if (enabled) for (const { dataScopeType } of ranges) {
        const hits = rows.filter(r => r.dataScopeType === dataScopeType);
        const row = hits[0];
        check(hits.length === 1 && row.viewType === 1 && isDeepStrictEqual(row.departmentIds, [])
          && [row.warehouseIds, row.invalidWarehouseIds].every(x => x == null || isDeepStrictEqual(x, [])), '范围不是本部门');
      }
    }
    await verifyMember(false);
    await inspectRanges(!active);
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    for (const [i, name] of scopeNames.entries()) {
      await search.fill(name);
      const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="' + ranges[i].dataScopeType + '"]');
      await expect(row).toContainText(name);
      const select = row.locator('.ant-select[data-scope-choice]:visible').first();
      await select.locator('.ant-select-selector').click();
      const choice = active ? '本部门' : '未设置';
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible')
        .filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
      await expect(select).toContainText(choice);
    }
    await search.fill('');
    const save = button(tab, '保存');
    await submit(step, { roleId, beforeDataScopeItemList: active ? [] : ranges, dataScopeItemList: active ? ranges : [] }, save);
    await expect(save).toBeDisabled();
    await inspectRanges(active);
    await verified(step, { ranges: active ? ranges : [] });
  }

  async function setFields(step: Step, stage?: Stage) {
    const before = currentFields;
    const after: FieldMap = stage ? grants(stage).fields : {};
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), roleId, before);
    const changes = [];
    const search = tab.getByPlaceholder('搜索模块、字段或编码');
    const none = { canView: false, canEdit: false };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const from = before[key] ?? none;
      const to = after[key] ?? none;
      if (isDeepStrictEqual(from, to)) continue;
      const [resourceCode, fieldCode] = key.split('.');
      await search.fill(resourceCode + ' ' + fieldCode);
      const toggle = tab.locator('[data-group-toggle="' + resourceCode + '"]:visible');
      if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      for (const action of ['view', 'edit'] as const) {
        const prop = action === 'view' ? 'canView' : 'canEdit';
        const box = tab.locator('[data-resource="' + resourceCode + '"][data-field="' + fieldCode + '"][data-action="' + action + '"]');
        const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
        if (action === 'view') await expect(input).toBeChecked({ checked: from.canView });
        if ((await input.isChecked()) !== to[prop]) await box.click();
        await expect(input).toBeChecked({ checked: to[prop] });
      }
      changes.push({ resourceCode, fieldCode, before: from, after: to });
    }
    const save = button(tab, '保存');
    const result = await submit(step, { roleId, changes }, save);
    verifyFields(result, roleId, after);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), roleId, after);
    currentFields = after;
    await verifyStage(step, stage, { fields: after });
  }

  type Snapshot = { version: string; fields: FieldMap; commands: string[] };
  const tabs: Page[] = [];
  const snapshots = new Map<Page, Snapshot>();
  const net = productReads();
  let blocker: Awaited<ReturnType<typeof saveGuard>>;
  let held: Awaited<ReturnType<typeof hold>> | undefined;
  let sessionVersion = '';
  let signedIn = false;
  let currentStage: Stage = 'begin';
  function permission(info: any): Snapshot {
    check(info?.id === userId && info.username === username && info.realName === realName && info.departmentId === departmentId
      && info.disabledFlag === false && info.administratorFlag === false && info.permissionVersion
      && (info.roleIdList == null || isDeepStrictEqual(info.roleIdList, [roleId])), '普通成员身份不符');
    const points = new Set<string>();
    for (const menu of info.menuList) {
      for (const code of [menu.webPerms, menu.apiPerms]) {
        if (typeof code === 'string' && code.includes(':')) points.add(code);
      }
    }
    const active: FieldMap = {};
    for (const entry of info.fieldPermissions) {
      if (!entry.canView && !entry.canEdit) continue;
      const key = entry.resourceCode + '.' + entry.fieldCode;
      check(!active[key] && entry.canView === true, '普通成员字段重复或不可查看');
      active[key] = { canView: entry.canView, canEdit: entry.canEdit };
    }
    return { version: String(info.permissionVersion), fields: active, commands: [...points] };
  }

  function matches(view: Snapshot | undefined, stage: Stage): view is Snapshot {
    const target = grants(stage);
    return !!view && sameSet(view.commands, Object.keys(target.leaves)) && isDeepStrictEqual(view.fields, target.fields);
  }

  async function viewerRoutes() {
    await ordinary.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const resource = url.pathname;
      const method = request.method();
      let part = 'origin';
      try {
        const p = request.frame().page();
        check(tabs.includes(p) && request.frame() === p.mainFrame() && [site, api].includes(url.origin)
          && !url.username && !url.password && !request.redirectedFrom(), '来源不符');
        if (method === 'GET' && url.origin === site && localAsset.test(resource)) return await route.continue();
        part = 'read-scope';
        const meta = ['/admin/login', '/admin/login/two-factor', '/admin/login/permission-version',
          '/admin/support/message/unread-count', '/admin/support/dict/data/list'];
        const allowed = (!taskMode && resources.has(resource)) || (!url.search && (meta.includes(resource)
          || /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(resource)));
        check(allowed && url.origin === api, '未授权资源');
        if (method === 'OPTIONS') return await route.continue();
        check((request.headers().origin === site || method === 'GET' && !request.headers().origin)
          && ['xhr', 'fetch'].includes(request.resourceType()), '非页面请求');
        if (method !== 'GET') {
          part = 'session-write';
          const write = pending;
          check(p === tabs[0] && !locked && write && !write.sent && ['login', 'logout'].includes(write.step)
            && resource === write.path && method === write.method && !url.search, '不允许普通成员提交业务写入');
          if (write.step === 'login') {
            const record = request.postDataJSON();
            check(!request.headers().authorization && /^application\/json\b/i.test(request.headers()['content-type'] ?? '')
              && JSON.stringify(record) === request.postData() && typeof record.password === 'string' && record.password.length > 5
              && record.password !== initial && isDeepStrictEqual({ ...record, password: '' },
                { username, password: '', emailCode: '', captchaCode: '', captchaUuid: '', loginDevice: 1 }), '登录请求边界不符');
          } else check(!request.postData() && signedIn, '退出请求异常');
          write.sent = request;
          sent++;
          receipt(write.step, 'sent', { method, path: resource });
        } else if (resources.has(resource)) {
          part = 'business-read';
          check(p === tabs[0] && !request.postDataBuffer() && !request.isNavigationRequest()
            && !['x-http-method-override','x-method-override','x-source-id','x-source-version','x-webhook-notify','x-webhook-origin']
              .some(k => Object.hasOwn(request.headers(), k)), '禁止跨页或附带额外指令的读取');
          return await net.inspect(route, url);
        }
        if (method === 'GET' && resource !== '/admin/login') return await route.continue();
        part = 'transport';
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          if (method === 'GET') {
            const body = await response.json();
            check(response.status() === 200 && body.code === 0, '身份刷新失败');
            snapshots.set(p, permission(body.data));
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        locked = true;
        const safe = /^\/admin\/[a-zA-Z0-9/-]+$/.test(resource) && url.origin === api ? resource.replace(/\d{6,}/g, ':id') : 'other';
        note('viewer-deny', { batch, actor: '专属普通成员', method, part, route: safe, progress });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
  }

  async function session(step: 'login' | 'logout', action: Locator) {
    guard();
    progress = step;
    check(!awaitingRead && steps[sent] === step && userId && roleId, '会话变化不在计划内');
    const ticket: Write = { step, body: {}, method: writes[step][0], path: writes[step][1] };
    pending = ticket;
    note(step + '-intent', { actor: '专属普通成员', userId, roleId });
    const [response] = await Promise.all([
      tabs[0].waitForResponse(r => r.request() === ticket.sent, { timeout: 30_000 }), action.click(),
    ]);
    const result = await data(response);
    initial = '';
    receipt(step, 'ack', { status: response.status(), code: 0 });
    awaitingRead = step;
    pending = undefined;
    signedIn = step === 'login';
    if (signedIn) {
      const verifiedLogin = permission(result);
      check(matches(verifiedLogin, taskMode ? 'visible' : 'begin'), '首次登录权限不符');
      sessionVersion = verifiedLogin.version;
      snapshots.set(tabs[0], verifiedLogin);
    }
  }

  async function login() {
    const p = await ordinary.newPage();
    tabs.push(p);
    if (!taskMode) blocker = await saveGuard(p, batch, () => { locked = true; }, duplicate ? {
      authorize(stage) {
        guard();
        check(apply && signedIn && tabs.length === 2 && currentStage === stage && tabs.every(t => matches(snapshots.get(t), stage))
          && awaitingRead === stage + '-fields' && process.env.DI_ROLE_APPLY === batch, '不在普通岗撤权核对中');
      },
      record(stage, part, data) {
        const stepId = stage + '-duplicate-' + part;
        const row = { stepId, actor: '专属普通成员', at: new Date().toISOString(), batch, roleId, userId, ...data };
        writeFileSync(path.join(archive!, stepId + '.json'), JSON.stringify(row) + '\n', { flag: 'wx' });
        note(stepId, row);
      },
    } : undefined);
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
      await session('login', p.locator('.login-form button.btn'));
    } finally { initial = ''; }
    await p.waitForURL(url => !url.hash.startsWith('#/login'));
    await Promise.all([
      p.waitForResponse(r => new URL(r.url()).pathname === '/admin/login' && r.request().method() === 'GET').then(data),
      p.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    const sibling = await native.sibling(p);
    tabs.push(sibling);
    await Promise.all([
      sibling.waitForResponse(r => new URL(r.url()).pathname === '/admin/login' && r.request().method() === 'GET').then(data),
      sibling.goto(site + '/#/home', { waitUntil: 'domcontentloaded' }),
    ]);
    await verifyStage('login', taskMode ? 'visible' : 'begin', {});
  }

  async function logout() {
    await tabs[1].close();
    const p = tabs[0];
    await p.bringToFront();
    check(signedIn && (taskMode ? matches(snapshots.get(p), nameOnly ? 'nameBack' : 'targetBack') : matches(snapshots.get(p), 'saved') && blocker.complete()), '退出前身份或提交前检查不足');
    await p.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await session('logout', p.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }));
    await p.waitForURL(url => url.hash.startsWith('#/login'));
    await p.getByPlaceholder('请输入用户名').waitFor();
    await verified('logout', { loggedOut: true });
    await p.close();
  }

  let taskCheck: Awaited<ReturnType<typeof taskFilter>> | undefined;
  let proof: Awaited<ReturnType<ReturnType<typeof taskAssignment>['create']>> | undefined;

  async function verifyTask(step:Step, stage:TaskStage, facts:Record<string, unknown>) {
    check(taskMode && signedIn && proof && proof.userId === userId && tabs.length === 2, '未核到本批任务和身份');
    const [a,b] = tabs;
    const before = sessionVersion;
    const reopening = !taskCheck;
    async function refresh(target: Page) {
      await target.bringToFront();
      await expect.poll(() => {
        guard();
        const now = snapshots.get(target);
        return matches(now,stage) && (reopening ? now.version === before : now.version !== before);
      },{timeout:90000}).toBe(true);
      return snapshots.get(target)!.version;
    }
    const version = await refresh(a);
    check(await refresh(b) === version, '任务双页身份不一致');
    await a.bringToFront();
    await a.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'));
    sessionVersion = version;
    if (reopening) {
      taskCheck = await taskFilter(a, {userId, taskId:proof.taskId, number:proof.number}, stage);
    }
    check(taskCheck, '未打开本人任务');
    progress = 'task-' + stage;
    const result = await taskCheck.run(stage);
    guard();
    check(tabs.every(t => matches(snapshots.get(t), stage) && snapshots.get(t)?.version === version), '任务核对时权限变动');
    if (step === 'login' && sent === 6 && !awaitingRead) {
      note('resumed-visible',result);
      return;
    }
    await verified(step,{...facts, ...result, taskId:proof.taskId, number:proof.number, stage, matched:true, tabs:2});
  }

  async function taskCycle(resume = false, start:TaskStage = 'visible') {
    if (!resume) {
      check(taskMode && steps === taskSteps && !currentMenu.length && !Object.keys(currentFields).length, '非空角色');
      await setFields('begin-fields','visible');
      await setMenu('begin-menu','visible');
    }
    const ops = await ctx.newPage();
    const dueDate = '2027-01-08';
    const flow = taskAssignment(ops, {
      userId,username,dueDate,apply,
      async witness(step,phase,row) {
        guard();
        check(roleId && userId && row.userId === userId && created && !disabled && !signedIn
          && process.env.DI_ROLE_APPLY === batch && apply, '仅允许本批成员');
        if (phase === 'sent') {
          check(!awaitingRead && steps[sent] === step && row.method === writes[step][0] && row.path === writes[step][1],
            '任务写入顺序不符');
          sent++;
          awaitingRead = step;
        }
        check(awaitingRead === step && steps[sent - 1] === step, '任务接收顺序错误');
        if (phase === 'read') await verified(step,row);
        else receipt(step,phase,row);
      },
    });
    if (resume) {
      progress = 'resume-task';
      proof = await flow.verify({taskId:'2139254131511001089', number:'OT2701021455056833', userId, dueDate, version:0, status:'PENDING'});
      if (!signedIn) await verified('create-task',{...proof, title:batch + '-核对工艺单', productionId:'2138068063851905026',
        productionNo:'MO2612300822034377',cancelReason:''});
    } else {
      progress = 'task-preview';
      await flow.preview();
      progress = 'create-task';
      proof = await flow.create();
    }
    check(proof.userId === userId && proof.status === 'PENDING' && proof.version === 0 &&
      (start === 'visible' ? !awaitingRead : signedIn && awaitingRead === 'noName-fields'), '新任务未核对');
    if (!signedIn) await login();
    else {
      progress = 'resume-session';
      const first = await ordinary.newPage();
      for (const p of [first, await native.sibling(first)]) {
        tabs.push(p);
        await Promise.all([
          p.waitForResponse(r => new URL(r.url()).pathname === '/admin/login' && r.request().method() === 'GET').then(data),
          p.goto(site + '/#/home', { waitUntil:'domcontentloaded' }),
        ]);
        const state = snapshots.get(p);
        check(matches(state,start) && (!sessionVersion || sessionVersion === state.version),'原会话身份或权限异常');
        sessionVersion = state.version;
      }
      if (start === 'visible') await verifyStage('login','visible',{});
      else {
        check(awaitingRead && steps[sent - 1] === awaitingRead, '换权未签收');
        await verifyStage(awaitingRead,start,String(awaitingRead).endsWith('-fields') ? {fields:currentFields} :
          {menuIds:currentMenu, commands:Object.keys(taskGrants(start).leaves)});
      }
    }
    for (const stage of taskStages.slice(taskStages.indexOf(start)+1, nameOnly ? 3 : undefined)) {
      check(taskCheck && tabs.length === 2, '缺少原始查询');
      await taskCheck.prepare(stage);
      await tabs[1].bringToFront();
      await tabs[0].waitForFunction(() => document.hidden);
      progress = stage + '-permissions';
      if (stage === 'noDirectory' || stage === 'directoryBack') await setMenu((stage + '-menu') as Step,stage);
      else await setFields((stage + '-fields') as Step,stage);
    }
    await taskCheck!.dispose();
    await logout();
    progress = 'cancel-task';
    await ops.bringToFront();
    const cancelled = await flow.cancel(proof);
    check(cancelled.taskId === proof.taskId && cancelled.status === 'CANCELLED' && cancelled.version === 1 && !awaitingRead, '撤销任务未完成');
    await ops.close();
    await selectOwned();
    await setMenu('retire-menu');
    await setFields('retire-fields');
    await retireMember();
  }

  async function verifyStage(step: Step, stage: Stage | undefined, facts: Record<string, unknown>) {
    if (!stage || step === 'begin-menu' || step === 'begin-fields' || step === 'saved-fields') {
      await verified(step, facts);
      return;
    }
    currentStage = stage;
    if (isTaskStage(stage)) return verifyTask(step, stage, facts);
    const [a, b] = tabs;
    const before = sessionVersion;
    const advance = async (p: Page) => {
      await p.bringToFront();
      await expect.poll(() => {
        guard();
        const current = snapshots.get(p);
        return matches(current, stage) && (stage === 'begin' ? current.version === before : current.version !== before);
      }, { timeout: 95_000 }).toBe(true);
      return snapshots.get(p)!.version;
    };
    progress = stage + '-native';
    check((stage === 'begin' && !held) || (held && await held.hidden()), '普通岗旧页没有在后台等待');
    net.begin(stage);
    const version = await advance(a);
    const returnFacts = held ? await held.verify() : { trustedReturns: 0, oldFramesCovered: 0, overlayFramesCovered: 0 };
    held = undefined;
    check(await advance(b) === version, '两页权限版本不同');
    sessionVersion = version;
    await a.bringToFront();
    await a.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'), undefined, { timeout: 30_000 });
    const next = stages[stages.indexOf(stage) + 1];
    const verifyActor = () => {
      guard();
      check(tabs.every(t => matches(snapshots.get(t), stage) && snapshots.get(t)?.version === version), '普通岗身份或权限版本变化');
    };
    verifyActor();
    note(stage + '-intent', { actor: '专属普通成员', stage, target: sample.code, version: sample.version, tabs: tabs.length });
    const result = await exerciseAxis(a, stage, next, batch, net, blocker, verifyActor, part => { progress = stage + '-' + part; });
    if (result.held) held = await hold(a, b, result.held, batch, net);
    verifyActor();
    await verified(step, { ...facts, ...result.facts, ...returnFacts, itemId: sample.id, version: sample.version,
      tabs: tabs.length, businessWrites: 0 });
  }

  page.on('response', r => {
    const url = new URL(r.url());
    if (url.pathname === '/admin/login' || url.pathname === roleList || r.status() >= 400)
      note('response', { route: url.pathname === roleList ? 'roles' : url.pathname === '/admin/login' ? 'identity' : 'resource', status: r.status() });
  });
  try {
    await viewerRoutes();
    await ctx.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const method = request.method();
      try {
        check([site, api].includes(url.origin) && !url.username && !url.password && !request.redirectedFrom()
          && request.frame() === page.mainFrame(), '来源或页面不符');
        if (method === 'GET' && url.origin === site && /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(path)) {
          return await route.continue();
        }
        if (method === 'GET' && allowRead(url)) return await route.continue();
        if (method === 'OPTIONS' && url.origin === api && (allowRead(url) || path === pending?.path ||
          path === userPage || path === '/admin/support/feedback/page')) return await route.continue();
        if (method === 'GET' && path === userPage) {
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
        if (method === 'GET' && path === '/admin/support/feedback/page') {
          check(url.searchParams.size === 2 && url.searchParams.get('pageNum') === '1' && url.searchParams.has('pageSize'), '反馈范围未确认');
          url.searchParams.set('startDate', '2000-01-01');
          url.searchParams.set('endDate', '2000-01-01');
          return await route.continue({ url: url.href });
        }
        const write = pending;
        check(!locked && apply && write && !['login', 'logout'].includes(write.step) && !write.sent && url.origin === api && !url.search && path === write.path
          && method === write.method && request.headers().origin === site && ['xhr', 'fetch'].includes(request.resourceType())
          && /^application\/json\b/i.test(request.headers()['content-type'] ?? ''), '未授权请求');
        const body = request.postDataJSON();
        check(JSON.stringify(body) === request.postData() &&
          isDeepStrictEqual(normalizeBody(write.step, body), normalizeBody(write.step, write.body)), '请求体不符');
        write.sent = request;
        sent++;
        receipt(write.step, 'sent', { method, path });
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25_000 });
        try {
          check(response.status() === 200, '写入状态未确认');
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        locked = true;
        note('deny', { batch, method, path: url.origin === api ? path.replace(/\d{6,}/g, ':id').slice(0, 80) : '非接口资源', type: request.resourceType() });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    if (process.env.DI_TASK_RESUME) {
      const fromName = process.env.DI_TASK_RESUME === 'noName';
      const connected = fromName || process.env.DI_TASK_RESUME === 'login';
      const start = fromName ? 'noName' : 'visible';
      if (fromName) check(createHash('sha256').update(readFileSync(path.join(archive,'noName-fields-ack.json'))).digest('hex').toUpperCase()
        === '28B2F933A9FD83C4843E1943A95B498A5C79D4EDE36BE5852E1948A78D2AE4E7' &&
        !existsSync(path.join(archive,'nameBack-fields-sent.json')),'撤姓名回执异常');
      check(taskMode && apply && (connected || process.env.DI_TASK_RESUME === 'created') && path.resolve(archive) === archive &&
        path.basename(archive) === batch && !lstatSync(archive).isSymbolicLink(), '仅允许接续已签收任务');
      const ack = path.join(archive,'create-task-ack.json');
      check(createHash('sha256').update(readFileSync(ack)).digest('hex').toUpperCase() ===
        '05A7CD2F83722F0C231BD3A6A9135AB585C795B57424CF2AB3BA95DFF14156CF' &&
        (connected ? !existsSync(path.join(archive,fromName ? 'noName-fields-read.json' : 'noName-fields-sent.json')) :
          !existsSync(path.join(archive,'create-task-read.json')) && !existsSync(path.join(archive,'login-sent.json'))), '回执状态已变');
      const prior = JSON.parse(readFileSync(ack,'utf8'));
      check(prior.roleId === '2139253943618764801' && prior.userId === '2139254009075073025' && prior.batch === batch
        && prior.taskId === '2139254131511001089' && prior.code === 0, '签收任务身份异常');
      for (const step of steps.slice(0,connected ? 6 : 4)) {
        const proof = JSON.parse(readFileSync(path.join(archive,step + '-checkpoint.json'),'utf8'));
        check(proof.batch === batch && proof.step === step && proof.verified === true,'缺少独立见证');
      }
      const stash = path.resolve(__dirname,'../temp',fromName ? 'attempt-20270102160108748' : connected ? 'attempt-20270102155923837' : 'attempt-20270102155407770','interrupted-viewer.dpapi');
      check(!lstatSync(stash).isSymbolicLink(), '专属身份路径不符');
      const saved = spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
        '$s=[Console]::In.ReadToEnd();[System.Net.NetworkCredential]::new("",(ConvertTo-SecureString $s)).Password'],
        {input:readFileSync(stash),encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:16000000});
      check(saved.status === 0 && !saved.stderr, '未能接续本批身份');
      let v;
      try { v = JSON.parse(Buffer.from(saved.stdout.trim(),'base64').toString('utf8')); }
      catch { throw Error('本批身份不完整'); }
      check(v.batch === batch && v.roleId === prior.roleId && v.userId === prior.userId && typeof v.initial === 'string' &&
        (connected ? v.state && v.session && !v.initial : !v.state && !v.session && v.initial.length),'本批身份不同');
      mkdirSync(runDir,{recursive:true});
      roleId = prior.roleId;
      userId = prior.userId;
      initial = v.initial;
      created = true;
      sent = fromName ? 7 : connected ? 6 : 5;
      if (fromName) awaitingRead = 'noName-fields';
      if (connected) {
        check(v.state.origins.length === 1 && v.state.origins[0].origin === site &&
          v.state.cookies.every((c: {domain:string})=>c.domain === '127.0.0.1'),'会话来源异常');
        await ordinary.setStorageState(v.state);
        await ordinary.addInitScript(({origin,session}:{origin:string; session:Record<string,string>})=>{
          if (location.origin === origin) for (const [k,value] of Object.entries(session)) sessionStorage.setItem(k,value);
        }, {origin:site,session:v.session});
        signedIn = true;
      } else awaitingRead = 'create-task';
      currentFields = taskGrants(start).fields;
      currentMenu = taskGrants(start).ids;
      progress = 'resume-grants';
      await selectOwned();
      await verifyMember(false);
      await verifyUser(false,true);
      await selectOwned();
      verifyFields(await inspect('字段权限', fields, true), roleId, currentFields);
      const menu = await inspect('功能权限', roles + '/menu/' + roleId);
      check(menu.roleId === roleId && sameSet(menu.selectedMenuId.map(String), currentMenu),'菜单不同');
      const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
      check(Array.isArray(scopes) && !scopes.length, '范围不同');
      await taskCycle(true,start);
      guard();
      check(Number(sent) === steps.length && !awaitingRead && disabled && detached && !signedIn && !failedChecks.length,'本人核对退场不完整');
      note('readback', { batch, roleId, userId, writes: sent, members: 0, grants: 0, checkpoints: waitCheckpoint });
      return;
    }
    if (process.env.DI_AXIS_RETIRE) {
      check(apply && duplicate && batch === 'DEMO-AX-0102B' && process.env.DI_AXIS_RETIRE === batch
        && path.resolve(archive) === archive && path.basename(archive) === batch && !lstatSync(archive).isSymbolicLink(),
      '仅限本批超时后的清退');
      const digest = (name: string) => createHash('sha256').update(readFileSync(name)).digest('hex').toUpperCase();
      const last = 'back-color-field-fields';
      const recovered = path.join(path.dirname(archive), 'db-' + last + '.json');
      check(digest(recovered) === 'D7D6EF12E699856EFF017FEA0B0E7099E4D9F561DEC54D0ABEDFD20D94BEBBE9'
        && digest(path.join(archive, last + '-checkpoint.json')) === 'A7CF1B3BF032122C5222F2673A3D6D2675C238A7C7BEF891DD392847FB5A9AAF',
      '须保留原超时回执及独立补核结果');
      const prior = JSON.parse(readFileSync(path.join(archive, last + '-read.json'), 'utf8'));
      check(prior.batch === batch && prior.roleId === '2139244157942628353' && prior.userId === '2139244225613529089'
        && prior.verified && prior.stage === 'back-color-field' && !existsSync(path.join(archive, 'size-field-fields-sent.json')),
      '退场前状态已变化');
      created = true;
      roleId = prior.roleId;
      userId = prior.userId;
      currentFields = plan('back-color-field').fields;
      currentMenu = plan('back-color-field').ids;
      check(isDeepStrictEqual(prior.fields, currentFields), '授权基准不同');
      await selectOwned();
      await verifyMember(false);
      await verifyUser(false, true);
      await selectOwned();
      mkdirSync(runDir, { recursive:true });
      // 执行中断后只核现态，未实施的授权变更和主动退出均不得计入通过。
      for (const name of steps.slice(8, 17)) {
        const step = name as Step;
        progress = 'inspect-' + step;
        const isField = step.endsWith('-fields');
        const heading = isField ? '字段权限' : step === 'logout' ? '员工列表' : '功能权限';
        const endpoint = isField ? fields : step === 'logout' ? roles + '/user/page' : roles + '/menu/' + roleId;
        const reason = { interrupted:true, browserStepPerformed:false, action:'管理员只读核对现态' };
        await setting.getByRole('tab', { name: heading, exact:true }).click();
        const refresh = button(tab, heading === '员工列表' ? '查询' : '刷新');
        await expect(refresh).toBeEnabled();
        await expect(tab.locator('.ant-spin-spinning,.ant-btn-loading')).toHaveCount(0, { timeout:20000 });
        guard();
        note('inspect-' + step, { batch, roleId, userId, heading, ...reason });
        const [req] = await Promise.all([page.waitForRequest(r => {
          const url = new URL(r.url());
          return r.method() === 'GET' && url.origin === api && url.pathname === endpoint && allowRead(url);
        }), refresh.click()]);
        receipt(step, 'sent', { method:req.method(), path:new URL(req.url()).pathname, ...reason });
        const res = await req.response();
        check(res, '无回读响应');
        const result = await data(res);
        receipt(step, 'ack', { status:res.status(), code:0, ...reason });
        await expect(current).toHaveText(payload.roleName);
        let observed;
        if (isField) {
          verifyFields(result, roleId, currentFields);
          observed = { fields:currentFields };
        } else if (step === 'logout') {
          const person = result.list?.[0];
          check(Number(result.total) === 1 && result.list.length === 1 && person.id === userId && person.username === username
            && person.realName === realName && person.disabledFlag === false && person.administratorFlag !== true, '成员状态变化');
          observed = { members:1, bound:true, loggedOut:false };
        } else {
          check(result.roleId === roleId && sameSet(result.selectedMenuId.map(String), currentMenu), '菜单状态变化');
          observed = { menuIds:currentMenu };
        }
        awaitingRead = step;
        await verified(step, { ...reason, ...observed });
      }
      sent = steps.indexOf('retire-menu');
      await setMenu('retire-menu');
      await setFields('retire-fields');
      await setRanges(false);
      await retireMember();
      guard();
      check(sent === steps.length && !awaitingRead && disabled && detached && !failedChecks.length, '清退未完成');
      note('retired-after-interruption', { batch, roleId, userId, adminReads:9, cleanupWrites:5, businessPass:false, logoutAcknowledged:false });
      return;
    }
    note('preflight', { batch, apply, expected: '全新空角色，无同名或同码' });
    check((await open()).length === 0, '批号或名称已用，停止且不重发');
    {
      await newMember(true);
      await page.goto('about:blank');
      check((await open()).length === 0, '提交前角色查重不通过');
    }
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(0);
    await button(list, '新建').click();
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入角色名称') });
    await panel.getByPlaceholder('请输入角色名称').fill(payload.roleName);
    await panel.getByPlaceholder('请输入角色编码').fill(batch);
    await panel.getByPlaceholder('请输入角色备注').fill(payload.remark);
    await expect(button(panel, '保存')).toBeEnabled();
    guard();
    note('form', { batch, ...payload, collisions: 0, writes: sent });
    if (!apply) {
      if (taskMode) {
        progress = 'source-preview';
        const preview = await ctx.newPage();
        await taskAssignment(preview, { userId:'', username, dueDate:'2027-01-08' }).preview();
        note('source-verified',{ batch, productionNo:'MO2612300822034377', writes:0 });
        await preview.close();
      }
      return;
    }
    check(!existsSync(path.join(runDir, 'create-role-sent.json')), '不能复用已发目录');
    mkdirSync(runDir, { recursive: true });
    if (archive) {
      check(path.isAbsolute(archive) && path.basename(archive) === batch && path.resolve(archive) === archive
        && !existsSync(archive) && !lstatSync(path.dirname(archive)).isSymbolicLink(), '批号证据目录必须为新目录');
      mkdirSync(archive);
    }
    await submit('create-role', payload, button(panel, '保存'));
    note('created', { batch, roleId });
    await expect(panel).toContainText('角色详情');
    await selectOwned();
    await checkEmptyRole();
    await verified('create-role', { members: 0, grants: 0 });
    await newMember(false);
    if (taskMode) {
      await taskCycle();
      guard();
      check(sent === steps.length && !awaitingRead && disabled && detached && !signedIn && !failedChecks.length, '本人核对退场不完整');
      note('readback', { batch, roleId, userId, writes: sent, members: 0, grants: 0, checkpoints: waitCheckpoint });
      return;
    }
    progress = 'scope-form';
    await setRanges(true);
    progress = 'field-form';
    await setFields('begin-fields', 'begin');
    progress = 'menu-form';
    await setMenu('begin-menu', 'begin');
    progress = 'login-form';
    await login();
    for (const stage of stages.slice(1)) {
      check(held && await held.hidden(), '变更前普通成员没有留在后台');
      progress = stage + '-permissions';
      if (stage === 'saved' || stage.endsWith('-field')) await setFields((stage + '-fields') as Step, stage);
      if (stage === 'saved' || stage.endsWith('-query')) await setMenu((stage + '-menu') as Step, stage);
    }
    await logout();
    await setMenu('retire-menu');
    await setFields('retire-fields');
    await setRanges(false);
    await retireMember();
    guard();
    check(sent === steps.length && !awaitingRead && disabled && detached && !signedIn, '未完成 22 步写入、退出和清退');
    check(failedChecks.length === 0, '外部回读存在缺口，保留回执且不重复提交');
    note('readback', { batch, roleId, userId, writes: sent, members: 0, grants: 0, checkpoints: waitCheckpoint });
  } catch (error) {
    const frames = error instanceof Error ? [...(error.stack ?? '').matchAll(/(?:axis-(?:return\.spec|page|boundary)|task-(?:filter|assignment))\.ts:(\d+):\d+/g)].slice(0, 4).map(match => match[1]) : [];
    note('interrupted', { progress, frames, writes: sent, awaitingRead, task:taskMode,
      issues: ['Timeout','toHaveCount','toHaveText','toBeVisible','strict mode','toBeEnabled','toBeDisabled','toHaveAttribute']
        .filter(key=>String(error).includes(key)) });
    // 仅当本批专属普通岗中断时，暂存同一测试身份以核清已经提交的操作。不保存管理员会话。
    if (taskMode && created && userId && !disabled && (initial || signedIn) && !pending && !locked) {
      const active = tabs[0];
      const originOk = active && new URL(active.url()).origin === site;
      if (initial || originOk) {
        const payload = { batch, roleId, userId, initial, state:signedIn ? await ordinary.storageState() : null,
          session:signedIn ? await active.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage))) : null };
        const result = spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
          '$s=[Console]::In.ReadToEnd(); ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)'],
        { input:Buffer.from(JSON.stringify(payload)).toString('base64'), encoding:'utf8',timeout:12000,windowsHide:true,maxBuffer:16_000_000 });
        if (result.status === 0 && !result.stderr && /^01000000[0-9a-f]+$/i.test(result.stdout.trim())) {
          writeFileSync(path.join(runDir,'interrupted-viewer.dpapi'),result.stdout.trim(),{flag:'wx'});
        }
      }
    }
    // 不把原始异常、用户资料、登录表单或凭据写入报告。未决写入由独立见证逐笔核查。
    throw Error('本批中止，核对最近一次见证后处理，禁止重试。阶段 ' + progress);
  } finally {
    initial = '';
    note('close', { batch, roleId, userId, sent, locked, pending: pending?.step, awaitingRead, failedChecks,
      created, disabled, detached, signedIn, currentStage });
    await Promise.all([ordinary.close(), ctx.close()]);
  }
}

test('AX-216 款色与款码，原生切回两帧、受限保存与回执、原行放弃重开', async ({ browser }, info) => {
  test.setTimeout(1_500_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');
  check(process.env.DI_AXIS_NATIVE === '1' && info.project.use.channel === 'msedge', '必须独占原生切签进程');
  note('native-blank', await native.preflight(browser));
  try { await exercise(browser, false); } finally { native.intact(); }
});

test(nameOnly ? 'OT-061B 原页撤姓名清除本人筛选并复授' : 'OT-061 本人有任务时单撤姓名、员工查询和责任人，复授重选', async ({ browser }, info) => {
  test.setTimeout(1_500_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1 && info.project.use.trace === 'off'
    && info.project.use.screenshot === 'off' && info.project.use.video === 'off' && info.project.use.headless === true
    && process.env.DI_AXIS_NATIVE === '1' && info.project.use.channel === 'msedge', '本人核对须单独无录制进程');
  note('native-blank', await native.preflight(browser));
  try { await exercise(browser, true); } finally { native.intact(); }
});
