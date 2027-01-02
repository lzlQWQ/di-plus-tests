import type { BrowserContext, Request, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';

// #292、294、295。绑定、原 ADMIN 授权及新编码（含已删）的独立核库由上层执行。
// 本窗口不接受续办主键。只认本轮创建回执，后续动作限定同款、同版、单条、原码、无规格。
const batch = 'DEMO-MA-0102A';
export const itemSample = Object.freeze({
  code: batch + '-01', name: '演练云杉0102A', editedName: '演练云杉0102A修订',
  unitId: '64', unitName: '件',
  color: Object.freeze({ code: 'DEMO-BL', name: '雾蓝' }),
  size: Object.freeze({ code: 'M', name: 'M' }),
});
export const itemSteps = Object.freeze(['create', 'formalize', 'allow', 'withdraw', 'edit', 'design', 'disable'] as const);
export type ItemStep = typeof itemSteps[number];
type Witness = (step: ItemStep, phase: 'sent' | 'ack', facts: Record<string, unknown>) => void | Promise<void>;
type Ids = { roleId: string; userId: string; departmentId: string };
type Ticket = { step: ItemStep; request?: Request; ack?: boolean };
type Field = { resourceCode: string; fieldCode: string; canView: boolean; canEdit: boolean };
const root = '/admin/product/item';
const target = site + '/#/business/product/item/list';
const login = '/admin/login', stamp = login + '/permission-version', feedback = '/admin/support/feedback/page';
const writes = {
  create: ['POST', root], formalize: ['PUT', root + '/formalizations'],
  allow: ['PUT', root + '/order-allowances'], withdraw: ['PUT', root + '/order-cancellations'],
  edit: ['PUT', root], design: ['PUT', root + '/designs'], disable: ['PUT', root + '/status'],
} as const;
const actions = { query: '554', add: '555', update: '556', status: '558', formalize: '', design: '',
  allowOrder: '5435', cancelOrder: '5436', queryFormalItem: '5445', queryDesignItem: '5446', editFormalItem: '5447' };
const asset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const readOnly = new Set([login, stamp, '/admin/support/message/unread-count', '/admin/support/dict/data/list',
  '/admin/support/tableColumn/30008', '/admin/support/tableColumn/31606', '/admin/support/tableColumn/31607',
  root + '/extensions', root + '/options', '/admin/pageFields/productItem/extensions',
  '/admin/pageFields/sampleQuote/extensions', '/admin/product/style/options', '/admin/product/brand/options',
  '/admin/product/color/options', '/admin/product/size-group/options', '/admin/product/category/list',
  '/admin/product/category/tree']);
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const valid = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v) < 9223372036854775808n;
const fresh = (v: unknown): v is string => valid(v) && v.length >= 16;
const timestamp = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.test(s);
function check(value: unknown, issue: string): asserts value {
  if (!value) throw Object.assign(Error('普通 ADMIN 款号核验失败 ' + issue), { issue });
}

