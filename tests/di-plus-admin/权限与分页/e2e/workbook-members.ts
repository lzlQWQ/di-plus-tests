import { expect, type BrowserContext, type Locator, type Request } from '@playwright/test';
import { api, site } from './context';
import { button, check, data, same, validId, fields, roles, roleList, users, userPage } from './people-contract';

type Ids = { roleId: string; userA: string; userB: string };
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
const batch = 'DEMO-WM-0102A';
const payload = { roleCode: batch, roleName: '组员核验岗0102A', remark: '组员核验 ' + batch };
const departmentId = '2138812701441261569';
const departmentName = 'D47部甲R0018';
type Member = { key: 'userA' | 'userB'; label: 'first' | 'second'; username: string; realName: string; phone: string };
const members: Member[] = [
  { key: 'userA', label: 'first', username: batch + '-U', realName: '许芃', phone: '19900001030' },
  { key: 'userB', label: 'second', username: batch + '-P', realName: '章尧', phone: '19900001031' },
];
const [first, second] = members;
const steps = ['create-role', 'create-first', 'create-second', 'retire-second', 'retire-first', 'unbind-first'];
type Ticket = { step: string; method: string; path: string; body: object; sent?: Request };
const status = users + '/status', scope = roles + '/dataScope';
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
type Department = { id: string; departmentName: string; children?: Department[] };

