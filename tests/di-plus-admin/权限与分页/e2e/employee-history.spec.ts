import { test, expect, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

// sql/mysql/demo/demo-resume-people.sql 的历史评分样本。只读，无建档或补种逻辑。
const team = { id: '860729000135010', code: 'DEMO-T135', name: 'DEMO · 夹克车缝班', disabled: true, scheduled: false };
const employees = [
  { id: '860729000135011', code: 'DEMO-E135A', hireDate: '2026-10-05', leaveDate: '2026-11-01' },
  { id: '860729000135012', code: 'DEMO-E135B', hireDate: '2026-10-08', leaveDate: '2026-11-01' },
];
const personnel = '/admin/business/personnel/';
const teams = personnel + 'teams/page', staff = personnel + 'employees/page';
const teamOptions = personnel + 'teams/options', employeeOptions = personnel + 'employees/options';
const attendance = '/admin/attendance/record/page', emptyNumber = 'DEMO-REF1231-RO-NONE';
const login = '/admin/login', version = login + '/permission-version';
const assets = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const layouts = /^\/admin\/pageFields\/(?:personnelEmployee|personnelTeam|attendanceRecord)\/extensions$/;
const tables = /^\/admin\/support\/tableColumn\/(?:31437|31438|31423)$/;
const shell = /^\/admin\/support\/(?:dict\/data\/list|message\/unread-count|feedback\/page|helpDoc\/list\/\d+)$/;

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}

