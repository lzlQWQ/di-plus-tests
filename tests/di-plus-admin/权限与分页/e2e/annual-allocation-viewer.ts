import type { BrowserContext, Route } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';
import { check, digest, fresh } from './annual-draft-contract';
import { allocationBatch as batch } from './annual-allocation-pages';
import { allocationProfile, type AllocationProfileStage, type FieldMap } from './annual-allocation-profile';

type Stage = Exclude<AllocationProfileStage,'empty'>;
type Ids = {roleId:string;userId:string;fieldCode:string};
type Action = 'login'|'logout';
type Witness = (step:Action,phase:'sent'|'ack'|'read',facts:Record<string,unknown>)=>void|Promise<void>;
const login='/admin/login', factor=login+'/two-factor', version=login+'/permission-version';
const support=[login,factor,version,'/admin/support/message/unread-count','/admin/support/dict/data/list'];
const native=/^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const issue=(e:any)=>/^[a-zA-Z][a-zA-Z0-9-]{1,64}$/.test(e?.issue || '') ? e.issue as string : 'viewer-runtime';

function identify(data:any,ids:Ids,expected?:Stage) {
  check(data?.id===ids.userId && data.username===batch && data.realName==='苏棠' &&
    data.departmentId==='860723000000011' && data.administratorFlag===false && data.disabledFlag===false &&
    (data.roleIdList==null || same(data.roleIdList,[ids.roleId])) && data.permissionVersion &&
    Array.isArray(data.menuList) && Array.isArray(data.fieldPermissions),'viewer-identity');
  const fields:FieldMap={};
  for (const f of data.fieldPermissions) {
    if (!f.canView && !f.canEdit) continue;
    const key=f.resourceCode+'.'+f.fieldCode;
    check(f.canView===true && typeof f.canEdit==='boolean' && !Object.hasOwn(fields,key),'viewer-field');
    fields[key]={canView:true,canEdit:f.canEdit};
  }
  const commands=new Set<string>();
  for (const m of data.menuList) {
    if (typeof m.webPerms==='string' && m.webPerms.includes(':')) commands.add(m.webPerms);
  }
  // 恢复后的权限与首次可编辑阶段一致，只有调用者提供阶段才能区分两者。
  const stage:Stage=expected ?? (Object.hasOwn(fields,'annualAllocation.'+ids.fieldCode)
    ? commands.has('annual:allocation:import') ? 'editable' : 'revoked' : 'base');
  check(['base','editable','revoked','restored'].includes(stage),'viewer-stage');
  const plan=allocationProfile(stage,ids.fieldCode);
  check(same([...commands].sort(),plan.commands.sort()) && same(fields,plan.fields) &&
    data.menuList.every((m:any)=>typeof m.apiPerms!=='string' || !m.apiPerms.includes(':') ||
      commands.has(m.apiPerms)),'viewer-grants');
  return stage;
}

