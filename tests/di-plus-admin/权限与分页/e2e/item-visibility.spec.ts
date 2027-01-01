import { test, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, api, site } from './context';

const item = { id: '2138209282452094977', code: 'DEMO-R1230-IT', field: 'ext_2138211587129868289',
  label: 'DEMO款号核对1230', value: 'DEMO-IT-1230' };
const axes = [
  { source: 'productSize', group: 'sizes', key: 'sizeId', label: 'DEMO尺码核对1230', id: '2138203281405509634',
    row: '2138209283416784898', field: 'ext_2138202614418898945', value: 'DEMO-SZ-1230' },
  { source: 'productColor', group: 'colors', key: 'colorId', label: 'DEMO颜色核对1230', id: '2138203333456822274',
    row: '2138209282917662721', field: 'ext_2138202663244791809', value: 'DEMO-CO-1230' },
] as const;
const entry = '/admin/product/item';
const detail = entry + '/' + item.id;
const list = entry + '/page';
const allowed = new Set([
  '/admin/product/style/options','/admin/product/color/options','/admin/product/size-group/options',
  '/admin/pageFields/sampleQuote/extensions', '/admin/product/category/list',
  '/admin/login', '/admin/login/permission-version', '/admin/support/message/unread-count',
  '/admin/support/dict/data/list', '/admin/support/tableColumn/30008', '/admin/support/tableColumn/31606',
  '/admin/support/tableColumn/31607', '/admin/system/pageDesign/productItem', entry + '/extensions',
  '/admin/pageFields/productItem/extensions', '/admin/product/category/tree',
]);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('演练读请求或页面条件与预期不符');
}

async function present(node: Locator) {
  await node.waitFor({state: 'visible'});
  await node.scrollIntoViewIfNeeded();
  check(await node.evaluate(el => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!top && (top === el || el.contains(top));
  }));
}

