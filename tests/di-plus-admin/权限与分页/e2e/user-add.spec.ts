import { expect, test, type BrowserContext, type Locator, type Request } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';
import { button, check, data, same, sameSet, validId, fields, roles, roleList, users, userPage } from './people-contract';
import { createUserAddViewer } from './user-add-viewer';

type FieldMap = Record<string,{canView:boolean;canEdit:boolean}>;
type Ids = { roleId: string; userId: string; newId: string };
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
const batch = 'DEMO-UA-0102A';
const payload = {roleCode: batch, roleName: '新增成员核对岗0102A', remark: '新增核验 '+batch};
const departmentId = '860723000000011';
const departmentName = 'DEMO · 商品开发部';
const viewer = {username: batch+'-U', realName: '演练白桦岗', phone: '14002100351', departmentId};
const member = {username: batch+'-N', realName: '演练青松岗', phone: '14002100352', departmentId};
const terms = [viewer, member].flatMap(m=>[m.username,m.realName,m.phone]);
const steps = ('create-role create-viewer begin-ranges begin-fields begin-menu login revoke-menu reject '+
  'restore-menu add logout disable-new retire-menu retire-fields retire-ranges disable-viewer unbind-viewer').split(' ');
const adminSteps = steps.filter(key=>!['login','reject','add','logout'].includes(key));
const scopes: [number,string][] = [[1,'用户管理']];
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

function rangesFor(step:string): Range[] {
  return step==='retire-ranges' ? [] : [{dataScopeType:1,viewType:1,departmentIds:[]}];
}
function fieldsFor(step:string): FieldMap {
  if(step==='retire-fields')return {};
  return Object.fromEntries(['realName','phone','departmentId','username','disabledFlag']
    .map(name=>['systemUser.'+name,{canView:true,canEdit:true}]));
}

type Node = {id:string; parentId?:string; contextMenuId?:string; children?:Node[];
  disabledFlag?:boolean; webPerms?:string; apiPerms?:string};

// 菜单标识取自开发环境原生目录，检查菜单树上的每一级父节点和关联菜单。
function resolveMenu(catalog:Node[], tree:Node[], step:string) {
  const ids=new Set<string>(), leaves:Record<string,string>={}, byId=new Map<string,Node>();
  const grants=step==='retire-menu'?[]:step==='revoke-menu'?['system:user:query']:['system:user:query','system:user:add'];
  function walk(list:Node[]) {
    for (const node of list) {
      const id=String(node.id);
      check(/^[1-9]\d{0,18}$/.test(id) && !byId.has(id),'菜单目录标识不唯一');
      byId.set(id,node);
      if (node.children) walk(node.children);
    }
  }
  function include(id:string) {
    if (id==='0' || ids.has(id)) return;
    const node=byId.get(id);
    const matches=catalog.filter(m=>String(m.id)===id);
    check(node && matches.length===1 && !matches[0].disabledFlag,'菜单关联不完整或已停用');
    for (const key of [matches[0].webPerms,matches[0].apiPerms]) {
      if (key?.includes(':')) check(grants.includes(key),'附带了额外权限');
    }
    ids.add(id);
    if (node.parentId) include(String(node.parentId));
    if (node.contextMenuId) include(String(node.contextMenuId));
  }
  if (step!=='retire-menu') {
    walk(tree);
    for (const op of grants) {
      const matches=catalog.filter(m=>m.webPerms===op || m.apiPerms===op);
      const leaf=matches[0];
      check(matches.length===1 && leaf.webPerms===op && (!leaf.apiPerms || leaf.apiPerms===op) &&
        !byId.get(String(leaf.id))?.children?.length,'权限点不唯一或非叶节点');
      leaves[op]=String(leaf.id);
      include(leaves[op]);
    }
    check(new Set(Object.values(leaves)).size===grants.length,'权限点标识冲突');
  }
  const target=[...ids].sort((a,b)=>a.length-b.length || a.localeCompare(b));
  const expected=step==='retire-menu'?[]:step==='revoke-menu'?['1','4','107']:['1','4','102','107'];
  check(same(target,expected) && (!grants.length || leaves['system:user:query']==='107') &&
    (grants.length!==2 || leaves['system:user:add']==='102'),'用户管理菜单越界');
  return {ids:target,leaves};
}