function authority(data: any, ids: Ids) {
  check(data?.id === ids.userId && data.username === batch && data.realName === '演练云杉岗' &&
    data.departmentId === ids.departmentId && data.administratorFlag === false && data.disabledFlag === false &&
    (data.roleIdList == null || same(data.roleIdList, ['1'])) && data.permissionVersion, 'ordinary-identity');
  const menus: { id: string; menuType: number; webPerms?: string }[] = data.menuList;
  check(Array.isArray(menus) && menus.filter(m => m.menuType === 2).length === 256 &&
    menus.filter(m => m.menuType === 3).length === 4696 && menus.some(m => m.id === '553' && m.menuType === 2) &&
    new Set(menus.filter(m => m.menuType === 2 || m.menuType === 3).map(m => m.id)).size === 4952, 'effective-menu');
  for (const [key, id] of Object.entries(actions)) {
    const hits = menus.filter(m => m.webPerms === 'product:item:' + key);
    check(hits.length === 1 && hits[0].menuType === 3 && valid(hits[0].id) && (!id || hits[0].id === id), 'permission-' + key);
  }
  const fields: Field[] = data.fieldPermissions;
  check(Array.isArray(fields), 'effective-fields');
  const grants = new Map<string, boolean>();
  for (const f of fields) {
    if (!['productItem', 'productItemColor', 'productItemSize'].includes(f.resourceCode) || !f.canView) continue;
    const key = f.resourceCode + '.' + f.fieldCode;
    check(!grants.has(key) && typeof f.canEdit === 'boolean', 'duplicate-field');
    grants.set(key, f.canEdit);
  }
  for (const key of ['code', 'name', 'unitId', 'colors', 'sizes', 'disabledFlag']) {
    check(grants.get('productItem.' + key) === true, 'edit-' + key);
  }
  for (const key of ['designFlag', 'approvedFlag', 'quoteSubmittedFlag', 'skus', 'setFlag', 'splitBrandFlag']) {
    check(grants.has('productItem.' + key), 'view-' + key);
  }
  for (const key of ['formalTime', 'orderAllowedFlag', 'orderAllowedTime']) {
    check(grants.get('productItem.' + key) === false, 'readonly-' + key);
  }
  // item-model.details 只对可编辑的附加属性发送显式 null。手填色码不接标准档或图片。
  function nullFields(resource: string, names: string[]) {
    check(grants.has(resource + '.disabledFlag'), 'line-status');
    return Object.fromEntries(names.filter(k => grants.get(resource + '.' + k)).map(k => [k, null]));
  }
  return {
    colors: nullFields('productItemColor', ['embroideryColorCode', 'embroideryColorName']),
    sizes: nullFields('productItemSize', ['customerCode', 'customerProductName', 'pieceLength', 'pieceWidth',
      'pieceHeight', 'pieceVolume', 'netWeight', 'outPrice']),
  };
}