test('EH-240 停用班组与离职员工的历史归属、筛选和新建考勤候选 #240–243', async ({ browser }, info) => {
  check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR, '需要独立串行目录');
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const width = Number(process.env.DI_WIDTH || 1366);
  check([1366, 1024, 390].includes(width), '未登记宽度');
  const evidence: object[] = [];
  function note(stepId: string, facts: object) {
    const record = { stepId, at: new Date().toISOString(), actor: '原开发库测试超管', width, ...facts };
    evidence.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  const ctx = await admin(browser, width);
  const page = await ctx.newPage();
  const reads = new Map<string, number>();
  const count = (key: string) => reads.get(key) ?? 0;
  let permission = '', failure = '', stage = 'team', writes = 0, limited = 0, refused = 0;
  let target = teams, employee = employees[0], typed = '';
  const list = page.locator('.personnel-list:visible');
  const popup = page.locator('.ant-select-dropdown:visible');
  const idle = async (root: Locator) => {
    await expect(root.locator('.ant-spin-spinning:visible,.ant-select-loading:visible,.ant-btn-loading:visible')).toHaveCount(0);
    check(!failure && !writes && ctx.pages().length === 1, '受限读取异常');
  };
  async function query(sample: typeof team | typeof employees[number], holder: string) {
    stage = sample.code;
    const input = list.getByPlaceholder(holder, { exact: true });
    await expect(input).toBeEnabled({ timeout: 20000 });
    await idle(list);
    note(stage + '-before', { ...sample, expectedRows: 1, expectedTeam: team.id });
    await input.fill(sample.code);
    const before = count(target);
    typed = sample.code;
    await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === target &&
        new URL(r.url()).searchParams.get('keyword') === sample.code),
      list.locator('.query-form button[type=submit]').filter({ hasText: /^\s*查\s*询\s*$/ }).click(),
    ]);
    typed = '';
    await idle(list);
    check(count(target) === before + 1, '检索回执数量错误');
    const row = list.locator('tr.ant-table-row:visible[data-row-key="' + sample.id + '"]');
    await expect(row).toBeVisible();
    const headers = list.locator('thead th:visible');
    const names = (await headers.allInnerTexts()).map(value => value.replace(/\s/g, ''));
    const cells = 'hireDate' in sample
      ? { 工号: sample.code, 班组: team.name, 入职日期: sample.hireDate, 离职日期: sample.leaveDate }
      : { 班组编码: team.code, 班组名称: team.name, 停用: '是', 参与排程: '否' };
    for (const [label, value] of Object.entries(cells)) {
      check(names.filter(name => name === label).length === 1, '历史列表列缺失或重复 ' + label);
      const index = await headers.nth(names.indexOf(label)).evaluate(el => (el as HTMLTableCellElement).cellIndex);
      const cell = row.locator('td').nth(index);
      await cell.scrollIntoViewIfNeeded();
      await expect(cell).toHaveText(value);
    }
    note(stage, { id: sample.id, teamId: team.id, cells, matched: 1 });
  }
  async function candidate(control: Locator, code: string, mode: 'local' | 'remote') {
    const input = control.locator('input[role=combobox]');
    await expect(input).toBeEnabled();
    await idle(control);
    const endpoint = mode === 'local' ? teamOptions : employeeOptions;
    const before = count(endpoint);
    check(before > 0, '候选初始加载未通过');
    note(stage + '-before', { code, mode, expected: '候选及选择均为空' });
    await control.locator('.ant-select-selector').click();
    if (mode === 'remote') {
      typed = code;
      await Promise.all([
        page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === endpoint &&
          new URL(r.url()).searchParams.get('keyword') === code),
        input.fill(code),
      ]);
      typed = '';
    } else {
      // 生产班组未设 remote-search，输入只过滤首次按班组编码限定的真实返回。
      await input.fill(code);
    }
    await idle(control);
    await expect(input).toHaveValue(code);
    await expect(popup.locator('.ant-select-item-empty')).toBeVisible();
    await expect(popup.locator('.ant-select-item-option-content,.reference-option')).toHaveCount(0);
    await expect(control.locator('.inspect-reference,.ant-select-selection-item')).toHaveCount(0);
    const requests = count(endpoint) - before;
    check(requests === (mode === 'remote' ? 1 : 0), '输入期间候选请求数不符');
    await input.press('Escape');
    await expect(popup).toHaveCount(0);
    note(stage, { code, mode, requests, options: 0, selected: 0 });
  }
  try {
    page.on('pageerror', () => { failure ||= 'pageerror'; });
    page.on('popup', () => { failure ||= 'popup'; });
    page.on('download', () => { failure ||= 'download'; });
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      const p = u.pathname, q = u.searchParams, method = req.method();
      const only = (...keys: string[]) => [...q.keys()].every(key => keys.includes(key));
      try {
        if (!['GET', 'OPTIONS'].includes(method)) writes++;
        check(!failure && !writes && !req.redirectedFrom() && req.frame() === page.mainFrame() &&
          !u.username && !u.password, '请求边界异常');
        if (method === 'GET' && u.origin === site && assets.test(p)) return await route.continue();
        check(u.origin === api && req.headers().origin === site && q.size === new Set(q.keys()).size &&
          (method === 'OPTIONS' ? req.headers()['access-control-request-method'] === 'GET' :
            ['xhr', 'fetch'].includes(req.resourceType())), '非页面只读请求');
        if (shell.test(p)) {
          refused++;
          return await route.abort('blockedbyclient');
        }
        if (p === login || p === version || tables.test(p) || layouts.test(p)) {
          check(!u.search, '登录或布局参数异常');
        } else if (p === '/admin/pageFields/personnelTeam/references' || p === '/admin/pageFields/personnelEmployee/references') {
          check(permission && only('view', 'ids') && ['list', 'detail'].includes(q.get('view') ?? '') &&
            (!q.has('ids') || p.endsWith('/personnelTeam/references') && q.get('ids') === team.id), '来源键越界');
        } else {
          const options = p === teamOptions || p === employeeOptions;
          const key = p === attendance ? 'number' : 'keyword';
          const expected = p === attendance ? emptyNumber : p === teams || p === teamOptions ? team.code : employee.code;
          check(permission && (p === target || target === staff && p === teamOptions || target === attendance && p === employeeOptions),
            '未登记的业务读取');
          check(options ? only(key) : only('pageNum', 'pageSize', key) && q.get('pageNum') === '1' &&
            /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), '列表参数异常');
          // 仅收窄自动查询。人工输入必须由网页原样发送，禁止用改写请求代替检索。
          if (!q.get(key)) {
            check(!typed, '人工检索缺少条件');
            q.set(key, expected);
            if (method === 'GET') limited++;
          } else check(q.get(key) === expected && typed === expected, '检索条件不匹配');
        }
        const response = await route.fetch({ url: u.href, maxRedirects: 0, maxRetries: 0, timeout: 25000 });
        try {
          check(response.ok(), 'HTTP 读取失败');
          if (method === 'GET') {
            check(response.status() === 200 && response.headers()['content-type']?.includes('application/json'), '响应格式异常');
            const { code, data } = await response.json();
            check(code === 0, '读取业务失败');
            if (p === login) {
              check(data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion != null &&
                (!permission || permission === String(data.permissionVersion)), '身份或权限不符');
              permission = String(data.permissionVersion);
            } else if (p === version) {
              check(permission && permission === String(data), '权限代次变化');
            } else if (p === teamOptions || p === employeeOptions) {
              check(Array.isArray(data) && !data.length, '停用班组或离职员工进入候选');
            } else if (p === attendance) {
              check(Number(data.total) === 0 && Array.isArray(data.list) && !data.list.length, '考勤列表非空');
            } else if (p === teams || p === staff) {
              check(Number(data.total) === 1 && Array.isArray(data.list) && data.list.length === 1, '专属样本未唯一命中');
              const expected = p === teams ? team : { ...employee, teamId: team.id, teamName: team.name };
              check(Object.entries(expected).every(([key, value]) => data.list[0][key] === value), '样本状态或归属变更');
            } else if (p.endsWith('/references')) {
              check(Array.isArray(data.rows) && data.rows.length <= (q.has('ids') ? 1 : 0) &&
                data.rows.every((row: { id: string }) => row.id === team.id), '引用结果越界');
            }
            reads.set(p, count(p) + 1);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        if (!page.isClosed() && !failure) {
          failure = u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'resource';
          note('blocked', { stage, method, endpoint: failure, reason: error instanceof Error && /^[\u4e00-\u9fff]+$/.test(error.message)
            ? error.message : '请求未完成' });
        }
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    note('start', { team, employees, emptyNumber, readOnly: true });
    await page.goto(site + '/#/business/personnel/team/list', { waitUntil: 'domcontentloaded' });
    await query(team, '班组编码 / 名称 / 擅长部位');
    target = staff;
    await page.goto(site + '/#/business/personnel/employee/list', { waitUntil: 'domcontentloaded' });
    for (const sample of employees) {
      employee = sample;
      await query(sample, '工号 / 姓名 / 岗位 / 等级 / 技能');
    }
    stage = 'inactive-team';
    await candidate(list.locator('.query-form .common-select-shell:visible'), team.code, 'local');
    target = attendance;
    stage = 'attendance';
    await page.goto(site + '/#/business/attendance/record/list', { waitUntil: 'domcontentloaded' });
    const filter = page.locator('.query-form:visible .ant-form-item:visible').filter({
      has: page.locator('label').filter({ hasText: /^\s*员\s*工\s*$/ }),
    }).locator('.common-select-shell');
    await expect(filter).toBeVisible();
    await expect.poll(() => count(attendance)).toBeGreaterThan(0);
    const panel = page.getByRole('dialog', { name: '新建 · 考勤与人事' });
    for (const mode of ['filter', 'draft']) {
      if (mode === 'draft') {
        stage = 'open-draft';
        await page.locator('.table-operate-block:visible button:visible').filter({ hasText: /^\s*新\s*建\s*$/ }).click();
        await expect(panel.locator('.attendance-help')).toContainText('已选 0 人');
      }
      for (const sample of employees) {
        employee = sample;
        stage = mode + '-' + employee.code;
        await candidate(mode === 'filter' ? filter : panel.locator('[data-change-field=employeeIds] .common-select-shell'),
          employee.code, 'remote');
      }
    }
    await expect(panel.locator('.attendance-help')).toContainText('已选 0 人');
    await panel.getByRole('button', { name: '关闭窗口' }).click();
    await expect(panel).toHaveCount(0);
    await idle(filter);
    stage = 'complete';
  } finally {
    await ctx.close().catch(() => { failure ||= 'close'; });
    note('end', { stage, ok: stage === 'complete' && !failure && !writes, failure, writes, limited,
      blockedShell: refused, reads: Object.fromEntries(reads) });
    writeFileSync(path.join(out, 'employee-history.json'), JSON.stringify(evidence), { flag: 'wx' });
    check(!failure && !writes, '只读访问或资源清退异常');
  }
});