async function createStaff(ctx:BrowserContext, ids:Ids, witness:Witness) {
  check(env.BASE_URL===site && env.DI_UA_BATCH===batch && !ctx.pages().length,'管理员上下文不符');
  let catalog:Node[]=[], tree:Node[]=[], session='', firstRole='';
  let reads=0, last=Date.now(), seenDetail=false, seenCatalog=false;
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
  const validSession = () => process.env.DI_UA_APPLY === batch && process.env.DI_UA_BATCH === batch &&
    !!process.env.TEST_RUN_DIR && !process.env.DEBUG && !process.env.PWDEBUG;
  function allowRead(url: URL) {
    const path = url.pathname, q = url.searchParams;
    const userId = q.get('userId'), { roleId } = ids;
    if (readable.has(path) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(path)) return !url.search;
    const id=active==='disable-new'?ids.newId:ids.userId;
    if (id && path===users+'/'+id) return !url.search;
    if (userId && userId===id) {
      if (path === users + '/direct-permissions') return q.size === 1;
      return path === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
    }
    if (firstRole && path===menu+'/'+firstRole) return !url.search;
    if (!roleId) return false;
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
      if ([member.username,member.realName,member.phone].includes(term)) {
        check(active==='disable-new' && validId(ids.newId) && row.id===ids.newId && ![identity,ids.userId,ids.roleId].includes(row.id) &&
          row.username===member.username && row.realName===member.realName && row.departmentId===departmentId &&
          row.administratorFlag===false && same(row.roleIdList,[]),'新增员工绑定或身份错误');
        continue;
      }
      check(row.username===viewer.username && row.realName===viewer.realName && row.departmentId===viewer.departmentId &&
        row.administratorFlag===false && validId(row.id) && ![ids.roleId,identity].includes(row.id),'目录存在其他用户');
      if (!ids.userId) {
        check(active==='create-viewer' && pending?.sent && pending.path===users && term===viewer.username &&
          row.disabledFlag===false && same(row.roleIdList,[ids.roleId]),'尚未核实新账号');
        ids.userId=row.id;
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
      check(!locked && !url.username && !url.password && !url.hash && !req.redirectedFrom() &&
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
      const stamp=createHash('sha256').update(headers.authorization).digest('hex');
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
            if (!q.get('keyword')) q.set('keyword',active==='disable-new'?member.username:viewer.username);
            check(terms.includes(q.get('keyword')!),'非专属人员');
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
            // 原生角色页初次加载会自动选中目录首行。仅允许其只读菜单，保存前强制回到专属角色。
            firstRole=String(result[0]?.id || '');
            if (active==='create-viewer' && seenDetail) seenCatalog=true;
          }
          if (path==='/admin/menu/list') catalog=result;
          const m=active==='disable-new'?member:viewer;
          const id=active==='disable-new'?ids.newId:ids.userId;
          if (id && path===users+'/'+id) {
            check(result.id===id && result.username===m.username && result.departmentId===m.departmentId &&
              result.realName===m.realName && result.administratorFlag===false,'员工详情不一致');
            if (active==='create-viewer') seenDetail=true;
          }
          await route.fulfill({response});
        } finally { await response.dispose(); }
        return;
      }
      const ticket = pending;
      check(validSession() && ticket && !ticket.sent && active === ticket.step && ticket.step === adminSteps[index] &&
        !url.search && path === ticket.path && method === ticket.method && req.headers().origin === site &&
        ['fetch','xhr'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''), '不允许管理员写入');
      const body = req.postDataJSON();
      check(JSON.stringify(body) === req.postData() && same(normalize(path,body), normalize(path,ticket.body)), '请求范围偏离原值或目标');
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
      console.log('[TEST_CONTEXT]', JSON.stringify({stepId:'user-add-admin-denied',active,method,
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
    check(validSession() && identity && active === adminSteps[index], '批号、身份或执行次序不符');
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
      initial = result;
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
    return path === fields ? result : undefined;
  }

  function confirmAdmin(user: any) {
    check(user.administratorFlag === true && user.disabledFlag === false && user.id === '1' &&
      user.permissionVersion && (!identity || identity === user.id), '开发管理员身份不符');
    identity = user.id;
  }

  async function open() {
    await settled();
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
    tree=menu.menuTreeList;
    check(menu.roleId === roleId && menu.selectedMenuId?.length === 0, '角色已有菜单授权');
    const scopes = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
    check(Array.isArray(scopes) && scopes.length === 0, '角色已有数据范围授权');
    verifyFields(await inspect('字段权限', fields, true), roleId, {});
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
    const fresh=active==='disable-new';
    const m=fresh?member:viewer, id=fresh?ids.newId:ids.userId;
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
    await selectOwned();
    await checkEmptyRole();
    const form=await openUsers();
    for (const term of [realName,phone,username]) check(!(await queryUser(form,term)).length,'员工查重失败');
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
    await role.locator('.ant-select-selector').click();
    await role.locator('input').fill(payload.roleName);
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="' + payload.roleName + '"]').click();
    await panel.getByPlaceholder('请输入姓名').focus();
    await expect(role.locator('.ant-select-selection-item')).toHaveCount(1);
    await submit('POST',users,{departmentId,realName,username,phone,disabledFlag:false,roleIdList:[roleId]},button(panel,'保存'));
    await verifyUser(false,true);
    await selectOwned();
    await verifyMember();
    return {departmentId,administrator:false,disabled:false,bound:true,direct:0};
  }
  async function disable() {
    const fresh=active==='disable-new';
    const id=fresh?ids.newId:ids.userId, m=fresh?member:viewer;
    check(validId(id) && id!==identity && id!==ids.roleId && ids.userId!==ids.newId,'停用主键冲突');
    if (fresh) await verifyUser(false,false);
    await verifyUser(false,!fresh,false);
    await selectRow(root,id);
    await button(root,'禁用').click();
    const text=await dialog.innerText();
    check(text.includes('禁用账号') && text.includes(m.realName),'停用对象不符');
    await submit('PUT',status,{id},button(dialog,'禁用'));
    await dialog.waitFor({state:'hidden'});
    await verifyUser(true,!fresh);
    await selectOwned();
    await verifyMember(!fresh);
    return {disabled:true,bound:!fresh,direct:0};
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
    await verifyUser(true, false);
    return { disabled: true, bound: false, members: 0, grants: 0, direct: 0 };
  }

  async function readMenu(expected: string[]) {
    const result = await inspect('功能权限', menu + '/' + ids.roleId);
    check(result.roleId === ids.roleId && sameSet(result.selectedMenuId.map(String), expected), '功能权限回读不符');
    tree=result.menuTreeList;
  }
  async function setMenu() {
    await readMenu(currentMenu);
    await settled();
    const target=resolveMenu(catalog,tree,active);
    const search = tab.locator('input[placeholder^="搜索菜单"]');
    if (active==='revoke-menu' || active==='restore-menu') {
      // 保留查询动作和全部父菜单，只切换新增动作。
      const restore = active==='restore-menu';
      const delta = (restore ? target.ids : currentMenu).filter(id=>!(restore ? currentMenu : target.ids).includes(id));
      check(same(delta,['102']),'授权差异不是新增成员');
      await search.fill('system:user:add');
      const box=tab.locator('input[type=checkbox][value="102"]');
      await expect(box).toHaveCount(1);
      await expect(box).toBeChecked({checked:!restore});
      await box.click();
      await expect(box).toBeChecked({checked:restore});
    } else if (currentMenu.length) {
      await button(tab, '清空全部功能').click();
      await expect(dialog).toContainText(payload.roleName);
      await button(dialog, '清空草稿').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    if (active==='begin-menu') for (const [command, id] of Object.entries(target.leaves)) {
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
    const after = rangesFor(active);
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    for (const [type, name] of scopes) {
      const from = ranges.find(r => r.dataScopeType === type);
      const to = after.find(r => r.dataScopeType === type);
      if (same(from, to)) continue;
      await search.fill(name);
      const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="' + type + '"]');
      await expect(row).toContainText(name);
      const select = row.locator('.ant-select[data-scope-choice]:visible').first();
      const choice = !to ? '未设置' : to.viewType === 1 ? '本部门' : '仅本人';
      if (from?.viewType !== to?.viewType) {
        await select.locator('.ant-select-selector').click();
        await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible')
          .filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
      }
      await expect(select).toContainText(choice);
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
    const after = fieldsFor(active);
    const saved:Permissions=await inspect('字段权限', fields, true);
    verifyFields(saved,roleId,before);
    const catalog=saved.fieldGroups.flatMap(group=>group.fields.map(field=>({
      key:group.resourceCode+'.'+field.fieldCode,editable:field.editable,
    })));
    for (const [key,grant] of Object.entries(after)) {
      const matches=catalog.filter(entry=>entry.key===key);
      check(matches.length===1 && (!grant.canEdit || matches[0].editable===true),'缺少可用字段或字段不允许编辑');
    }
    const changes = [];
    const search = tab.getByPlaceholder('搜索模块、字段或编码');
    const none = { canView: false, canEdit: false };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const from = before[key] ?? none;
      const to = after[key] ?? none;
      if (same(from, to)) continue;
      const [resourceCode, fieldCode] = key.split('.');
      await search.fill(resourceCode+' '+fieldCode);
      const toggle = tab.locator('[data-group-toggle="' + resourceCode + '"]:visible');
      if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      for (const action of ['view','edit']) {
        const prop = action === 'view' ? 'canView' : 'canEdit';
        const box = tab.locator('[data-resource="' + resourceCode + '"][data-field="' + fieldCode + '"][data-action="' + action + '"]');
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
    check(!index && !active && !ids.roleId && !ids.userId && !ids.newId,'预检只允许空批次');
    check(!(await open()).length,'专属角色已存在');
    const form=await openUsers();
    for (const term of terms) {
      check(!(await queryUser(form,term)).length,'账号、姓名或号码已被占用');
    }
    await settled();
    guard();
    checked=true;
    return {collisions:0,verifiedDepartments:1,plannedMembers:2,writes:0};
  }

  async function perform() {
    if (active==='create-role') return createRole();
    if (active==='create-viewer') return createMember();
    if (active==='unbind-viewer') return detach();
    if (active==='disable-viewer' || active==='disable-new') return disable();
    await verifyMember();
    if (active.endsWith('-menu')) return setMenu();
    if (active.endsWith('-ranges')) return setRanges();
    check(active.endsWith('-fields'), '未知管理员步骤');
    return setFields();
  }

  async function step(key: string) {
    guard();
    check(!!key && !active && key === adminSteps[index] && validSession(), '管理员批次或步骤不合法');
    if (!checked) await preflight();
    active = key;
    try {
      await page.bringToFront();
      const facts = await perform();
      await settled();
      guard();
      await witness(active, 'read', { verified: true, ...facts });
      guard();
      index++;
      active = '';
    } catch (error) {
      locked = true;
      const lines = [...String((error as Error).stack).matchAll(/user-add\.spec\.ts:(\d+):/g)].map(match => match[1]);
      throw Object.assign(Error('管理员阶段核验未通过'),{staffFrames:lines.slice(0,5)});
    }
  }

  function takeInitial() {
    check(initial, '查看成员尚未创建或初始凭据已交接');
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

const root = path.resolve(__dirname,'../../../../..');
const home = path.join(root,'output/playwright/order-1231/user-add-0102');
const archive = path.join(home,batch);
const authority = path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放');
const signed = path.join(authority,'实测分界55/windows/w0036');
const env = process.env;
function safe(file:string) {
  const s=lstatSync(file);
  check(s.isFile() && s.nlink===1 && !s.isSymbolicLink() && realpathSync.native(file)===file,'unsafe-file');
  return readFileSync(file);
}
const digest=(file:string)=>createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
const read=(file:string)=>JSON.parse(safe(file).toString('utf8'));
function seal() {
  const plan=path.join(home,'0036-plan.json');
  check(env.DI_UA_APPLY===batch && env.DI_UA_WAIT_CHECKPOINT==='1' &&
    /^[A-F0-9]{64}$/.test(env.DI_UA_SEAL||'') && digest(plan)===env.DI_UA_PLAN &&
    digest(path.join(authority,'实测窗口55/requests/0036-plan.json'))===env.DI_UA_PLAN,'plan-id');
  const approved=read(plan);
  check(approved.batch===batch && approved.number===36 && approved.prior===env.DI_UA_PRIOR &&
    JSON.stringify(approved.steps)===JSON.stringify(steps),'plan-steps');
  check(realpathSync.native(signed)===signed && readdirSync(signed).sort().join(',')==='open.dpapi,open.json','window');
  const receipt=read(path.join(signed,'open.json'));
  check(receipt.kind==='open' && receipt.signature===env.DI_UA_SEAL && receipt.cipher===digest(path.join(signed,'open.dpapi')),'open');
}

test('UA-211 新增成员撤权、拒绝与复授',async({browser},info)=>{
  test.setTimeout(3_600_000);
  const preview=env.DI_UA_PREFLIGHT==='1' && !env.DI_UA_APPLY;
  check(!info.retry && info.config.workers===1 && !info.project.retries && info.project.use.trace==='off' &&
    info.project.use.video==='off' && info.project.use.screenshot==='off' && info.project.use.headless &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && env.TEST_RUN_DIR && env.BASE_URL===site &&
    env.DI_UA_BATCH===batch && env.DI_UA_WITNESS_DIR===archive && env.QA_DI_REF_DEV==='verified-original-di-plus','runtime');
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const baseline=path.join(home,'before.json');
  const before=read(baseline);
  check(realpathSync.native(home)===home && before.batch===batch && before.verified===true && before.readOnly===true &&
    before.tlsPinned===true && (!env.DI_UA_BEFORE || digest(baseline)===env.DI_UA_BEFORE) &&
    (!env.DI_UA_HISTORY || before.historySha256===env.DI_UA_HISTORY) &&
    before.actorVerified===true && before.collisionCount===0 && before.activeHooks===0 && before.queued===0 &&
    before.step==='before' && before.window==='0036' && before.departmentId===departmentId && before.operatorId==='1' &&
    /^[A-F0-9]{64}$/.test(env.DI_UA_PRIOR||'') && before.prior===env.DI_UA_PRIOR &&
    (preview || !env.DI_UA_PREFLIGHT) && !existsSync(archive),'initial');
  if (!preview) seal();
  const ids:Ids={roleId:'',userId:'',newId:''};
  const note=(stepId:string,data:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,batch,...data}));
  let index=0,phase=0,stage='preflight';
  let user:BrowserContext|undefined, operator:BrowserContext|undefined;
  let staff:Awaited<ReturnType<typeof createStaff>>|undefined;
  let actor:Awaited<ReturnType<typeof createUserAddViewer>>|undefined;
  const doc=(key:string)=>path.join(archive,key+'.json');
  function evidence(name:string,facts:object) {
    const line=JSON.stringify({...facts,batch,at:new Date().toISOString()})+'\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|\b1[3-9]\d{9}\b/i.test(line),'sensitive');
    for(const dir of [archive,runDir]) {
      check(realpathSync.native(dir)===dir,'evidence-path');
      writeFileSync(path.join(dir,name+'.json'),line,{flag:'wx',flush:true});
    }
  }
  const witness=async(step:string,part:'sent'|'ack'|'read',facts:Record<string,unknown>)=>{
    check(!preview && step===steps[index] && part===['sent','ack','read'][phase],'ticket-order');
    seal();
    check(stage===step && (part!=='read' || facts.verified===true),'step');
    if (part==='ack') check(facts.status===200 && facts.code===(step==='reject'?30005:0),'ack');
    if (part==='read') {
      check(validId(ids.roleId) && (step==='create-role' ? !ids.userId : validId(ids.userId)) &&
        (index<steps.indexOf('add') ? !ids.newId : validId(ids.newId)), 'ids');
      const present=Object.values(ids).filter(Boolean);
      check(new Set(present).size===present.length, 'id-collision');
      if (step==='reject') check(facts.held===true && facts.buttonHidden===true && facts.draftDetached===true && facts.total===0,'reject');
      if (step==='add') check(facts.restored===true && facts.disabled===false && facts.administratorHidden===true && facts.total===1,'add');
      if (step==='logout') check(facts.loggedOut===true,'logout');
    }
    evidence(step+'-'+part,{...facts,...ids,step,phase:part});
    phase++;
    if(part==='read') {
      await expect.poll(()=>existsSync(doc(step+'-checkpoint')),{timeout:270000}).toBe(true);
      const v=read(doc(step+'-checkpoint'));
      check(v.verified===true && v.step===step && v.batch===batch,'db-check');
      phase=0;index++;
      note('verified',{step,index,...ids});
    }
  };
  try {
    operator=await admin(browser,1440);
    staff=await createStaff(operator,ids,witness);
    const ready=await staff.preflight();
    check(ready.writes===0 && ready.collisions===0 && ready.verifiedDepartments===1 && ready.plannedMembers===2,'staff-check');
    if(preview) {note('ready',ready);return;}
    seal();
    mkdirSync(runDir,{recursive:true});
    mkdirSync(archive);
    user=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',locale:'zh-CN',viewport:{width:1440,height:960}});
    await user.routeWebSocket('**/*',socket=>socket.close());
    while(index<steps.length) {
      seal();
      const start=index;
      stage=steps[index];
      note('begin',{stage,index:index+1,...ids});
      if(stage==='login') {
        check(validId(ids.userId) && validId(ids.roleId) && !actor,'created-account');
        actor=await createUserAddViewer(user,ids,witness);
        await actor.login(staff.takeInitial());
      } else if(stage==='revoke-menu') {
        // 等待原生表单生成新增请求，撤权及独立核验完成后才由下一步放行。
        check(actor && phase===0,'viewer-required');
        await actor.prepare();
        await staff.step(stage);
      } else if(stage==='reject' || stage==='add' || stage==='logout') {
        check(actor,'viewer-required');
        if(stage==='reject')await actor.revoke();
        else if(stage==='add')await actor.restore();
        else await actor.logout();
      } else await staff.step(stage);
      check(index===start+1 && phase===0,'unsettled-step');
    }
    note('complete',{steps:index,...ids});
  } catch (err) {
    const frames=[...String((err as Error).stack).matchAll(/(user-add[\w.-]*\.ts):(\d+):/g)].slice(0,5).map(m=>m[1]+'-'+m[2]);
    const issue=(err as {issue?:string})?.issue;
    note('stopped',{stage,index,phase,frames,staffFrames:(err as {staffFrames?:string[]})?.staffFrames,
      issue:issue && /^ua-[a-z-]+$/.test(issue)?issue:undefined});
    throw Error('新增成员验收已停止，请核对原始回执');
  } finally {
    await actor?.close().catch(()=>{});
    await staff?.close().catch(()=>{});
    for (const c of [user,operator]) await c?.close();
  }
});