export async function createOrdinaryNetwork(ctx: BrowserContext, ids: Ids, witness: Witness,
  verifyLogin?: (data: unknown) => void | Promise<void>) {
  const environment = () => process.env.BASE_URL === site && process.env.QA_DI_REF_DEV === 'verified-original-di-plus';
  check(environment() && !ctx.pages().length && ids.roleId === '1' && fresh(ids.userId) && valid(ids.departmentId) &&
    ids.userId !== ids.departmentId && typeof witness === 'function', 'preflight');
  const identity = { roleId: ids.roleId, userId: ids.userId, departmentId: ids.departmentId };
  const page = await ctx.newPage();
  const f = itemSample;
  let permission = '', session = '', failure = '', schema = -1, seenUnit = false;
  let id = '', version = -1, colorId = '', sizeId = '', formalTime = '', orderAllowedTime = '';
  let active = 0, last = Date.now(), busy = false, closed = false;
  let ticket: Ticket | undefined, extras: ReturnType<typeof authority> | undefined;
  let listVersion: number | undefined, detailVersion: number | undefined;
  const snapshot = () => ({ id, version });
  function clean() {
    check(!failure && !closed && !page.isClosed() && ctx.pages().length === 1 && same(identity,
      { roleId: ids.roleId, userId: ids.userId, departmentId: ids.departmentId }), failure || 'context-changed');
  }
  function verified() {
    clean();
    check(extras && schema >= 0 && listVersion === version && (version === -1 ||
      detailVersion === version && id && colorId && sizeId), 'missing-readback');
    return { ...snapshot(), colorId, sizeId, formalTime: formalTime || null, orderAllowedTime: orderAllowedTime || null };
  }
  function authorize(t: Ticket) {
    verified();
    check(environment() && process.env.DI_MA_APPLY === batch && page.url() === target && t === ticket &&
      itemSteps[version + 1] === t.step && seenUnit && !t.ack, 'write-gate');
  }
  function payload(step: ItemStep) {
    check(extras, 'no-identity');
    if (step === 'create') {
      check(!id && version === -1, 'not-new');
      return { code: f.code, name: f.name, unitId: f.unitId, initialDesignFlag: true,
        colors: [{ ...f.color, sortOrder: 1, ...extras.colors }], sizes: [{ ...f.size, sortOrder: 1, ...extras.sizes }] };
    }
    check(fresh(id) && version >= 0, 'unknown-id');
    if (step === 'edit') return { ...snapshot(), name: f.editedName };
    if (step === 'disable') return { ...snapshot(), disabledFlag: true };
    return { rows: [snapshot()] };
  }
  // 下单时间仅在允许期出现。转回设计款、改名、停用均不得抹除或刷新首次转正时间。
  function record(r: any, detail: boolean) {
    check(fresh(id) && r?.id === id && r.version === version && r.code === f.code &&
      r.name === (version >= 4 ? f.editedName : f.name) && r.unitId === f.unitId && r.autoCode === false &&
      r.designFlag === (version === 0 || version >= 5) && r.disabledFlag === (version === 6) &&
      r.orderAllowedFlag === (version === 2) && r.approvedFlag === false && r.quoteSubmittedFlag === false &&
      r.setFlag === false && r.ownerSetId == null && r.quoteCustomerId == null && r.sizeGroupId == null &&
      (r.extensions == null || same(r.extensions, {})), 'item-state');
    if (version > 0) {
      check(timestamp(r.formalTime) && (!formalTime || r.formalTime === formalTime), 'formal-time');
      formalTime = r.formalTime;
    } else check(r.formalTime == null, 'premature-formal-time');
    if (version === 2) {
      check(timestamp(r.orderAllowedTime) && (!orderAllowedTime || r.orderAllowedTime === orderAllowedTime), 'allowed-time');
      orderAllowedTime = r.orderAllowedTime;
    } else check(r.orderAllowedTime == null, 'unexpected-allowed-time');
    if (!detail) { listVersion = version; return; }
    check(r.splitBrandFlag === false && same(r.skus, []), 'sku-change');
    for (const group of ['parts', 'materials', 'brands', 'customers', 'factories', 'images', 'attachments',
      'crafts', 'measurements', 'operations']) check(r[group] == null || same(r[group], []), 'other-details');
    for (const key of ['color', 'size'] as const) {
      const rows = r[key + 's'], line = rows?.[0], prior = key === 'color' ? colorId : sizeId;
      check(Array.isArray(rows) && rows.length === 1 && fresh(line?.id) && line.id !== id && line.id !== identity.userId &&
        (!prior || line.id === prior) && (line.itemId == null || line.itemId === id) && line[key + 'Id'] == null &&
        line.code === f[key].code && line.name === f[key].name && line.sortOrder === 1 && line.disabledFlag === false &&
        line.version === 0 && (line.rowExtensions == null || same(line.rowExtensions, {})), 'manual-' + key);
      if (key === 'color') colorId = line.id;
      else sizeId = line.id;
    }
    check(colorId !== sizeId, 'axis-id-collision');
    detailVersion = version;
  }

  function limit(url: URL) {
    const p = url.pathname, q = url.searchParams;
    const pageOne = q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '');
    if (p === feedback) {
      check(pageOne && q.size === 2, 'feedback');
      q.set('startDate', '2000-01-02');
      q.set('endDate', '2000-01-01');
      return;
    }
    if (p === root + '/page') {
      check(extras && pageOne && [...q.keys()].every(k => ['pageNum', 'pageSize', 'keyword', 'designFlag'].includes(k)) &&
        (!q.has('designFlag') || ['true', 'false'].includes(q.get('designFlag')!)), 'item-page');
      if (!q.get('keyword')) q.set('keyword', f.code);
      check(q.get('keyword') === f.code, 'other-item');
      return;
    }
    if (id && p === '/admin/pageFields/productItem/page') {
      check(q.size === 2 && q.get('ids') === id && ['1', '150'].includes(q.get('size') ?? ''), 'field-page');
      return;
    }
    if (/^\/admin\/pageFields\/product(?:Color|Size|SizeGroup|Brand|Item)\/references$/.test(p)) {
      check([...q.keys()].every(k => k === 'view' || k === 'ids') && ['list', 'detail'].includes(q.get('view') ?? ''), 'ref-view');
      if (q.get('ids')) {
        if (p === '/admin/pageFields/productItem/references') check(id && q.get('ids') === id, 'item-reference');
        else {
          // 下拉可能预载其他档案的投影。手工色码没有标准来源，只可取空键元数据。
          check(q.get('view') === 'list' && /^\d{1,19}(,\d{1,19}){0,199}$/.test(q.get('ids')!), 'reference-target');
          q.delete('ids');
        }
      }
      return;
    }
    if (id && p.startsWith(root + '/' + id + '/tech/')) {
      check(!url.search && /\/tech\/(?:customer|grade|fill|fitting)$/.test(p), 'other-tech');
      return;
    }
    check(!url.search && (readOnly.has(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p) ||
      id && p === root + '/' + id), 'unlisted-read');
  }
  async function inspect(url: URL, data: any) {
    const path = url.pathname;
    if (path === login) {
      const next = authority(data, identity);
      await verifyLogin?.(data);
      check(!permission || permission === String(data.permissionVersion) && same(extras, next), 'actor-change');
      permission = String(data.permissionVersion);
      extras = next;
    } else if (path === stamp) {
      check(permission && String(data) === permission, 'permission-change');
    } else if (path === feedback) {
      check(Number(data.total) === 0 && same(data.list, []), 'feedback-result');
    } else if (path === root + '/extensions') {
      check(Number.isSafeInteger(data.revision) && data.revision >= 0 && (schema < 0 || schema === data.revision) &&
        Array.isArray(data.fields) && same(data.buttons ?? [], []) &&
        !(data.fields as any[]).some(({ field }) => field?.active && field.required), 'item-layout');
      schema = data.revision;
    } else if (path === root + '/options') {
      const units = data.filter((x: any) => x.field === 'unitId' && !x.disabledFlag && x.dataLabel === f.unitName);
      check(units.length === 1 && units[0].id === f.unitId && units[0].disabledFlag === false, 'unit');
      seenUnit = true;
    } else if (path === root + '/page') {
      const stage = url.searchParams.get('designFlag');
      const count = Number(!!id && (stage == null || stage === String(version === 0 || version >= 5)));
      check(Array.isArray(data.list) && data.list.length === count && Number(data.total) === count, 'stage-count');
      if (count) record(data.list[0], false);
      else if (!id) listVersion = -1;
    } else if (id && path === root + '/' + id) record(data, true);
    else if (path.endsWith('/references')) {
      const owner = url.searchParams.get('ids');
      check(Array.isArray(data.rows) && data.rows.length <= Number(!!owner) &&
        data.rows.every((r: any) => owner && r.id === owner && same(r.values, {})), 'foreign-reference');
    }
  }
  function fail(reason: string) { failure ||= reason; }
  function reason(error: unknown) {
    const value = (error as { issue?: string })?.issue;
    return value && /^[a-zA-Z][a-zA-Z0-9-]{1,64}$/.test(value) ? value : 'request-failed';
  }
  async function guard(route: Route) {
    const req = route.request(), method = req.method(), url = new URL(req.url()), path = url.pathname;
    let tracked = false;
    try {
      clean();
      check(!url.username && !url.password && !url.hash && !req.redirectedFrom() && req.frame() === page.mainFrame(), 'origin');
      if (url.origin === site && method === 'GET' && asset.test(path) && !req.postDataBuffer()) return await route.continue();
      check(url.origin === api && url.searchParams.size === new Set(url.searchParams.keys()).size &&
        !/[%;\\]/.test(path) && req.headers().origin === site, 'api');
      const intent = method === 'OPTIONS' ? req.headers()['access-control-request-method'] : method;
      const t = intent === 'GET' ? undefined : ticket;
      if (intent === 'GET') {
        check(!req.postDataBuffer(), 'get-body');
        limit(url);
      } else {
        check(t && !t.request && !url.search && intent === writes[t.step][0] && path === writes[t.step][1], 'unlisted-write');
        authorize(t);
      }
      if (method === 'OPTIONS') return await route.continue({ url: url.href });
      active++;
      tracked = true;
      check(['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(req.headers()).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)), 'request-type');
      // 仅在本次运行中核对同一会话，摘要和认证信息都不进入证据。
      const bearer = await req.headerValue('authorization');
      check(bearer && /^Bearer [^\s,]+$/.test(bearer), 'session');
      const signature = sha(bearer);
      check(!session || session === signature, 'session-change');
      session = signature;
      if (t) {
        check(!t.request && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers()['content-type'] ?? ''), 'json-only');
        t.request = req;
        const raw = req.postDataBuffer(), body = req.postDataJSON();
        check(raw && raw.length < 4000 && raw.equals(Buffer.from(JSON.stringify(body))) &&
          same(body, payload(t.step)), 'different-payload');
        authorize(t);
        await witness(t.step, 'sent', { method, path, sha256: sha(raw) });
        authorize(t);
      }
      clean();
      const res = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 30000 });
      try {
        check(res.status() === 200 && res.url() === url.href && res.headers()['content-type']?.includes('application/json'), 'http');
        const result = await res.json();
        check(result.code === 0, 'business-code');
        if (t) {
          check(ticket === t && t.request === req && !t.ack, 'ack-ticket');
          if (t.step === 'create') {
            check(!id && fresh(result.data) && !Object.values(identity).includes(result.data), 'created-id');
            id = result.data;
          } else check(result.data == null, 'update-result');
          version++;
          orderAllowedTime = '';
          await witness(t.step, 'ack', { status: 200, code: 0, itemId: id });
          t.ack = true;
        } else await inspect(url, result.data);
        await route.fulfill({ response: res });
      } finally { await res.dispose(); }
    } catch (error) {
      fail(reason(error));
      await route.abort('blockedbyclient').catch(() => {});
    } finally {
      if (tracked) { active--; last = Date.now(); }
    }
  }
  async function quiet() {
    const until = Date.now() + 35000;
    while (Date.now() < until) {
      clean();
      if (extras && !active && Date.now() - last > 450 && page.url() === target &&
        !await page.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').count()) {
        clean();
        if (!active && Date.now() - last > 450) return;
      }
      await page.waitForTimeout(90);
    }
    check(false, 'not-settled');
  }
  async function write(step: ItemStep, click: () => Promise<unknown>) {
    clean();
    check(!busy && !ticket && itemSteps.includes(step) && itemSteps[version + 1] === step, 'write-sequence');
    busy = true;
    try {
      await quiet();
      const t: Ticket = { step };
      ticket = t;
      authorize(t);
      await click();
      const until = Date.now() + 40000;
      while (!t.ack && Date.now() < until) {
        clean();
        await page.waitForTimeout(80);
      }
      check(t.ack && t.request, 'missing-ack');
      await quiet();
      return snapshot();
    } catch (error) {
      fail(reason(error));
      throw error;
    } finally { ticket = undefined; busy = false; }
  }
  const unexpected = () => fail('extra-page');
  async function close() {
    if (closed) return;
    closed = true;
    try { await page.close(); }
    finally { ctx.off('page', unexpected); await ctx.unroute('**/*', guard); }
  }
  page.on('dialog', dialog => { fail('dialog'); void dialog.dismiss().catch(() => {}); });
  page.on('filechooser', () => fail('filechooser'));
  page.on('download', download => { fail('download'); void download.cancel().catch(() => {}); });
  page.on('pageerror', () => fail('page-error'));
  ctx.on('page', unexpected);
  try { await ctx.route('**/*', guard); clean(); }
  catch (error) { await close(); throw error; }
  return { page, quiet, write, snapshot, verified, close };
}
export type OrdinaryNetwork = Awaited<ReturnType<typeof createOrdinaryNetwork>>;
