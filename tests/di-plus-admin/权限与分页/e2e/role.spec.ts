import { test, expect, type Browser, type Locator, type Response, type Request } from '@playwright/test';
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
  grant: ['PUT', fields], revoke: ['PUT', fields], restore: ['PUT', fields], retire: ['PUT', fields],
  'disable-viewer': ['PUT', users + '/status'], 'unbind-viewer': ['DELETE', roles + '/user'],
} as const;
type Step = keyof typeof writes;
const field = { resourceCode: 'productBrand', fieldCode: 'name' };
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

function verifyFields(data: Permissions, roleId: string, view: boolean) {
  check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段返回角色不符');
  let matched = 0;
  for (const group of data.fieldGroups) {
    for (const item of group.fields) {
      const target = group.resourceCode === field.resourceCode && item.fieldCode === field.fieldCode;
      if (target) matched++;
      check(item.canEdit === false && item.canView === (target && view), '授权范围与预期不符');
    }
  }
  check(matched === 1, '品牌名称授权项不唯一');
}

async function exercise(browser: Browser, apply: boolean, memberPreview = false) {
  const batch = process.env.DI_ROLE_BATCH ?? '';
  check(/^DEMO-RA-[A-Z0-9]{5,12}$/.test(batch) && !/LP30|M14|K11/.test(batch), '请指定从未使用的专用角色批号');
  check(!apply || (process.env.DI_ROLE_APPLY === batch && process.env.TEST_RUN_DIR), '角色写入未启用');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  const archive = process.env.DI_ROLE_WITNESS_DIR;
  const waitCheckpoint = process.env.DI_ROLE_WAIT_CHECKPOINT === '1';
  check(!waitCheckpoint || archive, '等待独立核实时必须指定外部证据目录');
  const username = batch + '-U';
  const realName = '林晗';
  const phone = process.env.DI_ROLE_SYNTHETIC_PHONE ?? '';
  const steps = Object.keys(writes);
  let userId = '', departmentId = '', departmentName = '';
  let created = false, disabled = false, detached = false;
  const failedChecks: string[] = [];
  let awaitingRead: Step | undefined;
  const payload = { roleName: '品牌资料核对岗' + batch.slice(8), roleCode: batch, remark: '品牌字段授权演练 ' + batch };
  const ctx = await admin(browser, 1366);
  const page = await ctx.newPage();
  let roleId = '';
  let pending: Write | undefined;
  let sent = 0;
  let locked = false;
  let granted = false;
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
    note(step + '-' + phase, row);
  }

  async function verified(step: Step, facts: Record<string, unknown>) {
    check(awaitingRead === step, '回读步骤不匹配');
    receipt(step, 'read', { verified: true, ...facts });
    awaitingRead = undefined;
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
    if (step === 'create-viewer') created = true;
    if (step === 'disable-viewer') disabled = true;
    if (step === 'unbind-viewer') detached = true;
    receipt(step, 'ack', { status: response.status(), code: 0 });
    awaitingRead = step;
    pending = undefined;
    // 成员创建的返回值含初始密码，禁止保留、打印或用它登录。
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
    verifyFields(await inspect('字段权限', fields, true), roleId, false);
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
    // 不读取密码框正文，不把新成员会话用于登录。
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
    if (!bound) {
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

  async function setView(step: 'grant' | 'revoke' | 'restore' | 'retire', view: boolean) {
    await verifyMember(false);
    verifyFields(await inspect('字段权限', fields, true), roleId, !view);
    await tab.getByPlaceholder('搜索模块、字段或编码').fill('productBrand name');
    const box = tab.locator('[data-resource="productBrand"][data-field="name"][data-action="view"]');
    const checkBox = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
    await expect(checkBox).toBeChecked({ checked: !view });
    await box.click();
    await expect(checkBox).toBeChecked({ checked: view });
    const save = button(tab, '保存');
    const change = { ...field, before: { canView: !view, canEdit: false }, after: { canView: view, canEdit: false } };
    const result = await submit(step, { roleId, changes: [change] }, save);
    granted = view;
    verifyFields(result, roleId, view);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), roleId, view);
    await tab.getByPlaceholder('搜索模块、字段或编码').fill('productBrand name');
    await expect(checkBox).toBeChecked({ checked: view });
    await verified(step, { ...field, canView: view, canEdit: false });
  }

  page.on('response', r => {
    const url = new URL(r.url());
    if (url.pathname === '/admin/login' || url.pathname === roleList || r.status() >= 400)
      note('response', { route: url.pathname === roleList ? 'roles' : url.pathname === '/admin/login' ? 'identity' : 'resource', status: r.status() });
  });
  try {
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
        if (method === 'GET' && path === userPage && (apply || memberPreview)) {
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
        check(!locked && apply && write && !write.sent && url.origin === api && !url.search && path === write.path
          && method === write.method && request.headers().origin === site && ['xhr', 'fetch'].includes(request.resourceType())
          && /^application\/json\b/i.test(request.headers()['content-type'] ?? ''), '未授权请求');
        const body = request.postDataJSON();
        check(JSON.stringify(body) === request.postData() && isDeepStrictEqual(body, write.body), '请求体不符');
        write.sent = request;
        sent++;
        receipt(write.step, 'sent', { method, path, ...(path === fields ? { ...field, canEdit: false } : {}) });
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
    if (memberPreview || apply) {
      await newMember(true);
      if (memberPreview) return;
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
    await setView('grant', true);
    await setView('revoke', false);
    await setView('restore', true);
    await setView('retire', false);
    await retireMember();
    guard();
    check(sent === steps.length && !awaitingRead && disabled && detached, '未完成 8 项写入及独立页面回读');
    check(failedChecks.length === 0, '外部回读存在缺口，保留回执且不重复提交');
    note('readback', { batch, roleId, userId, writes: sent, members: 0, grants: 0, checkpoints: waitCheckpoint });
  } finally {
    // 任一已发步骤未核清时禁止重试，保留本批身份、最后已知状态及独立回执。
    note('close', { batch, roleId, userId, sent, locked, pending: pending?.step, awaitingRead, failedChecks,
      created, disabled, detached, lastConfirmedView: granted });
    await ctx.close();
  }
}

test('ROLE-000 管理员核对新角色编码并试填，不保存', async ({ browser }) => {
  await exercise(browser, false);
});

test('ROLE-002 管理员核对成员查重和所属部门，不保存', async ({ browser }) => {
  await exercise(browser, false, true);
});

test('ROLE-001 新建角色与成员，品牌名称授权、撤权、复授与清退', async ({ browser }, info) => {
  test.setTimeout(540_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1, '仅允许单进程、零重试');
  await exercise(browser, true);
});