function flatten(nodes: Department[]): Department[] {
  return nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

function verifyFields(data: Permissions, roleId: string) {
  check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段返回角色不符');
  for (const group of data.fieldGroups) {
    check(Array.isArray(group.fields) && group.fields.every(field => !field.canView && !field.canEdit), '角色已有字段授权');
  }
}

// 独立管理员页仅创建两位演练成员与一个无授权角色，随后只允许停用及解绑。初始凭据不留存。
export async function createWorkbookMembers(ctx: BrowserContext, ids: Ids, witness: Witness) {
  check(!process.env.DEBUG && !process.env.PWDEBUG, '禁止开启调试输出');
  const page = await ctx.newPage();
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const dialog = page.locator('.ant-modal-confirm:visible');
  const root = page.locator('.user-container');
  let identity = '', active = '', index = 0, locked = false;
  let pending: Ticket | undefined;
  let checked = false, running = false;
  const guard = () => check(!locked && !pending, '管理员页面有未明操作或已被锁定');
  const validSession = () => process.env.DI_ROLE_APPLY === batch && process.env.DI_ROLE_BATCH === batch &&
    !process.env.DEBUG && !process.env.PWDEBUG;
  function allowRead(url: URL) {
    const path = url.pathname, q = url.searchParams;
    const userId = q.get('userId'), { roleId } = ids;
    if (readable.has(path) || /^\/admin\/(?:role\/menu|support\/helpDoc\/list)\/\d+$/.test(path)) return !url.search;
    if (members.some(m => ids[m.key] && path === users + '/' + ids[m.key])) return !url.search;
    if (userId && members.some(m => ids[m.key] === userId)) {
      if (path === users + '/direct-permissions') return q.size === 1;
      return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
    }
    if (!roleId) return false;
    if (path === scope + '/list/' + roleId) return !url.search;
    if (q.get('roleId') !== roleId) return false;
    if (path === fields) return q.size === 1;
    if (path === roles + '/user/page') return q.size === 3 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '');
    return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead','grantOperate'].includes(q.get('purpose') ?? '');
  }

  // 只有本次创建后按专属登录名读回的唯一结果能登记新主键。
  function checkUsers(result: any, term: string) {
    check(Array.isArray(result.list) && result.list.length === Number(result.total) && result.list.length <= 1, '员工名单返回范围异常');
    for (const row of result.list) {
      const m = members.find(item => item.username === row.username);
      check(m && [m.username, m.realName, m.phone].includes(term) && row.realName === m.realName &&
        row.departmentId === departmentId && row.administratorFlag === false && validId(row.id) && ![ids.roleId, identity].includes(row.id) &&
        !members.some(item => item !== m && ids[item.key] === row.id), '非本批成员或身份冲突');
      if (!ids[m.key]) {
        check(active === 'create-' + m.label && term === m.username && pending?.sent && pending.path === users, '未确认新建请求，不能认领成员');
        ids[m.key] = row.id;
      }
      check(row.id === ids[m.key], '本批成员主键变更');
    }
  }

  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname, method = req.method();
    try {
      check(!locked && !url.username && !url.password && !req.redirectedFrom() && req.frame() === page.mainFrame(), '页面或来源变化');
      if (method === 'GET') check(!req.postDataBuffer(), '读取不得附加请求体');
      if (method === 'GET' && url.origin === site && localAsset.test(path)) return await route.continue();
      check(url.origin === api && !url.hash && url.searchParams.size === new Set(url.searchParams.keys()).size
        && !Object.keys(req.headers()).some(k => /^(?:x-(?:http-method|method|source|webhook)|proxy-|forwarded$)/i.test(k)),
        '接口来源或请求头异常');
      if (method === 'OPTIONS' && (allowRead(url) || path === pending?.path || path === userPage ||
        path === '/admin/support/feedback/page')) return await route.continue();
      if (method === 'GET' && path === '/admin/login' && !url.search) {
        const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 25000 });
        try {
          const body = await res.json();
          check(res.status() === 200 && body.code === 0, '管理员身份读取失败');
          confirmAdmin(body.data);
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
        return;
      }
      if (method === 'GET' && allowRead(url)) return await route.continue();
      if (method === 'GET' && path === '/admin/support/feedback/page') {
        check(url.searchParams.size === 2 && url.searchParams.get('pageNum') === '1' && url.searchParams.has('pageSize'), '反馈范围未确认');
        url.searchParams.set('startDate', '2000-01-01');
        url.searchParams.set('endDate', '2000-01-01');
        return await route.continue({ url: url.href });
      }
      if (method === 'GET' && path === userPage) {
        const q = url.searchParams;
        check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
          [...q.keys()].every(k => ['keyword','disabledFlag','pageNum','pageSize'].includes(k)) &&
          q.size === new Set(q.keys()).size, '仅允许员工首屏查询');
        if (!q.get('keyword')) q.set('keyword', first.username);
        const term = q.get('keyword')!;
        check(members.some(m => [m.username, m.realName, m.phone].includes(term)), '查询超出专属员工');
        const res = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0 });
        try {
          const json = await res.json();
          check(res.status() === 200 && json.code === 0, '成员查询未成功');
          checkUsers(json.data, term);
          await route.fulfill({ response: res });
        } finally { await res.dispose(); }
        return;
      }
      const ticket = pending;
      check(checked && identity === '1' && validSession() && ticket && !ticket.sent && active === ticket.step && ticket.step === steps[index] &&
        !url.search && path === ticket.path && method === ticket.method && req.headers().origin === site &&
        ['fetch','xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''), '不允许管理员写入');
      const body = req.postDataJSON();
      check(JSON.stringify(body) === req.postData() && same(body, ticket.body), '请求与本步目标不符');
      ticket.sent = req;
      await witness(active, 'sent', { method, path });
      check(!locked && validSession() && pending === ticket && ticket.sent === req, '写入前授权状态变化');
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25000 });
      try {
        check(response.status() === 200, '管理员写入状态未确认');
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch {
      locked = true;
      await route.abort('blockedbyclient').catch(() => {});
    }
  });
  function get(path: string, id?: string) {
    return page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.pathname === path && (!id || url.searchParams.get('roleId') === id);
    }, { timeout: 30_000 }).then(data);
  }

  async function submit(method: string, path: string, body: object, save: Locator) {
    guard();
    check(checked && validSession() && identity === '1' && active === steps[index], '批号、身份或执行次序不符');
    if (path.startsWith(roles + '/')) await expect(current).toHaveText(payload.roleName);
    const ticket: Ticket = { step: active, method, path, body };
    pending = ticket;
    const [response] = await Promise.all([page.waitForResponse(r => r.request() === ticket.sent, { timeout: 30000 }), save.click()]);
    if (path === roles) {
      const result = await data(response);
      check(validId(result) && result !== identity && !ids.roleId, '新建角色主键异常');
      ids.roleId = result;
    } else {
      // 只校验业务成功。成员主键来自员工页的独立回读，不保留新增响应中的凭据。
      await data(response);
    }
    await witness(active, 'ack', { status: 200, code: 0 });
    if (path === users) {
      const m = members.find(x => 'create-' + x.label === active)!;
      await page.locator('.ant-modal:visible').last().waitFor();
      await expect.poll(() => !!ids[m.key], { timeout: 15000 }).toBe(true);
      await page.waitForLoadState('networkidle', { timeout: 15000 });
    }
    pending = undefined;
    guard();
  }

  function confirmAdmin(user: any) {
    check(user.administratorFlag === true && user.disabledFlag === false && user.id === '1' &&
      user.permissionVersion && (!identity || identity === user.id), '开发管理员身份不符');
    identity = user.id;
  }

  async function open() {
    await page.goto('about:blank');
    const [user, items] = await Promise.all([get('/admin/login'), get(roleList),
      page.goto(site + '/#/system/role/index', { waitUntil: 'domcontentloaded' })]);
    confirmAdmin(user);
    check(Array.isArray(items), '角色列表未返回');
    await page.getByPlaceholder('搜索角色名称或编码').fill(batch);
    return (items as Role[]).filter(r => r.roleCode?.toUpperCase() === batch || r.roleName === payload.roleName);
  }

  async function selectOwned() {
    const { roleId } = ids;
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
    await page.bringToFront();
    await page.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'));
    await expect(current).toHaveText(payload.roleName);
    await setting.getByRole('tab', { name: heading, exact: true }).click();
    const refresh = button(tab, heading === '员工列表' ? '查询' : '刷新');
    await expect(refresh).toBeEnabled();
    await expect(tab.locator('.ant-spin-spinning,.ant-btn-loading')).toHaveCount(0, { timeout: 20_000 });
    const [result] = await Promise.all([get(path, byId ? ids.roleId : undefined), refresh.click()]);
    await expect(current).toHaveText(payload.roleName);
    return result;
  }

  async function verifyGrants() {
    const { roleId } = ids;
    const menu = await inspect('功能权限', roles + '/menu/' + roleId);
    check(menu.roleId === roleId && menu.selectedMenuId?.length === 0, '角色已有菜单授权');
    const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
    check(Array.isArray(scopes) && scopes.length === 0, '角色已有数据范围授权');
    verifyFields(await inspect('字段权限', fields, true), roleId);
  }

  async function checkEmptyRole() {
    const { roleId } = ids;
    const result = await inspect('员工列表', roles + '/user/page', true);
    check(['0', 0].includes(result.total) && result.list?.length === 0, '角色应无成员');
    await verifyGrants();
  }

  async function openUsers() {
    await page.goto('about:blank');
    const [user, departments] = await Promise.all([get('/admin/login'), get('/admin/department/options'), get(userPage),
      page.goto(site + '/#/system/user/index', { waitUntil: 'domcontentloaded' })]);
    confirmAdmin(user);
    const all = flatten(departments);
    const matches = all.filter(d => d.id === departmentId || d.departmentName === departmentName);
    check(matches.length === 1 && matches[0].id === departmentId && matches[0].departmentName === departmentName,
      '演练部门不唯一或名称变更');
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


  async function selectRow(container: Locator, id: string) {
    const box = container.locator('tr.ant-table-row:visible[data-row-key="' + id + '"] .ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(box).toBeChecked();
    await expect(container.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
  }

  async function verifyUser(m: Member, disabled: boolean, bound: boolean, direct = true) {
    const id = ids[m.key];
    const found = await queryUser(await openUsers(), m.username);
    const row = found[0];
    check(found.length === 1 && row.id === id && row.username === m.username && row.realName === m.realName &&
      row.departmentId === departmentId && row.administratorFlag === false && row.disabledFlag === disabled &&
      same(row.roleIdList, bound ? [ids.roleId] : []), '成员属性或角色回读不符');
    if (direct) {
      await selectRow(root, id);
      const [result] = await Promise.all([get(users + '/direct-permissions'), button(root, '个人授权').click()]);
      const d = result.directPermissions;
      check(result.userId === id && !d.menuIdList.length && !d.dataScopeItemList.length && !d.fieldPermissions.length, '成员有个人授权');
    }
  }

  async function verifyMember(disabled = false) {
    const result = await inspect('员工列表', roles + '/user/page', true);
    const row = result.list?.[0];
    check(Number(result.total) === 1 && result.list.length === 1 && row.id === ids.userA &&
      row.realName === first.realName && row.username === first.username && row.administratorFlag !== true &&
      row.disabledFlag === disabled, '角色成员、状态或名单变化');
  }

  async function createRole() {
    check(!(await open()).length, '专用角色已存在');
    await expect(list.locator('tr.ant-table-row:visible')).toHaveCount(0);
    await button(list, '新建').click();
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入角色名称') });
    await panel.getByPlaceholder('请输入角色名称').fill(payload.roleName);
    await panel.getByPlaceholder('请输入角色编码').fill(batch);
    await panel.getByPlaceholder('请输入角色备注').fill(payload.remark);
    await submit('POST', roles, payload, button(panel, '保存'));
    await expect(panel).toContainText('角色详情');
    await selectOwned();
    await checkEmptyRole();
    return { members: 0, grants: 0 };
  }

  async function pickDepartment(control: Locator) {
    const name = departmentName;
    await control.locator('.ant-select-selector').click();
    await control.locator('input').fill(name);
    const match = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible').filter({ hasText: new RegExp('^\\s*' + name + '\\s*$') });
    await expect(match).toHaveCount(1, { timeout: 12000 });
    await match.click();
    await expect(control).toContainText(name);
  }

  async function createMember(m: Member) {
    const { roleId } = ids;
    const { username, realName, phone } = m;
    const bound = m === first;
    await selectOwned();
    if (bound) await checkEmptyRole();
    else {
      await verifyMember(false);
      await verifyGrants();
    }
    const form = await openUsers();
    for (const term of [realName, phone, username]) {
      check(!(await queryUser(form, term)).length, '登录名、号码或姓名冲突');
    }
    const [catalog] = await Promise.all([get(roleList), button(root, '添加成员').click()]);
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入登录名') });
    await panel.getByPlaceholder('请输入登录名').fill(username);
    await panel.getByPlaceholder('请输入姓名').fill(realName);
    await panel.getByPlaceholder('请输入手机号').fill(phone);
    await pickDepartment(panel.locator('[data-change-field="departmentId"] .ant-select'));
    const role = panel.locator('[data-change-field="roleIdList"] .ant-select');
    const matches = (catalog as Role[]).filter(r => r.roleCode === batch || r.roleName === payload.roleName);
    check(matches.length === 1 && matches[0].id === roleId && matches[0].roleName === payload.roleName &&
      matches[0].roleCode === batch, '角色选项与创建回执不符');
    if (bound) {
      await role.locator('.ant-select-selector').click();
      await role.locator('input').fill(payload.roleName);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="' + payload.roleName + '"]').click();
      await panel.getByPlaceholder('请输入姓名').focus();
    }
    await expect(role.locator('.ant-select-selection-item')).toHaveCount(bound ? 1 : 0);
    // buildCreatePayload 在没有角色时完全省略 roleIdList。
    await submit('POST', users, { departmentId, realName, username, phone, disabledFlag: false,
      ...(bound ? { roleIdList: [roleId] } : {}) }, button(panel, '保存'));
    await verifyUser(m, false, bound);
    await selectOwned();
    await verifyMember(false);
    await verifyGrants();
    return { departmentId, administrator: false, disabled: false, bound, direct: 0 };
  }

  async function retire(m: Member) {
    const bound = m === first;
    await verifyUser(m, false, bound, false);
    const id = ids[m.key];
    await selectRow(root, id);
    const label = '禁用';
    await button(root, label).click();
    const text = await dialog.innerText();
    check(text.includes(label + '账号') && text.includes(m.realName), '状态确认对象不符');
    await submit('PUT', status, { id }, button(dialog, label));
    await dialog.waitFor({ state: 'hidden' });
    await verifyUser(m, true, bound);
    await selectOwned();
    if (m === second) await verifyMember(false);
    else await verifyMember(true);
    await verifyGrants();
    return { disabled: true, bound, direct: 0 };
  }

  async function detach() {
    await selectOwned();
    await verifyGrants();
    await verifyMember(true);
    await selectRow(tab, ids.userA);
    await button(tab, '移除').click();
    const text = await dialog.innerText();
    check(text.includes('移除角色成员') && text.includes(first.realName), '解绑确认对象不符');
    await submit('DELETE', roles + '/user', { userId: ids.userA, roleId: ids.roleId }, button(dialog, '确定'));
    await dialog.waitFor({ state: 'hidden' });
    await checkEmptyRole();
    await verifyUser(first, true, false);
    await verifyUser(second, true, false);
    return { disabled: true, bound: false, members: 0, grants: 0, direct: 0 };
  }

  async function preflight() {
    guard();
    check(!active && !index && !ids.roleId && members.every(m => !ids[m.key]), '预检必须使用空白批次');
    check(!(await open()).length, '角色编码或名称已存在');
    const form = await openUsers();
    for (const term of new Set(members.flatMap(m => [m.username, m.phone, m.realName]))) {
      check(!(await queryUser(form, term)).length, '员工姓名、登录名或号码冲突');
    }
    guard();
    checked = true;
    return { collisions: 0, verifiedDepartments: 1, plannedMembers: 2, writes: 0 };
  }

  // 外层先核对回执与检查点。接续只核实已见证的连续前缀，不补发未确认的操作。
  async function resume(done: readonly string[]) {
    guard();
    check(!active && !checked && !index, '当前页已开始处理，不能重置');
    const completed = done.filter(name => steps.includes(name));
    check(same(completed, steps.slice(0, completed.length)), '成员步骤不是已完成的连续前缀');
    if (!completed.length) return preflight();
    check(validId(ids.roleId), '缺少专属角色主键');
    const bound = completed.includes('create-first') && !completed.includes('unbind-first');
    for (const m of members) {
      if (completed.includes('create-' + m.label)) {
        check(validId(ids[m.key]), '缺少已创建成员主键');
        await verifyUser(m, completed.includes('retire-' + m.label), bound && m === first);
      } else check(!ids[m.key], '成员主键未见证');
    }
    await selectOwned();
    if (bound) {
      await verifyMember(completed.includes('retire-first'));
      await verifyGrants();
    } else await checkEmptyRole();
    guard();
    index = completed.length;
    checked = true;
    return { verifiedSteps: index, writes: 0 };
  }

  async function perform() {
    switch (active) {
      case 'create-role': return createRole();
      case 'create-first': return createMember(first);
      case 'create-second': return createMember(second);
      case 'retire-second': return retire(second);
      case 'retire-first': return retire(first);
      case 'unbind-first': return detach();
      default: throw Error('无效成员步骤');
    }
  }

  async function step(name: string) {
    guard();
    check(!!name && !active && name === steps[index] && validSession(), '成员操作次序或批次异常');
    if (!checked) await preflight();
    active = name;
    await page.bringToFront();
    const facts = await perform();
    guard();
    await witness(active, 'read', { verified: true, ...facts });
    guard();
    index++;
    active = '';
  }

  // Playwright 失败详情可能包含表单内容，只向调用方报告阶段和源码行号。
  async function safe<T>(work: () => Promise<T>): Promise<T> {
    check(!running, '禁止并发操作管理员页面');
    running = true;
    try { return await work(); }
    catch (error) {
      locked = true;
      const lines = [...String((error as Error).stack).matchAll(/workbook-members\.ts:(\d+):/g)].map(m => m[1]);
      throw Error('组员核验未通过 ' + (active || '预检或接续') + '，请核对回执 ' + lines.join(','));
    } finally { running = false; }
  }

  return {
    preflight: () => safe(preflight),
    step: (name: string) => safe(() => step(name)),
    resume: (completed: readonly string[]) => safe(() => resume(completed)),
    close: async () => { locked = true; await page.close(); },
  };
}
