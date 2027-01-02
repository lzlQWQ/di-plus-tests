import { createWorkbookMembers } from './workbook-members';
import { test, expect, type Browser, type TestInfo, type Locator, type Page, type Request, type Response } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const textBatch = 'DEMO-WG-0101A', memberBatch = 'DEMO-WM-0102A';
const moduleCode = 'productSizeGroup';
const catalog = '/admin/product/size-group';
const layout = '/admin/system/pageDesign/' + moduleCode;
const workspace = '/admin/pageFields/' + moduleCode;
const schema = workspace + '/extensions';
const pagePath = workspace + '/page';
const upload = workspace + '/import';
const template = workspace + '/export';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const conflict = '记录版本已变化，请刷新或重新导出';
const textField = { name: '组别核验0101A', kind: 'TEXT', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
const memberField = { ...textField, name: '组员核验0102A', kind: 'USERS' };
const labels = ['许芃', '章尧'];
const plan = {
  'create-a': ['POST', catalog], 'create-b': ['POST', catalog], publish: ['PUT', layout],
  download: ['GET', template], invalid: ['POST', upload], duplicate: ['POST', upload], advance: ['PUT', workspace + '/values'], stale: ['POST', upload],
  'download-commit': ['GET', template], commit: ['POST', upload], 'download-clear': ['GET', template], clear: ['POST', upload],
  'disable-a': ['PUT', catalog + '/disabled'], 'disable-b': ['PUT', catalog + '/disabled'], unpublish: ['PUT', layout],
} as const;
type Step = keyof typeof plan;
type Ticket = { step: Step; page: Page; body?: object; file?: Buffer; request?: Request };
type RecordState = { code: string; id: string; version: number; disabled: boolean; value: string };
const metadata = new Set(['/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/30006', '/admin/support/tableColumn/30007',
  '/admin/pageFields/productSize/extensions', schema, layout]);
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const filename = 'group-0101A.xlsx';

function checkMemberWindow(step?: string, event?: string) {
  const dir = path.resolve(__dirname, '../../../../../output/DiPlus续办验收-20261231/接续复核/开放');
  const signed = path.join(dir, '实测分界55/windows/w0027');
  const planFile = path.join(dir, '实测窗口55/requests/0027-plan.json');
  const digest = (file: string) => checksum(readFileSync(file)).toUpperCase();
  check(!lstatSync(signed).isSymbolicLink() && readdirSync(signed).sort().join(',') === 'open.dpapi,open.json',
    '第 27 窗未独占开放');
  const row = JSON.parse(readFileSync(path.join(signed, 'open.json'), 'utf8'));
  const planData = JSON.parse(readFileSync(planFile, 'utf8'));
  check(row.kind === 'open' && row.signature === process.env.DI_MEMBERS_SEAL && /^[A-F0-9]{64}$/.test(row.signature)
    && row.cipher === digest(path.join(signed, 'open.dpapi')) && digest(planFile) === process.env.DI_MEMBERS_PLAN
    && planData.batch === memberBatch && planData.number === 27 && planData.steps.length === 19
    && process.env.DI_ROLE_APPLY === memberBatch, '本批签收或实测步骤不符');
  if (step && event === 'sent') {
    const i = planData.steps.indexOf(step);
    const dir = process.env.DI_ROLE_WITNESS_DIR!;
    check(i >= 0 && (i === 0 || existsSync(path.join(dir, planData.steps[i - 1] + '-checkpoint.json'))), '上步未核准');
  }
}

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
function log(batch: string, stepId: string, data: object) {
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, batch, actor: '原开发库测试管理员', ...data }));
}
function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}
function noAppearance(value: any) {
  if (value == null) return true;
  const lists = ['order', 'hidden', 'formHidden', 'buttons', 'requiredFields', 'clientOnlyFields'];
  const maps = ['aliases', 'flows', 'valueRules'];
  return Object.entries(value).every(([key, val]) => lists.includes(key) ? same(val, []) :
    maps.includes(key) ? same(val, {}) : key === 'preset' && val == null);
}
function checkLayout(field: typeof textField, base: number, page: any, revision: number, fieldCode: string, submitting = false) {
  check(page.revision === revision && Array.isArray(page.fields) && same(page.actions, []) && noAppearance(page.appearance)
    && Object.keys(page).every(k => ['revision', 'fields', 'actions', 'appearance', 'removed'].includes(k)), '公司原稿不是预期的空布局');
  const present = submitting ? revision === base : revision === base + 1;
  check(page.fields.length === Number(present), '公司字段数变化');
  check(same(page.removed ?? [], submitting && !present ? [fieldCode] : []), '删除范围不匹配');
  if (!present) return;
  const f = page.fields[0];
  if (submitting) check(same(f, field), '仅允许新增本批可选字段');
  else {
    check(/^ext_[1-9]\d{15,18}$/.test(f.code) && (!fieldCode || f.code === fieldCode) && !f.dictionary && !f.rule
      && Object.entries(field).every(([key, val]) => f[key] === val), '回读字段不匹配');
  }
}

