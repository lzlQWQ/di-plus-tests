import { test, expect, type Browser, type Page, type Locator, type Response, type Request } from '@playwright/test';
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
const writes = {
  'create-role': ['POST', roles], 'create-viewer': ['POST', users],
  'begin-ranges': ['PUT', roles + '/dataScope'], 'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'],
  login: ['POST', '/admin/login'], revoke: ['PUT', fields], restore: ['PUT', fields], logout: ['DELETE', '/admin/login'],
  'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields], 'retire-ranges': ['PUT', roles + '/dataScope'],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
} as const;
type Step = keyof typeof writes;
const field = { resourceCode: 'productItem', fieldCode: 'ext_2138211587129868289' };
const sample = { id: '2138209282452094977', code: 'DEMO-R1230-IT', version: 5,
  label: 'DEMO款号核对1230', value: 'DEMO-IT-1230' };
const item = '/admin/product/item';
const itemPage = item + '/page';
const itemDetail = item + '/' + sample.id;
const schema = item + '/extensions';
const baseFields = ['code', 'name'];
const fullFields = [...baseFields, field.fieldCode];
const commands = ['product:item:query', 'product:item:queryFormalItem'];
const menuIds = ['553', '554', '563', '5445'];
const ranges = [{ dataScopeType: 108, viewType: 1, departmentIds: [] }];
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

function verifyFields(data: Permissions, roleId: string, allowed: string[]) {
  check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段返回角色不符');
  const found: string[] = [];
  for (const group of data.fieldGroups) {
    for (const entry of group.fields) {
      const target = group.resourceCode === field.resourceCode && fullFields.includes(entry.fieldCode);
      if (target) found.push(entry.fieldCode);
      check(entry.canEdit === false && entry.canView === (target && allowed.includes(entry.fieldCode)), '字段授权与计划不一致');
    }
  }
  check(sameSet(found, fullFields), '缺少款号字段或字段重复');
}

function normalizeBody(step: Step, body: any) {
  if (step.endsWith('-menu')) {
    for (const key of ['beforeMenuIdList', 'menuIdList']) {
      check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
      body[key] = body[key].map(String).sort();
    }
  }
  if (writes[step][1] === fields) body.changes.sort((a: typeof field, b: typeof field) => a.fieldCode.localeCompare(b.fieldCode));
  return body;
}

