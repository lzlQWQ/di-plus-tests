import { test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { admin, api, site } from './context';
import { brandDesign } from './brand-design';

const design='/admin/system/pageDesign/productBrand';
const fields='/admin/pageFields/productBrand/extensions';
const list='/admin/product/brand/page';
const hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const note=(stepId:string,data:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,actor:'原开发库测试管理员',...data}));
function ensure(ok:unknown):asserts ok { if (!ok) throw Error('品牌发布预演条件不符'); }

test('BR-020 品牌原生设计截停与原稿逐字预演',async({browser},info)=>{
  test.setTimeout(180000);
  ensure(!info.retry && !info.project.retries && info.config.workers===1 && info.project.use.trace==='off'
    && info.project.use.screenshot==='off' && info.project.use.video==='off' && info.project.use.headless
    && process.env.DI_BRAND_PREVIEW==='DEMO-BR-0102A' && !process.env.DI_ROLE_APPLY && !process.env.DEBUG && !process.env.PWDEBUG);
  const cwd=path.resolve(__dirname,'../../../../..');
  const source=path.join(cwd,'output/playwright/brand-0102-55/check_design.py');
  ensure(hash(readFileSync(source)).toUpperCase()==='C01476A5704B7AFA5B8A548A93A7CE5428C7455B26A9F977B128404E28F82FB0');
  const ctx=await admin(browser,1366);
  const page=await ctx.newPage();
  let actor=false,blocked=false,layouts=0,lists=0,schemas=0;
  let raw:Buffer|undefined;
  ctx.on('page',()=>{blocked=true;});
  await ctx.route('**/*',async route=>{
    const req=route.request(), method=req.method(), url=new URL(req.url()), p=url.pathname, q=url.searchParams;
    try {
      ensure(!blocked && !req.redirectedFrom() && !url.username && !url.password && req.frame()===page.mainFrame());
      if (url.origin===site && method==='GET' && /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/.test(p))
        return await route.continue();
      ensure(url.origin===api);
      if (method==='OPTIONS') return await route.continue();
      if (method==='PUT') {
        ensure(!raw && p===design && !url.search && actor && layouts===2 && schemas && lists && req.headers().origin===site);
        const body=req.postDataBuffer();
        ensure(body && body.length<262145);
        raw=body;
        return await route.abort('blockedbyclient');
      }
      ensure(method==='GET' && !req.postDataBuffer() && q.size===new Set(q.keys()).size);
      if (p===list || p==='/admin/support/feedback/page') {
        ensure(q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize')||'') &&
          [...q.keys()].every(k=>['pageNum','pageSize'].includes(k)));
        if (p===list) q.set('keyword','DEMO-BR-0102A');
        else {q.set('startDate','2000-01-01');q.set('endDate','2000-01-01');}
      } else ensure(!q.size && ([design,fields,'/admin/login','/admin/login/permission-version','/admin/support/message/unread-count',
        '/admin/support/dict/data/list','/admin/support/tableColumn/30003'].includes(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)));
      const res=await route.fetch({url:url.href,maxRetries:0,maxRedirects:0,timeout:25000});
      try {
        ensure(res.status()===200);
        const {code,data}=await res.json();
        ensure(code===0);
        if (p==='/admin/login') {
          ensure(data.administratorFlag===true && data.disabledFlag===false && data.permissionVersion &&
            hash(JSON.stringify(['user',['id'],[['integer',data.id]]])).toUpperCase()==='97C633BB2FA8558300F61B3CEC2D133C37819AC91695F8749B0776C52628FF36');
          actor=true;
        } else if (p===list || p==='/admin/support/feedback/page') {
          ensure(data.list.length===0 && Number(data.total)===0);
          if(p===list) lists++;
        } else if (p===fields) {ensure(data.revision===38);schemas++;}
        else if (p===design) {ensure(actor && data.page.revision===38 && data.page.fields.length===18);layouts++;}
        await route.fulfill({response:res});
      } finally {await res.dispose();}
    } catch {
      if (!blocked && !page.isClosed()) note('brand-denied',{method,route:url.origin===api && /^\/admin\/[\w/-]+$/.test(p)?p.replace(/\d+/g,'#'):'static'});
      blocked=true;
      await route.abort('blockedbyclient').catch(()=>{});
    }
  });
  try {
    await brandDesign(page,'add');
    ensure(raw && actor && !blocked && layouts===2);
    note('brand-held',{layouts,schemas,lists,bodySha256:hash(raw),writes:0});
  } catch(e) {
    note('brand-stop',{layouts,schemas,lists,blocked,lines:[...String((e as Error).stack).matchAll(/brand-[\w.]+\.ts:(\d+)/g)].map(m=>m[1])});
    throw Error('品牌预演已停止，未放行发布');
  } finally {await ctx.close();}
  const result=spawnSync('python',['-I','-B','-X','utf8',source],{cwd,input:raw,windowsHide:true,timeout:120000,encoding:'utf8'});
  const proof=JSON.parse(result.stdout||'{}');
  note('brand-replay',{stage:proof.stage,lines:proof.lines,verified:proof.verified,before:proof.beforeSha256,fields:proof.originalFieldsExact,
    restored:proof.wholeRestored,body:proof.bodySha256,writes:0});
  ensure(!result.status && proof.verified===true && proof.synthetic===false && proof.bodySha256===hash(raw) &&
    proof.originalFieldsExact===18 && proof.beforeSha256===proof.restoredSha256 && proof.wholeRestored===true);
});
