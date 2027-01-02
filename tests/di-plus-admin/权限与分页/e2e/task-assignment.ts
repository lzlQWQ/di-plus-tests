import { expect, type Page, type Route } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { api, site } from './context';

import { taskBatch as batch, taskPerson as person, nameOnly } from './task-profile';
const title = batch + '-核对工艺单';
const personLabel = new RegExp('^' + person + '(?:（.*）)?$');
const historic = (id:string) => id === '2138068180298366977' || nameOnly && id === '2139254131511001089';
const reason = batch + '-验收结束', productionId = '2138068063851905026', productionNo = 'MO2612300822034377';
const target = site + '/#/business/tasks/list', base = '/admin/order/task';
const source = '/admin/order/production-order/' + productionId;
const list = base + '/page', fields = '/admin/pageFields/orderTask/extensions';
const boot = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/31000']);
const fresh = (id: string) => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id) && BigInt(id) < 2n ** 63n;
type Step = 'create-task' | 'cancel-task';
export interface TaskProof {
  taskId: string;
  number: string;
  userId: string;
  dueDate: string;
  version: number;
  status: 'PENDING' | 'CANCELLED';
}
export interface TaskOptions {
  userId: string;
  username: string;
  dueDate: string;
  apply?: boolean;
  witness?: (step: Step, phase: 'sent' | 'ack' | 'read', data: Record<string, unknown>) => void | Promise<void>;
}
function check(value: unknown, stage: string): asserts value {
  if (!value) throw Error('订单任务核验失败，阶段 ' + stage);
}

