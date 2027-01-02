import { expect, type Page, type Request, type Route } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { api, site } from './context';

export const stages = ['begin', 'color-field', 'back-color-field', 'size-field', 'back-size-field',
  'color-query', 'back-color-query', 'size-query', 'back-size-query', 'saved'] as const;
export type Stage = typeof stages[number];
export type Axis = 'color' | 'size';
export const keys: Axis[] = ['color', 'size'];
export const item = '/admin/product/item';
export const sample = { id: '2138209282452094977', code: 'DEMO-R1230-IT', name: 'DEMO-动态引用1230', version: 5 };
export const group = { id: '2138201382690226177', code: 'DEMO-R1230-SG', name: 'DEMO-联动尺码组1230' };
export const axes = {
  color: { id: '2138203333456822274', code: 'DEMO-R1230-CO', row: '2138209282917662721', name: 'DEMO-联动青1230',
    resource: 'productColor', field: 'ext_2138202663244791809', label: 'DEMO颜色核对1230', value: 'DEMO-CO-1230', prefix: '颜色' },
  size: { id: '2138203281405509634', code: 'R30S', row: '2138209283416784898', name: 'DEMO-联动尺码1230',
    resource: 'productSize', field: 'ext_2138202614418898945', label: 'DEMO尺码核对1230', value: 'DEMO-SZ-1230', prefix: '尺码' },
};
export const visible = (stage: Stage, key: Axis) => !stage.startsWith(key + '-');
export const forbidden = (key: Axis) => [axes[key].field, axes[key].label, axes[key].value];
export const draft = (batch: string, stage: Stage) => ({
  code: ['DEMO-AX-0102B', 'DEMO-AX-0102C'].includes(batch) && (stage === 'color-field' || stage === 'size-field')
    ? sample.code : batch + '-T' + stages.indexOf(stage), name: batch + '-临时试填' + stages.indexOf(stage),
});
export function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}

export type FieldMap = Record<string, { canView: boolean; canEdit: boolean }>;
export function plan(stage: Stage) {
  const view = { canView: true, canEdit: false };
  const edit = { canView: true, canEdit: true };
  const existing = stage === 'saved';
  const fields: FieldMap = {
    'productItem.code': existing ? view : edit, 'productItem.name': existing ? view : edit,
    'productItem.designFlag': view, 'productItem.sizeGroupId': existing ? view : edit,
    'productItem.sizes': edit, 'productItem.colors': edit,
    'productColor.code': view, 'productColor.name': view, 'productColor.disabledFlag': view, 'productColor.approvedFlag': view,
    'productSize.code': view, 'productSize.name': view, 'productSize.groupId': view, 'productSize.disabledFlag': view,
    'productSizeGroup.code': view, 'productSizeGroup.name': view,
  };
  const leaves: Record<string, string> = { 'product:item:query': '554', 'product:item:queryFormalItem': '5445' };
  if (existing) {
    fields['productItemColor.disabledFlag'] = fields['productItemSize.disabledFlag'] = edit;
    Object.assign(leaves, { 'product:item:update': '556', 'product:item:status': '558', 'product:item:editFormalItem': '5447' });
  } else leaves['product:item:add'] = '555';
  const parents = ['563', '520', '553'];
  if (stage !== 'color-query') { leaves['product:color:query'] = '539'; parents.push('538'); }
  if (stage !== 'size-query') { leaves['product:sizeGroup:query'] = '547'; parents.push('546'); }
  for (const key of keys) if (stage !== key + '-field') fields[axes[key].resource + '.' + axes[key].field] = view;
  return { fields, leaves, ids: [...parents, ...Object.values(leaves)].sort() };
}

function checkBody(request: Request, batch: string, stage: Stage) {
  const raw = request.postDataBuffer();
  const headers = request.headers();
  check(raw && raw.length > 0 && raw.length <= 2048 && request.url() === api + item && !request.redirectedFrom()
    && request.method() === 'POST' && headers.origin === site && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'])
    && ['xhr', 'fetch'].includes(request.resourceType()) && !request.isNavigationRequest()
    && !['content-encoding', 'x-source-id', 'x-source-version', 'x-http-method-override', 'x-webhook-notify', 'x-webhook-origin']
      .some(k => Object.hasOwn(headers, k)), '送前请求范围不符');
  const value = request.postDataJSON();
  const line = (key: Axis) => [{ code: axes[key].code, name: axes[key].name, sortOrder: 1, [key + 'Id']: axes[key].id }];
  check(Buffer.from(JSON.stringify(value)).equals(raw) && isDeepStrictEqual(value, {
    ...draft(batch, stage), sizeGroupId: group.id, initialDesignFlag: false, colors: line('color'), sizes: line('size'),
  }), '送前原始正文结构不符');
  check([sample.id, ...keys.flatMap(k => [...forbidden(k), axes[k].row])].every(word => !raw.includes(Buffer.from(word))),
    '正文含引用扩展或原款标识');
}