// 使用调用方的专属普通岗上下文。页面关闭后，前端通过同源 localStorage 在下一页自行恢复登录。
export function createAllocationViewer(ctx:BrowserContext,ids:Ids,witness:Witness) {
  let busy=false, session='', owner='';
  async function run(step:Action|'verify',expected?:Stage,secret?:string) {
    // preview 到 revoked 之间保留着原分配页，不能再插入身份核验页或覆盖原拦截器。
    check(!busy && ctx.pages().length===0 && batch==='DEMO-AL-0102B' && process.env.BASE_URL===site &&
      process.env.DI_ROLE_BATCH===batch && fresh(ids.userId) && fresh(ids.roleId) && ids.userId!==ids.roleId,
      'viewer-window');
    const keys={...ids};
    const member=digest([keys.roleId,keys.userId]);
    check(!owner || owner===member,'viewer-owner');
    const approved=()=>check(process.env.DI_ROLE_APPLY===batch && process.env.DI_ROLE_BATCH===batch &&
      process.env.BASE_URL===site && same(ids,keys),'viewer-apply');
    if (step!=='verify') approved();
    if (step==='login') check(!session && typeof secret==='string' && secret.length>5,'viewer-login-input');
    busy=true;
    try {
      const page=await ctx.newPage();
      let failed='', active=0, last=Date.now(), stage:Stage|undefined, revision='', reads=0;
      let armed=false, sent=false, ack=false, anonymous=false;
      const deny=(why:string)=>{failed ||= why;};
      const extra=()=>deny('viewer-popup');
      const clean=()=>check(!failed && !page.isClosed() && ctx.pages().length===1 &&
        same(keys,ids),failed || 'viewer-closed');
      const method=step==='login'?'POST':'DELETE';
      const accepted=(path:string)=>support.includes(path) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(path);
      const identity=(data:any)=>{
        const found=identify(data,keys,expected);
        check((!revision || revision===String(data.permissionVersion)) && (!stage || found===stage),'viewer-version');
        revision=String(data.permissionVersion);
        stage=found;
        owner=member;
      };
      async function guard(route:Route) {
        const request=route.request(),url=new URL(request.url()),path=url.pathname,m=request.method();
        let tracked=false;
        try {
          clean();
          check(request.frame()===page.mainFrame() && !request.redirectedFrom() &&
            !url.username && !url.password && !url.hash,'viewer-origin');
          if (m==='GET' && url.origin===site && native.test(path) && !request.postDataBuffer()) return await route.continue();
          check(url.origin===api && !url.search && accepted(path),'viewer-endpoint');
          const intent=m==='OPTIONS'?request.headers()['access-control-request-method']:m;
          const write=intent!=='GET';
          if (write) {
            approved();
            check(step!=='verify' && armed && !sent && intent===method && path===login,'viewer-ticket');
          }
          if (m==='OPTIONS') return await route.continue();
          active++; tracked=true;
          const headers=await request.allHeaders();
          check(['xhr','fetch'].includes(request.resourceType()) && !request.isNavigationRequest() &&
            !Object.keys(headers).some(k=>/^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)),
            'viewer-transport');
          // 登录成功切换路由时可能重挂登录页，双因子探测始终是匿名 GET。
          // 在请求发出时确定是否属于登录前或退出后的证据，迟到响应不能跨阶段计数。
          const entrance=step==='login' && !sent;
          const exit=step==='logout' && ack;
          if (path===factor) {
            check(m==='GET' && !headers.authorization,'viewer-factor-auth');
          } else if (m==='POST') {
            check(!headers.authorization && entrance,'viewer-anonymous');
          } else {
            check(/^Bearer [^\s,]+$/.test(headers.authorization || '') &&
              (step!=='login' || ack) && !(step==='logout' && ack),'viewer-bearer');
            const stamp=digest(headers.authorization);
            check(!session || session===stamp,'viewer-session');
            session=stamp;
          }
          if (m==='GET') check(!request.postDataBuffer(),'viewer-read-body');
          else {
            check(step!=='verify' && !sent && headers.origin===site,'viewer-duplicate');
            if (m==='POST') {
              const body=request.postDataJSON();
              check(anonymous && !session && !stage && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']||'') &&
                request.postData()===JSON.stringify(body) && typeof body.password==='string' &&
                body.password.length>5 && body.password!==secret &&
                same({...body,password:''},{username:batch,password:'',emailCode:'',captchaCode:'',captchaUuid:'',loginDevice:1}),
                'viewer-login-body');
            } else check(stage==='base' && reads && !request.postDataBuffer(),'viewer-logout-body');
            sent=true;
            await witness(step,'sent',{method:m,path});
            approved();
          }
          clean();
          const response=await route.fetch({maxRedirects:0,maxRetries:0,timeout:30000});
          try {
            check(response.url()===url.href && response.status()===200 &&
              response.headers()['content-type']?.includes('application/json'),'viewer-http');
            const {code,data}=await response.json();
            check(code===0,'viewer-code');
            if (m==='GET') {
              if (path===factor) {
                check(data===false,'viewer-factor');
                if (entrance || exit) anonymous=true;
              }
              if (path===login) { identity(data); reads++; }
              if (path===version) check(!revision || String(data)===revision,'viewer-version');
            } else {
              check(step!=='verify' && sent && !ack,'viewer-ack');
              if (step==='login') {
                identity(data);
                check(typeof data.token==='string' && !!data.token,'viewer-token');
                session=digest('Bearer '+data.token);
              } else check(data==null,'viewer-logout-result');
              await witness(step,'ack',{status:200,code:0});
              ack=true;
            }
            await route.fulfill({response});
          } finally { await response.dispose(); }
        } catch(e) {
          deny(issue(e));
          await route.abort('blockedbyclient').catch(()=>{});
        } finally {
          if (tracked) { active--; last=Date.now(); }
        }
      }
      const account=page.locator('button[aria-label$="账户菜单"]:visible').first();
      const user=page.getByPlaceholder('请输入用户名');
      async function quiet(ready:()=>boolean) {
        for (let i=0;i<400;i++) {
          clean();
          if (ready() && !active && Date.now()-last>450) return;
          await page.waitForTimeout(100);
        }
        check(false,'viewer-pending');
      }
      async function home() {
        const prior=reads;
        await page.goto(site+'/#/home',{waitUntil:'domcontentloaded'});
        await quiet(()=>reads>prior && !!stage && !!session);
        await account.waitFor({state:'visible'});
        clean();
      }
      async function submit(click:()=>Promise<void>) {
        clean(); approved();
        armed=true;
        try {
          await click();
          await quiet(()=>sent && ack);
        } finally { armed=false; }
      }
      ctx.on('page',extra);
      page.on('download',d=>{deny('viewer-download');void d.cancel().catch(()=>{});});
      page.on('dialog',d=>{deny('viewer-dialog');void d.dismiss().catch(()=>{});});
      page.on('filechooser',()=>deny('viewer-filechooser'));
      try {
        await ctx.route('**/*',guard);
        if (step==='login') {
          await page.goto(site+'/#/login',{waitUntil:'domcontentloaded'});
          await quiet(()=>anonymous);
          await user.fill(batch);
          check(!await page.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count(),
            'viewer-interactive');
          await page.getByPlaceholder('请输入密码').fill(secret!);
          await submit(()=>page.locator('.login-form button.btn').click());
          await page.waitForURL(u=>u.origin===site && u.hash.startsWith('#/home'));
          // 强制重新引导，独立检查 GET /admin/login，不以登录 POST 的返回替代。
          await page.goto('about:blank');
        }
        await home();
        check(stage && (step==='verify' || stage==='base'),'viewer-readback');
        const result={verified:true,stage,administrator:false} as const;
        if (step==='logout') {
          await account.click();
          await submit(()=>page.locator('.avatar-menu:visible').getByText('退出登录',{exact:true}).click());
          await page.waitForURL(u=>u.origin===site && u.hash.startsWith('#/login'));
          await user.waitFor({state:'visible'});
          await quiet(()=>anonymous);
          check(await page.evaluate(()=>!Object.keys(localStorage).some(k=>
            /^di-plus-admin:[^:]+:user_token$/.test(k) && localStorage.getItem(k))),'viewer-token-remains');
          session='';
        }
        clean();
        if (step!=='verify') await witness(step,'read',step==='login'?result:{verified:true,loggedOut:true});
        return result;
      } catch(e) {
        check(false,failed || issue(e));
      } finally {
        try { await page.close(); }
        finally {
          ctx.off('page',extra);
          await ctx.unroute('**/*',guard);
        }
      }
    } finally { busy=false; }
  }
  return Object.freeze({
    login:async(secret:string)=>{await run('login','base',secret);},
    logout:async()=>{await run('logout','base');},
    verify:(stage?:Stage)=>run('verify',stage),
  });
}
