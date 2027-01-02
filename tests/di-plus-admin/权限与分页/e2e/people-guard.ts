import { type BrowserContext, type Page, type Request } from '@playwright/test';
import { createHash } from 'node:crypto';
import { api, site } from './context';
import { batch, catalog, check, departmentId, fields, layout, member, note, peer, roleList, roles, same, steps, userPage, users,
  validId, viewerIdentity, workspace, writes, type Driver, type Key, type State, type Step, type Validator } from './people-contract';

const localAsset = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const readable = new Set(['/admin/department/tree', '/admin/dataScope/list', '/admin/menu/list', '/admin/department/options',
  '/admin/position/list', roleList]);
const schema = workspace + '/extensions', pagePath = workspace + '/page', download = workspace + '/export';
const metadata = new Set(['/admin/pageFields/productSize/extensions', schema, layout]);
type Ticket = { step: Step; body: object; validate?: Validator; sent?: Request };
export type Journal = {
  state: State; menuIds: string[]; apply: boolean; index: number;
  evidence(step: Step, phase: 'sent' | 'ack' | 'read', facts: object): void;
  loginSecret(): string; protectInitial(password: string): void;
  checkpoint(step: Step, viewer: Page, facts: object): Promise<void>;
};
export function guardedPages(page: Page, manager: Page, viewer: Page, journal: Journal) {
  const { state, menuIds, apply, evidence, loginSecret } = journal;
  const confirmed = new Set<Page>(), explicit = new Map<Page,string>();
  const { a, b } = state;
  let locked = false, identity = '', pending: Ticket | undefined, awaitingRead: Step | undefined;
  const active = () => [a,b].filter(r => !!r.id);
  const guard = () => check(!locked && !pending, '存在越界请求或结果未明');
  const stepPage = (step: Step) => {
    const endpoint = writes[step][1];
    if (endpoint === layout) return manager;
    if (endpoint.startsWith(catalog) || endpoint.startsWith(workspace) || endpoint === '/admin/login') return viewer;
    return page;
  };
  function normalizeBody(step: Step, body: any) {
    if (writes[step][1] === roles + '/menu') {
      for (const key of ['beforeMenuIdList', 'menuIdList']) {
        check(Array.isArray(body[key]) && body[key].every((id: unknown) => ['string', 'number'].includes(typeof id)), '菜单主键异常');
        body[key] = body[key].map(String).sort();
      }
    }
    if (writes[step][1] === fields) body.changes.sort((a: Key, b: Key) =>
      (a.resourceCode + '/' + a.fieldCode).localeCompare(b.resourceCode + '/' + b.fieldCode));
    return body;
  }

  function allowRoleRead(url: URL) {
    const p = url.pathname, q = url.searchParams;
    const { roleId, userId, peerId } = state;
    const owned = (id: string | null) => !!id && [userId, peerId].includes(id);
    if (readable.has(p) || /^\/admin\/role\/menu\/\d+$/.test(p)) return !url.search;
    if (p === userPage) {
      if (!q.get('keyword')) q.set('keyword', member.username);
      return q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '')
        && [...q.keys()].every(k => ['keyword', 'disabledFlag', 'pageNum', 'pageSize'].includes(k))
        && [member,peer].some(m => Object.values(m).includes(q.get('keyword') ?? ''));
    }
    if ([userId, peerId].some(id => id && p === users + '/' + id)) return !url.search;
    if (p === users + '/direct-permissions') return q.size === 1 && owned(q.get('userId'));
    if (p === '/admin/basic/warehouse/tree' && owned(q.get('userId')))
      return q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
    if (!roleId) return false;
    if (p === roles + '/dataScope/list/' + roleId) return !url.search;
    if (q.get('roleId') !== roleId) return false;
    if (p === fields) return q.size === 1;
    if (p === roles + '/user/page') return q.size === 3 && q.get('pageNum') === '1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '');
    return p === '/admin/basic/warehouse/tree' && q.size === 2 && ['grantRead', 'grantOperate'].includes(q.get('purpose') ?? '');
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
        check(keys('keyword', 'page', 'size', 'extensionFilter') && q.get('page') === '1' && /^[1-9]\d{0,2}$/.test(q.get('size') ?? ''), '工作簿首屏范围不符');
        if (q.has('extensionFilter')) check(page === viewer && q.get('keyword') === batch && state.peerId && state.fieldCode
          && ['@me',state.peerId].some(id => q.get('extensionFilter') === JSON.stringify({ [state.fieldCode]: [id] })), '筛选未限定到两名演示成员');
        narrow();
      }
    } else if (resource === workspace + '/references') {
      check(keys('ids', 'view') && ['list', 'detail'].includes(q.get('view') ?? '') && (!q.get('ids') || ownIds()), '引用范围不符');
    } else check(!url.search && (metadata.has(resource) && (resource !== layout || page === manager) ||
      active().some(r => resource === catalog + '/' + r.id)), '未授权的只读路径');
  }

  function checkRead(p: string, at: Page, result: any, url: URL) {
    if (p === '/admin/login') {
      if (at === viewer) viewerIdentity(result, state);
      else {
        check(typeof result.id === 'string' && result.administratorFlag === true && result.disabledFlag === false &&
          result.permissionVersion && (!identity || identity === result.id), '管理员身份未确认');
        identity = result.id;
      }
      confirmed.add(at);
    } else if (p === '/admin/menu/list') {
      check(Array.isArray(result), '菜单未返回');
      driver.menus = result;
    } else if (p === userPage) {
      check(Array.isArray(result.list) && Number(result.total) === result.list.length && result.list.length <= 1, '查重不唯一');
      const row = result.list[0];
      if (!row) return;
      const isPeer = row.username === peer.username, m = isPeer ? peer : member;
      const key = isPeer ? 'peerId' : 'userId', creating = isPeer ? 'create-peer' : 'create-viewer';
      check(Object.values(m).includes(url.searchParams.get('keyword') ?? '') && row.username === m.username
        && row.realName === m.realName && row.departmentId === departmentId && row.administratorFlag === false
        && validId(row.id) && ![identity,state.roleId,isPeer ? state.userId : state.peerId].includes(row.id)
        && (state[key] ? row.id === state[key] : (pending?.step === creating && pending.sent || awaitingRead === creating)),
      '成员存在冲突或身份不符');
      state[key] = row.id;
    } else if (p === catalog + '/page' || p === catalog + '/list' || p === pagePath) {
      const rows = Array.isArray(result) ? result : result.list ?? result.rows;
      check(Array.isArray(rows) && rows.length <= 2 && rows.every(row => active().some(r => r.id === row.id && r.code === row.code)), '存在非本批记录');
    } else if (p === '/admin/product/size/page') {
      check(Number(result.total) === 0 && !result.list.length, '新组不应有尺码');
    }
  }

  function authorize(request: Request, at: Page, url: URL) {
    const t = pending;
    check(apply && !locked && t && !t.sent && !awaitingRead && t.step === steps[journal.index]
      && stepPage(t.step) === at && request.headers().origin === site, '未获单笔授权');
    const step = t.step, [method, path] = writes[step];
    check(method === request.method() && path === url.pathname && (step === 'login' || confirmed.has(at))
      && (at !== viewer || step === 'login' || state.signedIn), '操作位置或身份不符');
    if (path === download) {
      check(!request.postData() && url.searchParams.size === 2 && url.searchParams.get('keyword') === batch
        && url.searchParams.get('template') === 'false' && active().length === 2 && a.id !== b.id && state.revision === 3, '导出范围不符');
      t.validate?.(undefined, url);
    } else {
      check(!url.search, '禁止额外写入参数');
      if (step === 'logout') check(!request.postData() && state.signedIn, '退出请求异常');
      else {
        const body = request.postDataJSON();
        check(/^application\/json\b/i.test(request.headers()['content-type'] ?? '') && JSON.stringify(body) === request.postData(), '请求体不规范');
        if (step === 'login') {
          check(!request.headers().authorization && typeof body.password === 'string' && body.password.length > 5
            && body.password !== loginSecret() && same({ ...body, password: '' },
              { username: member.username, password: '', emailCode: '', captchaCode: '', captchaUuid: '', loginDevice: 1 }), '普通成员登录参数不符');
        } else if (path === layout) {
          check(t.validate, '未提供布局范围');
          t.validate(body, url);
        } else check(same(normalizeBody(step, body), normalizeBody(step, t.body)), '请求载荷超出批准范围');
      }
    }
    t.sent = request;
    evidence(step, 'sent', { method, path });
    return step;
  }

  async function install(owner: BrowserContext) {
    await owner.route('**/*', async route => {
      const request = route.request(), method = request.method(), url = new URL(request.url());
      const path = url.pathname, q = url.searchParams;
      let phase = 'origin';
      try {
        const at = request.frame().page();
        check([page, manager, viewer].includes(at) && at.mainFrame() === request.frame() && !request.redirectedFrom()
          && !url.username && !url.password && [site, api].includes(url.origin), '来源不符');
        if (method === 'GET' && url.origin === site && localAsset.test(path)) return await route.continue();
        check(url.origin === api && new Set(q.keys()).size === q.size, '仅允许原开发接口');
        const support = !url.search && (['/admin/login', '/admin/login/permission-version', '/admin/login/two-factor',
          '/admin/support/message/unread-count', '/admin/support/dict/data/list'].includes(path) ||
          /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(path));
        phase = 'read';
        const read = method === 'GET' && path !== download;
        if (read || (method === 'OPTIONS' && (!pending || writes[pending.step][1] !== path))) {
          if (at !== viewer && path === '/admin/support/feedback/page') {
            check(q.size === 2 && q.get('pageNum') === '1' && q.has('pageSize'), '反馈范围异常');
            q.set('startDate','2000-01-01');
            q.set('endDate','2000-01-01');
          } else if (!support && at === page) check(allowRoleRead(url), '角色只读范围未准入');
          else if (!support) guardRead(url, at);
        }
        if (method === 'OPTIONS') return await route.continue();
        check(['fetch','xhr'].includes(request.resourceType()), '非原生业务请求');
        phase = 'ticket';
        const step = read ? undefined : authorize(request, at, url);
        phase = 'response';
        const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 25_000 });
        try {
          const status = response.status();
          if (step && path === download) {
            const bytes = await response.body();
            check(status === 200 && response.headers()['content-disposition']?.includes('.xlsx') &&
              bytes.subarray(0, 2).toString() === 'PK', '导出未取得工作簿');
            evidence(step, 'ack', { status, code: 0, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
          } else {
            const result = await response.json();
            if (step) {
              if (result.code === 0 && status === 200) {
                if (step === 'create-role') {
                  check(validId(result.data) && result.data !== identity, '角色主键异常');
                  state.roleId = result.data;
                } else if (step === 'create-viewer') {
                  check(typeof result.data === 'string' && result.data.length > 5, '测试成员创建未确认');
                  journal.protectInitial(result.data);
                } else if (step === 'login') {
                  viewerIdentity(result.data, state);
                  state.signedIn = true;
                  confirmed.add(viewer);
                } else if (step === 'logout') state.signedIn = false;
                else if (path === catalog) {
                  const r = step === 'create-a' ? a : b;
                  check(!r.id && validId(result.data) && ![identity, state.roleId, state.userId, state.peerId, a.id, b.id].includes(result.data), '尺码组主键异常');
                  r.id = result.data;
                }
              }
              evidence(step, 'ack', { status, code: result.code });
            }
            check(status === 200 && result.code === 0, '业务应答异常');
            if (read) checkRead(path, at, result.data, url);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (error) {
        const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/people-[\w.-]+\.ts:\d+/g)].slice(0, 5).map(m => m[0]) : [];
        locked = true;
        note('deny', { actor: '本批守卫', phase, lines, step: steps[journal.index], method,
          path: url.origin === api && /^\/admin\/[\w/-]+$/.test(path) ? path.replace(/\d{6,}/g, ':id') : '其他' });
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
  }

  const driver: Driver = {
    page, manager, viewer, confirmed, explicit, guard, state, menuIds, loginSecret, menus: [],
    async submit(step, body, action, validate) {
      guard();
      const at = action.page(), [method, path] = writes[step];
      check(apply && identity && step === steps[journal.index] && !awaitingRead && at === stepPage(step)
        && (step === 'login' || confirmed.has(at)), '操作顺序或页面身份不符');
      const input = path === users ? { ...(step === 'create-peer' ? peer : member), phone: undefined, departmentId,
        roleId: step === 'create-peer' ? undefined : state.roleId } : body;
      note(step + '-intent', { actor: at === viewer ? '专属普通成员' : '管理员', method, path, input });
      const ticket: Ticket = pending = { step, body, validate };
      const [response] = await Promise.all([at.waitForResponse(r => r.request() === ticket.sent, { timeout: 45_000 }), action.click()]);
      check(!locked && response.status() === 200, '操作未确认');
      const result = path === download ? await response.body() : (await response.json()).data;
      awaitingRead = step;
      pending = undefined;
      return path === users ? undefined : result;
    },
    async verified(step, facts = {}) {
      guard();
      check(awaitingRead === step && steps[journal.index] === step, '回读顺序不符');
      await journal.checkpoint(step, viewer, facts);
      awaitingRead = undefined;
      guard();
    },
  };
  return { driver, install };
}
