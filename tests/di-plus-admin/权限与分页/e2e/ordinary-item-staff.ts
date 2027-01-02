import { expect, type BrowserContext, type Locator, type Request } from '@playwright/test';
import { api, site } from './context';
import { button, check, data, same, validId, fields, roles, roleList, users, userPage } from './people-contract';
import { digest } from './annual-draft-contract';

type Ids = { roleId: string; userId: string; departmentId: string };
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
const batch = 'DEMO-MA-0102A';
const payload = {roleName: '系统管理员', roleCode: 'ADMIN', id: '1'};
const steps = ['create-viewer', 'disable-viewer', 'unbind-viewer'];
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
  fields: { fieldCode: string; editable: boolean; canView: boolean; canEdit: boolean }[] }[] };
type Department = { id: string; departmentName: string; children?: Department[] };

function flatten(nodes: Department[]): Department[] {
  return nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

type Member = {id: string; username: string; realName: string; disabledFlag: boolean; administratorFlag?: boolean};
function checkRole(items: Role[]) {
  const matched = items.filter(r => r.id === payload.id || r.roleName === payload.roleName ||
    r.roleCode?.toUpperCase() === payload.roleCode);
  check(matched.length === 1 && matched[0].id === payload.id &&
    matched[0].roleCode === payload.roleCode && matched[0].roleName === payload.roleName, '目标角色不存在或重名');
  return matched[0];
}

// 仅通过用户表单新增并绑定，角色页只读原授权、核实名单和解绑本批用户。
export async function createOrdinaryItemStaff(ctx: BrowserContext, ids: Ids, witness: Witness) {
  const { departmentId } = ids;
  const viewer = { username: batch, realName: '演练云杉岗', phone: '14002100235', departmentId };
  let departmentName = '', owned = '', baseline = '', firstRole = '', session = '';
  let reads = 0, last = Date.now(), seenDetail = false, seenCatalog = false;
  const validScope = () => process.env.BASE_URL === site && process.env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
    !process.env.DEBUG && !process.env.PWDEBUG && ids.roleId === payload.id && ids.departmentId === departmentId &&
    /^[1-9]\d{0,18}$/.test(departmentId) && ids.userId === owned;
  const validSession = () => validScope() && process.env.DI_MA_APPLY === batch;
  check(validScope() && !ctx.pages().length, '管理员环境、角色、成员或上下文不符');
  const page = await ctx.newPage();
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const dialog = page.locator('.ant-modal-confirm:visible');
  const root = page.locator('.user-container');
  let identity = '', initial = '', active = '', index = 0, locked = false;
  let pending: Ticket | undefined;
  let checked = false;
  const guard = () => check(!locked && !pending && validScope(), '管理员页面有未明操作或已被锁定');
  function allowRead(url: URL) {
    const path = url.pathname, q = url.searchParams;
    const userId = q.get('userId'), { roleId } = ids;
    if (readable.has(path) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(path)) return !url.search;
    if (ids.userId && path===users+'/'+ids.userId) return !url.search;
    if (userId && userId===ids.userId) {
      if (path === users + '/direct-permissions') return q.size === 1;
      return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
    }
    if (firstRole && path===menu+'/'+firstRole) return !url.search;

    if (path===menu+'/'+roleId) return !url.search;
    if (path === scope + '/list/' + roleId) return !url.search;
    if (q.get('roleId') !== roleId) return false;
    if (path === fields) return q.size === 1;
    if (path === roles + '/user/page') return q.size === 3 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '');
    return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead','grantOperate'].includes(q.get('purpose') ?? '');
  }

  function checkUsers(result:any,term:string) {
    check(Array.isArray(result.list) && result.list.length===Number(result.total) && result.list.length<=1,'目录超出预期');
    for (const row of result.list) {
      check(row.username===viewer.username && row.realName===viewer.realName && row.departmentId===viewer.departmentId &&
        row.administratorFlag===false && validId(row.id) && ![ids.roleId,identity].includes(row.id),'目录存在其他用户');
      if (!ids.userId) {
        check(active==='create-viewer' && pending?.sent && pending.path===users && term===viewer.username &&
          row.disabledFlag===false && same(row.roleIdList,[ids.roleId]),'尚未核实新账号');
        owned=ids.userId=row.id;
      }
      check(ids.userId===row.id,'账号主键不一致');
    }
  }

  async function settled() {
    await expect.poll(()=>!locked && !reads && Date.now()-last>420,{timeout:20000}).toBe(true);
    await expect(page.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible')).toHaveCount(0);
  }
  const lock=()=>{locked=true;};
  ctx.on('page',lock);
  page.on('download',d=>{ lock(); void d.cancel().catch(()=>{}); });
  page.on('dialog',d=>{ lock(); void d.dismiss().catch(()=>{}); });

  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), path=url.pathname, method=req.method(), q=url.searchParams;
    let tracked=false;
    try {
      check(!locked && validScope() && !url.username && !url.password && !url.hash && !req.redirectedFrom() &&
        ctx.pages().length===1 && req.frame()===page.mainFrame(),'管理员页面或来源变化');
      if (method==='GET' && url.origin===site && localAsset.test(path)) return await route.continue();
      check(url.origin===api && q.size===new Set(q.keys()).size,'接口来源不符');
      const feedback=path==='/admin/support/feedback/page';
      if (method==='OPTIONS' && (allowRead(url) || path===pending?.path || path===userPage || feedback))
        return await route.continue();
      tracked=true; reads++;
      const headers=await req.allHeaders();
      check(['fetch','xhr'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k=>/^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)) &&
        /^Bearer [^\s,]+$/.test(headers.authorization || ''),'管理员请求头不符');
      const stamp=digest(headers.authorization);
      check(!session || stamp===session,'会话变化');
      session=stamp;
      if (method==='GET') {
        check(!req.postDataBuffer() && (allowRead(url) || feedback || path===userPage),'未知管理员读取');
        if (feedback || path===userPage) {
          check(q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''),'限首屏');
          if (feedback) {
            check(q.size===2,'反馈参数不符');
            q.set('startDate','2000-01-01'); q.set('endDate','2000-01-01');
          } else {
            check([...q.keys()].every(k=>['keyword','disabledFlag','pageNum','pageSize'].includes(k)),'目录参数不符');
            if (!q.get('keyword')) q.set('keyword',viewer.username);
            check([viewer.username,viewer.realName,viewer.phone].includes(q.get('keyword')!),'非专属人员');
          }
        }
        const response=await route.fetch({url:url.href,maxRedirects:0,maxRetries:0,timeout:30000});
        try {
          const json=await response.json();
          check(response.status()===200 && json.code===0,'管理员读取失败');
          const result=json.data;
          if (path==='/admin/login') confirmAdmin(result);
          if (feedback) check(result.list.length===0 && Number(result.total)===0,'反馈非空');
          if (path===userPage) checkUsers(result,q.get('keyword')!);
          if (path===roleList) {
            // 原生角色页首次默认选中首行，只允许读取其菜单。
            checkRole(result);
            firstRole=String(result[0]?.id || '');
            if (active==='create-viewer' && seenDetail) seenCatalog=true;
          }
          if (ids.userId && path===users+'/'+ids.userId) {
            check(result.id===ids.userId && result.username===viewer.username && result.departmentId===viewer.departmentId &&
              result.realName===viewer.realName && result.administratorFlag===false,'员工详情不一致');
            if (active==='create-viewer') seenDetail=true;
          }
          await route.fulfill({response});
        } finally { await response.dispose(); }
        return;
      }
      const ticket = pending;
      check(validSession() && ticket && !ticket.sent && active === ticket.step && ticket.step === steps[index] &&
        !url.search && path === ticket.path && method === ticket.method && req.headers().origin === site &&
        ['fetch','xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''), '不允许管理员写入');
      const body = req.postDataJSON();
      check(JSON.stringify(body) === req.postData() && same(body, ticket.body), '请求范围偏离原值或目标');
      ticket.sent = req;
      await witness(active, 'sent', { method, path });
      check(!locked && identity==='1' && validSession() && pending===ticket && ctx.pages().length===1,'写票失效');
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25000 });
      try {
        check(response.status() === 200, '管理员写入状态未确认');
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch {
      locked = true;
      console.log('[TEST_CONTEXT]', JSON.stringify({stepId:'ordinary-item-admin-denied',active,method,
        path:url.origin===api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(path) ? path.replace(/\d+/g,':id'):'资源'}));
      await route.abort('blockedbyclient').catch(()=>{});
    } finally { if (tracked) { reads--; last=Date.now(); } }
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
    if (path === users) {
      check(typeof result === 'string' && result.length > 5, '成员初始凭据异常');
      if (active === 'create-viewer') initial = result;
    }
    await witness(active, 'ack', { status: 200, code: 0 });
    if (path===users) {
      // 原生表单先展示账号提示，再按登录名查询、回读详情和角色目录。等待完整回读后仅用 Esc 关闭。
      const prompt=page.locator('.ant-modal:visible').filter({has:page.locator('button.account-copy')});
      await prompt.waitFor({timeout:20000});
      await expect.poll(()=>!locked && validId(ids.userId) && seenDetail && seenCatalog,{timeout:30000}).toBe(true);
      await settled();
      const wrapper=page.locator('.ant-modal-wrap:visible').filter({has:prompt});
      await wrapper.press('Escape');
      await prompt.waitFor({state:'hidden'});
    }
    pending = undefined;
    guard();
  }

  function confirmAdmin(user: any) {
    check(user.administratorFlag === true && user.disabledFlag === false && user.id === '1' &&
      user.departmentId === departmentId && user.departmentName && (!departmentName || user.departmentName === departmentName) &&
      user.permissionVersion && (!identity || identity === user.id), '开发管理员身份不符');
    identity = user.id;
    departmentName = user.departmentName;
  }

  async function selectAdmin() {
    const {roleId} = ids;
    await settled();
    await page.goto('about:blank');
    const [user, items] = await Promise.all([get('/admin/login'), get(roleList),
      page.goto(site + '/#/system/role/index', { waitUntil: 'domcontentloaded' })]);
    confirmAdmin(user);
    check(Array.isArray(items), '角色列表未返回');
    const role = checkRole(items);
    await page.getByPlaceholder('搜索角色名称或编码').fill(payload.roleCode);
    const row = list.locator('tr.ant-table-row:visible[data-row-key="' + roleId + '"]');
    await expect(row).toContainText(payload.roleCode);
    await expect(row).toContainText(payload.roleName);
    await row.click();
    await expect(current).toHaveText(payload.roleName);
    return role;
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

  // 成员取完整首屏，只比较原四人的身份和状态。权限摘要仅在内存保存，忽略接口排序。
  async function verifyRole(bound: boolean, disabled: boolean) {
    const {roleId} = ids;
    const role = await selectAdmin();
    const grants = await inspect('功能权限', menu + '/' + roleId);
    const ranges: (Range & {warehouseIds?: string[]})[] = await inspect('数据范围', scope + '/list/' + roleId);
    const rights: Permissions = await inspect('字段权限', fields, true);
    check(grants.roleId === roleId && Array.isArray(grants.selectedMenuId) && grants.selectedMenuId.length &&
      rights.roleId === roleId && Array.isArray(rights.fieldGroups) && rights.fieldGroups.length &&
      Array.isArray(ranges) && ranges.length, 'ADMIN 权限未完整返回');
    const fieldRows = rights.fieldGroups.flatMap(g => g.fields.map(f =>
      [g.resourceCode, f.fieldCode, f.editable, f.canView, f.canEdit]));
    check(fieldRows.some(r => r[3] === true), 'ADMIN 未取得可见字段');
    const result = await inspect('员工列表', roles + '/user/page', true);
    const rows: Member[] = result.list;
    check(Array.isArray(rows) && rows.length === 4 + Number(bound) && Number(result.total) === rows.length &&
      rows.every(r => typeof r.id === 'string' && /^[1-9]\d{0,18}$/.test(r.id) && typeof r.disabledFlag === 'boolean') &&
      new Set(rows.map(r => r.id)).size === rows.length, '角色名单数量、分页或状态异常');
    const original = rows.filter(r => r.id !== owned);
    check(original.length === 4 && original.some(r => r.id === identity && !r.disabledFlag) &&
      original.every(r => r.username !== viewer.username), '原成员或操作员不符');
    if (bound) {
      const row = rows.find(r => r.id === owned);
      check(row && owned !== identity && row.username === viewer.username && row.realName === viewer.realName &&
        row.disabledFlag === disabled && (row.administratorFlag == null || row.administratorFlag === false),
        '新成员绑定或停用状态不符');
    }
    const snapshot = digest({
      role: [role.id, role.roleName, role.roleCode, role.remark],
      members: original.map(r => [r.id, r.disabledFlag, r.administratorFlag]).sort(),
      menu: [...grants.selectedMenuId].sort(),
      fields: fieldRows.sort(),
      ranges: ranges.map(r => [r.dataScopeType, r.viewType, [...(r.departmentIds ?? [])].sort(),
        [...(r.warehouseIds ?? [])].sort()]).sort(),
    });
    if (!baseline && !active && !owned) baseline = snapshot;
    check(snapshot === baseline, '原 ADMIN 角色、授权或成员发生变化');
    await settled();
    guard();
    return { members: rows.length, originalMembers: original.length, grantsUnchanged: true, membersUnchanged: true };
  }

  async function openUsers() {
    await settled();
    await page.goto('about:blank');
    const [user, departments] = await Promise.all([get('/admin/login'), get('/admin/department/options'), get(userPage),
      page.goto(site + '/#/system/user/index', { waitUntil: 'domcontentloaded' })]);
    confirmAdmin(user);
    const all = flatten(departments);
    const matches=all.filter(d=>d.id===viewer.departmentId || d.departmentName===departmentName);
    check(matches.length===1 && matches[0].id===viewer.departmentId && matches[0].departmentName===departmentName,
      '专属部门未唯一命中');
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

  async function verifyUser(disabled: boolean, bound: boolean, direct = true) {
    const m=viewer, id=ids.userId;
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
      if (bound && !disabled) {
        const panel = page.locator('.record-panel:visible').filter({ has: page.locator('.direct-permission-body') });
        const directView = panel.locator('.direct-permission-panel:visible');
        const effectiveView = panel.locator('.effective-permission-panel:visible');
        await settled();
        await expect(directView).toBeVisible();
        await button(panel.locator('.modal-footer-left'), '取消').click();
        await expect(panel).toHaveCount(0);
        const member = root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"]');
        const [opened] = await Promise.all([get(users + '/direct-permissions'), button(member, '查看权限').click()]);
        await settled();
        const grants = opened.effectivePermissions;
        check(opened.userId === id && same(opened.directPermissions, d) &&
          grants.menuIdList.length > 0 && grants.fieldPermissions.length > 0 &&
          grants.dataScopeItemList.length > 0, '查看权限未命中原成员的有效权限');
        await expect(effectiveView.locator('.panel-title')).toHaveText('有效权限集合（只读）');
        await expect(effectiveView.locator('.table-setting-block:visible')).toContainText(/已授权\s*[1-9]\d*\s*项/);
        await expect(effectiveView.locator('.table-operate-block:visible')).toHaveCount(0);
        await expect(button(panel.locator('.modal-footer-left'), '保存')).toHaveCount(0);
        await button(panel.locator('.direct-switch'), '个人授权').click();
        await expect(directView).toBeVisible();
        await expect(button(panel.locator('.modal-footer-left'), '保存')).toBeDisabled();
        await button(panel.locator('.modal-footer-left'), '取消').click();
        await expect(panel).toHaveCount(0);
        guard();
        console.log('[TEST_CONTEXT]', JSON.stringify({stepId:'MA-292-effective',batch,
          rowShortcut:true,readOnly:true,direct:0,menus:grants.menuIdList.length,
          fields:grants.fieldPermissions.length,scopes:grants.dataScopeItemList.length,returned:true}));
      }
    }
  }

  async function pickDepartment(control:Locator) {
    const name=departmentName;
    await control.locator('.ant-select-selector').click();
    await control.locator('input').fill(name);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible')
      .filter({ hasText: new RegExp('^\\s*' + escaped + '\\s*$') });
    await expect(match).toHaveCount(1, { timeout: 12000 });
    await match.click();
    await expect(control).toContainText(name);
  }

  async function createMember() {
    const {roleId}=ids;
    const {username,departmentId,realName,phone}=viewer;
    await verifyRole(false,false);
    const form=await openUsers();
    for (const term of [realName,phone,username]) check(!(await queryUser(form,term)).length,'员工查重失败');
    const [catalog] = await Promise.all([get(roleList), button(root, '添加成员').click()]);
    const panel = page.locator('.record-panel:visible').filter({ has: page.getByPlaceholder('请输入登录名') });
    await panel.getByPlaceholder('请输入登录名').fill(username);
    await panel.getByPlaceholder('请输入姓名').fill(realName);
    await panel.getByPlaceholder('请输入手机号').fill(phone);
    await pickDepartment(panel.locator('[data-change-field="departmentId"] .ant-select'));
    const role = panel.locator('[data-change-field="roleIdList"] .ant-select');
    checkRole(catalog);
    await role.locator('.ant-select-selector').click();
    await role.locator('input').fill(payload.roleName);
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="' + payload.roleName + '"]').click();
    await panel.getByPlaceholder('请输入姓名').focus();
    await expect(role.locator('.ant-select-selection-item')).toHaveCount(1);
    await submit('POST',users,{departmentId,realName,username,phone,disabledFlag:false,roleIdList:[roleId]},button(panel,'保存'));
    await verifyUser(false,true);
    return {departmentId,administrator:false,disabled:false,bound:true,direct:0,...await verifyRole(true,false)};
  }

  async function disable() {
    initial = '';
    await verifyRole(true,false);
    await verifyUser(false,true,false);
    const id=ids.userId;
    await selectRow(root,id);
    await button(root,'禁用').click();
    const text=await dialog.innerText();
    check(text.includes('禁用账号') && text.includes(viewer.realName),'停用对象不符');
    await submit('PUT',status,{id},button(dialog,'禁用'));
    await dialog.waitFor({state:'hidden'});
    await verifyUser(true,true);
    return {disabled:true,bound:true,direct:0,...await verifyRole(true,true)};
  }

  async function detach() {
    await verifyUser(true,true);
    await verifyRole(true,true);
    await selectRow(tab, ids.userId);
    await button(tab, '移除').click();
    const text = await dialog.innerText();
    check(text.includes('移除角色成员') && text.includes(viewer.realName), '解绑确认对象不符');
    await submit('DELETE', roles + '/user', { userId: ids.userId, roleId: ids.roleId }, button(dialog, '确定'));
    await dialog.waitFor({ state: 'hidden' });
    await verifyUser(true,false);
    return {disabled:true,bound:false,direct:0,...await verifyRole(false,true)};
  }

  async function preflight() {
    guard();
    check(!index && !active && !ids.userId,'预检只允许空批次');
    const audit = await verifyRole(false,false);
    const form=await openUsers();
    for (const term of [viewer.username,viewer.realName,viewer.phone]) {
      check(!(await queryUser(form,term)).length,'账号、姓名或号码已被占用');
    }
    await settled();
    guard();
    checked=true;
    return {collisions:0,verifiedDepartments:1,plannedMembers:1,writes:0,...audit};
  }

  async function step(key: string) {
    guard();
    check(!!key && !active && key === steps[index] && validSession(), '管理员批次或步骤不合法');
    if (!checked) await preflight();
    active = key;
    try {
      await page.bringToFront();
      const facts = key === 'create-viewer' ? await createMember() :
        key === 'disable-viewer' ? await disable() : await detach();
      await settled();
      guard();
      await witness(active, 'read', { verified: true, ...facts });
      guard();
      index++;
      active = '';
    } catch (error) {
      locked = true;
      const lines = [...String((error as Error).stack).matchAll(/ordinary-item-staff\.ts:(\d+):/g)].map(match => match[1]);
      throw Error('管理员阶段 ' + key + ' 核验未通过，请按已发回执定位 ' + lines.join(','));
    }
  }

  function takeInitial() {
    guard();
    check(initial && index === 1 && !active, '查看成员尚未创建或初始凭据已交接');
    const result = initial;
    initial = '';
    return result;
  }

  return { preflight, step, takeInitial, close: async () => {
    initial = '';
    await page.close();
    ctx.off('page',lock);
  } };
}