// 调用方先核原开发库、演练订单与新账号归属、无同名任务、站内信隔离和在途记录。
// 独占管理员新标签，捕获保护持续到调用方关闭该页。任何已送出的请求均不在此处重发。
export function taskAssignment(page: Page, options: TaskOptions) {
  const { userId, username, dueDate, apply, witness } = options;
  check(page.url() === 'about:blank' && process.env.BASE_URL === site && !page.isClosed(), '专用空白页');
  const sourceOnly = !apply && !userId && !witness;
  check((sourceOnly || fresh(userId)) && userId !== productionId && username === batch + '-U' &&
    /^\d{4}-\d\d-\d\d$/.test(dueDate) && new Date(dueDate).toISOString().slice(0, 10) === dueDate, '批次');
  const root = page.locator('section.task-list:visible');
  const form = root.locator('form.query-form');
  const panel = page.locator('section.record-panel:visible').filter({ has: page.locator('form.task-grid') });
  const field = (key: string) => panel.locator('[data-design-field="' + key + '"]');
  let initialized = false, owner = false, roleVersion = '', schema = false, usersReady = false, sourceReady = false;
  let blocked = '', taskId = '', number = '', detail = 0, visits = 0, cancelled = false, prepared = false;
  const attempted = new Set<Step>();
  let armed: Step | undefined;
  let acknowledged: Step | undefined;

  function guard() {
    check(!blocked && page.url() === target && owner && schema, blocked || '页面及管理员');
  }
  function proof(): TaskProof {
    check(fresh(taskId) && /^OT\d{10,22}$/.test(number), '单号');
    return {taskId, number, userId, dueDate, version: Number(cancelled), status: cancelled ? 'CANCELLED' : 'PENDING'};
  }
  function checkRow(r: any) {
    check(fresh(taskId) && r.id === taskId && /^OT\d{10,22}$/.test(r.number) && (!number || r.number === number) &&
      r.productionId === productionId && r.productionNo === productionNo && r.assigneeId === userId && r.assigneeName === person &&
      r.title === title && r.dueDate === dueDate && r.status === (cancelled ? 'CANCELLED' : 'PENDING') &&
      r.version === Number(cancelled) && r.mine === false && r.manageable === true &&
      !r.milestoneId && !r.nodeName && !r.warehouseId && !r.remark && !r.receivedAt && !r.completedAt &&
      !r.result && !r.remindCount && !r.lastRemindAt && isDeepStrictEqual(r.extensions ?? {}, {}) &&
      (cancelled ? r.cancelReason === reason && r.cancelledAt : !r.cancelReason && !r.cancelledAt), '任务归属和状态');
    number = r.number;
  }

  // 初始列表和逾期角标都只查演练订单的空单号，自动刷新拿到新单号以后才能命中本批。
  function narrow(u: URL) {
    const p = u.pathname, q = u.searchParams;
    if (p === list) {
      check(owner && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '') &&
        [...q.keys()].every(k => ['pageNum','pageSize','number','mine','overdue'].includes(k)), '范围');
      const reminder = q.has('overdue');
      check(reminder ? q.get('mine') === 'true' && q.get('overdue') === 'true' && q.size === 4 :
        !q.has('mine') && (!q.has('number') || number && q.get('number') === number), '任务条件');
      if (!reminder && number) console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'task-query',actor:'原开发库测试管理员',
        exact:q.get('number') === number, visits}));
      q.set('productionId', productionId);
      q.set('number', reminder || !number ? 'OT0000000000000000' : number);
    } else if (p === base + '/options') {
      check(owner && [...q.keys()].every(k => k === 'keyword' || k === 'id') &&
        (!q.has('id') || q.get('id') === productionId) && (!q.get('keyword') || q.get('keyword') === productionNo), '订单候选');
      q.set('keyword', productionNo);
      q.set('id', productionId);
    } else if (p === '/admin/support/feedback/page') {
      check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'), '反馈空查');
      q.set('startDate','2000-01-02');
      q.set('endDate','2000-01-01');
    } else if (/^\/admin\/pageFields\/(productionOrder|basicWarehouse)\/references$/.test(p)) {
      check(owner && ['list','detail'].includes(q.get('view') || '') &&
        [...q.keys()].every(k => k === 'view' || k === 'ids') &&
        (!q.has('ids') || (p.includes('productionOrder') && q.get('ids') === productionId)), '来源引用');
    } else if (p === '/admin/pageFields/orderTask/page') {
      check(owner && fresh(taskId) && q.size === 2 && q.get('ids') === taskId && q.get('size') === '1', '扩展核对');
    } else {
      check(!q.size && (boot.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p) || p === fields ||
        owner && (p === source || p === '/admin/user/options' || fresh(taskId) && p === base + '/' + taskId)), '请求范围');
    }
  }
  function inspect(u: URL, data: any) {
    const p = u.pathname, q = u.searchParams;
    if (p === '/admin/login') {
      check(data.id === '1' && data.administratorFlag === true && !data.disabledFlag && data.permissionVersion != null &&
        (!roleVersion || String(data.permissionVersion) === roleVersion), '管理员会话');
      roleVersion = String(data.permissionVersion);
      owner = true;
    } else if (p === fields) {
      check(Array.isArray(data.fields) && !data.fields.length && !(data.buttons?.length), '无扩展');
      schema = true;
    } else if (p === base + '/options') {
      check(data.length === 1 && data[0].id === productionId && data[0].orderNo === productionNo, '已审生产单候选');
    } else if (p === source) {
      check(data.id === productionId && data.orderNo === productionNo && data.externalNo === 'DEMO-HR-1230-MO' &&
        ['APPROVED','FINANCED'].includes(data.status) && data.adjustmentStatus !== 'PENDING', '来源状态');
      sourceReady = true;
    } else if (p === '/admin/user/options') {
      const records = data.filter((x: any) => x.value === userId || personLabel.test(x.label));
      if (sourceOnly) {
        check(!records.length, '姓名查重');
        return;
      }
      check(records.length === 1 && records[0].value === userId && personLabel.test(records[0].label), '唯一临时成员');
      usersReady = true;
    } else if (p === list || p === '/admin/support/feedback/page') {
      const hit = p === list && !!number && q.get('number') === number;
      check(data.list.length === Number(hit) && Number(data.total) === Number(hit), '列表唯一');
      if (hit) {
        checkRow(data.list[0]);
        visits++;
      }
    } else if (p === base + '/' + taskId) {
      checkRow(data);
      detail++;
    } else if (p === '/admin/pageFields/orderTask/page') {
      check(data.rows.length === 1 && data.rows[0].id === taskId && data.rows[0].version === Number(cancelled) &&
        isDeepStrictEqual(data.rows[0].extensions ?? {},{}), '任务扩展');
    } else if (p.endsWith('/references')) {
      check(data.rows.every((r: any) => p.includes('productionOrder') && r.id === productionId), '来源范围');
    }
  }

  async function routeGuard(route: Route) {
    const req = route.request(), method = req.method(), u = new URL(req.url()), p = u.pathname;
    try {
      check(!blocked && !req.redirectedFrom() && !u.username && !u.password && req.frame() === page.mainFrame(), '请求来源');
      if (method === 'GET' && u.origin === site &&
        /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p)) {
        return await route.continue();
      }
      check(u.origin === api && u.searchParams.size === new Set(u.searchParams.keys()).size, '开发接口');
      if (method === 'OPTIONS') return await route.continue();
      const step = method === 'GET' ? undefined : armed;
      if (method === 'GET') {
        if (/^\/admin\/pageFields\/(stock[A-Za-z]+|productionOrder|materialPlan|basicWarehouse)\/extensions$/.test(p)) {
          return await route.abort('blockedbyclient');
        }
        narrow(u);
      } else {
        guard();
        check(apply === true && witness && process.env.DI_ROLE_APPLY === batch && step && !attempted.has(step) &&
          !u.search && req.headers().origin === site && /^application\/json\b/.test(req.headers()['content-type']), '写入授权');
        const create = step === 'create-task';
        const expected = create ? {productionId, title, assigneeId:userId, dueDate} : {id:taskId, version:0, cancelReason:reason};
        check(create ? method === 'POST' && p === base && prepared && usersReady && sourceReady && !taskId :
          method === 'PUT' && p === base + '/cancellations' && fresh(taskId) && number && !cancelled && detail, '动作');
        const raw = req.postDataBuffer();
        check(!['x-source-id','x-source-version','x-webhook-notify','x-webhook-origin','x-http-method-override','x-method-override']
          .some(key=>Object.hasOwn(req.headers(),key)) && raw && raw.length < 1024 && raw.equals(Buffer.from(JSON.stringify(req.postDataJSON()))) &&
          isDeepStrictEqual(req.postDataJSON(),expected), '写入内容');
        attempted.add(step);
        armed = undefined;
        await witness(step,'sent',{method,path:p,userId,taskId,productionId,dueDate,version:create ? -1 : 0,title,
          cancelReason:create ? '' : reason});
        guard();
      }
      const response = await route.fetch({url:u.href,maxRetries:0,maxRedirects:0,timeout:25_000});
      try {
        check(response.status() === 200, '服务响应');
        const {code,data} = await response.json();
        if (step) {
          check(witness && code === 0 && fresh(data) && (step === 'create-task' ?
            data !== userId && data !== productionId && !historic(data) : data === taskId), '写回主键');
          taskId = data;
          cancelled = step === 'cancel-task';
          await witness(step,'ack',{status:200,code,taskId,userId});
          acknowledged = step;
        } else {
          check(code === 0, '读取回执');
          inspect(u,data);
        }
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch (err) {
      if (!page.isClosed()) console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'task-denied',actor:'原开发库测试管理员',
        method, path:u.origin===api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g,'#') : 'resource',
        lines:[...String((err as Error).stack).matchAll(/task-assignment\.ts:(\d+)/g)].map(m=>m[1])}));
      if (!page.isClosed()) blocked ||= u.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g,'#') : 'resource';
      await route.abort('blockedbyclient').catch(() => undefined);
    }
  }

  async function start(fromReceipt = false) {
    check(!initialized && page.url() === 'about:blank', '首次接管');
    initialized = true;
    await page.route('**/*',routeGuard);
    await page.goto(target + (fromReceipt ? '?taskId=' + taskId : ''), {waitUntil:'domcontentloaded'});
    await expect(root).toBeVisible();
    await expect.poll(() => owner && schema && page.url() === target).toBe(true);
    await page.waitForLoadState('networkidle');
    guard();
  }
  async function preview() {
    await start();
    await root.locator('button:visible').filter({hasText:/^\s*新\s*建\s*$/}).click();
    await expect(panel).toHaveAttribute('aria-label','新建订单任务');
    const mo = field('productionId').locator('.ant-select');
    await mo.locator('.ant-select-selector').click();
    await mo.locator('input[role=combobox]').fill(productionNo);
    const dropdown = page.locator('.ant-select-dropdown:visible');
    await dropdown.locator('.ant-select-item-option').filter({hasText:productionNo}).click();
    await expect.poll(() => sourceReady).toBe(true);
    await expect(mo.locator('.ant-select-selection-item')).toContainText(productionNo);
    await field('title').locator('input').fill(title);
    await expect(dropdown).toHaveCount(0);
    if (sourceOnly) {
      guard();
      return;
    }
    // 原生员工选项没有远程检索参数。保持真实响应，先遮蔽其他选项，再在原控件中只按演练姓名搜索。
    await page.addStyleTag({content:'.ant-select-dropdown .ant-select-item-option:not([title="' + person + '"]):not([title^="' + person + '（"]){visibility:hidden!important}'});
    const assignee = field('assigneeId').locator('.ant-select');
    await assignee.locator('.ant-select-selector').click();
    await assignee.locator('input[role=combobox]').fill(person);
    await expect.poll(() => usersReady).toBe(true);
    const candidate = dropdown.locator('.ant-select-item-option:visible').filter({hasText:personLabel});
    await expect(candidate).toHaveCount(1);
    await candidate.click();
    await expect(assignee.locator('.ant-select-selection-item')).toContainText(person);
    const date = field('dueDate').locator('.ant-picker input');
    await date.click();
    await date.fill(dueDate);
    await date.press('Enter');
    await expect(date).toHaveValue(dueDate);
    await expect(field('milestoneId').locator('.ant-select-selection-item')).toHaveCount(0);
    await expect(panel.getByRole('button',{name:'保存并指派',exact:true})).toBeEnabled();
    guard();
    prepared = true;
  }

  async function closeDetail() {
    await expect(panel).toHaveAttribute('aria-label',number + ' · ' + title);
    await expect(field('productionId')).toContainText(productionNo);
    await expect(field('assigneeId')).toContainText(person);
    await panel.getByRole('button',{name:'关闭窗口'}).click();
    await expect(panel).toHaveCount(0);
    guard();
  }

  async function verify(expected: TaskProof) {
    check(fresh(expected.taskId) && /^OT\d{10,22}$/.test(expected.number) && expected.userId === userId &&
      expected.dueDate === dueDate && !historic(expected.taskId) &&
      (expected.status === 'PENDING' && expected.version === 0 || expected.status === 'CANCELLED' && expected.version === 1), '回执范围');
    if (!initialized) {
      taskId = expected.taskId;
      number = expected.number;
      cancelled = expected.status === 'CANCELLED';
      await start();
    }
    guard();
    check(isDeepStrictEqual(expected, proof()),'同批任务');
    await page.bringToFront();
    await page.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-di-return'));
    await expect(root.locator('.ant-btn-loading:visible,.ant-spin-spinning:visible')).toHaveCount(0);
    const input = form.getByPlaceholder('任务单号',{exact:true});
    await input.fill('');
    await input.fill(number);
    await input.blur();
    await expect(input).toHaveValue(number);
    const before = visits;
    await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === list &&
        !new URL(r.url()).searchParams.has('overdue'), {timeout:25_000}),
      form.locator('button:visible').filter({hasText:/^\s*查\s*询\s*$/}).click(),
    ]);
    await expect.poll(() => visits > before).toBe(true);
    await expect(root.locator('tr.ant-table-row:visible')).toHaveCount(1);
    const row = root.locator('tr[data-row-key="' + taskId + '"]:visible');
    await expect(row).toContainText(cancelled ? '已撤销' : '待接收');
    const text = await row.innerText();
    check([number,productionNo,person,title].every(x => text.includes(x)), '列表任务');
    guard();
    return proof();
  }

  async function send(step: Step) {
    guard();
    check(apply === true && witness && process.env.DI_ROLE_APPLY === batch && !armed && !attempted.has(step), '一次性提交');
    const creating = step === 'create-task';
    const button = creating ? panel.getByRole('button',{name:'保存并指派',exact:true}) :
      page.locator('.ant-modal:visible').getByRole('button',{name:'确认撤销',exact:true});
    const before = detail;
    armed = step;
    try {
      await Promise.all([
        page.waitForResponse(r => r.url() === api + (creating ? base : base + '/cancellations') &&
          r.request().method() === (creating ? 'POST' : 'PUT'), {timeout:35_000}),
        button.click(),
      ]);
    } finally { armed = undefined; }
    check(acknowledged === step, '已签收');
    if (creating) {
      await expect.poll(() => detail > before,{timeout:25_000}).toBe(true);
      await closeDetail();
    } else {
      await expect(panel).toHaveCount(0);
    }
    await page.waitForLoadState('networkidle');
    const result = await verify(proof());
    await witness(step,'read',{verified:true,...result,productionId,productionNo,title,cancelReason:creating ? '' : reason});
    return result;
  }

  async function create() {
    check(apply === true && !taskId && !attempted.size, '未派发');
    if (!prepared) await preview();
    return send('create-task');
  }
  // 仅传入已持久化的本批签收主键，复核原生详情后再生成可撤销凭据。不触发新派单。
  async function recover(id: string) {
    check(fresh(id) && !initialized && id !== userId && !historic(id) && id !== productionId, '接续任务');
    taskId = id;
    await start(true);
    await expect.poll(() => detail > 0,{timeout:25_000}).toBe(true);
    await closeDetail();
    return verify(proof());
  }
  async function cancel(task: TaskProof) {
    check(apply === true && task.status === 'PENDING' && task.version === 0 && !attempted.has('cancel-task'), '待撤销');
    await verify(task);
    const before = detail;
    await root.locator('tr[data-row-key="' + taskId + '"]:visible').getByText(number,{exact:true}).click();
    await expect.poll(() => detail > before,{timeout:25_000}).toBe(true);
    await expect(panel).toHaveAttribute('aria-label',number + ' · ' + title);
    await expect(field('assigneeId')).toContainText(person);
    await expect(field('productionId')).toContainText(productionNo);
    await panel.locator('button[data-design-button="撤销"]').click();
    const modal = page.locator('.ant-modal:visible').filter({hasText:'撤销订单任务'});
    await expect(modal).toContainText(number + ' · ' + title);
    await modal.locator('textarea').fill(reason);
    return send('cancel-task');
  }
  return {preview,create,verify,cancel,recover};
}
