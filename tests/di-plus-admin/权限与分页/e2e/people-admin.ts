import { expect, type Locator } from '@playwright/test';
import { site } from './context';
import { batch, button, check, commands, data, departmentId, departmentName, fieldPlan, fields, keyOf, member,
  note, payload, peer, roleList, roles, same, sameSet, userPage, users, viewerIdentity, type Driver, type Rights } from './people-contract';

type Role = { id: string; roleCode: string; roleName: string; remark: string };
type Permissions = { roleId: string; fieldGroups: { resourceCode: string;
  fields: { fieldCode: string; canView: boolean; canEdit: boolean }[] }[] };
type Department = { id: string; departmentName: string; children?: Department[] };

function flatten(nodes: Department[]): Department[] {
  return nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
}

export function administration(driver: Driver, inspectGroups: (mode: 'full' | 'partial' | 'denied') => Promise<void>) {
  const { page, viewer, guard, submit, verified, state, menuIds } = driver;
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const leaf = new Map<string,string>();
  const { username, realName } = member;
  const { userId, fieldCode, rights, signedIn } = state;
  let roleId = state.roleId;
  function get(path: string, id?: string) {
    return page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.pathname === path && (!id || url.searchParams.get('roleId') === id);
    }, { timeout: 30_000 }).then(data);
  }

  function verifyFields(data: Permissions, level: Rights) {
    check(data.roleId === roleId && Array.isArray(data.fieldGroups), '字段角色不符');
    const expected = fieldPlan(fieldCode, level);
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
    check(user.administratorFlag === true && user.disabledFlag === false && user.permissionVersion, '测试管理员未确认');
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
    check(user.administratorFlag === true && user.disabledFlag === false && user.permissionVersion, '管理员未确认');
    const all = flatten(departments);
    check(all.filter(d => d.id === departmentId || d.departmentName === departmentName).length === 1
      && all.some(d => d.id === departmentId && d.departmentName === departmentName), '演示部门身份不唯一');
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

  async function newMember(preview: boolean, second: boolean) {
    const { username, realName, phone } = second ? peer : member;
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
    const matches = (catalog as Role[]).filter(r => r.roleCode === batch || r.roleName === payload.roleName);
    if (preview) {
      check(!matches.length, '批号已占用');
      await expect(button(panel, '保存')).toBeEnabled();
      guard();
      note('member-preview', { actor: '管理员', username, realName, departmentName, collisions: 0 });
      return;
    }
    check(matches.length === 1 && matches[0].id === roleId && matches[0].roleName === payload.roleName
      && matches[0].roleCode === batch, '角色选项与创建回执不符');
    if (!second) {
      await role.locator('.ant-select-selector').click();
      await role.locator('input').fill(payload.roleName);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="' + payload.roleName + '"]').click();
      await panel.getByPlaceholder('请输入姓名').focus();
    }
    await expect(role.locator('.ant-select-selection-item')).toHaveCount(second ? 0 : 1);
    const step = second ? 'create-peer' : 'create-viewer';
    await submit(step, { departmentId, realName, username, phone, disabledFlag: false, ...(second ? {} : { roleIdList: [roleId] }) },
      button(panel, '保存'));
    await page.locator('.ant-modal:visible').last().waitFor({ state: 'visible' });
    await expect.poll(() => !!(second ? state.peerId : state.userId), { timeout: 15_000 }).toBe(true);
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    await verifyUser(false, !second, second);
    await selectOwned();
    await verifyMember(false);
    await verified(step, { departmentId, administrator: false, bound: !second, disabled: false });
  }

  async function verifyUser(isDisabled: boolean, bound: boolean, second = false, directCheck = true) {
    const { username, realName } = second ? peer : member;
    const userId = second ? state.peerId : state.userId;
    const found = await queryUser(await openUsers(), username);
    check(found.length === 1 && found[0].id === userId && found[0].username === username && found[0].realName === realName
      && found[0].departmentId === departmentId && found[0].administratorFlag === false && found[0].disabledFlag === isDisabled
      && same(found[0].roleIdList, bound ? [roleId] : []), '成员属性或角色回读不符');
    if (directCheck) {
      const root = page.locator('.user-container');
      await selectRow(root, userId);
      const [info] = await Promise.all([get(users + '/direct-permissions'), button(root, '个人授权').click()]);
      const direct = info.directPermissions;
      check(info.userId === userId && direct.menuIdList.length === 0 && direct.dataScopeItemList.length === 0
        && direct.fieldPermissions.length === 0, '个人授权不为空');
    }
  }

  async function verifyMember(isDisabled: boolean) {
    const userId = state.userId;
    const members = await inspect('员工列表', roles + '/user/page', true);
    const item = members.list?.[0];
    check(Number(members.total) === 1 && members.list.length === 1 && item.id === userId && item.realName === realName
      && item.username === username && item.administratorFlag !== true && item.disabledFlag === isDisabled, '角色绑定或成员状态变化');
  }

  async function selectRow(root: Locator, id = userId) {
    const box = root.locator('tr.ant-table-row:visible[data-row-key="' + id + '"] .ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(root.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
  }

  async function retireMember(unbind: boolean) {
    await selectOwned();
    await verifyMember(unbind);
    await selectRow(tab);
    const dialog = page.locator('.ant-modal-confirm:visible');
    if (!unbind) {
      await button(tab, '禁用').click();
      check((await dialog.innerText()).includes('禁用账号') && (await dialog.innerText()).includes(realName), '停用确认对象不符');
      await submit('disable-viewer', { id: userId }, button(dialog, '禁用'));
      await dialog.waitFor({ state: 'hidden' });
      await verifyMember(true);
      state.disabled = true;
      return verified('disable-viewer', { disabled: true, bound: true });
    }
    await button(tab, '移除').click();
    check((await dialog.innerText()).includes('移除角色成员') && (await dialog.innerText()).includes(realName), '解绑确认对象不符');
    await submit('unbind-viewer', { userId, roleId }, button(dialog, '确定'));
    await dialog.waitFor({ state: 'hidden' });
    await checkEmptyRole();
    await verifyUser(true, false);
    state.detached = true;
    await verified('unbind-viewer', { disabled: true, bound: false, members: 0, direct: 0, grants: 0 });
  }

  async function peerStatus(step: 'disable-peer' | 'enable-peer' | 'retire-peer') {
    const disable = step !== 'enable-peer';
    check(state.peerDisabled !== disable, '同伴状态已改变，禁止重复切换');
    if (signedIn) await viewer.goto('about:blank');
    await verifyUser(!disable, false, true, false);
    const root = page.locator('.user-container');
    const label = disable ? '禁用' : '启用';
    await selectRow(root, state.peerId);
    await button(root, label).click();
    const dialog = page.locator('.ant-modal-confirm:visible');
    check((await dialog.innerText()).includes(label + '账号') && (await dialog.innerText()).includes(peer.realName), '同伴切换对象不符');
    await submit(step, { id: state.peerId }, button(dialog, label));
    await dialog.waitFor({ state: 'hidden' });
    await verifyUser(disable, false, true);
    state.peerDisabled = disable;
    if (signedIn) await inspectGroups(disable ? 'partial' : 'full');
    await verified(step, { disabled: disable, bound: false, direct: 0, projectionVerified: signedIn });
  }

  async function createRole(preview = false) {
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
    if (preview) return;
    roleId = await submit('create-role', payload, button(panel, '保存'));
    note('created', { actor: '管理员', batch, roleId });
    await expect(panel).toContainText('角色详情');
    await selectOwned();
    await checkEmptyRole();
    await verified('create-role', { members: 0, grants: 0 });
  }

  async function setRanges(enabled: boolean) {
    const step = enabled ? 'begin-ranges' : 'retire-ranges';
    const scopes = [
      { dataScopeType: 1, viewType: 3, departmentIds: [departmentId] },
      { dataScopeType: 106, viewType: 0, departmentIds: [] },
    ];
    async function inspectRanges(assigned: boolean) {
      const rows = await inspect('数据范围', roles + '/dataScope/list/' + roleId);
      check(Array.isArray(rows) && rows.length === (assigned ? 2 : 0), '数据范围数量不符');
      if (assigned) for (const scope of scopes) {
        const row = rows.find(r => r.dataScopeType === scope.dataScopeType);
        check(row && row.viewType === scope.viewType && !row.warehouseIds?.length && !row.invalidWarehouseIds?.length &&
          same(row.departmentIds ?? [], scope.departmentIds), '数据范围越界');
      }
    }
    await selectOwned();
    await verifyMember(false);
    await inspectRanges(!enabled);
    const search = tab.getByPlaceholder('搜索业务名称、说明或当前范围');
    for (const scope of scopes) {
      const person = scope.dataScopeType === 1;
      const label = person ? '用户管理' : '尺码组';
      await search.fill(label);
      const row = tab.locator('.scope-selection tr.ant-table-row:visible[data-row-key="' + scope.dataScopeType + '"]');
      await expect(row).toContainText(label);
      const select = row.locator('.ant-select[data-scope-choice]:visible').first();
      await select.locator('.ant-select-selector').click();
      const option = page.locator('.ant-select-dropdown:visible .ant-select-item-option-content:visible');
      const choice = !enabled ? '未设置' : person ? '指定部门' : '仅本人';
      await option.filter({ hasText: new RegExp('^\\s*' + choice + '\\s*$') }).click();
      await expect(select).toContainText(choice);
      if (enabled && person) {
        const multi = row.locator('.scope-dept-select:visible');
        await multi.locator('.ant-select-selector').click();
        await multi.locator('input').fill(departmentName);
        const candidates = page.locator('.ant-select-dropdown:visible .ant-select-tree-title:visible');
        const match = candidates.filter({ hasText: /^\s*DEMO\s*·\s*商品开发部\s*$/ });
        await expect(match).toHaveCount(1, { timeout: 12_000 });
        await expect(match).toHaveText(departmentName);
        await match.click();
        await multi.locator('input').press('Escape');
        await expect(multi.locator('.ant-select-selection-item')).toHaveCount(1);
        await expect(multi).toContainText(departmentName);
      }
    }
    await search.fill('');
    const save = button(tab, '保存');
    await submit(step, { roleId, beforeDataScopeItemList: enabled ? [] : scopes, dataScopeItemList: enabled ? scopes : [] }, save);
    await expect(save).toBeDisabled();
    await inspectRanges(enabled);
    await verified(step, { ranges: enabled ? scopes : [] });
  }

  async function setFields(step: 'begin-fields' | 'retire-fields' | 'revoke-name' | 'restore-name') {
    await selectOwned();
    const granting = step === 'begin-fields' || step === 'restore-name';
    const next = granting ? 'full' : step === 'revoke-name' ? 'denied' : 'none';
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
      if (same(before, after)) continue;
      const field = code;
      await tab.getByPlaceholder('搜索模块、字段或编码').fill(resourceCode + ' ' + field);
      const actions = granting ? ['view','edit'] : ['edit','view'];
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
    state.rights = next;
    if (step === 'revoke-name' || step === 'restore-name') {
      await inspectGroups(granting ? 'full' : 'denied');
      await verified(step, { groups: ['A', 'B'], ...(granting ? { projected: true } : { denied: true }) });
    } else await verified(step, { fields: expected.filter(f => f.canView).map(keyOf) });
  }

  function resolveMenus() {
    const { menus } = driver;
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
    check(sameSet([...result], menuIds), '菜单目录变化');

  }

  async function menu(step: 'begin-menu' | 'retire-menu') {
    await selectOwned();
    const endpoint = roles + '/menu/' + roleId;

    const beforeMenuIdList = step === 'begin-menu' ? [] : menuIds;
    const menuIdList = step === 'retire-menu' ? [] : menuIds;
    const assertMenu = async (ids: string[]) => {
      const result = await inspect('功能权限', endpoint);
      check(result.roleId === roleId && sameSet(result.selectedMenuId.map(String), ids), '菜单与批准的权限点不符');
    };
    await verifyMember(false);
    await assertMenu(beforeMenuIdList);
    resolveMenus();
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

  async function login() {
    await selectOwned();
    await verifyMember(false);
    const p = viewer;
    const [twoFactor] = await Promise.all([
      p.waitForResponse(r => new URL(r.url()).pathname === '/admin/login/two-factor' && r.request().method() === 'GET').then(data),
      p.goto(site + '/#/login', { waitUntil: 'domcontentloaded' }),
    ]);
    await p.getByPlaceholder('请输入用户名').waitFor();
    check(twoFactor === false && new URL(p.url()).hash.startsWith('#/login')
      && !(await p.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count()), '遇到额外认证要求，停止登录');
    await p.getByPlaceholder('请输入用户名').fill(username);
    await p.getByPlaceholder('请输入密码').fill(driver.loginSecret());
    viewerIdentity(await submit('login', {}, p.locator('.login-form button.btn')), state);
    await p.waitForURL(url => !url.hash.startsWith('#/login'));

    await verified('login', { administrator: false, menuIds, fields: fieldPlan(fieldCode, rights).map(keyOf) });
  }

  async function logout() {
    if (viewer.url() === 'about:blank') await viewer.goto(site + '/#/business/product/size-group/list', { waitUntil:'domcontentloaded' });
    await viewer.bringToFront();
    check(signedIn, '普通身份已失效');
    await viewer.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await submit('logout', {}, viewer.locator('.avatar-menu:visible').getByText('退出登录', { exact: true }));
    await viewer.waitForURL(url => url.hash.startsWith('#/login'));
    await viewer.getByPlaceholder('请输入用户名').waitFor();
    await verified('logout', { loggedOut: true });
    await viewer.close();
  }
  return { selectOwned, createRole, newMember, setRanges, setFields, menu, login, logout, retireMember, peerStatus };
}
