import { expect as baseExpect, test, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const expect = baseExpect.configure({ timeout: 25000 });
// 第 27 窗的专属空岗。只核对功能权限草稿，不接受通过环境变量替换目标。
const role = {
  id: '2139275549053288450', roleCode: 'DEMO-WM-0102A',
  roleName: '组员核验岗0102A', remark: '组员核验 DEMO-WM-0102A',
};
const keyword = 'product:item:query';
const points = [
  { id: '554', code: keyword, name: '查询' },
  { id: '5445', code: keyword + 'FormalItem', name: '查询正式款' },
  { id: '5446', code: keyword + 'DesignItem', name: '查询设计款' },
];
const login = '/admin/login', generation = login + '/permission-version';
const list = '/admin/role/list', menu = '/admin/role/menu/' + role.id, catalog = '/admin/menu/list';
const members = '/admin/role/user/page';
const staticFile = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const shell = /^\/admin\/support\/(?:dict\/data\/list|message\/unread-count|feedback\/page|helpDoc\/list\/\d+|tableColumn\/\d+)$/;
type Node = { id: string; parentId: string; contextMenuId?: string; menuType: number; menuName: string; children?: Node[] };
type Meta = Node & { apiPerms?: string; webPerms?: string; disabledFlag: boolean; visibleFlag: boolean };
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function flatten(rows: Node[]): Node[] {
  return rows.flatMap(node => [node, ...flatten(node.children ?? [])]);
}
function button(scope: Locator, name: string) {
  return scope.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...name].join('\\s*') + '\\s*$') });
}