function checkUpload(request: Request, bytes: Buffer) {
  const match = /^multipart\/form-data;\s*boundary=([-0-9A-Za-z]{12,96})$/i.exec(request.headers()['content-type'] ?? '');
  check(match, '导入结构不符');
  const start = Buffer.from('--' + match[1] + '\r\nContent-Disposition: form-data; name="file"; filename="' +
    filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n');
  const end = Buffer.from('\r\n--' + match[1] + '--\r\n');
  check(request.postDataBuffer()?.equals(Buffer.concat([start, bytes, end])), '浏览器导入文件必须与已核对的单一工作簿逐字节相符');
}

// 只在内存中处理浏览器收到的真实模板。先按主键核对原始内容，再依次放入 A、B。
// POI 前六列作为原始文本保留，不允许把长主键转换成浮点数。
const convert = String.raw`
import io, json, sys, zipfile
from openpyxl import load_workbook
data = sys.stdin.buffer.read()
spec, data = data.split(b'\n', 1)
spec = json.loads(spec)
with zipfile.ZipFile(io.BytesIO(data)) as z:
    assert len(z.infolist()) < 100 and sum(x.file_size for x in z.infolist()) < 2**22
    assert not any('externalLinks' in k or 'vbaProject' in k for k in z.namelist())
book = load_workbook(io.BytesIO(data), keep_links=False)
assert len(book.sheetnames) == 1
sheet = book.active
assert sheet.max_column == 7 and sheet.max_row == 3 and not sheet.merged_cells
assert not any(c.data_type == 'f' or c.hyperlink or c.comment for r in sheet for c in r)
def lines(s):
    return [[v if v is not None else '' for v in row] for row in s.values]
header, *records = lines(sheet)
assert header == spec['header']
assert sorted(records, key=lambda row: int(row[2])) == spec['records']
assert int(spec['records'][0][2]) < int(spec['records'][1][2])
for i, row in enumerate(spec['records']):
    for j, value in enumerate(row[:6]):
        sheet.cell(2+i, 1+j).value = value
    sheet.cell(2+i, 7).value = spec['values'][i]
out = io.BytesIO()
book.save(out)
reopened = load_workbook(io.BytesIO(out.getvalue()), keep_links=False)
assert lines(reopened.active) == [header] + [r[:6] + [v] for r, v in zip(spec['records'], spec['values'])]
sys.stdout.buffer.write(out.getvalue())
`;
function prepare(field: typeof textField, revision: number, source: Buffer, records: RecordState[], fieldCode: string, values: string[]) {
  check(source.length > 500 && source.length < 512 * 1024 && source.subarray(0, 2).toString() === 'PK', '未取得本批维护模板');
  const spec = {
    header: ['模块', '页面版本', '记录主键', '记录版本', '编码或单号', '名称', field.name + ' [' + fieldCode + ']'],
    records: records.map(r => [moduleCode, String(revision), r.id, String(r.version), r.code, r.code, r.value]), values,
  };
  const result = spawnSync('python', ['-E', '-P', '-B', '-X', 'utf8', '-c', convert],
    { input: Buffer.concat([Buffer.from(JSON.stringify(spec) + '\n'), source]), windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 });
  check(result.status === 0 && result.stdout.length > 500, '模板标题、两行主键、版本、原值或重读未通过');
  return result.stdout;
}

test('WB-206 尺码组动态字段维护模板，后行版本冲突整批回滚与恢复', ({ browser }, info) => verifyWorkbook(false, browser, info));
test('WM-020 多人维护模板整批拒绝、双人导入、原序回读及清空', ({ browser }, info) => verifyWorkbook(true, browser, info));

async function verifyWorkbook(multi: boolean, browser: Browser, info: TestInfo) {
  const batch = multi ? memberBatch : textBatch;
  const base = multi ? 4 : 0;
  const field = multi ? memberField : textField;
  const note = (step: string, data: object) => log(batch, step, data);
  const checkPublication = (page: unknown, v: number, code: string, writing = false) => checkLayout(field, base, page, v, code, writing);
  const folder = multi ? 'members-workbook-0102-55' : 'workbook-0101-55';
  const preflight = multi && process.env.DI_MEMBERS_PREFLIGHT === '1' && !process.env.DI_ROLE_APPLY;
  const members = { roleId: '', userA: '', userB: '' };
  const errors = { stale: conflict, invalid: '第 3 行 ' + field.name + ' 选项不存在或不唯一', duplicate: '第 3 行选项重复' };
  const names = (r: RecordState) => !r.value ? [] : r === a ? labels : labels.slice(1);
  test.setTimeout(900_000);
  check(info.config.workers === 1 && info.retry === 0 && info.project.retries === 0 && info.project.use.headless === true
    && info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && !process.env.DEBUG && !process.env.PWDEBUG, '只允许单进程无头零重试，禁用调试与录制');
  const archive = process.env.DI_ROLE_WITNESS_DIR;
  const run = scenarioRunDir(path.resolve(__dirname, '..'));
  check(process.env.BASE_URL === site && process.env.DI_ROLE_BATCH === batch && (preflight || process.env.DI_ROLE_APPLY === batch) &&
    process.env.TEST_RUN_DIR && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' && archive &&
    archive === path.resolve(__dirname, '../../../../../output/playwright', folder, batch)
    && !existsSync(archive) && !lstatSync(path.dirname(archive)).isSymbolicLink(), '需要本批独立空目录及逐笔见证');
  const before = JSON.parse(readFileSync(path.join(path.dirname(archive), 'before.json'), 'utf8'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === base
    && before.collisionCount === 0 && before.activeHooks === 0 && before.automationEmpty && before.queued === 0, '本批只读预检未到位');
  if (multi && !preflight) checkMemberWindow();
  const python = spawnSync('python', ['-E', '-P', '-B', '-c', 'import openpyxl'], { windowsHide: true, timeout: 10_000 });
  check(python.status === 0, '需要原开发机可用的工作簿读取组件');
  const a: RecordState = { id: '', code: batch + '-A', disabled: false, value: '', version: 0 };
  const b: RecordState = { ...a, code: batch + '-B' };
  const records = [a, b];
  const active = () => records.filter(r => r.id);
  const actor = await admin(browser, 1366);
  const p = await actor.newPage();
  const pages = new Set([p]);
  const confirmed = new Set<Page>();
  let ticket: Ticket | undefined;
  let actorId = '', fieldCode = '', revision = base, index = 0;
  let phase = 'preflight', blocked = false;
  const explicit = new Map<Page, string>();
  const steps = (Object.keys(plan) as Step[]).filter(step => multi
    ? step !== 'advance' && step !== 'stale' : step !== 'invalid' && step !== 'duplicate');
  const sameView = (entry: RecordState, row: any) => row?.id === entry.id && row.code === entry.code
    && row.version === entry.version && row.name === entry.code && row.disabledFlag === entry.disabled;
  const pathOf = (res: Response) => new URL(res.url()).pathname;
  const ready = () => check(!blocked && !ticket, '当前操作未核清，不能继续');
  const catalogRoot = (page: Page) => page.locator('.product-catalog:visible').filter({ has: page.getByPlaceholder('组编码 / 名称') });
  const drawer = (page: Page) => page.locator('.ant-drawer-content:visible').filter({ has: page.getByPlaceholder('编码、名称或记录主键') });
  const waitGet = (page: Page, endpoint: string, predicate = (_url: URL) => true) => page.waitForResponse(response =>
    response.request().method() === 'GET' && pathOf(response) === endpoint && predicate(new URL(response.url())),
    { timeout: 30_000 }).then(async res => {
      const data = await res.json();
      check(res.status() === 200 && data.code === 0, '读请求未成功');
      return data.data;
    });

  function receipt(step: string, event: 'sent' | 'ack' | 'read', facts: object) {
    if (multi) checkMemberWindow(step, event);
    const row = { step, phase: event, batch, ...(multi ? members : {}), fieldCode, idA: a.id, idB: b.id, at: new Date().toISOString(), ...facts };
    for (const directory of [run, archive!]) {
      check(!lstatSync(directory).isSymbolicLink(), '见证目录被替换');
      writeFileSync(path.join(directory, step + '-' + event + '.json'), JSON.stringify(row) + '\n', { flag: 'wx' });
    }
    note(step + '-' + event, row);
  }

  async function verified(step: Step, facts: object = {}) {
    check(!blocked && ticket?.step === step && ticket.request && step === steps[index], '见证顺序错误');
    receipt(step, 'read', { verified: true, revision, records: active(), ...facts });
    await checkpoint(step);
    index++;
    ticket = undefined;
  }

  async function checkpoint(step: string) {
    const file = path.join(archive!, step + '-checkpoint.json');
    phase = step + '-checkpoint';
    await expect.poll(() => existsSync(file), { timeout: multi ? 280_000 : 30_000 }).toBe(true);
    check(!lstatSync(file).isSymbolicLink() && same(JSON.parse(readFileSync(file, 'utf8')), { step, batch, verified: true }),
      '独立回读未通过');
    note(phase, { verified: true });
  }

  function guardRead(url: URL, page: Page) {
    const q = url.searchParams;
    const resource = url.pathname;
    const keys = (...known: string[]) => [...q.keys()].every(key => known.includes(key));
    const onlyOwn = (key: string) => active().some(item => item.id === key);
    const ownIds = () => {
      const ids = (q.get('ids') || '').split(',');
      return ids.length <= 2 && new Set(ids).size === ids.length && ids.every(onlyOwn);
    };
    const narrow = () => {
      if (!q.get('keyword') && explicit.get(page) !== resource) q.set('keyword', batch);
      check(q.get('keyword') === batch, '仅允许专属关键词，手工查询必须由页面提交');
    };
    if (resource === catalog + '/page') {
      check(keys('keyword', 'pageNum', 'pageSize') && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), '尺码组首屏范围不符');
      narrow();
    } else if (resource === catalog + '/list') {
      check(keys('keyword'), '关联组请求超出本批');
      narrow();
    } else if (resource === '/admin/product/size/page') {
      check(keys('keyword', 'groupId', 'pageNum', 'pageSize') && q.get('pageNum') === '1' && onlyOwn(q.get('groupId') ?? ''), '禁止读取其他组尺码');
      narrow();
    } else if (resource === pagePath) {
      if (q.has('ids')) {
        check(keys('ids', 'size') && ['1', '150'].includes(q.get('size') ?? '') && ownIds(), '动态值查询不是专属主键');
      } else {
        check(keys('keyword', 'page', 'size') && q.get('page') === '1' && /^[1-9]\d{0,2}$/.test(q.get('size') ?? ''), '工作簿首屏范围不符');
        narrow();
      }
    } else if (resource === workspace + '/references') {
      check(keys('ids', 'view') && ['list', 'detail'].includes(q.get('view') ?? '') && (!q.get('ids') || ownIds()), '引用范围不符');
    } else if (resource === '/admin/support/feedback/page') {
      check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'), '侧栏请求异常');
      q.set('startDate', '2000-01-01');
      q.set('endDate', '2000-01-01');
    } else check(!url.search && (metadata.has(resource) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(resource)
      || active().some(r => resource === catalog + '/' + r.id)), '未授权的只读路径');
  }

  function validateTicket(t: Ticket, request: Request, url: URL, page: Page) {
    const [method, endpoint] = plan[t.step];
    const headers = request.headers();
    check(!blocked && !t.request && t.step === steps[index] && confirmed.has(page) && t.page === page
      && request.method() === method && url.pathname === endpoint && headers.origin === site && ['xhr', 'fetch'].includes(request.resourceType()),
      '操作不属于预定页、主键或步骤');
    if (endpoint === template) {
      check(url.searchParams.size === 2 && url.searchParams.get('template') === 'true'
        && url.searchParams.get('keyword') === batch && active().length === 2 && revision === base + 1 && a.id !== b.id, '下载未按本批筛选');
    } else {
      check(!url.search, '禁止写入额外参数');
      if (endpoint === upload) {
        check(t.file, '导入未就绪');
        checkUpload(request, t.file);
      } else {
        const body = request.postDataJSON();
        check(/^application\/json\b/i.test(headers['content-type'] ?? '') && JSON.stringify(body) === request.postData(), '请求体不规范');
        if (endpoint === layout) checkPublication(body, revision, fieldCode, true);
        else check(t.body && same(t.body, body), '原生请求并非批准的内容');
      }
    }
    t.request = request;
    receipt(t.step, 'sent', { method, path: endpoint, ...(t.file ? { sha256: checksum(t.file) } : {}) });
  }

  async function installGuard() {
    await actor.route('**/*', async route => {
      const request = route.request();
      const method = request.method();
      const url = new URL(request.url());
      const resource = url.pathname;
      let part = 'origin';
      try {
        const page = request.frame().page();
        check(pages.has(page) && request.frame() === page.mainFrame() && [site, api].includes(url.origin)
          && !url.username && !url.password && !request.redirectedFrom(), '非本机或非主框架');
        if (method === 'GET' && url.origin === site && asset.test(resource)) return await route.continue();
        check(url.origin === api && url.searchParams.size === new Set(url.searchParams.keys()).size, '接口来源或参数重复');
        const current = ticket;
        const authorized = current && plan[current.step][1] === resource && current.page === page && (method === plan[current.step][0] || method === 'OPTIONS');
        part = 'read';
        if (method === 'OPTIONS') {
          if (!authorized) guardRead(new URL(url), page);
          return await route.continue();
        }
        if (method === 'GET' && resource !== template) guardRead(url, page);
        else {
          part = 'write-guard';
          check(current && authorized, '未获本步授权');
          validateTicket(current, request, url, page);
        }
        part = 'response';
        const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          check(response.status() === 200, '响应状态异常');
          if (resource !== template) {
            const body = await response.json();
            if (method === 'GET') {
              check(body.code === 0, '读取失败');
              const data = body.data;
              if (resource === '/admin/login') {
                part = 'identity';
                check(typeof data.id === 'string' && (!multi || data.id === '1') && data.administratorFlag === true && data.disabledFlag === false
                  && data.permissionVersion && (!actorId || data.id === actorId), '身份或权限未确认');
                actorId = data.id;
                confirmed.add(page);
              } else if (resource === catalog + '/page' || resource === catalog + '/list' || resource === pagePath) {
                part = 'read-rows';
                const rows = Array.isArray(data) ? data : data.list ?? data.rows;
                check(Array.isArray(rows) && rows.length <= 2 && rows.every(row =>
                  active().some(r => r.id === row.id && r.code === row.code)), '返回了非本批记录');
              } else if (resource === '/admin/product/size/page') {
                check(Number(data.total) === 0 && !data.list.length, '新建尺码组不应有尺码');
              }
            } else if (resource === catalog && body.code === 0) {
              // 将真实返回的主键绑定到当前创建票据，页面收到响应后才允许原生详情回读。
              const row = current?.step === 'create-a' ? a : b;
              check(!row.id && typeof body.data === 'string' && /^[1-9]\d{15,18}$/.test(body.data)
                && !active().some(r => r.id === body.data), '新建主键无效或冲突');
              row.id = body.data;
            }
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch {
        blocked = true;
        note('deny', { phase, part, method, route: url.origin === api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(resource)
          ? resource.replace(/\d{6,}/g, ':id') : 'other' });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
  }

  async function submit(t: Ticket, action: Locator) {
    ready();
    check(t.step === steps[index] && confirmed.has(t.page) && process.env.DI_ROLE_APPLY === batch, '执行顺序错误');
    phase = t.step + '-submit';
    note(phase, { request: t.body, file: t.file && checksum(t.file), revision, records: active() });
    ticket = t;
    const [res] = await Promise.all([t.page.waitForResponse(r => r.request() === t.request, { timeout: 35_000 }), action.click()]);
    const status = res.status();
    check(status === 200 && !blocked, '请求状态未确认');
    if (plan[t.step][1] === template) {
      check(res.headers()['content-disposition']?.includes('.xlsx'), '非原生维护模板响应');
      const file = await res.body();
      receipt(t.step, 'ack', { status, code: 0, sha256: checksum(file), bytes: file.length });
      return file;
    }
    const result = await res.json();
    receipt(t.step, 'ack', { status, code: result.code });
    phase = t.step + '-verify';
    if (t.step === 'stale' || t.step === 'invalid' || t.step === 'duplicate')
      check(result.code === 30001 && result.msg === errors[t.step], '未按预期拒绝后行错误');
    else {
      check(result.code === 0, '业务处理未成功');
      if (t.step === 'advance') check(result.data === 1, '单行更新数不符');
      if (t.file) check(result.data === 2, '整批更新数不符');
    }
  }

  async function enter(page: Page, expectedRevision: number) {
    phase = 'catalog-open-' + expectedRevision;
    await page.goto('about:blank');
    confirmed.delete(page);
    const [, publication] = await Promise.all([
      waitGet(page, '/admin/login'), waitGet(page, schema), waitGet(page, catalog + '/page'),
      page.goto(site + '/#/business/product/size-group/list', { waitUntil: 'domcontentloaded' }),
    ]);
    check(confirmed.has(page) && publication.revision === expectedRevision &&
      publication.fields.length === Number(expectedRevision === base + 1), '运行时布局或管理员不符');
    if (expectedRevision === base + 1) {
      const entry = publication.fields[0];
      check(entry.field.code === fieldCode && entry.field.name === field.name && entry.edit && entry.create, '本批字段不可维护');
      if (multi) {
        check(entry.field.kind === 'USERS' && Array.isArray(entry.options), '缺少可编辑人员多选');
        for (const [i, id] of [members.userA, members.userB].entries()) {
          const matches = entry.options.filter((o: { label: string }) => o.label === labels[i]);
          check(matches.length === 1 && matches[0].id === id && /^[1-9]\d{15,18}$/.test(id), '姓名不唯一或归属不符');
        }
        check(!entry.options.some((o: { label: string }) => o.label === batch + '-NONE'), '反例名称已存在');
      }
    }
    await inspectCatalog(page);
  }

  async function inspectCatalog(page: Page) {
    const main = catalogRoot(page);
    const form = main.locator('.query-form').filter({ has: page.getByPlaceholder('组编码 / 名称') });
    const input = form.getByPlaceholder('组编码 / 名称');
    await input.fill(batch);
    explicit.set(page, catalog + '/page');
    try {
      const [data] = await Promise.all([waitGet(page, catalog + '/page', url => url.searchParams.get('keyword') === batch),
        button(form, '查询').click()]);
      check(Number(data.total) === active().length && data.list.length === active().length &&
        active().every(r => data.list.some((row: any) => sameView(r, row))), '档案回读数量、编码、状态或版本不符');
      for (const r of active()) {
        const row = main.locator('tr.ant-table-row:visible[data-row-key="' + r.id + '"]');
        await expect(row).toContainText(r.code);
        await expect(row).toContainText(r.disabled ? '停用' : '启用');
      }
    } finally { explicit.delete(page); }
  }

  async function create(r: RecordState) {
    const step = r === a ? 'create-a' : 'create-b';
    phase = step + '-form';
    await button(catalogRoot(p), '新建').click();
    const form = p.locator('.record-panel:visible').filter({ has: p.getByPlaceholder('留空自动生成，也可输入旧编码') });
    await form.getByPlaceholder('留空自动生成，也可输入旧编码').fill(r.code);
    await form.locator('.ant-form-item').filter({ has: p.locator('label').filter({ hasText: /^尺码组名称$/ }) })
      .locator('input.ant-input').fill(r.code);
    const [response] = await Promise.all([
      p.waitForResponse(res => res.request().method() === 'GET' && !!r.id && pathOf(res) === catalog + '/' + r.id,
        { timeout: 35_000 }),
      submit({ step, page: p, body: { code: r.code, name: r.code } }, form.locator('[data-design-button="保存"]')),
    ]);
    check(sameView(r, (await response.json()).data), '新建后独立详情不符');
    const panel = p.locator('.record-panel:visible').filter({ has: p.locator('[data-design-button="保存"]') });
    await expect(panel).toHaveCount(1);
    await button(panel, '取消').click();
    await panel.waitFor({ state: 'hidden' });
    await inspectCatalog(p);
    if (r === b) check(BigInt(a.id) < BigInt(b.id), '后行不是较大主键');
    await verified(step);
  }

  async function design(removing: boolean) {
    const step = removing ? 'unpublish' : 'publish';
    phase = step + '-editor';
    const tools = catalogRoot(p).locator('.company-tools:visible');
    const [first] = await Promise.all([waitGet(p, layout), button(tools, '尺码组 · 公司页面设计').click()]);
    checkPublication(first.page, revision, fieldCode);
    const [fresh] = await Promise.all([waitGet(p, layout), button(tools, '字段管理').click()]);
    checkPublication(fresh.page, revision, fieldCode);
    const modal = p.locator('.ant-drawer-content:visible').filter({ has: p.getByText('编辑页面', { exact: true }) });
    if (removing) {
      check(records.every(r => r.disabled && !r.value), '回收前必须停用且清空两组');
      await expect(modal.getByPlaceholder('例如 IP')).toHaveValue(field.name);
      await button(modal, '删除字段').click();
      const confirm = p.locator('.ant-modal-confirm:visible');
      await expect(confirm).toContainText(field.name);
      await button(confirm, '确认删除').click();
      await expect(modal).toContainText('待删除 1 项');
    } else {
      await button(modal, '新增字段').click();
      await modal.getByPlaceholder('例如 IP').fill(field.name);
      if (multi) {
        await modal.locator('.design-form .ant-radio-wrapper').filter({ hasText: '人员多选' }).click();
        await expect(modal.locator('.design-form .ant-radio-wrapper-checked')).toHaveText('人员多选');
      }
    }
    const [result] = await Promise.all([waitGet(p, layout), submit({ step, page: p }, button(modal, '发布页面'))]);
    revision++;
    checkPublication(result.page, revision, fieldCode);
    if (!removing) fieldCode = result.page.fields[0].code;
    await expect(button(modal, '发布页面')).toBeEnabled();
    await enter(p, revision);
    await verified(step, { fields: removing ? [] : [field], emptyAppearance: true });
  }

  function checkEntry(r: RecordState, row: any) {
    check(row?.id === r.id && row.version === r.version && row.code === r.code && row.label === r.code && row.editable === true
      && same(row.extensions ?? {}, r.value ? { [fieldCode]: multi ? (r === a ? [members.userA, members.userB] : [members.userB]) : [r.value] } : {}), '维护行主键、版本、原值或可写状态不符');
  }

  async function inspectWorkbook(page: Page) {
    const panel = drawer(page);
    const search = panel.getByPlaceholder('编码、名称或记录主键');
    await search.fill(batch);
    explicit.set(page, pagePath);
    try {
      const [data] = await Promise.all([waitGet(page, pagePath, url => url.searchParams.get('keyword') === batch),
        button(panel.locator('form').filter({ has: page.getByPlaceholder('编码、名称或记录主键') }), '查询').click()]);
      check(Number(data.total) === 2 && data.rows.length === 2 && await search.inputValue() === batch, '维护表未精确命中两条');
      await expect(panel.locator('tbody tr.ant-table-row:visible')).toHaveCount(2);
      for (const r of records) {
        checkEntry(r, data.rows.find((row: any) => row.id === r.id));
        const line = panel.locator('tr.ant-table-row:visible[data-row-key="' + r.id + '"]');
        await expect(line).toContainText(r.code);
        if (multi) {
          const visible = names(r);
          await expect(line).toContainText(visible.join('、') || '—');
          for (const label of labels.filter(l => !visible.includes(l))) await expect(line).not.toContainText(label);
        } else await expect(line).toContainText(r.value || '—');
        await expect(button(line, '编辑')).toBeEnabled();
      }
      await expect(button(panel, '下载维护模板')).toBeEnabled();
    } finally { explicit.delete(page); }
  }

  async function openWorkbook(page: Page) {
    phase = page === p ? 'workspace' : 'workspace-second';
    const bar = catalogRoot(page).locator('.company-tools:visible');
    await Promise.all([waitGet(page, pagePath, url => !url.searchParams.has('ids')), button(bar, '动态字段').click()]);
    await inspectWorkbook(page);
  }

  async function download(step: 'download' | 'download-commit' | 'download-clear') {
    await inspectWorkbook(p);
    const panel = drawer(p);
    check(BigInt(a.id) < BigInt(b.id) && await panel.getByPlaceholder('编码、名称或记录主键').inputValue() === batch,
      '导出条件已改变');
    const [raw, event] = await Promise.all([
      submit({ step, page: p }, button(panel, '下载维护模板')),
      p.waitForEvent('download', { timeout: 30_000 }),
    ]);
    // 管理上下文禁止下载落盘，只从该次已核验的浏览器响应取工作簿。
    check(raw && event.suggestedFilename().endsWith('.xlsx'), '未观察到原生维护模板下载');
    const target = step === 'download-clear' ? ['#清空', '#清空']
      : !multi ? [a.code + '2', b.code + '2'] : [labels.join('\n'), step === 'download' ? batch + '-NONE' : labels[1]];
    const original = multi ? records.map(r => ({ ...r, value: names(r).join('\n') })) : records;
    const file = prepare(field, revision, raw, original, fieldCode, target);
    const duplicate = multi && step === 'download' ? prepare(field, revision, raw, original, fieldCode,
      [target[0], labels[1] + '\n' + labels[1]]) : undefined;
    await verified(step, { keyword: batch, total: 2, matched: true, exactHeader: true, orderedKeys: [a.id, b.id],
      original: checksum(raw), prepared: checksum(file), duplicate: duplicate && checksum(duplicate),
      target: multi ? (step === 'download-clear' ? target : ['AB', duplicate ? 'missing' : 'B']) : target });
    return { file, duplicate };
  }

  async function advance() {
    const second = await actor.newPage();
    pages.add(second);
    await enter(second, 1);
    await openWorkbook(second);
    const row = drawer(second).locator('tr.ant-table-row:visible[data-row-key="' + b.id + '"]');
    await button(row, '编辑').click();
    const edit = second.locator('.ant-drawer-content:visible').filter({ has: second.getByText('保存修改', { exact: true }) });
    await expect(edit.locator('.ant-drawer-title')).toContainText(b.code);
    const input = edit.locator('.ant-form-item').filter({ hasText: field.name }).locator('input.ant-input');
    await expect(input).toHaveValue('');
    const next = b.code + '1';
    await input.fill(next);
    const body = { id: b.id, version: 0, revision: 1, values: { [fieldCode]: [next] } };
    const [read] = await Promise.all([
      waitGet(second, pagePath, u => u.searchParams.get('ids') === b.id && u.searchParams.get('size') === '1'),
      submit({ step: 'advance', page: second, body }, button(edit, '保存修改')),
    ]);
    b.value = next;
    b.version = 1;
    check(read.rows.length === 1, '第二页回读不是一条');
    checkEntry(b, read.rows[0]);
    await expect(button(edit, '保存修改')).toBeDisabled();
    await button(edit, '关闭').click();
    await edit.waitFor({ state: 'hidden' });
    await inspectWorkbook(second);
    await verified('advance', { tab: 2, originalTemplateVersion: 0 });
    await second.close();
    await p.bringToFront();
  }

  async function importFile(step: keyof typeof errors | 'commit' | 'clear', file: Buffer) {
    const panel = drawer(p);
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), button(panel, '导入更新').click()]);
    await chooser.setFiles({ name: filename, mimeType: mime, buffer: file });
    const dialog = p.locator('.ant-modal-confirm:visible');
    await expect(dialog).toContainText('确认更新动态字段');
    await expect(dialog).toContainText(filename);
    await submit({ step, page: p, file }, button(dialog, '确认导入'));
    if (step !== 'commit' && step !== 'clear') {
      await expect(p.locator('.ant-message:visible').filter({ hasText: errors[step] }).first()).toBeVisible();
      // 失败确认框可能保留，取消并离开原文档，绝不再次点击确认导入。
      if (await dialog.count()) {
        const cancel = button(dialog, '取消');
        if (await cancel.count()) await cancel.click();
      }
    } else {
      await expect(p.locator('.ant-message:visible').filter({ hasText: '已更新 2 条记录' }).first()).toBeVisible();
      await dialog.waitFor({ state: 'hidden' });
      for (const r of records) {
        r.version++;
        r.value = step === 'clear' ? '' : !multi ? r.code + '2' : r === a ? 'AB' : 'B';
      }
    }
    // 与导入页面的本地状态隔离，回查两条原生列表和工作簿，不依赖页面缓存。
    await enter(p, base + 1);
    await openWorkbook(p);
    await verified(step, step !== 'commit' && step !== 'clear' ? { rolledBack: true, message: errors[step], staleKey: b.id,
      submittedVersions: [0, 0], actualVersions: [a.version, b.version], firstKeyUnchanged: true } : { updated: 2 });
  }

  async function disable(r: RecordState) {
    const step = r === a ? 'disable-a' : 'disable-b';
    phase = step + '-select';
    await enter(p, base + 1);
    const main = catalogRoot(p);
    const row = main.locator('tr.ant-table-row:visible[data-row-key="' + r.id + '"]');
    const box = row.locator('.ant-checkbox-input');
    if (!await box.isChecked()) await box.locator('xpath=ancestor::label[1]').click();
    await expect(main.locator('tbody .ant-checkbox-input:checked')).toHaveCount(1);
    await button(main, '停用').click();
    const dialog = p.locator('.ant-modal-confirm:visible');
    await expect(dialog).toContainText('确认停用 1 条记录');
    await expect(dialog).toContainText(r.code);
    await submit({ step, page: p, body: { id: r.id, version: r.version, disabledFlag: true } }, button(dialog, '停用'));
    await dialog.waitFor({ state: 'hidden' });
    r.disabled = true;
    r.version++;
    await inspectCatalog(p);
    await verified(step);
  }

  try {
    await installGuard();
    await enter(p, base);
    const staff = multi ? await createWorkbookMembers(actor, members, async (step, event, facts) => {
      ready();
      receipt(step, event, { ...facts, revision });
      if (event === 'read') await checkpoint(step);
    }) : undefined;
    if (staff) {
      note('member-preflight', await staff.preflight());
      if (preflight) {
        await staff.close();
        return;
      }
    }
    ready();
    check(!existsSync(path.join(run, 'create-a-sent.json')), '禁止重放历史目录');
    mkdirSync(run, { recursive: true });
    mkdirSync(archive);
    note('preflight', { expected: '两条全新组，空布局，移除仅本批创建的空字段', codes: [a.code, b.code], field });
    if (staff) {
      for (const key of ['create-role', 'create-first', 'create-second']) await staff.step(key);
      await p.bringToFront();
    }
    await create(a);
    await create(b);
    await design(false);
    await openWorkbook(p);
    const initial = await download('download');
    if (multi) {
      check(initial.duplicate, '重复选项反例未准备');
      await importFile('invalid', initial.file);
      await importFile('duplicate', initial.duplicate);
    } else {
      await advance();
      await importFile('stale', initial.file);
    }
    await importFile('commit', (await download('download-commit')).file);
    await importFile('clear', (await download('download-clear')).file);
    await disable(a);
    await disable(b);
    await design(true);
    ready();
    if (staff) {
      for (const key of ['retire-second', 'retire-first', 'unbind-first']) await staff.step(key);
      await staff.close();
    }
    check(index === 13 && revision === base + 2 && a.version === 3 && b.version === (multi ? 3 : 4) && records.every(r => r.disabled && !r.value),
      '最终状态不符');
    note('final', { records, fieldCode, revision, committed: 2, cleared: 2, disabled: 2, checkpoints: index + (staff ? 6 : 0) });
  } catch (e) {
    const reason = e instanceof Error && /^组员核验未通过 [a-z\u4e00-\u9fff-]+，请核对回执 [0-9,]+$/.test(e.message)
      ? e.message : e instanceof Error && /^[\u4e00-\u9fff，、。]+$/.test(e.message) ? e.message : '请复核最近一笔回执';
    const lines = e instanceof Error ? [...(e.stack ?? '').matchAll(/(?:workbook-members|workbook-rollback\.spec)\.ts:(\d+)/g)].map(m => m[1]).slice(0, 4) : [];
    throw Error('工作簿验收停止，禁止重发。阶段 ' + phase + '，' + reason + '，行 ' + lines.join(','));
  } finally {
    note('close', { index, phase, blocked, pending: ticket?.step, sent: !!ticket?.request, revision, fieldCode, records: active() });
    await actor.close();
  }
}
