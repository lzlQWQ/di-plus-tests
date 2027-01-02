import type { Browser, Locator, Request } from '@playwright/test';
import { admin, api, site } from './context';
import { acknowledge, batch, detail, doc, endpoints, grants, intent, ok, price, root, sample, source,
  type Kind, type State, type Step } from './sku-contract';

const publicAssets = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const login = '/admin/login';
const allowed = new Set([login, login + '/permission-version', '/admin/support/message/unread-count', '/admin/support/dict/data/list']);
type Screen = Kind | 'price';
type Ticket = { step: Step; request?: Request };
export type Evidence = (step: string, data: Record<string, unknown>) => void;
export type Run = {
  state: State;
  identity: { id: string; version: string };
  note: Evidence;
  witness: (step: Step, phase: 'sent'|'ack'|'read', facts: Record<string, unknown>) => void;
};

export async function openWindow(browser: Browser, run: Run, permitted?: Step) {
  const {state: s, identity, note, witness} = run;
  const ctx = await admin(browser, 1620);
  const page = await ctx.newPage();
  await page.setViewportSize({width:1620,height:1100});
  page.setDefaultTimeout(45_000);
  let fault = false, authenticated = false, used = false, inFlight = 0;
  let target: Screen | undefined;
  let explicit = false, ticket: Ticket | undefined;
  let current: string = 'preflight';
  let lastActivity = Date.now();
  const sources = new Set<string>();
  const options: Record<string, string> = {};
  const code = {brand:'', item:''};
  const counts = {brand:0,item:0};
  const pages = {brand:0,item:0,price:0};
  const restricted = () => { fault = true; };
  ctx.on('page', restricted);
  page.on('download', d => { restricted(); void d.cancel().catch(() => {}); });
  page.on('filechooser', restricted);
  page.on('dialog', d => { restricted(); void d.dismiss().catch(() => {}); });
  const clean = () => ok(!fault && !page.isClosed() && ctx.pages().length === 1, 'request-denied');
  const guard = () => {
    clean();
    ok(authenticated && !ticket && identity.id && identity.version, 'actor');
  };
  const healthy = async () => {
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      clean();
      if (!inFlight && Date.now() - lastActivity > 420) {
        await page.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').first().waitFor({state:'hidden'});
        if (!inFlight && Date.now() - lastActivity > 420) { guard(); return; }
      }
      await page.waitForTimeout(90);
    }
    ok(false, 'request-timeout');
  };
  // 所有请求都在独立上下文路由。自动首屏、提交后的列表刷新也只能查询本批。
  function limit(url: URL) {
    const path = url.pathname, q = url.searchParams;
    if (allowed.has(path) || /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(path)) {
      ok(!url.search, 'meta-scope'); return;
    }
    if (path === '/admin/support/feedback/page') {
      ok(q.size === 2 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''), 'feedback-scope');
      q.set('startDate', '2000-01-01');
      q.set('endDate', '2000-01-01');
      return;
    }
    ok(target, 'unknown-view');
    if (path === root + target + '/page') {
      const key = target === 'price' ? 'itemCode' : 'keyword';
      const term = target === 'price' ? sample.code : batch;
      ok(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') && q.size === new Set(q.keys()).size &&
        [...q.keys()].every(k => [key,'pageNum','pageSize'].includes(k) || target === 'item' && k === 'designFlag' && q.get(k) === 'false'),
      'query-shape');
      if (!explicit && !q.get(key)) q.set(key, term);
      ok(q.get(key) === term, 'query-term');
      return;
    }
    if (target !== 'price') {
      const own = target === 'brand' ? s.brandId : s.itemId;
      if (own && path === root + target + '/' + own && !url.search) return;
    }
    const resource = target === 'item' ? 'productItem' : target === 'price' ? 'productPrice' : 'productBrand';
    if (!url.search && [root + target + '/extensions', '/admin/pageFields/' + resource + '/extensions',
      '/admin/system/pageDesign/' + resource].includes(path)) return;
    if (path === '/admin/pageFields/' + resource + '/page') {
      const owner = target === 'brand' ? s.brandId : target === 'item' ? s.itemId : s.skuId;
      ok(owner && q.size === 2 && q.get('ids') === owner && ['1','150'].includes(q.get('size') ?? ''), 'field-owner');
      return;
    }
    // 品牌页绝不读取其他品牌详情、价格或来源列表。
    ok(target !== 'brand', 'brand-scope');
    const match = /^\/admin\/pageFields\/(product[A-Za-z]+)\/references$/.exec(path);
    if (match) {
      const refs: Record<string,string> = {productColor:source.color.id, productSize:source.size.id, productSizeGroup:source.group.id,
        productItem:s.itemId, productBrand:s.brandId, productPrice:s.skuId, productBarcode:s.skuId};
      const type = match[1], owner = refs[type];
      const ids = q.getAll('ids').flatMap(v => v ? v.split(',') : []);
      ok(Object.hasOwn(refs,type) && q.getAll('view').length === 1 && ['detail','list'].includes(q.get('view') ?? '')
        && [...q.keys()].every(k => k === 'view' || k === 'ids') && ids.every(x => /^\d{1,19}$/.test(x))
        && ids.length === new Set(ids).size && ids.length <= 200, 'projection-shape');
      if (ids.some(x => x !== owner)) {
        // 下拉组件批量预读挂载项。只保留已登记来源，无匹配时沿用组件自己的空键元数据请求。
        ok(target === 'item' && q.get('view') === 'list' && ['productColor','productSizeGroup','productBrand'].includes(type),
          'projection-scope');
        q.delete('ids');
        if (owner && ids.includes(owner)) q.set('ids',owner);
      }
      return;
    }
    ok(target === 'item', 'price-scope');
    const ordinary = ['product/style/options','product/color/options','product/size-group/options','product/brand/options',
      'product/category/list','product/category/tree','product/item/options','pageFields/sampleQuote/extensions'];
    if (ordinary.some(k => path === '/admin/' + k) && !url.search) return;
    if (path === root + 'size/list' && q.size === 2 && q.get('groupId') === source.group.id && q.get('disabledFlag') === 'false') return;
    if (path === root + 'color/list' && q.size === 3 && q.get('garmentOnly') === 'true' && q.get('approvedFlag') === 'true'
      && q.get('disabledFlag') === 'false') {
      q.set('keyword',source.color.code);
      return;
    }
    ok(false,'unlisted-resource');
  }

  function inspect(url: URL, data: any, clicked: boolean) {
    const path = url.pathname;
    if (path === '/admin/support/feedback/page') {
      ok(Number(data.total) === 0 && data.list?.length === 0, 'feedback-not-empty');
    } else if (path === login) {
      grants(data);
      if (!identity.id) Object.assign(identity, {id:String(data.id), version:String(data.permissionVersion)});
      ok(identity.id === String(data.id) && identity.version === String(data.permissionVersion), 'actor-change');
      authenticated = true;
    } else if (path === login + '/permission-version') {
      ok(String(data) === identity.version, 'permission-change');
    } else if (target && path === root + target + '/page') {
      const count = Number(!!(target === 'brand' ? s.brandId : target === 'item' ? s.itemId : s.skuId));
      ok(Array.isArray(data.list) && data.list.length === count && Number(data.total) === count, 'list-count-' + target);
      if (count) {
        if (target === 'price') price(data.list[0], s);
        else { doc(data.list[0],target,s); code[target] = data.list[0].code; }
      }
      if (clicked) pages[target]++;
    } else if (target && target !== 'price' && path === root + target + '/' + (target === 'brand' ? s.brandId : s.itemId)) {
      detail(data,target,s);
      code[target] = data.code;
      counts[target]++;
    } else if (path.endsWith('/references')) {
      const ids = url.searchParams.getAll('ids').flatMap(v => v.split(','));
      ok(Array.isArray(data.rows) && data.rows.every((r: any) => ids.includes(r.id)), 'reference-owner');
    } else if (path === root + 'color/list' || path === root + 'size/list') {
      const key = path.includes('/color/') ? 'color' : 'size';
      const ref = source[key];
      ok(data.length === 1 && data[0].id === ref.id && data[0].code === ref.code && data[0].name === ref.name
        && data[0].disabledFlag === false && (key === 'color' ? data[0].approvedFlag && !data[0].imageFile && !data[0].imageFileId
          : data[0].groupId === source.group.id), 'standard-' + key);
      sources.add(key);
    } else if ([root+'brand/options',root+'size-group/options',root+'color/options'].includes(path)) {
      const key = path.includes('/brand/') ? 'brand' : path.includes('/size-group/') ? 'group' : 'color';
      if (key === 'brand' && (!s.brandId || s.brandDisabled)) return;
      const ref = key === 'brand' ? {id:s.brandId,code:code.brand,name:sample.brandName} : source[key];
      const hits = data.filter((r: any) => r.value === ref.id);
      ok(hits.length === 1 && !hits[0].disabled && hits[0].label === ref.code + ' · ' + ref.name, 'option-' + key);
      options[key] = hits[0].label;
    }
  }

  await ctx.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method(), path = url.pathname;
    let checked = false;
    try {
      clean();
      ok([site,api].includes(url.origin) && !url.username && !url.password && !url.hash && !req.redirectedFrom()
        && req.frame() === page.mainFrame(), 'origin');
      if (method === 'GET' && url.origin === site && publicAssets.test(path)) return await route.continue();
      ok(url.origin === api && !/%|;|\\/.test(path), 'api');
      if (method === 'OPTIONS') {
        if (!ticket || path !== endpoints[ticket.step][1]) limit(url);
        return await route.continue({url:url.href});
      }
      ok(['xhr','fetch'].includes(req.resourceType()) && !req.isNavigationRequest()
        && !['x-http-method-override','x-method-override','x-source-id','x-source-version','x-webhook-notify','x-webhook-origin']
          .some(k => Object.hasOwn(req.headers(),k)), 'request-scope');
      inFlight++;
      checked = true;
      const clicked = explicit;
      const write = method === 'GET' ? undefined : ticket;
      if (method === 'GET') { ok(!req.postDataBuffer(),'get-body'); limit(url); }
      else {
        ok(write && !write.request && !used && authenticated && permitted === write.step && !url.search
          && endpoints[write.step][0] === method && endpoints[write.step][1] === path && req.headers().origin === site
          && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers()['content-type']), 'no-write');
        const raw = req.postDataBuffer(), body = req.postDataJSON();
        ok(raw && raw.length <= 4000 && raw.equals(Buffer.from(JSON.stringify(body))), 'canonical');
        intent(write.step, body, s);
        write.request = req;
        used = true;
        witness(write.step, 'sent', {method,path});
      }
      const response = await route.fetch({url:url.href,maxRedirects:0,maxRetries:0,timeout:30_000});
      try {
        const body = await response.json();
        ok(response.status() === 200 && body.code === 0, 'response');
        if (write) {
          acknowledge(write.step,body.data,s);
          witness(write.step, 'ack', {status:response.status(),code:body.code,brandId:s.brandId,itemId:s.itemId});
        } else inspect(url,body.data,clicked);
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch (e: any) {
      fault = true;
      const safe = /^\/admin\/[a-zA-Z0-9/-]+$/.test(path) && url.origin === api ? path.replace(/\d+/g,':id') : 'other';
      note('deny',{method,route:safe,part:current,reason:safeIssue(e)});
      await route.abort('blockedbyclient').catch(() => {});
    } finally { if (checked) { inFlight--; lastActivity = Date.now(); } }
  });

  async function visit(kind: Screen) {
    if (target !== kind) {
      if (target) { await healthy(); await page.goto('about:blank'); }
      target = kind;
      authenticated = false;
      const link = '#/business/product/' + kind + '/list';
      await page.goto(site + '/' + link, {waitUntil:'domcontentloaded',timeout:45_000});
      await page.getByPlaceholder(kind === 'price' ? '输入款号' : kind === 'brand' ? '品牌编码 / 名称' : '款号 / 款名', {exact:true}).waitFor();
      ok(new URL(page.url()).hash === link, 'view');
    }
    await healthy();
  }

  async function send(action: Locator, step: Step) {
    guard();
    ok(!used && permitted === step && process.env.DI_ROLE_APPLY === batch, 'one-shot');
    const slot: Ticket = {step};
    ticket = slot;
    await Promise.all([page.waitForResponse(r => r.request() === slot.request, {timeout:35_000}), action.click()]);
    ticket = undefined;
    await healthy();
  }
  return { page, visit, guard, healthy, send, options, counts, pages, code, sources,
    progress: (stage: string) => {current = stage;},
    searching: (active:boolean) => {explicit = active;},
    close: () => ctx.close() };
}
export function safeIssue(error: any): string {
  return /^[a-zA-Z][a-zA-Z0-9-]{1,70}$/.test(error?.issue ?? '') ? error.issue : 'runtime';
}
export type Window = Awaited<ReturnType<typeof openWindow>>;