export const duplicateMessage = '款号编码或明细关系已存在，请核对后重试';
type DuplicateCheck = {
  authorize: (stage: Stage) => void;
  record: (stage: Stage, part: 'sent' | 'ack', data: Record<string, unknown>) => void;
};

// 默认拦截所有商品写入。仅新批次可在已核有效原款、唯一键、授权档和完整正文后提交一次同码新增。
export async function saveGuard(page: Page, batch: string, lock: () => void, duplicate?: DuplicateCheck) {
  const blocked = new Set<Stage>();
  let slot: { stage: Stage; req?: Request; failed?: boolean; valid?: boolean } | undefined;
  const target = (r: Request) => !['HEAD', 'GET', 'OPTIONS'].includes(r.method()) && new URL(r.url()).pathname.startsWith('/admin/product/');
  const approved = new WeakSet<Request>();
  page.on('response', res => { if (target(res.request()) && !approved.has(res.request())) lock(); });
  page.on('requestfinished', r => { if (target(r) && !approved.has(r)) lock(); });
  page.on('requestfailed', r => {
    if (!target(r)) return;
    if (!slot || slot.req !== r || slot.failed ||
      !/^(?:net::)?ERR_BLOCKED_BY_CLIENT(?:\.Inspector)?$/.test(r.failure()?.errorText ?? '')) return lock();
    slot.failed = true;
  });
  await page.route('**/*', async route => {
    const request = route.request();
    if (!target(request)) return route.fallback();
    try {
      const current = slot && !slot.req ? slot : undefined;
      if (current) current.req = request;
      check(current && current === slot && request.frame() === page.mainFrame(), '非预定商品请求');
      const stage = current.stage;
      checkBody(request, batch, stage);
      if (!duplicate) {
        await route.abort('blockedbyclient');
      } else {
        check(['DEMO-AX-0102B', 'DEMO-AX-0102C'].includes(batch) && draft(batch, stage).code === sample.code, '不允许创建不同编码');
        duplicate.authorize(stage);
        approved.add(request);
        duplicate.record(stage, 'sent', { method: 'POST', path: item, ...draft(batch, stage), group: group.id,
          colorId: axes.color.id, sizeId: axes.size.id, noExtension: true });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 25000 });
        try {
          const body = await response.json();
          duplicate.record(stage, 'ack', { status: response.status(), code: body.code,
            duplicate: body.msg === duplicateMessage });
          check(response.status() === 200 && body.code === 30001 && body.msg === duplicateMessage,
            '非预期的同码拒绝，请核库');
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      }
      current.valid = true;
    } catch {
      lock();
      await route.abort().catch(() => {});
    }
  });
  return {
    duplicate: !!duplicate,
    arm(stage: Stage) {
      check((stage === 'color-field' || stage === 'size-field') && !slot && !blocked.has(stage), '禁止重发');
      slot = { stage };
    },
    async finish(stage: Stage) {
      await expect.poll(() => !!slot?.valid && (duplicate ? !slot.failed : !!slot.failed) &&
        slot.stage === stage, { timeout: 30000 }).toBe(true);
      blocked.add(stage);
      slot = undefined;
    },
    complete: () => !slot && blocked.size === 2,
  };
}

const product = '/admin/product/';
const list = item + '/page';
const detail = item + '/' + sample.id;
const projection = (key: Axis) => '/admin/pageFields/' + axes[key].resource + '/references';
const options = (key: Axis) => product + (key === 'size' ? 'size-group' : 'color') + '/options';
export const resources = new Set([list, detail, item + '/extensions', item + '/options', '/admin/pageFields/productItem/extensions',
  ...keys.flatMap(k => [product + k + '/list', projection(k), options(k)])]);

