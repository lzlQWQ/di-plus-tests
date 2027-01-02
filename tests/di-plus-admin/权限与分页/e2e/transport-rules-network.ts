import type { BrowserContext, Request, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';
import { transportBatch as batch, type TransportIO, type TransportState, type TransportStep } from './transport-rules-pages';

type Witness = (step: string, phase: 'sent' | 'ack', facts: Record<string, unknown>) => Promise<void>;
type Intent = Parameters<TransportIO['write']>[1];
type Result = Awaited<ReturnType<TransportIO['write']>>;
type Ticket = {intent: Intent; sent?: Request; result?: Result; fail?: () => void};
const root = '/admin/basic/transport', fields = '/admin/pageFields/basicTransport';
const list = root + '/page', rows = fields + '/page', template = fields + '/export';
const login = '/admin/login', version = login + '/permission-version', feedback = '/admin/support/feedback/page';
const shared = new Set([login, version, '/admin/support/message/unread-count', '/admin/support/dict/data/list',
  '/admin/support/tableColumn/30021', root + '/extensions', fields + '/extensions']);
const local = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fresh = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{15,18}$/.test(s) && BigInt(s) < 9223372036854775808n;
const digest = (v: Buffer | string) => createHash('sha256').update(v).digest('hex').toUpperCase();
const reject = (s: string) => ['reject-text', 'reject-min', 'reject-max'].includes(s);
const workbook = (s: string) => reject(s) || ['lower', 'upper', 'clear'].includes(s);
const issue = (e: any) => /^dv-[a-z-]+$/.test(e?.issue || '') ? e.issue as string : 'dv-network';
function check(ok: unknown, code: string): asserts ok {
  if (!ok) throw Object.assign(Error('运输方式业务范围或响应不符'), {issue: code});
}

function upload(req: Request, file: Buffer, step: string) {
  check(Buffer.isBuffer(file) && file.length > 500 && file.length < 524288, 'dv-book');
  const type = req.headers()['content-type'] ?? '';
  const boundary = /^multipart\/form-data;\s*boundary=([0-9A-Za-z-]{12,96})$/i.exec(type)?.[1];
  check(boundary, 'dv-boundary');
  const start = '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + batch + '-' + step + '.xlsx"\r\nContent-Type: ' + mime + '\r\n\r\n';
  const end = '\r\n--' + boundary + '--\r\n';
  check(req.postDataBuffer()?.equals(Buffer.concat([Buffer.from(start), file, Buffer.from(end)])), 'dv-book-body');
}

// 原生页面加载时仅把无筛选的首屏收窄到这条演练资料。维护模板必须来自页面实际输入的精确关键字。
export async function transportNetwork(ctx: BrowserContext, start: TransportState, witness: Witness) {
  check(!ctx.pages().length && process.env.BASE_URL === site && batch === 'DEMO-DV-0102A', 'dv-context');
  const page = await ctx.newPage();
  let state = {...start};
  let active = 0, last = Date.now(), identity = '', session = '', failed = '', closed = false;
  let stage = 'preflight', ticket: Ticket | undefined, used = false, lists = 0, schemas = 0;
  let exporting = false, downloaded = false, picker = false, picked = false, exportedAt = '';
  const extra = () => {failed ||= 'dv-extra';};
  function clean() {
    check(!closed && !failed && !page.isClosed() && ctx.pages().length === 1 && ctx.pages()[0] === page, failed || 'dv-page');
  }
  function approved() {
    clean();
    check(identity && session && schemas && lists && process.env.DI_DV_BATCH === batch &&
      process.env.DI_DV_APPLY === batch && process.env.DI_DV_WAIT_CHECKPOINT === '1' &&
      !process.env.DI_DV_PREFLIGHT && process.env.QA_DI_REF_DEV === 'verified-original-di-plus', 'dv-apply');
  }
  function narrow(url: URL) {
    const p = url.pathname, q = url.searchParams;
    check(q.size === new Set(q.keys()).size, 'dv-parameters');
    if (!q.size && (shared.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p) ||
        (fresh(state.id) && p === root + '/' + state.id))) return;
    if (p === feedback) {
      check(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), 'dv-feedback');
      q.set('startDate','2000-01-01');
      q.set('endDate','2000-01-01');
      return;
    }
    if (p === fields + '/references') {
      check(['list','detail'].includes(q.get('view') ?? '') && q.size === 1 + Number(q.has('ids')) &&
        (!q.has('ids') || fresh(state.id) && q.get('ids') === state.id), 'dv-reference');
      return;
    }
    if (p === template) {
      approved();
      check(workbook(stage) && exporting && !exportedAt && !used && !ticket && fresh(state.id) &&
        state.revision === 1 && !state.disabled && q.size === 2 && q.get('keyword') === batch &&
        q.get('template') === 'true', 'dv-template');
      return;
    }
    if (p === rows && q.has('ids')) {
      check(q.size === 2 && fresh(state.id) && q.get('ids') === state.id &&
        ['1','150'].includes(q.get('size') ?? ''), 'dv-key');
      return;
    }
    const [num, size] = p === list ? ['pageNum', 'pageSize'] : ['page', 'size'];
    check([list, rows].includes(p) && q.get(num) === '1' && /^[1-9]\d{0,2}$/.test(q.get(size) ?? '') &&
      [...q.keys()].every(k => [num, size, 'keyword'].includes(k)) &&
      (!q.get('keyword') || q.get('keyword') === batch), 'dv-query');
    if (!q.get('keyword')) q.set('keyword', batch);
  }
  function inspect(p: string, data: any) {
    if (p === login) {
      check(data?.id === '1' && data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion &&
        (!identity || identity === String(data.permissionVersion)), 'dv-identity');
      identity = String(data.permissionVersion);
    } else if (p === version) {
      check(!identity || identity === String(data), 'dv-version');
    } else if (p === feedback) {
      check(Number(data.total) === 0 && same(data.list, []), 'dv-feedback-rows');
    } else if (p === fields + '/extensions' || p === root + '/extensions') {
      const codes = state.revision === 1 ? [state.textCode, state.numberCode] : [];
      check(data.revision === state.revision && same(data.fields.map((f: any) => f.field.code), codes), 'dv-layout');
      schemas++;
    } else if (p === fields + '/references') {
      check(Array.isArray(data.rows) && data.rows.length <= 1 && data.rows.every((x: any) => x.id === state.id), 'dv-owner');
    } else if (p === list || p === rows) {
      const items = p === list ? data.list : data.rows;
      check(Array.isArray(items) && Number(data.total) === items.length && items.length === Number(!!state.id), 'dv-count');
      if (items.length) {
        const row = items[0];
        check(row.id === state.id && row.version === state.version, 'dv-record');
        if (p === rows) {
          const values = state.text ? {[state.textCode]: [state.text], [state.numberCode]: [state.number]} : {};
          check(row.label === batch && same(row.extensions ?? {}, values), 'dv-values');
        } else check(row.name === batch && row.disabledFlag === state.disabled, 'dv-name');
      }
      if (p === list) lists++;
    } else if (p === root + '/' + state.id) {
      check(data.id === state.id && data.version === state.version && data.name === batch &&
        data.disabledFlag === state.disabled, 'dv-owner-detail');
    }
  }

  function intent(step: string, expected: Intent) {
    approved();
    const {method, path, body, file, expectedCode} = expected;
    check(step === stage && expectedCode === (reject(step) ? 30001 : 0) && !used && !ticket, 'dv-sequence');
    if (stage === 'create') {
      check(!state.id && state.version === -1 && state.revision === 0 && !state.disabled &&
        method === 'POST' && path === root && !file && same(body, {name: batch}), 'dv-create');
    } else {
      check(fresh(state.id) && state.revision === 1 && !state.disabled, 'dv-live');
      if (stage === 'disable') {
        check(!file && state.version === 3 && !state.text && !state.number && method === 'PUT' &&
          path === root + '/disabled' && same(body,{id:state.id,version:3,disabledFlag:true}), 'dv-disable');
      } else {
        const prior = stage === 'clear' ? 2 : stage === 'upper' ? 1 : 0;
        check(workbook(stage) && state.version === prior && !body && !!file && method === 'POST' &&
          path === fields + '/import' && downloaded && exportedAt && picked && !exporting && !picker, 'dv-import');
      }
    }
  }

  function advance(result: Result) {
    if (stage === 'create') {
      check(fresh(result.data), 'dv-created');
      state = {...state, id: result.data, version: 0};
    } else if (stage === 'disable') {
      check(result.data == null, 'dv-disabled');
      state = {...state, version: 4, disabled:true};
    } else if (reject(stage)) {
      check(result.data == null && !!result.msg, 'dv-rejection');
    } else {
      check(result.data === 1, 'dv-imported');
      const [text, number] = stage === 'lower' ? ['KH-0023','1'] : stage === 'upper' ? ['KH-0024','10'] : ['',''];
      state = {...state, text, number, version:state.version+1};
    }
  }

  async function guard(route: Route) {
    const req = route.request(), method = req.method(), url = new URL(req.url()), p = url.pathname;
    let tracked = false;
    try {
      clean();
      check(!url.username && !url.password && !url.hash && !req.redirectedFrom() && req.frame() === page.mainFrame(), 'dv-source');
      if (method === 'GET' && url.origin === site && local.test(p) && !req.postDataBuffer()) return await route.continue();
      check(url.origin === api, 'dv-api');
      if (method === 'OPTIONS') {
        const verb = req.headers()['access-control-request-method'];
        check(!req.postDataBuffer(), 'dv-cors');
        if (ticket && ticket.intent.path === p && !url.search) {
          approved();
          check(!ticket.sent && !used && verb === ticket.intent.method, 'dv-cors-write');
        } else {
          check(verb === 'GET', 'dv-cors-read');
          narrow(url);
        }
        return await route.continue({url:url.href});
      }
      tracked = true;
      active++;
      const headers = await req.allHeaders();
      check(['fetch','xhr'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)) &&
        /^Bearer [^\s,]+$/.test(headers.authorization || ''), 'dv-headers');
      const stamp = digest(headers.authorization);
      check(!session || session === stamp, 'dv-session');
      session = stamp;
      const slot = ticket;
      if (method === 'GET') {
        check(!req.postDataBuffer(), 'dv-read');
        narrow(url);
        if (p === template) exportedAt = new Date().toISOString();
      } else {
        approved();
        check(slot && !slot.sent && !used && !url.search && headers.origin === site &&
          page.url() === site + '/#/business/basic/transport/list' &&
          method === slot.intent.method && p === slot.intent.path, 'dv-ticket');
        const {body, file} = slot.intent;
        if (file) upload(req, file, stage);
        else {
          const actual = req.postDataJSON();
          check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] ?? '') &&
            same(actual, body) && req.postData() === JSON.stringify(actual), 'dv-payload');
        }
        used = true;
        slot.sent = req;
        await witness(stage, 'sent', {method, path:p, ...(file ? {exportedAt, sha256:digest(file)} : {})});
      }
      clean();
      const response = await route.fetch({url:url.href, maxRetries:0, maxRedirects:0, timeout:30_000});
      try {
        const status = response.status();
        check(status === 200 && response.url() === url.href, 'dv-http');
        if (p === template) {
          const h = response.headers();
          check([mime, 'application/octet-stream'].includes((h['content-type'] ?? '').split(';')[0]) &&
            !!h['content-disposition'], 'dv-download');
        } else {
          const {code, data, msg} = await response.json();
          if (method === 'GET') {
            check(code === 0, 'dv-receipt');
            inspect(p, data);
          } else {
            check(slot && slot === ticket && slot.sent === req && code === slot.intent.expectedCode, 'dv-result');
            slot.result = {status,code,data,msg};
            advance(slot.result);
            await witness(stage, 'ack', {status,code,...(stage === 'create' ? {id:state.id} : {})});
          }
        }
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch (err) {
      if (!closed) {
        failed ||= issue(err);
        ticket?.fail?.();
        console.log('[TEST_CONTEXT]', JSON.stringify({stepId:'route-stopped',stage,method,failed,
          resource:url.origin===api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(p) ? p.replace(/\d+/g,':id') : 'asset'}));
      }
      await route.abort().catch(()=>{});
    } finally {
      if (tracked) { active--; last=Date.now(); }
    }
  }

  ctx.on('page',extra);
  page.on('dialog',d => { extra(); void d.dismiss().catch(()=>{}); });
  page.on('download',d => {
    if (!exporting || !exportedAt || downloaded || !d.url().startsWith('blob:'+site+'/') ||
        d.suggestedFilename() !== '运输方式档案动态字段维护.xlsx') {
      extra();
      void d.cancel().catch(()=>{});
    } else {
      exporting = false;
      downloaded = true;
    }
  });
  page.on('filechooser',c => {
    if (!picker || !downloaded || picked || c.isMultiple()) extra();
    else { picker = false; picked = true; }
  });
  await ctx.route('**/*',guard);

  async function quiet() {
    const until = Date.now() + 35_000;
    do {
      clean();
      if (!active && Date.now() - last > 420) return;
      await new Promise(r => setTimeout(r,100));
    } while (Date.now() < until);
    check(false,'dv-pending');
  }
  const io: TransportIO = {
    quiet,
    snapshot: () => ({...state}),
    download() {
      approved();
      check(workbook(stage) && !used && !ticket && !exporting && !downloaded && !exportedAt, 'dv-export');
      exporting = true;
    },
    picker() {
      approved();
      check(workbook(stage) && !used && !ticket && downloaded && !picker && !picked, 'dv-picker');
      picker = true;
    },
    async write(step, expected, click) {
      await quiet();
      intent(step,expected);
      const slot: Ticket = {intent:expected};
      ticket = slot;
      const denied = new Promise<never>((_,fail) => {slot.fail = () => fail(Object.assign(Error('请求不符'), {issue:failed}));});
      try {
        await Promise.race([denied, Promise.all([
          page.waitForResponse(r => !!slot.sent && r.request() === slot.sent,{timeout:40_000}), click(),
        ])]);
        check(used && slot.result, 'dv-response');
        await quiet();
        return slot.result;
      } finally { ticket = undefined; }
    },
  };
  return {
    page, io,
    async ready() {
      await quiet();
      check(identity && session && lists && schemas && !ticket && !used, 'dv-initial');
    },
    begin(step: TransportStep) {
      clean();
      check(!ticket && (stage === 'preflight' || used), 'dv-start');
      stage = step;
      used = exporting = downloaded = picker = picked = false;
      exportedAt = '';
    },
    async finish() {
      await quiet();
      approved();
      check(used && !ticket && workbook(stage) === (picked && downloaded && !!exportedAt), 'dv-finish');
      return io.snapshot();
    },
    async close() {
      closed = true;
      await ctx.close();
    },
  };
}
