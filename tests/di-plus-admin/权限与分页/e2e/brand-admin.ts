import { expect, type BrowserContext, type Locator, type Request } from '@playwright/test';
import { api, site } from './context';
import { button, check, data, same, sameSet, validId, fields, roles, roleList, users, userPage } from './people-contract';
import type { FieldMap } from './axis-boundary';
import { brandGrants, isBrandStage } from './brand-profile';

type Ids = { roleId: string; userA: string; userB: string; userC: string; userId: string; fieldCode: string };
type ColumnIds = Pick<Ids, 'roleId' | 'userId' | 'fieldCode'>;
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
const brandBatch = 'DEMO-BR-0102A', columnBatch = 'DEMO-PC-0102A';
const deptA = '2138812701441261569', deptB = '2138812717807435778', viewerDept = '2138644544172851201';
const columnDept = '1';
const brandMembers = [
  { key: 'userA', label: 'a', username: brandBatch + '-A', realName: '韩禾', phone: '19900001025', departmentId: deptA },
  { key: 'userB', label: 'b', username: brandBatch + '-B', realName: '林柏', phone: '19900001026', departmentId: deptB },
  { key: 'userC', label: 'c', username: brandBatch + '-C', realName: '韩禾', phone: '19900001027', departmentId: deptB },
  { key: 'userId', label: 'viewer', username: brandBatch + '-U', realName: '苏晴', phone: '19900001028', departmentId: viewerDept },
] as const;
const columnViewer = { key: 'userId', label: 'viewer', username: columnBatch + '-U', realName: '陆禾',
  phone: '19900001032', departmentId: viewerDept } as const;
type Member = typeof brandMembers[number] | typeof columnViewer;
const columnSteps = (
  'create-role create-viewer begin-ranges begin-fields begin-menu full-fields revoke-fields restore-fields ' +
  'retire-menu retire-fields retire-ranges disable-viewer unbind-viewer'
).split(' ');
const brandSteps = (
  'create-role create-a create-b create-c create-viewer seed-ranges seed-fields seed-menu ' +
  'full-menu full-fields selfScope-ranges noName-fields noName-menu noName-ranges noDirectory-menu noDirectory-fields ' +
  'editDraft-ranges editDraft-fields editDraft-menu empBDisabled-menu empBDisabled-fields disable-b empBDisabled-ranges ' +
  'enable-b preview-menu previewRevoke-menu clear-fields clear-menu disable-menu disable-fields ' +
  'retire-menu retire-fields retire-ranges retire-a retire-b retire-c disable-viewer unbind-viewer'
).split(' ');
type Range = { dataScopeType: number; viewType: number; departmentIds: string[] };
type Ticket = { step: string; method: string; path: string; body: object; sent?: Request };
const status = users + '/status', scope = roles + '/dataScope', menu = roles + '/menu';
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
  check(same(found, expected), '字段授权与权限档不一致');
}


function normalize(path: string, input: any) {
  const body = structuredClone(input);
  if (path === menu) {
    for (const key of ['beforeMenuIdList', 'menuIdList']) {
      check(body[key].every((id: unknown) => typeof id === 'string' || Number.isSafeInteger(id)), '菜单 ID 不合法');
      body[key] = body[key].map(String).sort();
    }
  } else if (path === scope) {
    for (const key of ['beforeDataScopeItemList', 'dataScopeItemList']) {
      body[key].sort((a: Range, b: Range) => a.dataScopeType - b.dataScopeType);
      for (const row of body[key]) row.departmentIds.sort();
    }
  } else if (path === fields) {
    const name = (row: { resourceCode: string; fieldCode: string }) => row.resourceCode + '.' + row.fieldCode;
    body.changes.sort((a: Parameters<typeof name>[0], b: Parameters<typeof name>[0]) => name(a).localeCompare(name(b)));
  }
  return body;
}

