import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';

const batch = 'DEMO-REQ-02';
const publicConfig = 'noLoginController/getDefalutTenantCode';
const menuPath = 'smUser/getUserMenuAndGroup';
const shell = new Set([publicConfig, 'smParameterValue/getTenantField', 'noLoginController/getLangsSetting',
  'smTenantModule/isModuleGranted']);
const screens = [
  {id:'A14', module:'smBillRequired', title:'单据必填项设置', table:'.vxeTable-style', params:['smBillRequired']},
  {id:'A17', module:'mbUser', title:'移动用户', table:'#mbUser-tableList', params:['mbUser']},
  {id:'A18', module:'mbRole', title:'移动角色', table:'#mbRoleUser-tableList', params:['mbRole','mbRoleUser']},
  {id:'A19', module:'mbRoleModule', title:'移动授权', table:'#mbRoleModule-tableList', params:['mbRoleModule','mbRole']},
];
const tree = 'smBillRequired/getTreePage', list = 'smBillRequired/listPage';
const paramsPath = 'smUser/getUserParams';
type Grant = {query:boolean; edit:boolean; remove:boolean; export:boolean; reset:boolean; print:boolean};
type Menu = { menuName?: string };
type Group = { menus?: Menu[]; subGroups?: Group[] };

function menuFacts(groups: Group[]) {
  function flatten(nodes: Group[]): Menu[] {
    check(Array.isArray(nodes));
    return nodes.flatMap(g => {
      check(g && (!g.menus || Array.isArray(g.menus)));
      return [...(g.menus ?? []), ...flatten(g.subGroups ?? [])];
    });
  }
  const menus = flatten(groups);
  return screens.map(({id, title, module}) => ({
    id, title, module, count: menus.filter(m => String(m.menuName || '').replace(/\s/g,'') === title).length,
  }));
}

async function reveal(page: Page, title: string) {
  const menu = page.locator('.el-menu-item').filter({ hasText: new RegExp('^\\s*' + title + '\\s*$') });
  await menu.waitFor({ state: 'attached' });
  await expect(menu).toHaveCount(1);
  for (const parent of await menu.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," el-submenu ")]').all()) {
    if (await menu.isVisible()) break;
    await parent.locator(':scope > .el-submenu__title').hover();
  }
  await expect(menu).toBeVisible();
  return menu;
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('核验条件未满足');
}
function readState(origin: string) {
  const saved = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($raw,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))'],
    { input: readFileSync(process.env.DI_OLD_STATE!), encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 48_000_000 });
  check(saved.status === 0 && !saved.stderr && saved.stdout.trim());
  const access = JSON.parse(Buffer.from(saved.stdout.trim(), 'base64').toString());
  check(access.origin === origin && access.state.origins.length === 1 && access.state.origins[0].origin === origin
    && access.state.cookies.every((c: {domain: string}) => c.domain === new URL(origin).hostname));
  return access;
}

