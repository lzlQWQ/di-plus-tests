import { expect, type Browser } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { admin, api, site } from './context';
import { brandDesign } from './brand-design';

const batch = 'DEMO-BR-0102A';
const design = '/admin/system/pageDesign/productBrand';
const fields = '/admin/pageFields/productBrand/extensions';
const list = '/admin/product/brand/page';
const addHash = 'c30a93c5ecaec738ae71240dde3192e3efe716faf7499581cf3676cb777f7a83';
const actorHash = '97C633BB2FA8558300F61B3CEC2D133C37819AC91695F8749B0776C52628FF36';
const checkerHash = 'F8D2CACEB2866C36427F46DFA277E5D39DFE95FA3551C4543789A5791A11BE18';
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const validCode = (value: string) => typeof value === 'string' && /^ext_[1-9]\d{15,18}$/.test(value);
const field = { name: '品牌核对人0102A', kind: 'USERS', anchor: 'record', active: true,
  required: false, serverValidate: true, searchable: true, inList: true };
type Column = Record<string, unknown> & { code: string };
type Witness = (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => Promise<void>;
function ensure(value: unknown, reason: string): asserts value {
  if (!value) throw Error('品牌发布：' + reason);
}

export async function publishBrand(browser: Browser, action: 'add' | 'remove', ids: { fieldCode: string }, witness: Witness) {
  const adding = action === 'add';
  const originalCode = ids.fieldCode;
  const revision = adding ? 39 : 40;
  const cwd = path.resolve(__dirname, '../../../../..');
  const source = path.join(cwd, 'output/playwright/brand-0102-55/check_change.py');
  const guard = () => {
    ensure(process.env.DI_ROLE_APPLY === batch && !process.env.DEBUG && !process.env.PWDEBUG, '批次或环境不符');
    ensure(ids.fieldCode === originalCode && (adding ? !originalCode : action === 'remove' && validCode(originalCode)), '字段编码异常');
    ensure(hash(readFileSync(source)).toUpperCase() === checkerHash, '校验脚本摘要不符');
  };
  let session = '', baseline = '';
  function inspectColumn(column: Column) {
    ensure(column && validCode(column.code) && !column.dictionary && !column.rule
      && Object.entries(field).every(([k, v]) => column[k] === v), '专属字段定义不符');
    return column.code;
  }

  // 首轮截停，独立校验结束后才以另一全新上下文重走页面。同一轮只接收一个 PUT。
  async function drive(preview?: Buffer) {
    guard();
    const ctx = await admin(browser, 1366);
    const page = await ctx.newPage();
    let blocked = false, actor = false, claimed = false, held = false, ack = false;
    let layouts = 0, schemas = 0, lists = 0;
    let raw: Buffer | undefined;
    let runtimeCode: string | undefined, editorCode: string | undefined;
    let runtimeRead = false, editorRead = false;
    ctx.on('page', () => { blocked = true; });
    await ctx.route('**/*', async route => {
      const req = route.request(), method = req.method(), url = new URL(req.url()), p = url.pathname, q = url.searchParams;
      try {
        ensure(!blocked && !req.redirectedFrom() && !url.username && !url.password && !url.hash
          && req.frame() === page.mainFrame(), '上下文异常');
        if (url.origin === site && method === 'GET'
          && /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p))
          return await route.continue();
        ensure(url.origin === api && q.size === new Set(q.keys()).size, '接口来源或参数异常');
        if (p === list || p === '/admin/support/feedback/page') {
          ensure(q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') || '')
            && [...q.keys()].every(k => ['pageNum', 'pageSize'].includes(k)), '分页异常');
          if (p === list) q.set('keyword', adding ? batch : batch + '-EMPTY');
          else { q.set('startDate', '2000-01-01'); q.set('endDate', '2000-01-01'); }
        } else ensure(!url.search && ([design, fields, '/admin/login', '/admin/login/permission-version',
          '/admin/support/message/unread-count', '/admin/support/dict/data/list', '/admin/support/tableColumn/30003'].includes(p)
          || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)), '非预期地址');
        if (method === 'OPTIONS') return await route.continue();
        if (method === 'PUT') {
          ensure(!claimed && p === design && actor && layouts === 2 && schemas && lists, '非预期或重复发布');
          claimed = true;
        }
        const after = ack;
        const headers = await req.allHeaders();
        ensure(!blocked && ['xhr', 'fetch'].includes(req.resourceType()) && !req.isNavigationRequest()
          && !Object.keys(headers).some(k => /^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k))
          && /^Bearer [^\s,]+$/.test(headers.authorization || ''), '请求头异常');
        const stamp = hash(headers.authorization);
        ensure(!session || session === stamp, '管理员会话变化');
        if (method === 'PUT') {
          guard();
          ensure(!raw && actor && stamp === session && p === design && !url.search && layouts === 2 && schemas && lists
            && headers.origin === site && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']), '发布前置条件不符');
          const body = req.postDataBuffer();
          ensure(body && body.length > 0 && body.length < 262145, '请求体大小异常');
          raw = body;
          const sha256 = hash(body);
          ensure(!adding || sha256 === addHash, '新增请求摘要变化');
          if (!preview) {
            await route.abort('blockedbyclient');
            held = true;
            return;
          }
          ensure(body.equals(preview) && sha256 === hash(preview), '与预演不一致');
          await witness(action, 'sent', { method, path: p, sha256 });
          guard();
          ensure(!blocked && actor && !page.isClosed() && layouts === 2, '放行前状态变化');
        } else ensure(method === 'GET' && !req.postDataBuffer(), '非预期请求');

        const res = await route.fetch({ url: url.href, maxRetries: 0, maxRedirects: 0, timeout: 30_000 });
        try {
          ensure(res.status() === 200 && res.headers()['content-type']?.includes('application/json'), 'HTTP 响应异常');
          const { code, data } = await res.json();
          ensure(code === 0, '业务响应异常');
          if (method === 'PUT') {
            await witness(action, 'ack', { status: res.status(), code });
            ack = true;
          } else if (p === '/admin/login') {
            ensure(data.administratorFlag === true && data.disabledFlag === false && data.permissionVersion
              && hash(JSON.stringify(['user', ['id'], [['integer', data.id]]])).toUpperCase() === actorHash
              && (!session || session === stamp), '管理员身份不符');
            session = stamp;
            actor = true;
          } else if (p === list || p === '/admin/support/feedback/page') {
            ensure(data.list.length === 0 && Number(data.total) === 0, '列表未收窄');
            if (p === list) lists++;
          } else if (p === fields) {
            ensure(data.revision === (after ? revision : revision - 1) && Array.isArray(data.fields), '运行时修订不符');
            if (!after) schemas++;
            else {
              const matches: Column[] = data.fields.map((entry: { field: Column }) => entry.field)
                .filter((f: Column) => f.name === field.name || (!adding && f.code === originalCode));
              ensure(matches.length === Number(adding), '运行时新增或撤列不符');
              const readCode = adding ? inspectColumn(matches[0]) : originalCode;
              ensure(!runtimeCode || runtimeCode === readCode, '运行时编码变化');
              runtimeCode = readCode;
            }
          } else if (p === design) {
            const draft = data.page;
            ensure(actor && draft.revision === (after ? revision : revision - 1) && !draft.removed?.length
              && draft.fields.length === (draft.revision === 39 ? 19 : 18), '设计稿修订或数量不符');
            const original: Column[] = draft.fields.slice(0, 18);
            const digest = hash(JSON.stringify(original));
            ensure((!baseline || baseline === digest) && original.every(f => f.name !== field.name && f.code !== originalCode),
              '原有定义发生变化');
            baseline = digest;
            if (!after) layouts++;
            else {
              const readCode = adding ? inspectColumn(draft.fields[18]) : originalCode;
              ensure((!editorCode || editorCode === readCode) && original.every(f => f.code !== readCode), '发布后编码异常');
              editorCode = readCode;
            }
          }
          await route.fulfill({ response: res });
          if (after && p === fields) runtimeRead = true;
          if (after && p === design) editorRead = true;
        } finally { await res.dispose(); }
      } catch {
        if (!blocked) console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'brand-publish-stop', action, method,
          path: url.origin === api && /^\/admin\/[\w/-]+$/.test(p) ? p.replace(/\d+/g, '#') : 'static', layouts, schemas, lists, ack }));
        blocked = true;
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    try {
      await brandDesign(page, action, adding ? undefined : originalCode);
      await expect.poll(() => blocked || (preview ? ack && runtimeRead && editorRead : held), { timeout: 150_000 }).toBe(true);
      ensure(!blocked && raw && actor && layouts === 2 && schemas && lists, '页面发布流程中断');
      if (preview) {
        ensure(ack && runtimeRead && editorRead && runtimeCode && runtimeCode === editorCode, '发布后双读不一致');
        if (adding) ids.fieldCode = runtimeCode;
        await witness(action, 'read', { verified: true, revision, fieldCode: ids.fieldCode });
      }
      return raw;
    } finally { await ctx.close(); }
  }

  const raw = await drive();
  guard();
  const result = spawnSync('python', ['-I', '-B', '-X', 'utf8', source, action, ...(adding ? [] : [originalCode])],
    { cwd, input: raw, windowsHide: true, timeout: 120_000, encoding: 'utf8' });
  ensure(!result.error && result.status === 0, '独立预演失败');
  let proof;
  try { proof = JSON.parse(result.stdout); } catch { throw Error('品牌预演回执不可解析'); }
  ensure(proof?.verified === true && proof.synthetic === false && proof.originalFieldsExact === 18 && proof.wholeRestored === true
    && proof.bodySha256 === hash(raw) && (!adding || proof.bodySha256 === addHash), '独立预演回执不符');
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'brand-replay-' + action, verified: true, writes: 0,
    originalFieldsExact: proof.originalFieldsExact, wholeRestored: proof.wholeRestored, bodySha256: proof.bodySha256 }));
  await drive(raw);
}