function grants(step: string, code: string, column: boolean) {
  const stage = step.split('-')[0];
  if (stage === 'retire') return { fields: {} as FieldMap, ids: [] as string[], leaves: {} as Record<string,string>, ranges: [] as Range[] };
  if (column) {
    check(['begin', 'full', 'revoke', 'restore'].includes(stage), '未知个人列授权阶段');
    const view = { canView: true, canEdit: false };
    const fields: FieldMap = { 'productSizeGroup.code': view, 'productSizeGroup.disabledFlag': view };
    if (stage !== 'revoke') fields['productSizeGroup.name'] = view;
    if (stage === 'full' || stage === 'restore') {
      check(/^ext_[1-9]\d{15,18}$/.test(code), '未确认已发布的尺码组字段');
      fields['productSizeGroup.' + code] = view;
    }
    const leaves = { 'support:tableColumn:delete': '82', 'support:tableColumn:query': '83',
      'support:tableColumn:update': '84', 'product:sizeGroup:query': '547' };
    return { fields, leaves, ids: ['2', '563', '520', '546', ...Object.values(leaves)].sort(),
      ranges: [{ dataScopeType: 106, viewType: 3, departmentIds: [columnDept] }] };
  }
  check(isBrandStage(stage), '未知品牌授权阶段');
  return brandGrants(stage, code, { deptA, deptB });
}

export async function createBrandAdmin(ctx: BrowserContext, ids: Ids, witness: Witness) {
  return createAdmin(ctx, ids, witness, 'brand');
}

export async function createColumnAdmin(ctx: BrowserContext, ids: ColumnIds, witness: Witness) {
  return createAdmin(ctx, ids, witness, 'column');
}

