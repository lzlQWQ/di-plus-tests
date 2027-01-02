import { test } from '@playwright/test';
import { isDeepStrictEqual as equal } from 'node:util';
import { api, site } from './context';
import { checkReport } from './report-key-run';

const path = '/admin/pageFields/materialAccessory/references';
const sample = '860723000000222';
function check(value: unknown): asserts value {
  if (!value) throw Error('引用批量读取边界核验失败');
}

// 沿用 RK-210C 的原库、单仓两批次与多选显示值预检。PageRecords.references 按原始数量限流，再去重。
// 原生页面只请求一个已证实有值的主键。追加 GET 沿用该请求的身份，既不拼凑其他主键，也不替换页面响应。
test('RL-02 辅料引用列表和详情按去重前 100 项限量，超限拒绝后仍可回读', async ({ browser }, info) => {
  check(process.env.QA_DI_REF_DEV === 'verified-original-di-plus' && process.env.BASE_URL === site &&
    info.project.use.headless && info.project.use.trace === 'off' && info.project.use.video === 'off' &&
    info.project.use.screenshot === 'off' && !process.env.DEBUG && !process.env.PWDEBUG);
  const started = new Set<string>(), passed = new Set<string>();
  await checkReport(browser, info, true, async (route, native) => {
    const request = route.request();
    const u = new URL(request.url()), q = u.searchParams, view = q.get('view');
    check(request.method() === 'GET' && !request.postDataBuffer() && !request.redirectedFrom() &&
      u.origin === api && !u.username && !u.password && !u.hash && u.pathname === path &&
      q.size === 2 && q.get('ids') === sample && (view === 'list' || view === 'detail'));
    if (started.has(view)) return;
    started.add(view);
    // checkReport 已核实当前行、唯一值和数据库显示摘要。额外核对只读投影不附带选项、规则和原始字段。
    const data = native as { columns: { code: string; label: string }[]; rows: { id: string; values: object }[] };
    console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'RL-02-shape',view,columns:data.columns.length,
      columnKeys:Object.keys(data.columns[0]||{}).filter(s=>/^[a-zA-Z]+$/.test(s)),rowKeys:Object.keys(data.rows[0]||{}).filter(s=>/^[a-zA-Z]+$/.test(s))}));
    check(equal(Object.keys(data).sort(), ['columns', 'rows']) && data.columns.length > 0 &&
      data.columns.every(c => equal(Object.keys(c).sort(), ['code', 'label']) &&
        /^ext_[0-9]+$/.test(c.code) && typeof c.label === 'string' && c.label.trim()) &&
      new Set(data.columns.map(c => c.code)).size === data.columns.length &&
      data.rows.length === 1 && data.rows[0].id === sample && equal(Object.keys(data.rows[0]).sort(), ['id', 'values']));
    for (const size of [0, 100, 101, 1]) {
      const url = new URL(u.href);
      if (size === 0) url.searchParams.delete('ids');
      else url.searchParams.set('ids', Array<string>(size).fill(sample).join(','));
      const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 15000 });
      try {
        const actual = new URL(response.url());
        check(response.status() === 200 && actual.origin === api && actual.pathname === path &&
          actual.searchParams.get('view') === view && actual.searchParams.get('ids') === url.searchParams.get('ids') &&
          response.headers()['content-type']?.includes('application/json'));
        const body = await response.json();
        if (size === 101) {
          check(body.code === 30001 && body.data == null &&
            (body.msg ?? body.message) === '来源主键须为正整数，且最多 100 项');
        } else {
          check(body.code === 0 && equal(body.data, size ? data : { columns: data.columns, rows: [] }));
        }
        console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'RL-02-' + view + '-' + size, view, rawIds: size,
          distinctIds: Number(size > 0), code: body.code, status: response.status(),
          rows: body.data?.rows.length ?? 0, expected: size === 101 ? '先限量再去重' : size ? '命中唯一演练行且显示值一致' : '仅列',
          verified: true }));
      } finally { await response.dispose(); }
    }
    passed.add(view);
  });
  check(passed.size === 2 && passed.has('list') && passed.has('detail'));
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'RL-02-complete', nativeViews: passed.size,
    extraGets: 8, writes: 0, verified: true }));
});