test('RS-001 空角色功能权限多项半选、全选匹配、撤销和放弃草稿，零写回读', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const env = process.env, width = Number(env.DI_WIDTH ?? 1366);
  check(!info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless &&
    info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off' &&
    env.TEST_RUN_DIR && env.BASE_URL === site && env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
    env.AUTH_ENABLED !== 'true' && !env.PWDEBUG && !env.DEBUG && [1366, 1024, 390].includes(width), '只读运行环境不符');
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const ctx = await admin(browser, width);
  const page = await ctx.newPage();
  const roles = page.locator('.role-list'), setting = page.locator('.role-setting');
  const current = setting.locator('.current-role:visible');
  const pane = setting.locator('.ant-tabs-tabpane-active:visible');
  const controls = pane.locator('.permission-actions:visible');
  const save = button(controls, '保存'), discard = button(controls, '放弃更改');
  const undo = button(pane, '撤销上一步');
  const search = pane.locator('input[placeholder^="搜索菜单"]');
  const all = pane.locator('.permission-tools .ant-checkbox-wrapper').filter({ hasText: '全选匹配项' });
  const parent = pane.locator('.group-heading[data-menu-key="553"] .ant-checkbox-wrapper');
  const point = (id: string) => pane.locator('.actions .ant-checkbox-wrapper')
    .filter({ has: page.locator('input[type="checkbox"][value="' + id + '"]') });
  const evidence: object[] = [];
  const reads = new Map<string, number>();
  let stage = 'open', stamp = '', failed = false, closing = false, writes = 0, otherRoles = 0, blockedShell = 0;
  let roleMatched = false, parents = 0, metadata = false;
  function note(stepId: string, facts: object) {
    const record = { stepId, at: new Date().toISOString(), actor: '原开发库测试超管',
      roleId: role.id, roleCode: role.roleCode, width, ...facts };
    evidence.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  function clean() {
    check(!failed && !writes && ctx.pages().length === 1 && page.url() === site + '/#/system/role/index', '只读边界失效');
  }
  function verifyTree(tree: Node[]) {
    const rows = flatten(tree), byId = new Map(rows.map(n => [n.id, n]));
    check(byId.size === rows.length, '权限树主键重复');
    const dependencies = new Set<string>();
    function include(id: string) {
      if (!id || id === '0' || dependencies.has(id)) return;
      const node = byId.get(id);
      check(node && node.menuType !== 3, '匹配项的上级或关联目录异常');
      dependencies.add(id);
      include(node.parentId);
      if (node.contextMenuId) include(node.contextMenuId);
    }
    include('553');
    for (const p of points) {
      const n = byId.get(p.id);
      check(n?.menuType === 3 && n.parentId === '553' && n.menuName === p.name &&
        !n.children?.length && (!n.contextMenuId || n.contextMenuId === '553'), '权限树功能点不符');
    }
    check(!parents || parents === dependencies.size, '上级目录发生变化');
    parents = dependencies.size;
  }
  function inspect(key: string, data: any) {
    if (key === login) {
      check(data.id === '1' && data.administratorFlag === true && data.disabledFlag === false &&
        typeof data.permissionVersion === 'string' && data.permissionVersion &&
        (!stamp || stamp === data.permissionVersion), '超管身份不符');
      stamp = data.permissionVersion;
    } else {
      check(stamp, '未先核对身份');
      if (key === generation) check(data === stamp, '权限代次变化');
      if (key === list) {
        check(Array.isArray(data), '角色目录无效');
        const found = data.filter(r => r.id === role.id || r.roleName === role.roleName || r.roleCode?.toUpperCase() === role.roleCode);
        check(found.length === 1 && Object.entries(role).every(([k,v]) => found[0][k] === v), '专属空岗无法唯一定位');
        roleMatched = true;
      }
      if (key === members) {
        check(Array.isArray(data.list) && !data.list.length && [0,'0'].includes(data.total), '该角色已不为空岗');
      }
      if (key === menu) {
        check(data.roleId === role.id && Array.isArray(data.selectedMenuId) && data.selectedMenuId.length === 0 &&
          Array.isArray(data.menuTreeList), '空岗已被授权或目标不符');
        verifyTree(data.menuTreeList);
      }
      if (key === catalog) {
        check(Array.isArray(data), '功能目录无效');
        const matches = (data as Meta[]).filter(n => [n.apiPerms, n.webPerms].some(s => s?.toLowerCase().includes(keyword)));
        check(matches.length === points.length && points.every(p => matches.some(n =>
          n.id === p.id && n.menuName === p.name && n.menuType === 3 && n.webPerms === p.code && n.apiPerms === p.code &&
          n.parentId === '553' && n.contextMenuId === '553' && n.visibleFlag === true && n.disabledFlag === false)), '匹配目录有变');
        metadata = true;
      }
    }
    reads.set(key, (reads.get(key) ?? 0) + 1);
  }
  async function emptyMembers() {
    await expect(current).toHaveText(role.roleName);
    await setting.getByRole('tab', { name: '员工列表', exact: true }).click();
    const query = button(pane, '查询');
    await expect(query).toBeVisible();
    await expect.poll(() => reads.get(members) ?? 0).toBeGreaterThan(0);
    await expect(pane.locator('.ant-spin-spinning:visible')).toHaveCount(0);
    const count = reads.get(members)!;
    await Promise.all([
      page.waitForResponse(r => r.url().startsWith(api + members + '?') && r.request().method() === 'GET' && r.status() === 200),
      query.click(),
    ]);
    await expect.poll(() => reads.get(members)).toBe(count + 1);
    await expect(pane.locator('.ant-spin-spinning:visible')).toHaveCount(0);
    await expect(pane.locator('tr.ant-table-row:visible')).toHaveCount(0);
    await setting.getByRole('tab', { name: '功能权限', exact: true }).click();
    await expect(current).toHaveText(role.roleName);
    clean();
  }
  async function emptyMenu() {
    await expect(current).toHaveText(role.roleName);
    await expect(save).toBeDisabled();
    await expect(discard).toBeDisabled();
    const count = reads.get(menu) ?? 0;
    await Promise.all([
      page.waitForResponse(r => r.url() === api + menu && r.request().method() === 'GET' && r.status() === 200),
      button(controls, '刷新').click(),
    ]);
    await expect.poll(() => reads.get(menu)).toBe(count + 1);
    await expect(search).toBeVisible();
    await expect(pane.locator('.role-footer')).toContainText('已授权 0 项');
    await expect(setting.getByRole('tab', { name: /核对变更/ })).toHaveCount(0);
    check(parents && metadata, '目录未完整加载');
    clean();
  }
  async function inspectDraft(name: string, count: number, total: number) {
    stage = name;
    const mixed = count > 0 && count < points.length;
    await expect(current).toHaveText(role.roleName);
    await expect(search).toHaveValue(keyword);
    await expect(all).toContainText('（' + count + '/3）');
    await expect(all.locator('.ant-checkbox-indeterminate')).toHaveCount(Number(mixed));
    if (mixed) await expect(all.locator('input')).toHaveAttribute('aria-checked', 'mixed');
    else await expect(all.locator('input')).toBeChecked({ checked: count === points.length });
    await expect(parent.locator('.summary')).toHaveText(count + '/3');
    await expect(parent.locator('.ant-checkbox-indeterminate')).toHaveCount(Number(total > 0 && count < 3));
    await expect(parent.locator('input')).toBeDisabled();
    await expect(pane.locator('.actions input[type=checkbox]')).toHaveCount(3);
    for (const [i,p] of points.entries()) {
      await expect(point(p.id)).toBeVisible();
      await expect(point(p.id).locator('input')).toBeChecked({ checked: i < count });
    }
    await expect(pane.locator('.role-footer')).toContainText('已授权 ' + total + ' 项');
    await expect(save).toBeEnabled({ enabled: total > 0 });
    await expect(discard).toBeEnabled({ enabled: total > 0 });
    if (total) await expect(controls).toContainText('待保存 ' + total + ' 项');
    clean();
    note(name, { keyword, checked: points.slice(0, count).map(p => p.id), matched: points.length,
      mixed, draftCount: total, parentCount: total - count, saved: false, writes });
  }
  async function applyMatches(add: boolean) {
    clean();
    await expect(current).toHaveText(role.roleName);
    await all.click();
    const modal = page.locator('.ant-modal-confirm:visible');
    await expect(modal.locator('.ant-modal-confirm-title')).toHaveText(
      role.roleName + (add ? ' · 新增授权 2 项' : ' · 取消授权 3 项'));
    await expect(modal).toContainText('涉及全部 3 条查询结果（含其他页）');
    await expect(modal).toContainText('保存后生效');
    // 应用到本地草稿，不点击权限栏的保存或核对页的保存所有更改。
    await button(modal, '应用更改').click();
    await expect(modal).toHaveCount(0);
  }

  ctx.on('page', () => { failed = true; });
  page.on('download', d => { failed = true; void d.cancel().catch(() => {}); });
  page.on('dialog', d => { failed = true; void d.dismiss().catch(() => {}); });
  try {
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), method = req.method(), key = url.pathname;
      try {
        const intended = method === 'OPTIONS' ? req.headers()['access-control-request-method'] : method;
        if (!['GET','OPTIONS'].includes(method) || intended !== 'GET') writes++;
        check(!writes && !req.postDataBuffer() && !req.redirectedFrom() && req.frame() === page.mainFrame() &&
          !url.username && !url.password && [api,site].includes(url.origin), '只允许本地页面 GET');
        if (url.origin === site && method === 'GET' && staticFile.test(key)) return await route.continue();
        check(url.origin === api && req.headers().origin === site, '接口来源不符');
        // 角色页会自动选首行，其他角色的权限和无关外壳一律不发往服务端。
        if (key !== menu && /^\/admin\/role\/menu\/\d+$/.test(key)) {
          otherRoles++;
          return await route.abort('blockedbyclient');
        }
        if (shell.test(key)) {
          blockedShell++;
          return await route.abort('blockedbyclient');
        }
        const q = url.searchParams;
        if (key === members) {
          check(roleMatched && q.size === 3 && q.get('roleId') === role.id && q.get('pageNum') === '1' &&
            /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), '成员范围越界');
        } else {
          check(!url.search && ([login, generation, list].includes(key) || roleMatched && [menu,catalog].includes(key)), '未许可接口');
        }
        check(method === 'OPTIONS' || ['xhr','fetch'].includes(req.resourceType()), '请求类型不符');
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 25000 });
        try {
          check(response.ok() && response.url() === url.href, '读取失败');
          if (method === 'GET') {
            check(response.status() === 200 && response.headers()['content-type']?.includes('application/json'), '响应格式异常');
            const body = await response.json();
            check(body.code === 0 && body.data != null, '业务响应异常');
            inspect(key, body.data);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        if (!closing || writes) {
          failed = true;
          note('blocked', { stage, method, key: [login,generation,list,menu,catalog,members].includes(key) ? key : '其他' });
        }
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    note('open', { roleName: role.roleName, keyword, points, expectedMembers: 0, expectedSaved: 0 });
    await page.goto(site + '/#/system/role/index', { waitUntil: 'domcontentloaded' });
    await roles.getByPlaceholder('搜索角色名称或编码').fill(role.roleCode);
    await expect(roles.locator('tr.ant-table-row:visible')).toHaveCount(1);
    const row = roles.locator('tr.ant-table-row:visible[data-row-key="' + role.id + '"]');
    await expect(row).toContainText(role.roleCode);
    await expect(row).toContainText(role.roleName);
    check(roleMatched, '未核对空岗编号');
    await row.click();
    stage = 'empty-role';
    await expect(current).toHaveText(role.roleName);
    await expect(search).toBeVisible({ timeout: 30000 });
    await emptyMembers();
    await emptyMenu();
    await search.fill(keyword);
    await inspectDraft('empty', 0, 0);
    await point(points[0].id).click();
    await inspectDraft('partial', 1, parents + 1);
    await applyMatches(true);
    await inspectDraft('all', 3, parents + 3);
    await undo.click();
    await inspectDraft('undo-to-partial', 1, parents + 1);
    await expect(undo).toBeDisabled();
    await applyMatches(true);
    await inspectDraft('all-again', 3, parents + 3);
    await applyMatches(false);
    await inspectDraft('clear-matches', 0, parents);
    await discard.click();
    await expect(search).toHaveValue('');
    await emptyMenu();
    await search.fill(keyword);
    await inspectDraft('readback', 0, 0);
    await emptyMembers();
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();
    clean();
    stage = 'complete';
  } catch (error) {
    const lines = [...String((error as Error)?.stack ?? '').matchAll(/role-select\.spec\.ts:(\d+):/g)].map(m => m[1]);
    note('stopped', { stage, lines, writes });
    throw Error('角色草稿只读核对未通过，阶段 ' + stage);
  } finally {
    closing = true;
    await ctx.close().catch(() => { failed = true; });
    note('end', { stage, ok: stage === 'complete' && !failed && writes === 0, writes, otherRolesBlocked: otherRoles,
      shellBlocked: blockedShell, reads: Object.fromEntries(reads) });
    writeFileSync(path.join(out, 'role-select.json'), JSON.stringify(evidence), { flag: 'wx' });
    check(!writes && !failed, '只读边界或上下文清退异常');
  }
});