test('YZ-REQ-02 旧站单据必填配置、移动用户和角色授权只读核验', async ({ browser }, info) => {
  test.setTimeout(155_000);
  const out = scenarioRunDir(path.resolve(__dirname, '..'));
  const events: object[] = [];
  const blocked = { websocket: 0, external: 0, redirect: 0, other: 0, business: 0, preferences: 0 };
  const note = (stepId: string, facts: object) => {
    const record = { stepId, at: new Date().toISOString(), batch, account: '旧站专用测试岗', ...facts };
    events.push(record);
    console.log('[TEST_CONTEXT]', JSON.stringify(record));
  };
  let stage = 'identity', unsafe = false, received = 0;
  const menus: ReturnType<typeof menuFacts>[] = [];
  const grants = new Map<string, Grant>();
  let screen: typeof screens[number] | undefined;
  let treeCount = -1, fieldCount = -1, selected = '', started = false, listed = false, reads = 0;
  let alerts = 0;
  let detailFields: string[] = [];
  const targets = [{id:'1',module:'baItem',count:1},{id:'86',module:'baProvider',count:3}];
  const located = new Map<string,{index:number;name:string}>();
  // 只校验已下发的权限，不导出个人参数、移动账号、角色、备注或其他资料。
  const permit = (code:string) => /^smTheme$|^mainVue(?:cn)?$/.test(code) || screen?.params.includes(code);
  const checkJson = (req: import('@playwright/test').Request, base:string) => {
    check(!unsafe && screen?.id==='A14' && req.method()==='POST' && !new URL(req.url()).search &&
      req.headers().origin===base && ['xhr','fetch'].includes(req.resourceType()) &&
      /^application\/json\b/i.test(req.headers()['content-type'] || ''));
    const body = req.postDataJSON();
    check(body && JSON.stringify(body) === req.postData());
    return body;
  };
  let ctx: BrowserContext | undefined;
  try {
    const base = process.env.DI_OLD_ORIGIN ?? '';
    check(!info.retry && !info.project.retries && info.config.workers === 1 && process.env.TEST_RUN_DIR &&
      process.env.DI_OLD_REQUIRED === batch && !process.env.DI_ROLE_APPLY && !process.env.DI_UA_APPLY && !process.env.DEBUG && !process.env.PWDEBUG &&
      info.project.use.headless && info.project.use.video === 'off' && info.project.use.screenshot === 'off' && info.project.use.trace === 'off');
    check(createHash('sha256').update(base).digest('hex') === '9e79289c63f9440cfc055bfd66e05532425dbf601c0995fe5a482c2484f479da'
      && new URL(base).port === '30085');
    const access = readState(base);
    ctx = await browser.newContext({ storageState: access.state, serviceWorkers: 'block',
      locale: 'zh-CN', viewport: { width: 1920, height: 1080 }, acceptDownloads: false });
    await ctx.routeWebSocket('**/*', async socket => { blocked.websocket++; await socket.close(); });
    await ctx.addInitScript(({ site, session }: {site: string; session: Record<string, string>}) => {
      if (location.origin === site) for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
    }, { site: base, session: access.session });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    const urlFor = (name: string) => base + '/smagar/' + name;
    ctx.on('page', extra => { unsafe = true; void extra.close().catch(()=>{}); });
    page.on('download', download => { unsafe = true; void download.cancel().catch(()=>{}); });
    page.on('dialog', dialog => {
      if (dialog.type()!=='alert') unsafe=true;
      else alerts++;
      void dialog.dismiss().catch(()=>{});
    });
    await ctx.route('**/*', async route => {
      const req = route.request();
      try {
        const u = new URL(req.url());
        if (u.origin !== base || u.username || u.password || req.redirectedFrom() || req.frame() !== page.mainFrame()) {
          blocked.external++;
          return await route.abort();
        }
        const key = u.pathname.startsWith('/smagar/') ? u.pathname.substring(8) : '';
        const asset = req.method() === 'GET' && /^mes\/(?:index\.html|[\w@./+-]+\.(?:js|css|woff2?|ttf|ico|json)|(?:icons|assets|static)\/[\w@./+-]+\.(?:png|svg|webp))$/.test(key);
        const params = new URLSearchParams(req.postData() ?? '');
        const preferences = key === paramsPath && req.method() === 'POST' && !u.search &&
          [...params.keys()].every(k => ['moduleCodes', 'useLang', 'isShowLoading'].includes(k)) &&
          params.getAll('moduleCodes').length === 1 &&
          params.get('moduleCodes')!.split(',').every(permit);
        const boot = ['POST', 'GET'].includes(req.method()) && shell.has(key);
        if (key === tree) {
          const b = checkJson(req,base);
          check(!started && b.name === '' && Object.keys(b).length===1);
          started = true;
        } else if (key === list) {
          const b = checkJson(req,base);
          check(!listed && started && treeCount>0 && !!selected && String(b.requiredId)===selected &&
            b.pageNO===1 && [50,100,200,500,1000].includes(b.pageSize) &&
            ['','id','field','caption'].includes(b.sortName ?? '') && ['','asc','desc'].includes(b.sortOrder ?? '') &&
            !b.name && !b.caption && !b.field && !b.isChanged &&
            Object.keys(b).every(k=>['pageNO','pageSize','sortName','sortOrder','name','field','caption','requiredId','isChanged'].includes(k)));
          listed = true;
        } else if (key === menuPath) {
          check(req.method()==='POST' && !u.search && req.headers().origin===base &&
            ['xhr','fetch'].includes(req.resourceType()) && /^application\/json\b/i.test(req.headers()['content-type'] ?? ''));
          const body = req.postDataJSON();
          check(body && ['101','102'].includes(String(body.code)));
          received++;
        } else if (!asset && !boot && !preferences) {
          // 除默认项和白名单必填配置外，拦截业务数据、移动账号与角色、授权明细、生成、保存及个人偏好写回。
          if (key === 'smUser/saveUserParams') blocked.preferences++;
          else if (/^(?:mbUser\w*|mbRole\w*|smBillRequired|smModule|depot)\//i.test(key)) blocked.business++;
          else blocked.other++;
          return await route.abort('blockedbyclient');
        }
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15000 });
        try {
          if (response.status() >= 300 && response.status() < 400) {
            blocked.redirect++;
            return await route.abort();
          }
          if (preferences) {
            const requested = params.get('moduleCodes')!.split(',').filter(code=>screen?.params.includes(code));
            if (requested.length) {
              const body = await response.json();
              check(response.status() === 200 && body.code === 0);
              for (const module of requested) {
                const data = body.data?.[module];
                if (module==='mbRoleUser' && !data) continue;
                check(data && typeof data==='object');
                const has = new Set(String(data.grantCodes ?? '').split(','));
                const grant = {query:has.has('query'), edit:has.has('edit'), remove:has.has('delete'),
                  export:has.has('export'), reset:has.has('updatePwd'), print:has.has('print')};
                check(!grants.has(module) || JSON.stringify(grant)===JSON.stringify(grants.get(module)));
                grants.set(module,grant);
                note('grant',{module,path:key,status:200,code:0,...grant});
              }
            }
          }
          if (key === tree || key === list) {
            const body = await response.json();
            const rows = body.data?.rows;
            check(response.status()===200 && body.code===0 && Array.isArray(rows));
            if (key===tree) {
              treeCount = rows.length;
              for (const target of targets) {
                const index=rows.findIndex((r:{id:unknown})=>String(r.id)===target.id);
                if (index<0) continue;
                const row=rows[index];
                check(row.moduleCode===target.module && typeof row.name==='string' && row.name.trim());
                located.set(target.id,{index,name:row.name});
              }
              note('first-page',{rowCount:treeCount,targets:targets.filter(t=>located.has(t.id)).map(t=>t.module)});
              if (treeCount) {
                selected=String(rows[0].id);
                check(/^[1-9]\d{0,18}$/.test(selected));
              }
            } else {
              check(rows.every((r:{requiredId:unknown;field:unknown})=>String(r.requiredId)===selected && typeof r.field==='string'));
              fieldCount=rows.length;
              detailFields=rows.map((r:{field:string})=>r.field);
            }
            reads++;
            note('read',{path:key,status:200,code:0,rows:rows.length,selectedModule:key===list?(targets.find(t=>t.id===selected)?.module || '默认项'):undefined});
          }
          if (key === menuPath) {
            const body = await response.json();
            check(response.status() === 200 && body.code === 0 && Array.isArray(body.data?.rows) && body.data.rows.length);
            const facts = menuFacts(body.data.rows);
            note('authorized-menu', { path: menuPath, status: 200, code: 0, entries:facts });
            check(facts.every(x=>x.count===1));
            menus.push(facts);
          }
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch (err) {
        if (!page.isClosed()) {
          unsafe = true;
          note('request-error', { lines: lines(err) });
        }
        await route.abort().catch(()=>{});
      }
    });
    stage = 'tenant';
    const conf = await ctx.request.post(urlFor(publicConfig), { form: {}, maxRedirects: 0, maxRetries: 0 });
    const tenant = await conf.json();
    check(conf.ok() && tenant.code === 0 && /^[\w-]{1,64}$/.test(tenant.data));
    await conf.dispose();
    note('before', { expected: 'A14 与 A17 至 A19 各一项。核默认项、款号及供应商必填配置和授权按钮，不取移动人员及角色记录。' });
    stage = '主菜单';
    await page.goto(urlFor('mes/index.html#/main?tenantCode=' + encodeURIComponent(tenant.data)), { waitUntil: 'domcontentloaded' });
    await expect.poll(() => menus.length, { timeout: 25000 }).toBeGreaterThan(0);
    check(!unsafe);
    for (const entry of screens) {
      stage = entry.id + '-menu';
      if(entry.id!=='A14'){
        const previous=menus.length;
        await page.reload({waitUntil:'domcontentloaded'});
        await expect.poll(()=>menus.length,{timeout:25000}).toBeGreaterThan(previous);
      }
      const item = await reveal(page,entry.title);
      check(!unsafe && menus.length>0 && menus.every(m=>m.find(x=>x.id===entry.id)?.count===1));
      note('menu',{id:entry.id,module:entry.module,title:entry.title,visible:true,count:1});
      screen=entry;
      grants.clear();
      stage = entry.id + '-open';
      await item.click();
      await page.mouse.move(950,150);
      await page.locator(entry.table+':visible').first().waitFor();
      await expect.poll(()=>grants.has(entry.module)).toBe(true);
      const grant = grants.get(entry.module)!;
      check(grant.query && grant.edit && grant.remove && grant.export===(entry.id==='A14') &&
        grant.print===(entry.id==='A14') && !grant.reset);
      const header = page.locator(entry.id==='A18'?'.treeList-header:visible':'.list-header:visible');
      const button = (text:RegExp) => header.locator('button:visible').filter({hasText:text});
      const query = button(entry.id==='A18'?/^\s*刷\s*新\s*$/:/^\s*查\s*询\s*$/);
      stage = entry.id + '-controls';
      await expect(query).toHaveCount(Number(grant.query));
      note('ui',{id:entry.id,module:entry.module,queryGranted:grant.query,queryButtons:await query.count(),
        addButtons:await button(/^\s*新\s*增\s*$/).count(), saveButtons:await button(/^\s*保\s*存\s*$/).count(),
        tabs:entry.id==='A19'?await page.locator('.el-tabs__item:visible').count():undefined});
      if (entry.id==='A14') {
        stage='A14-config';
        await expect.poll(()=>treeCount).toBeGreaterThan(0);
        await expect.poll(()=>fieldCount).toBeGreaterThanOrEqual(0);
        check(reads===2 && located.size>0);
        const initial=selected;
        for (const target of targets) {
          const item=located.get(target.id);
          if (!item) continue;
          stage='A14-'+target.module;
          if (target.id!==selected) {
            const row = page.locator('.treeList-aside:visible .el-table__body tr.el-table__row').nth(item.index);
            await expect(row).toContainText(item.name.trim());
            selected=target.id;
            listed=false;
            fieldCount=-1;
            detailFields=[];
            await row.click();
          }
          await expect.poll(()=>fieldCount).toBe(target.count);
          const cells=page.locator('.vxeTable-style:visible .vxe-body--row:visible');
          await expect(cells).toHaveCount(target.count);
          check(detailFields.length===target.count && detailFields.every(field=>field.trim()));
          for (const [i,field] of detailFields.entries()) await expect(cells.nth(i)).toContainText(field);
          note('required',{module:target.module,configId:target.id,rows:fieldCount,allMatched:true});
        }
        check(reads===2+located.size-Number(located.has(initial)));
      }
      check(!unsafe && ctx.pages().length===1);
    }
    check(!unsafe && received === menus.length && menus.length>0);
    stage = 'complete';
  } catch (err) {
    note('interrupted', { stage, lines: lines(err) });
    throw Error('旧站必填和移动授权核验中止，阶段 ' + stage);
  } finally {
    await ctx?.close();
    note('end', { stage, received, verified: menus.length, blocked, unsafe, alerts, configurationReads:reads, mobileRecords:0, businessWrites:0,
      limitation: '仅核指定必填配置和当前岗授权入口。未生成字段、修改配置、访问移动数据或办理授权。' });
    writeFileSync(path.join(out, 'legacy-required.json'), JSON.stringify(events), {flag:'wx'});
    check(!unsafe);
  }
});

function lines(err: unknown) {
  return [...String((err as Error)?.stack).matchAll(/legacy-required\.spec\.ts:(\d+):/g)].map(m => m[1]);
}