test('DI-VIS 款号原单、款码、款色三个非空演练字段的只读展示', async ({ browser }, info) => {
  check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR);
  const width = Number(process.env.DI_WIDTH ?? 1366);
  check([1366,1024,390].includes(width));
  const out = scenarioRunDir(path.resolve(__dirname,'..'));
  const notes: object[] = [];
  function note(stepId: string, data: object) {
    const record = { stepId, account: '原开发库测试管理员', at: new Date().toISOString(), width, ...data };
    notes.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  }
  const ctx = await admin(browser,width);
  const page = await ctx.newPage();
  const denied = new Set<string>();
  const projected = new Set<string>();
  let stage = 'open', bad = false, explicit = false, opened = false, authenticated = false;
  let firstReads = 0, searches = 0, lastVersion: number | undefined;
  let attempts = 0;
  try {
    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      const p = url.pathname;
      const q = url.searchParams;
      const axis = axes.find(a => p === '/admin/pageFields/' + a.source + '/references');
      try {
        check([site,api].includes(url.origin) && !url.username && !url.password && !req.redirectedFrom()
          && req.frame() === page.mainFrame());
        if (method === 'GET' && url.origin === site &&
          /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p)) {
          return await route.continue();
        }
        if (!['GET','OPTIONS'].includes(method)) attempts++;
        check(url.origin === api && ['GET','OPTIONS'].includes(method) && q.size === new Set(q.keys()).size);
        const direct = explicit;
        let limited = false;
        if (p === list) {
          check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''));
          if (!direct && !q.get('keyword')) {
            q.set('keyword',item.code);
            limited = true;
          }
          check(q.get('keyword') === item.code);
        } else if (p === detail) check(opened && !url.search);
        else if (axis) {
          check(['list','detail'].includes(q.get('view') ?? '') && (!q.get('ids') || q.get('ids') === axis.id));
          check([...q.keys()].every(k => k === 'view' || k === 'ids'));
        } else if (p === '/admin/support/feedback/page') {
          check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'));
          q.set('startDate','2000-01-01');
          q.set('endDate','2000-01-01');
        } else {
          check(!url.search && (allowed.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
        }
        const res = await route.fetch({url:url.href, maxRedirects:0, maxRetries:0, timeout:25000});
        try {
          check(res.ok());
          if (method === 'GET') {
            const body = await res.json();
            check(body.code === 0);
            const data = body.data;
            if (p === '/admin/login') {
              check(data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion);
              authenticated = true;
            }
            if (p === list) {
              check(Array.isArray(data.list) && data.list.length <= 1 && Number(data.total) === data.list.length);
              const row = data.list[0];
              if (row) check(row.id === item.id && row.code === item.code && row.version === 5);
              if (limited) firstReads++;
              if (direct) {
                check(row && !limited);
                lastVersion = row.version;
                searches++;
                const value = row.extensions?.[item.field];
                check(Array.isArray(value) && value.length === 1 && value[0] === item.value);
                note('list-response',{status:res.status(), code:0, total:1, version:lastVersion,
                  fieldMatch:true});
              }
            }
            if (p === detail) {
              const values = data.extensions?.[item.field];
              check(data.id === item.id && data.code === item.code && data.version === lastVersion &&
                Array.isArray(values) && values.length === 1 && values[0] === item.value);
              note('detail-response',{status:res.status(), code:0, sameItem:true, version:data.version, field:item.field, value:item.value});
              for (const a of axes) {
                const group=data[a.group];
                check(group.length === 1 && group[0].id === a.row && group[0][a.key] === a.id);
              }
            }
            if (axis && q.get('ids')) {
              check(data.rows.length === 1 && data.rows[0].id === axis.id && data.rows[0].values[axis.field] === axis.value);
              check(data.columns.some((col: {code:string;label:string}) => col.code === axis.field && col.label === axis.label));
              projected.add(axis.source);
            }
          }
          await route.fulfill({response:res});
        } finally { await res.dispose(); }
      } catch {
        if (!page.isClosed()) {
          bad=true;
          denied.add(method+' '+(url.origin === api && /^\/admin\/[A-Za-z0-9/-]+$/.test(p) ? p.replace(/\d+/g,'#') : 'resource'));
        }
        await route.abort().catch(()=>{});
      }
    });
    note('before',{keyword:item.code, expected:'精确命中演练款，以标准主键读取色码扩展', autoLimit:'首屏自动补演练款号，侧栏仅2000-01-01'});
    await page.goto(site+'/#/business/product/item/list',{waitUntil:'domcontentloaded'});
    const form = page.locator('.query-form:visible').filter({has:page.getByPlaceholder('款号 / 款名',{exact:true})});
    const input = form.getByPlaceholder('款号 / 款名',{exact:true});
    await input.waitFor({timeout:32000});
    for (let i=0;i<100 && !bad && !firstReads;i++) await page.waitForTimeout(100);
    await page.waitForLoadState('networkidle',{timeout:16000});
    note('ready',{authenticated,firstReads,denied:[...denied]});
    check(authenticated && !bad);
    stage='search';
    const submit = form.locator('button:visible').filter({hasText:/^\s*查\s*询\s*$/});
    note('search-input',{buttons:await submit.count(), inputs:await input.count()});
    await input.fill(item.code);
    check(await input.inputValue()===item.code);
    stage='submit';
    explicit=true;
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===list && r.request().method()==='GET'),
      submit.click()]);
    explicit=false;
    check(!bad && searches===1);
    const row = page.locator('tr.ant-table-row:visible[data-row-key="'+item.id+'"]');
    await row.waitFor();
    check(await row.count()===1);
    const listValue=row.getByText(item.value,{exact:true});
    note('list-ui',{valueVisible:await listValue.isVisible(), exactKey:true});
    await present(listValue);
    stage='detail';
    opened=true;
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===detail && r.request().method()==='GET'),
      row.getByText(item.code,{exact:true}).first().dblclick()]);
    const editor = page.locator('.record-panel:visible .item-editor:visible');
    await editor.waitFor();
    const original = editor.locator('[data-design-field="'+item.field+'"]:visible input.ant-input:visible');
    await present(original);
    check(await original.inputValue() === item.value);
    check((await editor.innerText()).includes(item.label));
    note('detail-ui',{label:item.label, value:item.value, visible:true, scrolled:true});
    stage='axes';
    await editor.locator('.item-tabs [role=tab]:visible').filter({hasText:'款色与款码'}).first().click();
    for (const a of axes) {
      stage = a.group;
      const grid=editor.locator('.variant-detail [data-change-field="'+a.group+'"]:visible');
      const header=grid.locator('th:visible').filter({hasText:a.label});
      await header.waitFor();
      const col=await header.evaluate(el=>(el as HTMLTableCellElement).cellIndex);
      const cell=grid.locator('tr.ant-table-row:visible[data-row-key="'+a.row+'"] td').nth(col);
      await present(cell);
      check((await cell.innerText()).trim()===a.value && projected.has(a.source) &&
        !(await cell.locator('input,textarea,select,[contenteditable=true]').count()));
      note('axis-'+a.group,{label:a.label,value:a.value,standardKeyMatch:true,localKeyMatch:true,visible:true,readOnly:true});
    }
    check(!bad && !attempts);
    stage='complete';
  } catch {
    throw Error('开发站只读对照未通过，阶段 '+stage);
  } finally {
    await page.close().catch(()=>{bad=true;});
    await ctx.close().catch(()=>{bad=true;});
    note('end',{stage,denied:[...denied],attempts,firstReads,searches,projected:[...projected]});
    writeFileSync(path.join(out,'item-visibility.json'),JSON.stringify(notes),{flag:'wx'});
    check(!bad);
  }
});
