import { expect, type Page, type Route } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';
import { taskBatch, taskPerson as name, taskStages, type TaskStage } from './task-profile';

export { taskStages, type TaskStage };
type Filter = 'explicit' | 'both' | 'self' | 'empty';
type Sample = { userId: string; taskId: string; number: string };
const target = site + '/#/business/tasks/list';
const list = '/admin/order/task/page', schema = '/admin/pageFields/orderTask/extensions';
const staff = 'person_assigneeId';
const shared = new Set(['/admin/login', '/admin/login/permission-version', '/admin/login/two-factor',
  '/admin/support/dict/data/list', '/admin/support/message/unread-count', '/admin/support/tableColumn/31000']);
const timeout = 20_000;
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error('订单任务本人筛选：' + reason);
}

// 外层管理同一专属账号的登录、版本刷新和前后台切换。只有首档导航，换权前先 prepare，再在原页 run。
export async function taskFilter(page: Page, { userId, taskId, number }: Sample, start: TaskStage = 'visible') {
  check([userId, taskId].every(id => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id))
    && userId !== taskId && /^OT\d{10,22}$/.test(number), '样本标识无效');
  const root = page.locator('section.task-list:visible');
  const form = root.locator('form.query-form:visible');
  const toggle = form.locator('button[aria-expanded]:visible').filter({ hasText: '动态筛选' });
  const select = form.locator('.extra-filters:visible .ant-form-item:visible')
    .filter({ has: page.locator('.ant-form-item-label label').filter({ hasText: '责任人' }) }).locator('.ant-select:visible');
  const row = root.locator('tr.ant-table-row[data-row-key="' + taskId + '"]:visible');
  const dropdown = page.locator('.ant-select-dropdown:visible');
  const selected = (kind: Filter) => kind === 'empty' ? [] : kind === 'both' ? ['@me', userId] : [kind === 'self' ? '@me' : userId];
  let stage: TaskStage = start, completed = false, disposed = false, running = false;
  let fault = '', busy = 0, schemas = 0;
  let revision: number | undefined, version: number | undefined;
  let armed: Filter | undefined;
  let held: Awaited<ReturnType<typeof select.elementHandle>> | undefined;
  let reads: Filter[] = [];
  const allowed = () => !stage.startsWith('no');
  const guard = () => check(!fault && !disposed, fault || '此页校验已结束');
  function note(part: string, facts: object) {
    console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'OT-061-' + stage + '-' + part,
      account: taskBatch + '-U', taskId, number, stage, ...facts }));
  }
  function fail(reason: string) {
    fault ||= reason;
    note('stop', { reason: fault });
  }
  function inspectSchema(data: any) {
    check(Number.isSafeInteger(data.revision) && data.revision >= 0 && (revision == null || data.revision === revision)
      && same(data.fields, []) && same(data.buttons, []), '布局版本或扩展字段发生变化');
    revision = data.revision;
    const a = data.appearance || {};
    check(['hidden', 'formHidden', 'buttons', 'order'].every(k => same(a[k] ?? [], []))
      && !a.preset?.pins?.length && !Object.keys(a.preset?.values ?? {}).length && !Object.keys(a.preset?.base ?? {}).length,
    '存在其他列或默认条件');
    const people = data.staffFilters;
    check(Array.isArray(people) && people.length === Number(allowed()), '责任人查询资格与预期不符');
    if (allowed()) {
      const x = people[0], f = x.field;
      check(f?.code === staff && f.name === '责任人' && f.kind === 'USER' && f.searchable === true
        && f.active === true && f.anchor === 'record' && f.inList === false && f.required === false
        && x.create === false && x.edit === false && same(x.options, [{ id: userId, label: name, code: name }]), '候选不是专属本人');
    } else {
      const raw = JSON.stringify(data);
      check([name, userId, staff, '@me', '责任人'].every(s => !raw.includes(s)), '受限布局残留责任人');
    }
    schemas++;
  }
  function inspectRows(data: any) {
    check([1, '1'].includes(data.total) && Array.isArray(data.list) && data.list.length === 1, '应唯一命中本批任务');
    const x = data.list[0];
    check(x.id === taskId && x.number === number && x.mine === true && x.manageable === false
      && x.version === 0, '任务归属或版本异常');
    version = x.version;
    const visible = new Set(['id', 'number', 'mine', 'manageable', 'version', 'extensions']);
    if (allowed()) {
      visible.add('assigneeId');
      visible.add('assigneeName');
      check(x.assigneeId === userId && x.assigneeName === name, '缺少本人姓名或责任人主键');
    }
    check(Object.keys(x).every(k => x[k] == null || visible.has(k)) && same(x.extensions ?? {}, {}), '返回了未授权的任务或来源字段');
    if (!allowed()) check(!JSON.stringify(data).includes(userId) && !JSON.stringify(data).includes(name), '撤权后返回了人员数据');
  }
  async function inspect(route: Route) {
    const req = route.request(), url = new URL(req.url()), path = url.pathname, q = url.searchParams;
    // 静态文件和会话元数据仍走上下文原有白名单。人员候选只能随本页扩展结构返回。
    if (!path.startsWith('/admin/') || shared.has(path) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(path)) {
      return route.fallback();
    }
    busy++;
    const current = stage;
    let part = '越界请求';
    try {
      guard();
      check((path === list || path === schema) && url.origin === api && !url.username && !url.password && !url.hash
        && !req.redirectedFrom() && req.frame() === page.mainFrame() && !req.isNavigationRequest()
        && !req.postDataBuffer() && q.size === new Set(q.keys()).size, part);
      const headers = req.headers();
      check(!['x-source-id', 'x-source-version', 'x-http-method-override', 'x-method-override', 'x-webhook-notify', 'x-webhook-origin']
        .some(k => Object.hasOwn(headers, k)), part);
      const filter = armed ?? 'empty';
      if (path === schema) check(!url.search, part);
      else {
        part = '分页或筛选条件越界';
        check(q.get('pageNum') === '1' && /^(?:[1-9]|[1-9]\d|[1-4]\d\d|500)$/.test(q.get('pageSize') || '')
          && [...q.keys()].every(k => ['pageNum', 'pageSize', 'extensionFilter'].includes(k)), part);
        if (filter === 'empty') check(!q.has('extensionFilter'), part);
        else {
          const raw = q.get('extensionFilter') || '', values = JSON.parse(raw);
          check(allowed() && JSON.stringify(values) === raw && same(Object.keys(values), [staff]) && Array.isArray(values[staff])
            && same([...values[staff]].sort(), selected(filter).sort()), part);
        }
      }
      if (req.method() === 'OPTIONS') return await route.continue();
      check(req.method() === 'GET' && (!headers.origin || headers.origin === site) && ['xhr', 'fetch'].includes(req.resourceType()), part);
      if (path === list) armed = undefined;
      part = path === schema ? '任务布局或候选' : '本人列表';
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout });
      try {
        check(response.url() === req.url() && response.status() === 200 && /application\/json/i.test(response.headers()['content-type'] ?? ''), part);
        const body = await response.json();
        check(body.code === 0 && body.data != null && stage === current && !fault, part);
        if (path === schema) inspectSchema(body.data);
        else {
          inspectRows(body.data);
          reads.push(filter);
        }
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } catch (e) {
      fail(e instanceof Error && e.message.startsWith('订单任务本人筛选：') ? e.message : part);
      await route.abort('blockedbyclient').catch(() => {});
    } finally { busy--; }
  }
  const navigation = (frame: ReturnType<Page['mainFrame']>) => {
    // 换权后 router.replace(force) 在同一路径重建权限路由，仍须核实旧控件销毁。
    if (frame === page.mainFrame() && frame.url() !== target) fail('换权时离开任务页');
  };
  await page.route('**/*', inspect);
  page.on('framenavigated', navigation);

  async function stable() {
    await expect.poll(() => fault || (schemas && reads.length && !busy && !armed ? 'ready' : ''), { timeout }).toBe('ready');
    await expect(root.locator('tr.ant-table-row:visible')).toHaveCount(1);
    await expect(row).toContainText(number);
    await expect(root.locator('.ant-spin-spinning:visible,.ant-alert-error:visible')).toHaveCount(0);
    await expect(root.locator('button:visible').filter({ hasText: /新建任务|导出/ })).toHaveCount(0);
    const text = await root.innerText();
    check(page.url() === target && !text.includes(userId) && !text.includes('@me') && !text.includes('生产订单')
      && text.includes('责任人') === allowed() && (await row.innerText()).includes(name) === allowed(), '页面责任人或来源显示异常');
    if (!allowed()) check(!text.includes(name), '任务页残留姓名');
    guard();
  }
  async function query(filter: Filter, reset = false) {
    const before = reads.length;
    check(!busy && !armed, '前次查询尚未结束');
    note('query-' + before, { reset, filter, choices: selected(filter).map(x => x === '@me' ? '本人' : name) });
    armed = filter;
    const button = form.locator('button:visible').filter({ hasText: reset ? /^\s*重\s*置\s*$/ : /^\s*查\s*询\s*$/ });
    await Promise.all([page.waitForResponse(res => res.request().method() === 'GET' && res.url().split('?')[0] === api + list, { timeout }), button.click()]);
    await stable();
    check(reads.length === before + 1 && reads[before] === filter, '查询响应次数或条件错误');
  }
  async function choose(kind: Exclude<Filter, 'empty'>) {
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).not.toContainText('（');
    await toggle.click();
    await expect(select.locator('.ant-select-selection-item')).toHaveCount(0);
    await select.locator('.ant-select-selector').click();
    const options = dropdown.locator('.ant-select-item-option:visible');
    await expect(options).toHaveCount(2);
    check(same((await options.allInnerTexts()).map(s => s.trim()), ['本人', name]), '人员选项异常');
    for (const id of selected(kind)) await options.filter({ hasText: id === '@me' ? '本人' : name }).click();
    if (await dropdown.isVisible()) await select.locator('input[role=combobox]').press('Escape');
    await expect(dropdown).toHaveCount(0);
    await expect(select).toContainText(kind === 'explicit' ? name : '本人');
    await query(kind);
    await expect(toggle).toContainText('（1）');
  }
  return {
    async prepare(next: TaskStage) {
      guard();
      check(completed && !running && taskStages[taskStages.indexOf(stage) + 1] === next && !busy && !armed, '换权顺序不符');
      if (allowed()) {
        await expect(select).toContainText('本人');
        check(reads.at(-1) === 'self', '未保留本人查询');
        held = await select.elementHandle({ timeout });
      }
      stage = next;
      completed = false;
      reads = [];
      schemas = 0;
      note('prepared', { retainedSelf: !!held });
    },
    async run(next: TaskStage) {
      guard();
      check(!completed && !running && stage === next, '当前档不匹配');
      running = true;
      note('start', { expectedVisible: allowed() });
      const reopened = stage === start && start !== 'visible';
      if (stage === start) await page.goto(target, { waitUntil: 'domcontentloaded' });
      await stable();
      check(reads.every(k => k === 'empty'), '自动刷新带入旧筛选');
      const initialReads = reads.length;
      if (!allowed()) {
        if (!reopened) {
          check(held, '上档缺少原筛选控件');
          await expect.poll(() => held!.evaluate(el => el.isConnected), { timeout }).toBe(false);
          await held.dispose();
          held = undefined;
        }
        await expect(toggle).toHaveCount(0);
        await expect(form.locator('.extra-filters,.ant-select-selection-item')).toHaveCount(0);
        await expect(dropdown).toHaveCount(0);
        await query('empty');
      } else {
        if (stage === 'visible') {
          await choose('explicit');
          await query('empty', true);
          await choose('both');
          await query('empty', true);
        }
        await choose('self');
      }
      guard();
      const facts = { stage, taskId, number, version, revision, schemas, initialReads, queries: [...reads],
        reopened, detachedObserved: !allowed() && !reopened, assigneeVisible: allowed(), oldFilterRemoved: !allowed(), retainedSelf: allowed(), matched: 1, businessWrites: 0 };
      note('verified', facts);
      running = false;
      completed = true;
      return facts;
    },
    async dispose() {
      page.off('framenavigated', navigation);
      await page.unroute('**/*', inspect);
      await held?.dispose();
      disposed = true;
      check(!busy && !fault && !armed, fault || '仍有未完成的任务查询');
    },
  };
}
