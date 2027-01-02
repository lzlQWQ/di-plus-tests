import { expect, test, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

// #292–295 对应 1231 原开发库 allow、rows、stage、formaltime 的回读。仅核对，不重放补权。
const role = { id: '1', roleCode: 'ADMIN', roleName: '系统管理员' };
const actions = [
  [292, '5435', 'allowOrder', '允许下单'],
  [292, '5436', 'cancelOrder', '取消下单'],
  [293, '5441', 'imagesRowApprove', '审核款图行'],
  [293, '5442', 'imagesRowRevoke', '撤审款图行'],
  [293, '5443', 'attachmentsRowApprove', '审核技术附件行'],
  [293, '5444', 'attachmentsRowRevoke', '撤审技术附件行'],
  [294, '5445', 'queryFormalItem', '查询正式款'],
  [294, '5446', 'queryDesignItem', '查询设计款'],
  [294, '5447', 'editFormalItem', '编辑正式款'],
] as const;
const fields = [
  [292, 'productItem', 'orderAllowedFlag', '允许下单'],
  [292, 'productItem', 'orderAllowedTime', '允许下单时间'],
  [293, 'productItemImage', 'approvedFlag', '行审核状态'],
  [293, 'productItemAttachment', 'approvedFlag', '行审核状态'],
  [295, 'productItem', 'formalTime', '转正时间'],
] as const;

const login = '/admin/login';
const version = login + '/permission-version';
const roles = '/admin/role/list';
const directory = '/admin/menu/list';
const functions = '/admin/role/menu/1';
const permissions = '/admin/role/field-permissions?roleId=1';
const allowed = new Set([login, version, roles, directory, functions, permissions]);
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;

type Point = { id: string; parentId: string; menuName: string; menuType: number; children?: Point[] };
type Menu = Point & { menuNo: string; apiPerms?: string; webPerms?: string; contextMenuId: string;
  disabledFlag: boolean; visibleFlag: boolean; permsType: number };
type Field = { fieldCode: string; canView: boolean; canEdit: boolean };
type User = { administratorFlag: boolean; disabledFlag: boolean; permissionVersion: string;
  menuList: { id: string; webPerms: string }[]; fieldPermissions: (Field & { resourceCode: string })[] };
type FunctionGrants = { roleId: string; menuTreeList: Point[]; selectedMenuId: string[] };
type FieldGrants = { roleId: string; fieldGroups: { resourceCode: string;
  fields: (Field & { fieldName: string; editable: boolean })[] }[] };

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
function unique<T>(matches: T[], name: string) {
  check(matches.length === 1, name + '缺失或重复');
  return matches[0];
}
function flatten(points: Point[]): Point[] {
  return points.flatMap(point => [point, ...flatten(point.children ?? [])]);
}
function button(panel: Locator, label: string) {
  return panel.locator('.permission-actions button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}

test('ADMIN-292 系统管理员角色的下单、资料行、款式阶段与转正时间授权回读 #292–295', async ({ browser }, info) => {
  check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR, '需要独立串行回读目录');
  const width = Number(process.env.DI_WIDTH ?? 1366);
  check([1366, 1024, 390].includes(width), '宽度未登记');
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const evidence: object[] = [];
  let stage = 'open';
  function note(stepId: string, facts: object) {
    const record = { stepId, at: new Date().toISOString(), actor: '原开发库测试超管', role: role.roleCode, width, ...facts };
    evidence.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  const ctx = await admin(browser, width);
  const page = await ctx.newPage();
  const list = page.locator('.role-list');
  const setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const tab = setting.locator('.ant-tabs-tabpane-active:visible');
  const reads = new Map<string, number>();
  const blocked = new Map<string, number>();
  let writes = 0, failed = false, generation = '';
  const data = new Map<string, unknown>();
  function result<T>(endpoint: string): T {
    check(!failed && !writes && data.has(endpoint), '目标只读接口未返回有效数据');
    return data.get(endpoint) as T;
  }
  async function refresh<T>(heading: string, endpoint: string) {
    await expect(current).toHaveText(role.roleName);
    await setting.getByRole('tab', { name: heading, exact: true }).click();
    const reload = button(tab, '刷新');
    await expect(reload).toBeEnabled();
    await expect(tab.locator('.ant-spin-spinning,.ant-btn-loading')).toHaveCount(0);
    const before = reads.get(endpoint) ?? 0;
    check(before > 0, '角色面板首次读取未完成');
    await Promise.all([
      page.waitForResponse(r => r.url() === api + endpoint && r.request().method() === 'GET' && r.status() === 200),
      reload.click(),
    ]);
    await expect(reload).toBeEnabled();
    await expect(tab.locator('.ant-spin-spinning,.ant-btn-loading,.ant-alert-error,.ant-alert-warning')).toHaveCount(0);
    await expect(button(tab, '保存')).toBeDisabled();
    await expect(current).toHaveText(role.roleName);
    check(reads.get(endpoint) === before + 1, '刷新回执数量不符');
    return result<T>(endpoint);
  }
  try {
    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      const key = url.pathname + url.search;
      try {
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!writes && !req.redirectedFrom() && req.frame() === page.mainFrame() && !url.username && !url.password
          && [site, api].includes(url.origin), '来源或方法异常');
        if (url.origin === site && method === 'GET' && asset.test(url.pathname)) return await route.continue();
        // 页面外壳自动加载的字典、未读数、反馈等一律不转发。角色列表默认选中首行，也禁止读取其他角色权限。
        if (url.origin !== api || !allowed.has(key)) {
          const label = /^\/admin\/support\/(?:dict\/data\/list|message\/unread-count|feedback\/page|helpDoc\/list\/\d+|tableColumn\/\d+)$/.test(url.pathname)
            ? '外壳' : /^\/admin\/role\/menu\/\d+$/.test(url.pathname) ? '其他角色' : '其他';
          blocked.set(label, (blocked.get(label) ?? 0) + 1);
          return await route.abort('blockedbyclient');
        }
        check(req.headers().origin === site && (method === 'OPTIONS'
          ? req.headers()['access-control-request-method'] === 'GET' : ['xhr', 'fetch'].includes(req.resourceType())), '非页面只读请求');
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          check(response.ok(), '接口状态异常');
          if (method === 'GET') {
            check(response.status() === 200 && response.headers()['content-type']?.includes('application/json'), '未返回 JSON');
            const body = await response.json();
            check(body.code === 0 && body.data != null, '接口业务失败');
            if (key === login || key === version) {
              const stamp = key === login ? body.data.permissionVersion : body.data;
              check(stamp && (!generation || generation === String(stamp)), '权限代次变化');
              generation = String(stamp);
            }
            if (key === login) check(body.data.administratorFlag === true && body.data.disabledFlag === false, '登录身份不符');
            else check(data.has(login), '尚未核定超管身份');
            data.set(key, body.data);
            reads.set(key, (reads.get(key) ?? 0) + 1);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        failed = true;
        note('request-failed', { stage, method, resource: allowed.has(key) ? key : '未许可请求' });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    note(stage, { target: role, expectedActions: actions.length, expectedReadOnlyFields: fields.length, readOnly: true });
    await page.goto(site + '/#/system/role/index', { waitUntil: 'domcontentloaded' });
    await list.getByPlaceholder('搜索角色名称或编码').fill(role.roleCode);
    const row = list.locator('tr.ant-table-row:visible[data-row-key="1"]');
    await expect(row).toContainText(role.roleCode);
    await expect(row).toContainText(role.roleName);
    const found = unique(result<(typeof role)[]>(roles).filter(r => r.id === role.id ||
      r.roleCode?.toUpperCase() === role.roleCode || r.roleName === role.roleName), 'ADMIN');
    check(found.id === role.id && found.roleCode === role.roleCode && found.roleName === role.roleName, '角色身份不符');
    await row.click();
    await expect(current).toHaveText(role.roleName);
    const actor = result<User>(login);
    note('selected', { target: role, superuser: actor.administratorFlag, ordinaryAdminTested: false, membershipChecked: false });

    stage = 'function-grants';
    const grants = await refresh<FunctionGrants>('功能权限', functions);
    const catalog = result<Menu[]>(directory);
    const tree = flatten(grants.menuTreeList);
    const selected = new Set(grants.selectedMenuId);
    check(grants.roleId === role.id && grants.selectedMenuId.length === selected.size && selected.has('553') && selected.has('554'),
      '角色功能权限缺少款号入口、查询权或存在重复主键');
    const parent = unique(catalog.filter(m => m.menuNo === 'PRODUCT_ITEM'), '款号入口');
    check(parent.id === '553' && parent.menuType === 2 && parent.visibleFlag && !parent.disabledFlag, '款号入口异常');
    const search = tab.locator('input[placeholder^="搜索菜单"]');
    for (const [number, id, action, label] of actions) {
      stage = number + '-' + action;
      const code = 'product:item:' + action;
      const keyword = code + ' ' + id;
      note(stage + '-input', { keyword, label, expected: '角色已授权且页面勾选' });
      const meta = unique(catalog.filter(m => [m.apiPerms, m.webPerms].some(p => p?.split(/[,;\s|]+/).includes(code))), code);
      const node = unique(tree.filter(m => m.id === id), label);
      check(meta.id === id && meta.parentId === parent.id && meta.contextMenuId === parent.id && meta.menuType === 3 &&
        meta.menuName === label && meta.apiPerms === code && meta.webPerms === code && meta.permsType === 1 &&
        meta.visibleFlag === true && meta.disabledFlag === false && node.parentId === parent.id && node.menuName === label &&
        !node.children?.length, '授权目录与操作点不符');
      const effective = actor.menuList.some(m => m.id === id && m.webPerms === code);
      await search.fill(keyword);
      const box = tab.locator('.actions input[type=checkbox][value="' + id + '"]');
      const wrapper = tab.locator('.actions .ant-checkbox-wrapper').filter({ has: page.locator('input[value="' + id + '"]') });
      await expect(wrapper).toBeVisible();
      await expect(wrapper).toContainText(label);
      await wrapper.scrollIntoViewIfNeeded();
      await expect(tab.locator('.ant-checkbox-wrapper').filter({ hasText: '全选匹配项' })).toContainText('（1/1）');
      await expect(box).toBeChecked();
      await expect(current).toHaveText(role.roleName);
      note(stage, { label, id, apiPerms: meta.apiPerms, webPerms: meta.webPerms, roleGranted: selected.has(id),
        checked: await box.isChecked(), superuserEffective: effective });
      check(selected.has(id) && effective, 'ADMIN 角色或超管的操作权限缺失');
    }
    await expect(button(tab, '保存')).toBeDisabled();
    stage = 'field-grants';
    const granted = await refresh<FieldGrants>('字段权限', permissions);
    check(granted.roleId === role.id, '角色字段响应归属不符');
    for (const [number, resource, code, label] of fields) {
      stage = number + '-' + resource + '.' + code;
      const keyword = resource + ' ' + code;
      note(stage + '-input', { keyword, label, expected: '仅查看，无修改和新增填写权' });
      const group = unique(granted.fieldGroups.filter(g => g.resourceCode === resource), resource);
      const entry = unique(group.fields.filter(f => f.fieldCode === code), label);
      const effective = unique(actor.fieldPermissions.filter(f => f.resourceCode === resource && f.fieldCode === code), '超管字段');
      await tab.getByPlaceholder('搜索模块、字段或编码').fill(keyword);
      const section = tab.locator('[data-resource-group="' + resource + '"]');
      const toggle = section.locator('[data-group-toggle="' + resource + '"]');
      await expect(toggle).toBeVisible();
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      const line = section.locator('tr[data-row-key="' + code + '"]');
      await expect(line.locator('.field-name-text')).toHaveText(label);
      await line.scrollIntoViewIfNeeded();
      await expect(line.locator('.readonly-tag')).toHaveText('仅查看');
      const box = (action: string) => {
        const x = line.locator('[data-resource="' + resource + '"][data-field="' + code + '"][data-action="' + action + '"]');
        return x.locator('input[type=checkbox]').or(x.and(page.locator('input[type=checkbox]')));
      };
      await expect(box('view')).toBeEnabled();
      await expect(box('view')).toBeChecked();
      await expect(box('edit')).toBeDisabled();
      await expect(box('edit')).not.toBeChecked();
      await expect(box('create')).toHaveCount(0);
      await expect(current).toHaveText(role.roleName);
      note(stage, { resource, code, label, roleView: entry.canView, roleEdit: entry.canEdit, editable: entry.editable,
        viewChecked: await box('view').isChecked(), editDisabled: await box('edit').isDisabled(),
        editChecked: await box('edit').isChecked(), createOffered: false, superuserView: effective.canView, superuserEdit: effective.canEdit });
      check(entry.fieldName === label && entry.editable === false && entry.canView === true && entry.canEdit === false &&
        effective.canView === true && effective.canEdit === false, '只读字段授权不符');
    }
    await expect(button(tab, '保存')).toBeDisabled();
    await expect(setting.getByRole('tab', { name: /核对变更/ })).toHaveCount(0);
    check(!failed && !writes, '只读约束或身份校验失败');
    stage = 'complete';
  } catch {
    throw Error('ADMIN 角色只读核对未通过，阶段 ' + stage);
  } finally {
    await ctx.close().catch(() => { failed = true; });
    note('end', { stage, ok: stage === 'complete' && !failed && !writes, writes, reads: Object.fromEntries(reads),
      blocked: Object.fromEntries(blocked), ordinaryAdminTested: false });
    writeFileSync(path.join(out, 'admin-grants.json'), JSON.stringify(evidence), { flag: 'wx' });
    check(!failed && !writes, '只读访问或资源清退异常');
  }
});