async function exercise(browser: Browser) {
  const apply = true;
  const batch = process.env.DI_ROLE_BATCH ?? '';
  check(batch === 'DEMO-RA-0101B' && process.env.DI_ROLE_APPLY === batch && process.env.TEST_RUN_DIR
    && !process.env.DEBUG && !process.env.PWDEBUG, '本次只接受已独立预检的新窗口');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  const archive = process.env.DI_ROLE_WITNESS_DIR;
  const waitCheckpoint = process.env.DI_ROLE_WAIT_CHECKPOINT === '1';
  check(waitCheckpoint && archive && path.basename(path.dirname(archive)) === 'role-0101-55b', '必须指定第十二窗并启用逐笔见证');
  const username = batch + '-U';
  const realName = '林晞';
  const phone = process.env.DI_ROLE_SYNTHETIC_PHONE ?? '';
  check(phone === '199' + '1002'.padStart(8, '0'), '本批合成号码不匹配');
  const steps = Object.keys(writes);
  let userId = '', departmentId = '', departmentName = '';
  let created = false, disabled = false, detached = false;
  const failedChecks: string[] = [];
  let awaitingRead: Step | undefined;
  const payload = { roleName: '款号资料核对岗0101B', roleCode: batch, remark: '款号字段授权演练 ' + batch };
  const ctx = await admin(browser, 1366);
  const page = await ctx.newPage();
  let roleId = '';
  let pending: Write | undefined;
  let sent = 0;
  let locked = false;
  let initial = '';
  let granted = false;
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
    note(step + '-' + phase, { ...row, actor: step === 'login' || step === 'logout' ? '专属普通成员' : '原开发库测试管理员' });
  }

  async function verified(step: Step, facts: Record<string, unknown>) {
    check(awaitingRead === step, '回读步骤不匹配');
    receipt(step, 'read', { verified: true, ...facts });
    awaitingRead = undefined;
    guard();
    if (waitCheckpoint && archive) {
      // 外部只读校验器自行观察，不从测试进程启动命令或接收业务指令。
      const file = path.join(archive, step + '-checkpoint.json');
      try {
        await expect.poll(() => existsSync(file), { timeout: 25_000 }).toBe(true);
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
    verifyFields(await inspect('字段权限', fields, true), roleId, []);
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


  function checkMenu(data: { roleId: string; selectedMenuId: string[] }, active: boolean) {
    check(data.roleId === roleId && sameSet(data.selectedMenuId.map(String), active ? menuIds : []), '菜单回读与计划不符');
  }

  async function setMenu(active: boolean) {
    const step = active ? 'begin-menu' : 'retire-menu';
    const endpoint = roles + '/menu/' + roleId;
    await verifyMember(false);
    checkMenu(await inspect('功能权限', endpoint), !active);
    const search = tab.locator('input[placeholder^="搜索菜单"]');
    const dialog = page.locator('.ant-modal-confirm:visible');
    if (active) {
      for (const [i, id] of ['554', '5445'].entries()) {
        await search.fill(commands[i]);
        const target = tab.locator('input[type=checkbox][value="' + id + '"]');
        await expect(target).toHaveCount(1);
        if (!(await target.isChecked())) await target.click();
        await expect(target).toBeChecked();
      }
      await search.fill('');
    } else {
      await button(tab, '清空全部功能').click();
      await expect(dialog).toContainText(payload.roleName);
      await button(dialog, '清空草稿').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    const save = button(tab, '保存');
    await save.click();
    await expect(dialog).toContainText(payload.roleName);
    await submit(step, { roleId, beforeMenuIdList: active ? [] : menuIds, menuIdList: active ? menuIds : [] }, button(dialog, '保存'));
    await dialog.waitFor({ state: 'hidden' });
    await expect(save).toBeDisabled();
    checkMenu(await inspect('功能权限', endpoint), active);
    await verified(step, { menuIds: active ? menuIds : [], commands: active ? commands : [] });
  }

  async function setRanges(active: boolean) {
    const step = active ? 'begin-ranges' : 'retire-ranges';
    async function inspectRanges(enabled: boolean) {
      const rows = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
      check(Array.isArray(rows) && rows.length === Number(enabled), '数据范围条数异常');
      if (enabled) {
        const row = rows[0];
        check(row.dataScopeType === 108 && row.viewType === 1 && isDeepStrictEqual(row.departmentIds, [])
          && [row.warehouseIds, row.invalidWarehouseIds].every(x => x == null || isDeepStrictEqual(x, [])), '并非款号本部门范围');
      }
    }
    await verifyMember(false);
    await inspectRanges(!active);
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    await search.fill('款号档案');
    const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="108"]');
    await expect(row).toContainText('款号档案');
    const select = row.locator('.ant-select[data-scope-choice]:visible').first();
    await select.locator('.ant-select-selector').click();
    const choice = active ? '本部门' : '未设置';
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible')
      .filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
    await expect(select).toContainText(choice);
    await search.fill('');
    const save = button(tab, '保存');
    await submit(step, { roleId, beforeDataScopeItemList: active ? [] : ranges, dataScopeItemList: active ? ranges : [] }, save);
    await expect(save).toBeDisabled();
    await inspectRanges(active);
    await verified(step, { ranges: active ? ranges : [] });
  }

  async function setFields(step: 'begin-fields' | 'revoke' | 'restore' | 'retire-fields') {
    const before = step === 'begin-fields' ? [] : step === 'restore' ? baseFields : fullFields;
    const after = step === 'retire-fields' ? [] : step === 'revoke' ? baseFields : fullFields;
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), roleId, before);
    const changes = [];
    const search = tab.getByPlaceholder('搜索模块、字段或编码');
    for (const code of fullFields) {
      if (before.includes(code) === after.includes(code)) continue;
      await search.fill(field.resourceCode + ' ' + code);
      const box = tab.locator('[data-resource="productItem"][data-field="' + code + '"][data-action="view"]');
      const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
      await expect(input).toBeChecked({ checked: before.includes(code) });
      await box.click();
      await expect(input).toBeChecked({ checked: after.includes(code) });
      changes.push({ resourceCode: field.resourceCode, fieldCode: code,
        before: { canView: before.includes(code), canEdit: false }, after: { canView: after.includes(code), canEdit: false } });
    }
    const save = button(tab, '保存');
    const result = await submit(step, { roleId, changes }, save);
    granted = after.includes(field.fieldCode);
    verifyFields(result, roleId, after);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), roleId, after);
    if (step === 'begin-fields' || step === 'retire-fields') await verified(step, { fields: after, canEdit: false });
    else await observe(step);
  }


  type Snapshot = { version: string; visible: boolean };
  const tabs: Page[] = [];
  const snapshots = new Map<Page, Snapshot>();
  const latestSchema = new Map<Page, boolean>();
  const previous = new Map<Page, string>();
  const searching = new Set<Page>();
  let sessionVersion = '';
  let signedIn = false;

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
    check(sameSet([...points], commands), '登录权限点与专属角色不符');
    const keys = [];
    for (const entry of info.fieldPermissions) {
      if (!entry.canView && !entry.canEdit) continue;
      check(entry.resourceCode === field.resourceCode && entry.canView === true && entry.canEdit === false, '出现额外字段或修改权');
      keys.push(entry.fieldCode);
    }
    const visible = keys.includes(field.fieldCode);
    check(sameSet(keys, visible ? fullFields : baseFields), '普通成员有效字段不符');
    return { version: String(info.permissionVersion), visible };
  }

  function assertHidden(data: unknown) {
    const text = JSON.stringify(data);
    check([field.fieldCode, sample.label, sample.value].every(value => !text.includes(value)), '撤权后仍返回字段、定义或原值');
  }

  function checkRecord(data: any, view: boolean, list: boolean) {
    if (list) check(Number(data.total) === 1 && data.list.length === 1, '列表未唯一命中专属样本');
    const row = list ? data.list[0] : data;
    check(row.id === sample.id && row.version === sample.version && row.code === sample.code && !!row.name, '原款主键、版本或款号不符');
    if (view) check(isDeepStrictEqual(row.extensions, { [field.fieldCode]: [sample.value] }), '非空动态字段与样本不符');
    else assertHidden(data);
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
          '/admin/support/message/unread-count', '/admin/support/dict/data/list', item + '/options', schema,
          '/admin/pageFields/productItem/extensions', itemDetail];
        const allowed = resource === itemPage || (!url.search && (meta.includes(resource)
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
        } else if (resource === itemPage) {
          part = 'item-filter';
          const q = url.searchParams;
          check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') && new Set(q.keys()).size === q.size
            && [...q.keys()].every(k => ['pageNum', 'pageSize', 'keyword', 'designFlag'].includes(k))
            && (!q.has('designFlag') || q.get('designFlag') === 'false'), '款号列表筛选超出本批');
          if (!q.get('keyword') && !searching.has(p)) q.set('keyword', sample.code);
          check(q.get('keyword') === sample.code, '仅自动首屏可以收窄，显式查询必须原生提交本款');
        }
        const checked = [itemPage, itemDetail, schema, '/admin/login'];
        if (method === 'GET' && !checked.includes(resource)) return await route.continue();
        part = 'transport';
        const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          part = 'response';
          if (method === 'GET' && response.status() === 200) {
            const body = await response.json();
            if (body.code === 0) {
              const info = body.data;
              if (resource === '/admin/login') {
                part = 'identity';
                snapshots.set(p, permission(info));
              } else if (resource === schema) {
                part = 'schema';
                const visible = snapshots.get(p)?.visible;
                check(visible != null, '字段读取前未验证普通成员');
                if (visible) {
                  const matches = info.fields.filter((v: any) => v.field.code === field.fieldCode);
                  check(matches.length === 1 && matches[0].field.name === sample.label && matches[0].field.kind === 'TEXT'
                    && matches[0].field.active && matches[0].field.inList && !matches[0].create && !matches[0].edit, '布局授权不符');
                } else assertHidden(info);
                latestSchema.set(p, visible);
              } else {
                part = 'item';
                const view = snapshots.get(p)?.visible;
                check(view != null, '未确认登录状态');
                checkRecord(info, view, resource === itemPage);
              }
            }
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
      check(verifiedLogin.visible, '首次登录未获目标查看权限');
      sessionVersion = verifiedLogin.version;
      snapshots.set(tabs[0], verifiedLogin);
    }
  }

  async function login() {
    const p = await ordinary.newPage();
    tabs.push(p);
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
    const sibling = await ordinary.newPage();
    tabs.push(sibling);
    for (const t of tabs) {
      await Promise.all([
        t.waitForResponse(r => new URL(r.url()).pathname === '/admin/login' && r.request().method() === 'GET').then(data),
        t === p ? t.reload({ waitUntil: 'domcontentloaded' }) : t.goto(site + '/#/home', { waitUntil: 'domcontentloaded' }),
      ]);
      check(snapshots.get(t)?.version === sessionVersion, '新页签权限与初始登录不一致');
    }
    await observe('login');
  }

  async function logout() {
    await tabs[1].close();
    const p = tabs[0];
    await p.bringToFront();
    check(signedIn && snapshots.get(p)?.visible, '退出前身份未确认');
    await p.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await session('logout', p.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }));
    await p.waitForURL(url => url.hash.startsWith('#/login'));
    await p.getByPlaceholder('请输入用户名').waitFor();
    await verified('logout', { loggedOut: true });
    await p.close();
  }

  async function hiddenInPage(p: Page) {
    check(await p.evaluate(words => {
      const safe = (value: string | null) => words.every(word => !(value || '').includes(word));
      if (!safe(document.body.textContent)) return false;
      return Array.from(document.body.querySelectorAll('*')).every(node =>
        Array.from(node.attributes).every(attr => safe(attr.value))
        && (!node.matches('input,select,textarea') || safe((node as HTMLInputElement).value)));
    }, [field.fieldCode, sample.label, sample.value]), '撤权后页面仍有原值、字段标题或编码');
  }

  async function observe(step: 'login' | 'revoke' | 'restore') {
    const visible = step !== 'revoke';
    const versions = new Set<string>();
    for (const [index, p] of tabs.entries()) {
      const context = { actor: '专属普通成员', tab: index + 1, ...field, itemId: sample.id, keyword: sample.code };
      progress = step + '-tab-' + (index + 1);
      note(progress + '-intent', { ...context, visible });
      await p.bringToFront();
      if (step === 'login') {
        await p.goto(site + '/#/business/product/item/list', { waitUntil: 'domcontentloaded' });
      } else {
        // 必须观察旧页原位获得新权限，不能靠重开页面消除旧值。
        await expect.poll(() => {
          guard();
          const now = snapshots.get(p);
          return now?.version !== previous.get(p) && now?.visible === visible;
        }, { timeout: 95_000 }).toBe(true);
        await p.locator('.record-panel .item-editor').waitFor({ state: 'detached', timeout: 25_000 });
        if (!visible) await hiddenInPage(p);
        // 某些刷新路径只卸载了旧编辑器，外层仍显示权限变更提示。
        const warning = p.locator('.record-panel:visible').filter({ has: p.locator('.ant-result-warning') });
        if (await warning.count()) {
          await expect(warning).toContainText(/权限已变化|重新打开核对/);
          await button(warning, '返回列表').click();
          await warning.waitFor({ state: 'hidden' });
        }
      }
      const input = p.locator('.query-form:visible').getByPlaceholder('款号 / 款名', { exact: true });
      await input.waitFor({ timeout: 35_000 });
      await expect.poll(() => latestSchema.get(p), { timeout: 25_000 }).toBe(visible);
      const now = snapshots.get(p);
      check(now?.visible === visible && new URL(p.url()).hash.startsWith('#/business/product/item/list'), '旧页身份或入口已改变');
      versions.add(now.version);
      previous.set(p, now.version);
      await expect(p.locator('.ant-spin-spinning:visible,button.ant-btn-loading:visible')).toHaveCount(0, { timeout: 20_000 });
      if (!visible) await hiddenInPage(p);
      const form = p.locator('.query-form:visible').filter({ has: p.getByPlaceholder('款号 / 款名', { exact: true }) });
      await input.fill(sample.code);
      const read = (endpoint: string) => p.waitForResponse(r => {
        const url = new URL(r.url());
        return r.request().method() === 'GET' && url.pathname === endpoint &&
          (endpoint !== itemPage || url.searchParams.get('keyword') === sample.code);
      }, { timeout: 25_000 }).then(data);
      searching.add(p);
      try {
        const [result] = await Promise.all([read(itemPage), button(form, '查询').click()]);
        checkRecord(result, visible, true);
      } finally { searching.delete(p); }
      const row = p.locator('tr.ant-table-row:visible[data-row-key="' + sample.id + '"]');
      await expect(row).toHaveCount(1);
      if (visible) await expect(row).toContainText(sample.value);
      else await hiddenInPage(p);
      const [detail] = await Promise.all([read(itemDetail), row.getByText(sample.code, { exact: true }).first().dblclick()]);
      checkRecord(detail, visible, false);
      const editor = p.locator('.record-panel:visible .item-editor:visible');
      await editor.waitFor({ timeout: 20_000 });
      const control = editor.locator('[data-design-field="' + field.fieldCode + '"] input');
      if (visible) {
        await expect(control).toHaveValue(sample.value);
        await expect(control).toBeDisabled();
      } else {
        await expect(control).toHaveCount(0);
        await hiddenInPage(p);
      }
      guard();
      check(snapshots.get(p)?.version === now.version, '观测期间权限再次变化');
      note(progress, { ...context, version: sample.version, list: true, detail: true, layout: true, visible,
        value: visible ? sample.value : null, oldEditorClosed: step !== 'login', businessWrites: 0 });
    }
    check(tabs.length === 2 && versions.size === 1, '双页签权限版本不一致');
    await verified(step, { ...field, matched: true, canView: visible, canEdit: false, valueVisible: visible,
      tabs: tabs.length, itemId: sample.id, version: sample.version, keyword: sample.code, businessWrites: 0 });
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
        if (method === 'GET' && path === userPage && apply) {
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
    note('preflight', { batch, apply, expected: '全新空角色，无同名或同码' });
    check((await open()).length === 0, '批号或名称已用，停止且不重发');
    if (apply) {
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
    if (!apply) return;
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
    progress = 'scope-form';
    await setRanges(true);
    progress = 'field-form';
    await setFields('begin-fields');
    progress = 'menu-form';
    await setMenu(true);
    progress = 'login-form';
    await login();
    await setFields('revoke');
    await setFields('restore');
    await logout();
    await setMenu(false);
    await setFields('retire-fields');
    await setRanges(false);
    await retireMember();
    guard();
    check(sent === steps.length && !awaitingRead && disabled && detached && !signedIn, '未完成 14 步写入、退出和清退');
    check(failedChecks.length === 0, '外部回读存在缺口，保留回执且不重复提交');
    note('readback', { batch, roleId, userId, writes: sent, members: 0, grants: 0, checkpoints: waitCheckpoint });
  } catch (error) {
    const frames = error instanceof Error ? [...(error.stack ?? '').matchAll(/role-dynamic\.spec\.ts:(\d+):\d+/g)].slice(0, 4).map(match => match[1]) : [];
    note('interrupted', { progress, frames, writes: sent, awaitingRead });
    // 不把原始异常、用户资料、登录表单或凭据写入报告。未决写入由独立见证逐笔核查。
    throw Error('本批中止，核对最近一次见证后处理，禁止重试。阶段 ' + progress);
  } finally {
    initial = '';
    note('close', { batch, roleId, userId, sent, locked, pending: pending?.step, awaitingRead, failedChecks,
      created, disabled, detached, signedIn, lastConfirmedView: granted });
    await Promise.all([ordinary.close(), ctx.close()]);
  }
}

test('ROLE-003 款号非空动态字段，独立成员登录、双页签撤权、复授及清退', async ({ browser }, info) => {
  test.setTimeout(900_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  check(info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '本次必须无头且禁用录制、截图和跟踪');
  await exercise(browser);
});