export function productReads() {
  const colors = new Set<string>();
  let stage: Stage = 'begin';
  let projected = { color: 0, size: 0 };
  let lists = 0, schemas = 0, details = 0, busy = 0;
  let layoutRevision: number | undefined;
  let explicit = false, matched = false;
  let held = false;
  async function inspect(route: Route, url: URL) {
    const path = url.pathname, q = url.searchParams, current = stage;
    check(resources.has(path) && route.request().method() === 'GET' && url.origin === api, '禁止其他业务请求');
    const axis = keys.find(k => [options(k), product + k + '/list', projection(k)].includes(path));
    let ids: string[] = [];
    const exact = (entry: Record<string, string>) => isDeepStrictEqual(Object.fromEntries(q), entry) && q.size === Object.keys(entry).length;
    const clicked = explicit;
    if (path === list) {
      check(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') && new Set(q.keys()).size === q.size
        && [...q.keys()].every(k => ['pageNum', 'pageSize', 'keyword', 'designFlag'].includes(k))
        && (!q.has('designFlag') || q.get('designFlag') === 'false'), '非演练款列表条件');
      if (!q.get('keyword') && !clicked) q.set('keyword', sample.code);
      check(q.get('keyword') === sample.code, '查询未精确收窄');
    } else if (axis) {
      check(!held && stage !== axis + '-query', '隐藏草稿或撤查询权后仍请求选项');
      if (path === projection(axis)) {
        const view = q.get('view');
        ids = q.getAll('ids').flatMap(v => v ? v.split(',') : []);
        check(visible(stage, axis) && q.getAll('view').length === 1 && ['list', 'detail'].includes(view ?? '')
          && [...q.keys()].every(k => ['ids', 'view'].includes(k)) && ids.length <= 200 && ids.length === new Set(ids).size
          && ids.every(id => id === axes[axis].id || axis === 'color' && view === 'list' && colors.has(id)), '未授权引用查询');
      } else if (path === options(axis)) check(!url.search, '选项请求异常');
      else check(stage !== 'saved' && (axis === 'color' ? exact({ garmentOnly: 'true', approvedFlag: 'true', disabledFlag: 'false' })
        : exact({ groupId: group.id, disabledFlag: 'false' })), '超出候选范围');
    } else check(!url.search && (path !== detail || !held && stage === 'saved'), '仅末档允许原款详情');
    busy++;
    try {
      const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
      try {
        const body = await response.json();
        check(stage === current && response.status() === 200 && body.code === 0, '请求跨档或业务未成功');
        const data = body.data;
        for (const key of keys) if (!visible(stage, key))
          check(forbidden(key).every(word => !JSON.stringify(data).includes(word)), '受限响应仍含字段或原值');
        if (path === detail || path === list) {
          const row = path === detail ? data : data.list[0];
          check(row?.id === sample.id && row.version === sample.version && row.name === sample.name && row.code === sample.code
            && row.designFlag === false && (row.sizeGroupId == null || row.sizeGroupId === group.id), '目标款号不匹配');
          check(keys.flatMap(forbidden).every(word => !JSON.stringify(row).includes(word)), '主表混入引用源扩展');
          if (path === list) {
            check(Number(data.total) === 1 && data.list.length === 1, '款号不唯一');
            lists++;
            if (clicked) matched = true;
          } else {
            for (const k of keys) {
              const lines = row[k + 's'];
              check(lines?.length === 1 && lines[0].id === axes[k].row && lines[0][k + 'Id'] === axes[k].id
                && lines[0].disabledFlag === false, '原款关联或状态不符');
            }
            details++;
          }
        } else if (path === item + '/extensions') {
          check(Number.isSafeInteger(data.revision) && data.revision >= 0
            && (layoutRevision === undefined || layoutRevision === data.revision)
            && ['fields', 'buttons', 'staffFilters'].every(k => Array.isArray(data[k]) && !data[k].length)
            && keys.flatMap(k => [...forbidden(k), axes[k].id, axes[k].row]).every(word => !JSON.stringify(data).includes(word)),
          '布局版本发生变化或出现非预期业务扩展');
          layoutRevision = data.revision;
          schemas++;
        } else if (axis) {
          const source = axes[axis];
          if (path === projection(axis)) {
            check(Object.keys(data).sort().join(',') === 'columns,rows'
              && data.columns?.length === 1 && isDeepStrictEqual(data.columns[0], { code: source.field, label: source.label })
              && Array.isArray(data.rows) && new Set(data.rows.map((r: any) => r.id)).size === data.rows.length
              && data.rows.every((r: any) => Object.keys(r).sort().join(',') === 'id,values' && ids.includes(r.id) && r.values
                && Object.keys(r.values).every(k => k === source.field)), '引用列越权');
            if (ids.includes(source.id)) {
              const rows = data.rows.filter((r: any) => r.id === source.id);
              check(rows.length === 1 && rows[0].values[source.field] === source.value, '非空引用未命中');
              projected[axis]++;
            }
          } else if (path === options(axis)) {
            const ref = axis === 'color' ? source : group;
            const hits = data.filter((r: any) => r.value === ref.id || r.label === ref.code + ' · ' + ref.name);
            check(hits.length === 1 && hits[0].value === ref.id && hits[0].label === ref.code + ' · ' + ref.name && !hits[0].disabled, '选项不唯一');
            if (axis === 'color') {
              colors.clear();
              for (const row of data) {
                check(typeof row.value === 'string' && /^\d{1,19}$/.test(row.value) && !colors.has(row.value), '候选键异常');
                colors.add(row.value);
              }
            }
          } else {
            const hits = data.filter((r: any) => r.id === source.id || r.code === source.code);
            const row = hits[0];
            check(hits.length === 1 && row.id === source.id && row.code === source.code && row.name === source.name && !row.disabledFlag
              && (axis === 'color' ? row.approvedFlag && row.version === 1 : row.groupId === group.id && row.version === 0 && data.length === 1),
            '候选档案不符');
          }
        }
        await route.fulfill({ response });
      } finally { await response.dispose(); }
    } finally { busy--; }
  }
  return {
    inspect, begin(next: Stage) {
      check(!busy && !explicit, '切档时尚有读取');
      stage = next;
      colors.clear();
      projected = { color: 0, size: 0 };
      matched = false;
      held = false;
    },
    search(on: boolean) { explicit = on; if (on) matched = false; },
    hold() { held = true; },
    counts: () => ({ lists, schemas, projected: { ...projected }, details, busy, matched }),
  };
}