// 仅管理本批角色与员工。布局、业务页面与普通岗会话由调用方独立管理。
async function createAdmin(ctx: BrowserContext, ids: ColumnIds & Partial<Ids>, witness: Witness, kind: 'brand' | 'column') {
  const column = kind === 'column';
  const batch = column ? columnBatch : brandBatch;
  const payload = column ? { roleCode: batch, roleName: '个人列核对岗0102A', remark: '个人列核验 ' + batch }
    : { roleCode: batch, roleName: '品牌核对岗0102A', remark: '品牌核验 ' + batch };
  const steps = column ? columnSteps : brandSteps;
  const viewer = column ? columnViewer : brandMembers[3];
  const members: readonly Member[] = column ? [columnViewer] : brandMembers;
  const departmentNames: Record<string, string> = { [viewerDept]: 'D47部甲P0016' };
  if (!column) Object.assign(departmentNames, { [deptA]: 'D47部甲R0018', [deptB]: 'D47部乙R0018' });
  const plan = (step: string) => grants(step, ids.fieldCode, column);
  // 个人列先验证旧布局，发布后首次进入 full-fields 才能启用新的字段编码。
  let published = '';
  function confirmField(required: boolean) {
    if (column && !required && ids.fieldCode === '' && !published) return;
    check(/^ext_[1-9]\d{15,18}$/.test(ids.fieldCode) && (!published || ids.fieldCode === published), '公司字段编码缺失或变化');
    published = ids.fieldCode;
  }
  const page = await ctx.newPage();
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const dialog = page.locator('.ant-modal-confirm:visible');
  const root = page.locator('.user-container');
  let identity = '', initial = '', active = '', index = 0, locked = false;
  let pending: Ticket | undefined;
  let currentMenu: string[] = [], currentFields: FieldMap = {}, ranges: Range[] = [];
  let checked = false;
  const guard = () => check(!locked && !pending, '管理员页面有未明操作或已被锁定');
  const validSession = () => process.env.DI_ROLE_APPLY === batch && process.env.DI_ROLE_BATCH === batch &&
    !!process.env.TEST_RUN_DIR && !process.env.DEBUG && !process.env.PWDEBUG;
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

  // A、C 同名，只按专属登录名发现新主键。查重遇到其他姓名或号码命中时不向页面转发。
  function checkUsers(result: any, term: string) {
    check(Array.isArray(result.list) && result.list.length === Number(result.total) && result.list.length <= 2, '员工名单返回范围异常');
    for (const row of result.list) {
      const m = members.find(item => item.username === row.username);
      check(m && [m.username, m.realName, m.phone].includes(term) && row.realName === m.realName &&
        row.departmentId === m.departmentId && !row.administratorFlag && validId(row.id) && ![ids.roleId, identity].includes(row.id) &&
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
      if (method === 'GET' && url.origin === site && localAsset.test(path)) return await route.continue();
      check(url.origin === api, '接口来源不符');
      if (method === 'OPTIONS' && (allowRead(url) || path === pending?.path || path === userPage ||
        path === '/admin/support/feedback/page')) return await route.continue();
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
        if (!q.get('keyword')) q.set('keyword', viewer.username);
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
      check(validSession() && ticket && !ticket.sent && active === ticket.step && ticket.step === steps[index] &&
        !url.search && path === ticket.path && method === ticket.method && req.headers().origin === site &&
        ['fetch','xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''), '不允许管理员写入');
      const body = req.postDataJSON();
      check(JSON.stringify(body) === req.postData() && same(normalize(path,body), normalize(path,ticket.body)), '请求范围偏离原值或目标');
      ticket.sent = req;
      await witness(active, 'sent', { method, path });
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25000 });
      try {
        check(response.status() === 200, '管理员写入状态未确认');
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch {
      locked = true;
      console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: kind + '-admin-denied', active, method,
        path: url.origin === api ? path.replace(/\d{6,}/g, ':id').slice(0, 90) : '资源' }));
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
    check(validSession() && identity && active === steps[index], '批号、身份或执行次序不符');
    if (path.startsWith(roles + '/')) await expect(current).toHaveText(payload.roleName);
    const ticket: Ticket = { step: active, method, path, body };
    pending = ticket;
    const [response] = await Promise.all([page.waitForResponse(r => r.request() === ticket.sent, { timeout: 30000 }), save.click()]);
    const result = await data(response);
    if (path === roles) {
      check(validId(result) && result !== identity && !ids.roleId, '新建角色主键异常');
      ids.roleId = result;
    }
    if (path === users) {
      check(typeof result === 'string' && result.length > 5, '成员初始凭据异常');
      if (active === 'create-viewer') initial = result;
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
    return path === fields ? result : undefined;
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

  async function checkEmptyRole() {
    const { roleId } = ids;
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
    const [user, departments] = await Promise.all([get('/admin/login'), get('/admin/department/options'), get(userPage),
      page.goto(site + '/#/system/user/index', { waitUntil: 'domcontentloaded' })]);
    confirmAdmin(user);
    const all = flatten(departments);
    if (column && !departmentNames[columnDept]) {
      const found = all.filter(d => d.id === columnDept);
      check(found.length === 1 && typeof found[0].departmentName === 'string' && found[0].departmentName.trim(),
        '指定部门未唯一命中');
      departmentNames[columnDept] = found[0].departmentName;
    }
    for (const [id, name] of Object.entries(departmentNames)) {
      const matches = all.filter(d => d.id === id || d.departmentName === name);
      check(matches.length === 1 && matches[0].id === id && matches[0].departmentName === name, '演练部门不唯一或名称变更');
    }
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
    check(validId(id), '未确认成员主键');
    const found = await queryUser(await openUsers(), m.username);
    const row = found[0];
    check(found.length === 1 && row.id === id && row.username === m.username && row.realName === m.realName &&
      row.departmentId === m.departmentId && row.administratorFlag === false && row.disabledFlag === disabled &&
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
    check(Number(result.total) === 1 && result.list.length === 1 && row.id === ids.userId &&
      row.realName === viewer.realName && row.username === viewer.username && row.administratorFlag !== true &&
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

  async function pickDepartment(control: Locator, id: string, multiple: boolean) {
    const name = departmentNames[id];
    check(name, '未限定部门');
    await control.locator('.ant-select-selector').click();
    await control.locator('input').fill(name);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible')
      .filter({ hasText: new RegExp('^\\s*' + escaped + '\\s*$') });
    await expect(match).toHaveCount(1, { timeout: 12000 });
    await match.click();
    if (multiple) await control.locator('input').press('Escape');
    await expect(control).toContainText(name);
  }

  async function createMember(m: Member) {
    const { roleId } = ids;
    const { username, departmentId, realName, phone } = m;
    const bound = m === viewer;
    const form = await openUsers();
    for (const term of [realName, phone, username]) {
      const found = await queryUser(form, term);
      const known = members.filter(x => ids[x.key] && x.realName === term).map(x => ids[x.key]!);
      check(sameSet(found.map((r: { id: string }) => r.id), known), '登录名、号码或同名名单与批次不符');
    }
    const [catalog] = await Promise.all([get(roleList), button(root, '添加成员').click()]);
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入登录名') });
    await panel.getByPlaceholder('请输入登录名').fill(username);
    await panel.getByPlaceholder('请输入姓名').fill(realName);
    await panel.getByPlaceholder('请输入手机号').fill(phone);
    await pickDepartment(panel.locator('[data-change-field="departmentId"] .ant-select'), departmentId, false);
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
    if (bound) await verifyMember();
    else await checkEmptyRole();
    return { departmentId, administrator: false, disabled: false, bound, direct: 0 };
  }

  async function changeStatus(m: Member, disable: boolean) {
    const bound = m === viewer;
    await verifyUser(m, !disable, bound, false);
    const id = ids[m.key];
    check(validId(id), '未确认待变更成员');
    await selectRow(root, id);
    const label = disable ? '禁用' : '启用';
    await button(root, label).click();
    const text = await dialog.innerText();
    check(text.includes(label + '账号') && text.includes(m.realName), '状态确认对象不符');
    await submit('PUT', status, { id }, button(dialog, label));
    await dialog.waitFor({ state: 'hidden' });
    await verifyUser(m, disable, bound);
    await selectOwned();
    await verifyMember(bound && disable);
    return { disabled: disable, bound, direct: 0 };
  }

  async function detach() {
    await verifyMember(true);
    await selectRow(tab, ids.userId);
    await button(tab, '移除').click();
    const text = await dialog.innerText();
    check(text.includes('移除角色成员') && text.includes(viewer.realName), '解绑确认对象不符');
    await submit('DELETE', roles + '/user', { userId: ids.userId, roleId: ids.roleId }, button(dialog, '确定'));
    await dialog.waitFor({ state: 'hidden' });
    await checkEmptyRole();
    await verifyUser(viewer, true, false);
    return { disabled: true, bound: false, members: 0, grants: 0, direct: 0 };
  }

  async function readMenu(expected: string[]) {
    const result = await inspect('功能权限', menu + '/' + ids.roleId);
    check(result.roleId === ids.roleId && sameSet(result.selectedMenuId.map(String), expected), '功能权限回读不符');
  }
  async function setMenu() {
    const target = plan(active);
    await readMenu(currentMenu);
    const search = tab.locator('input[placeholder^="搜索菜单"]');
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
    await submit('PUT', menu, { roleId: ids.roleId, beforeMenuIdList: currentMenu, menuIdList: target.ids }, button(dialog, '保存'));
    await dialog.waitFor({ state: 'hidden' });
    await expect(save).toBeDisabled();
    await readMenu(target.ids);
    currentMenu = target.ids;
    return { menuIds: target.ids, commands: Object.keys(target.leaves) };
  }

  async function readRanges(expected: Range[]) {
    const rows = await inspect('数据范围', scope + '/list/' + ids.roleId);
    check(Array.isArray(rows) && rows.length === expected.length, '数据范围条数不符');
    for (const item of expected) {
      const row = rows.find(x => x.dataScopeType === item.dataScopeType);
      check(row && row.viewType === item.viewType && !row.warehouseIds?.length && !row.invalidWarehouseIds?.length &&
        sameSet(row.departmentIds ?? [], item.departmentIds), '部门授权不符');
    }
  }

  async function setRanges() {
    await readRanges(ranges);
    const after = plan(active).ranges;
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    const definitions: [number, string][] = column ? [[106, '尺码组']] : [[1, '用户管理'], [103, '品牌档案']];
    for (const [type, name] of definitions) {
      const from = ranges.find(r => r.dataScopeType === type);
      const to = after.find(r => r.dataScopeType === type);
      if (same(from, to)) continue;
      await search.fill(name);
      const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="' + type + '"]');
      await expect(row).toContainText(name);
      const select = row.locator('.ant-select[data-scope-choice]:visible').first();
      const choice = !to ? '未设置' : to.viewType === 3 ? '指定部门' : '仅本人';
      if (from?.viewType !== to?.viewType) {
        await select.locator('.ant-select-selector').click();
        await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible')
          .filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
      }
      await expect(select).toContainText(choice);
      if (to?.viewType === 3) {
        const multi = row.locator('.scope-dept-select:visible');
        const tags = multi.locator('.ant-select-selection-item');
        const before = from?.departmentIds ?? [];
        await expect(tags).toHaveCount(before.length);
        for (const id of before) if (!to.departmentIds.includes(id)) {
          const match = tags.filter({ hasText: departmentNames[id] });
          await expect(match).toHaveCount(1);
          await match.locator('.ant-select-selection-item-remove').click();
          await multi.locator('input').press('Escape');
          await expect(match).toHaveCount(0);
        }
        for (const id of to.departmentIds) if (!before.includes(id)) await pickDepartment(multi, id, true);
        await expect(tags).toHaveCount(to.departmentIds.length);
        for (const id of to.departmentIds) await expect(multi).toContainText(departmentNames[id]);
      }
    }
    await search.fill('');
    const save = button(tab, '保存');
    await submit('PUT', scope, { roleId: ids.roleId, beforeDataScopeItemList: ranges, dataScopeItemList: after }, save);
    await expect(save).toBeDisabled();
    await readRanges(after);
    ranges = after;
    return { ranges };
  }

  async function setFields() {
    const { roleId } = ids;
    const before = currentFields;
    const after = plan(active).fields;
    verifyFields(await inspect('字段权限', fields, true), roleId, before);
    const changes = [];
    const search = tab.getByPlaceholder('搜索模块、字段或编码');
    const none = { canView: false, canEdit: false };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const from = before[key] ?? none;
      const to = after[key] ?? none;
      if (same(from, to)) continue;
      const [resourceCode, fieldCode] = key.split('.');
      // 动态字段的 _new 权限与查看、修改共用同一行，新增填写单独勾选。
      const create = fieldCode.endsWith('_new');
      const base = create ? fieldCode.slice(0, -4) : fieldCode;
      await search.fill(resourceCode + ' ' + base);
      const toggle = tab.locator('[data-group-toggle="' + resourceCode + '"]:visible');
      if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      for (const action of create ? ['create'] : ['view', 'edit']) {
        const prop = action === 'view' ? 'canView' : 'canEdit';
        const box = tab.locator('[data-resource="' + resourceCode + '"][data-field="' + base + '"][data-action="' + action + '"]');
        const input = box.locator('input[type=checkbox]').or(box.and(page.locator('input[type=checkbox]')));
        if (action !== 'edit') await expect(input).toBeChecked({ checked: from[prop] });
        if ((await input.isChecked()) !== to[prop]) await box.click();
        await expect(input).toBeChecked({ checked: to[prop] });
      }
      changes.push({ resourceCode, fieldCode, before: from, after: to });
    }
    const save = button(tab, '保存');
    const result = await submit('PUT', fields, { roleId, changes }, save);
    verifyFields(result, roleId, after);
    await expect(save).toBeDisabled();
    verifyFields(await inspect('字段权限', fields, true), roleId, after);
    currentFields = after;
    return { fields: after };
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
    return { collisions: 0, verifiedDepartments: Object.keys(departmentNames).length, plannedMembers: members.length, writes: 0 };
  }

  // 调用方先独立校验完整回执。只重建原状态，缺回读或有在途操作时不得在此猜测结果。
  async function resume(done: readonly string[]) {
    guard();
    check(!index && !active && !checked, '已有活动，不允许重置进度');
    const completed = done.filter(key => steps.includes(key));
    check(same(completed, steps.slice(0, completed.length)), '已见证管理员步骤不是连续前缀');
    if (!completed.length) return preflight();
    check(validId(ids.roleId), '接续缺少已确认的角色');
    confirmField(completed.includes('full-fields'));
    const disabled = new Set<Member>();
    for (const key of completed) {
      if (key.endsWith('-menu')) currentMenu = plan(key).ids;
      if (key.endsWith('-fields')) currentFields = plan(key).fields;
      if (key.endsWith('-ranges')) ranges = plan(key).ranges;
      for (const m of members) {
        if (key === 'retire-' + m.label || key === 'disable-' + m.label) disabled.add(m);
        if (key === 'enable-' + m.label) disabled.delete(m);
      }
    }
    const bound = !!ids.userId && !completed.includes('unbind-viewer');
    for (const m of members) {
      if (completed.includes('create-' + m.label)) {
        check(validId(ids[m.key]), '缺少已创建成员主键');
        await verifyUser(m, disabled.has(m), bound && m === viewer);
      } else check(!ids[m.key], '未见证的成员主键');
    }
    await selectOwned();
    if (bound) {
      await verifyMember(disabled.has(viewer));
      await readMenu(currentMenu);
      await readRanges(ranges);
      verifyFields(await inspect('字段权限', fields, true), ids.roleId, currentFields);
    } else await checkEmptyRole();
    guard();
    index = completed.length;
    checked = true;
    return { verifiedSteps: index, writes: 0 };
  }

  async function perform() {
    if (active === 'create-role') return createRole();
    const member = members.find(m => active === 'create-' + m.label);
    if (member) return createMember(member);
    if (active === 'unbind-viewer') return detach();
    const person = members.find(m => ['retire-', 'disable-', 'enable-'].some(prefix => prefix + m.label === active));
    if (person) return changeStatus(person, active !== 'enable-b');
    await verifyMember();
    if (active.endsWith('-menu')) return setMenu();
    if (active.endsWith('-ranges')) return setRanges();
    check(active.endsWith('-fields'), '未知管理员步骤');
    return setFields();
  }

  async function step(key: string) {
    guard();
    check(!!key && !active && key === steps[index] && validSession(), '管理员批次或步骤不合法');
    confirmField(key === 'full-fields');
    if (!checked) await preflight();
    active = key;
    try {
      await page.bringToFront();
      const facts = await perform();
      guard();
      await witness(active, 'read', { verified: true, ...facts });
      guard();
      index++;
      active = '';
    } catch (error) {
      locked = true;
      const lines = [...String((error as Error).stack).matchAll(/brand-admin\.ts:(\d+):/g)].map(match => match[1]);
      throw Error('管理员阶段 ' + key + ' 核验未通过，请按已发回执定位 ' + lines.join(','));
    }
  }

  function takeInitial() {
    check(initial, '查看成员尚未创建或初始凭据已交接');
    const result = initial;
    initial = '';
    return result;
  }

  return { preflight, step, resume, takeInitial, close: async () => {
    initial = '';
    await page.close();
  } };
}
