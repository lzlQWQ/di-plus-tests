import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api,site } from './context';
import { createColumnPage } from './personal-page';

const batch='DEMO-PC-0102A', username=batch+'-U',login='/admin/login', base='/admin/product/size-group', pf='/admin/pageFields/productSizeGroup';
const table='/admin/support/tableColumn',prefs=table+'/30006',filter='DEMO-WM-0102A';
const records=['2139275827701874689','2139275847419297793'];
const columns=['code','name','disabledFlag'].map((columnKey,i)=>({columnKey,sort:i+1,width:[150,185,100][i],showFlag:i!==2}));
type Stage=Parameters<ReturnType<typeof createColumnPage>['inspect']>[0];
export type Keys={roleId:string;fieldCode:string;userId:string};
const meta=[login,login+'/two-factor',login+'/permission-version','/admin/support/message/unread-count','/admin/support/dict/data/list'];
const shared=(p:string)=>meta.includes(p) || /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(p);
const native=/^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const note=(stepId:string, facts:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,actor:'个人列普通岗',...facts}));
export type Witness=(step:string,phase:'sent'|'ack'|'read',facts:Record<string,unknown>)=>Promise<void>;
type Session={state:Awaited<ReturnType<BrowserContext['storageState']>>;session:Record<string,string>};
type Ticket={step:string;method:string;path:string;body?:object;sent?:boolean;ack?:boolean};
function check(ok:unknown,part:string):asserts ok {if(!ok) throw Object.assign(Error('个人列普通岗核对未通过'),{part});}
export async function columnViewer(browser:Browser,ids:Keys,witness:Witness,saved?:Session) {
  if(saved) check(saved.state.origins.length===1 && saved.state.origins[0].origin===site &&
    saved.state.cookies.every(x=>x.domain==='127.0.0.1'),'state');
  const ctx=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',locale:'zh-CN',viewport:{width:1440,height:960},storageState:saved?.state});
  await ctx.routeWebSocket('**/*',socket=>socket.close());
  const page=await ctx.newPage();
  if(saved) await page.addInitScript(({origin,session})=>{
    if(location.origin===origin) for (const [key,value] of Object.entries(session)) sessionStorage.setItem(key,value);
  },{origin:site,session:saved.session});
  let ticket:Ticket|undefined,stage:Stage='initial',snapshot:any,token='',fail='',active=0,last=0,closed=false;
  let reads=0,lists=0,checkedStage:Stage|undefined;
  const guard=()=>check(!fail && !closed && !page.isClosed() && ctx.pages().length===1,fail||'window');
  const block=(issue:string)=>{fail ||=issue;};
  await ctx.route('**/*',async r=>{block('unexpected');await r.abort('blockedbyclient');});
  ctx.on('page',()=>block('popup'));
  page.on('download',d=>{block('download');void d.cancel().catch(()=>{});});
  function identity(data:any) {
    check(data.id===ids.userId && data.username===username && data.realName==='陆禾' && data.departmentId==='2138644544172851201' &&
      !data.administratorFlag && data.disabledFlag===false && data.permissionVersion && (!data.roleIdList || same(data.roleIdList,[ids.roleId])),'member');
    if(token && data.token) check(token===data.token,'member-session');
    token ||= data.token||'';
    snapshot=data;
  }
  function matches(){
    if(!snapshot)return false;
    const commands=new Set<string>();
    for(const m of snapshot.menuList)for(const k of [m.apiPerms,m.webPerms])if(typeof k==='string' && k.includes(':'))commands.add(k);
    const fields=snapshot.fieldPermissions.filter((f:any)=>f.canView || f.canEdit);
    const keys=['code','disabledFlag'];
    if(stage!=='revoked')keys.push('name');
    if(['full','restored','reset'].includes(stage))keys.push(ids.fieldCode);
    return fields.every((f:any)=>f.resourceCode==='productSizeGroup' && f.canView===true && f.canEdit===false)
      && same(fields.map((f:any)=>f.fieldCode).sort(),keys.sort())
      && same([...commands].sort(),['product:sizeGroup:query','support:tableColumn:delete','support:tableColumn:query','support:tableColumn:update']);
  }
  function limit(p:string,q:URLSearchParams){
    check(q.size===new Set(q.keys()).size,'duplicate-query');
    if([pf+'/extensions','/admin/pageFields/productSize/extensions'].includes(p)||shared(p)){check(!q.size,'meta');return;}
    if(p===base+'/page'||p===base+'/list'){
      if(!q.get('keyword')) q.set('keyword',filter);
      check(q.get('keyword')===filter && [...q.keys()].every(k=>['keyword','pageNum','pageSize'].includes(k))
        && (q.get('pageNum')||'1')==='1' && Number(q.get('pageSize')||20)<=100,'list-query');
      return;
    }
    check([pf+'/references',pf+'/page'].includes(p) && [...q.keys()].every(k=>['size','view','ids'].includes(k))
      && (q.get('ids')||'').split(',').every(k=>records.includes(k)) && (q.get('view')||'list')==='list','lookup');
  }
  function inspect(p:string,data:any){
    if(p===login){identity(data);return;}
    if(p===prefs){
      check(!data || same(JSON.parse(data),columns),'personal-state');
      if(checkedStage===stage)check(!!data===!['initial','reset'].includes(stage),'persistence');
      reads++;
    } else if(p===base+'/page'||p===base+'/list'){
      const rows=Array.isArray(data)?data:data.list;
      check(rows.length===2 && same(rows.map((x:any)=>x.id).sort(),records) && rows.every((x:any)=>
        x.code===filter+(x.id===records[0]?'-A':'-B') && x.disabledFlag===true),'rows');
      if(checkedStage==='revoked' && stage==='revoked')check(rows.every((x:any)=>x.name==null),'name-projection');
      if(p===base+'/page') lists++;
    } else if(p===pf+'/extensions'){
      check([6,7].includes(data.revision) && data.fields.every((f:any)=>f.field.name==='组列核验0102A'
        && f.field.kind==='TEXT' && !f.edit && !f.create),'layout');
      if(checkedStage===stage)check(data.fields.length===Number(['full','restored','reset'].includes(stage)),'projection');
    } else if(p===pf+'/page')check(data.rows.every((r:any)=>records.includes(r.id)),'keys');
  }
  await page.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url()),p=u.pathname,m=request.method(),q=u.searchParams;
    let tracked=false;
    try {
      guard();
      check(!request.redirectedFrom() && request.frame()===page.mainFrame() && !u.username && !u.password,'origin');
      if(m==='GET' && u.origin===site && native.test(p))return await route.continue();
      check(u.origin===api && !u.hash,'api');
      if(m==='OPTIONS') return await route.continue();
      const headers=request.headers();
      check(['xhr','fetch'].includes(request.resourceType()) && !request.isNavigationRequest() &&
        !['x-source-id','x-source-version','x-webhook-notify','x-webhook-origin','x-http-method-override','x-method-override'].some(k=>Object.hasOwn(headers,k)),'headers');
      active++;tracked=true;
      const write=m!=='GET'?ticket:undefined;
      if(m==='GET'){
        check(!request.postDataBuffer(),'get-body');
        limit(p,q);

      }else{
        check(process.env.DI_ROLE_APPLY===batch && write && !write.sent && write.method===m && write.path===p &&
          headers.origin===site && !q.size,'write');
        if(m==='DELETE') check((p===login||p===prefs) && !request.postData() && matches(),'logout');
        else {
          const body=request.postDataJSON();
          check(/^application\/json\b/.test(headers['content-type']) && request.postData()===JSON.stringify(body),'payload');
          if(p===login) check(!snapshot && !headers.authorization && typeof body.password==='string' && body.password.length>5 &&
            same({...body,password:''},{username,password:'',emailCode:'',captchaCode:'',captchaUuid:'',loginDevice:1}),'login');
          else check(matches() && same(body,write.body),'body');
        }
        write.sent=true;
        await witness(write.step,'sent',{method:m,path:p});
        guard();
      }
      const res=await route.fetch({url:u.href,maxRedirects:0,maxRetries:0,timeout:30000});
      try{
        check(res.status()===200 && res.url()===u.href,'transport');
        const {code,data}=await res.json();
        check(code===0,'response-'+String(Number(code)));
        if(write){
          if(write.step==='login'){identity(data);check(matches(),'initial-permissions');}
          else check(data==null,'empty');
          await witness(write.step,'ack',{status:200,code:0});
          write.ack=true;
        } else inspect(p,data);
        await route.fulfill({response:res});
      }finally{await res.dispose();}
    }catch(e){
      if(!closed && !fail) note('personal-deny',{stage,method:m,part:(e as any).part||'route',path:u.origin===api && /^\/admin\/[\w/-]+$/.test(p)?p.replace(/\d+/g,'#'):'other',params:[...q.keys()].filter(k=>/^[a-zA-Z]+$/.test(k))});
      block((e as any).part||'network');
      await route.abort('blockedbyclient').catch(()=>{});
    }finally{if(tracked){last=Date.now();active--;}}
  });
  async function quiet(){
    await expect.poll(()=>{guard();return !active && Date.now()-last>480;},{timeout:30000}).toBe(true);
  }
  async function home(next:Stage){
    stage=next;
    await page.bringToFront();
    await page.goto('about:blank');
    snapshot=undefined;
    await page.goto(site+'/#/home',{waitUntil:'domcontentloaded'});
    await expect.poll(()=>{guard();return !!snapshot;},{timeout:30000}).toBe(true);
    await quiet();
    check(matches(),'effective-grants');
  }
  async function send(armed:Ticket,trigger:()=>Promise<unknown>){
    guard();check(!ticket,'pending');
    ticket=armed;
    await trigger();
    await expect.poll(()=>{guard();return !!armed.ack;},{timeout:45000}).toBe(true);
    await quiet();
    ticket=undefined;
  }
  async function signIn(initial:string){
    check(!saved && initial && !snapshot,'already');
    await page.goto(site+'/#/login',{waitUntil:'domcontentloaded'});
    await page.getByPlaceholder('请输入用户名').fill(username);
    check(!await page.locator('input.captcha-input:visible,input[autocomplete="one-time-code"]:visible').count(),'interactive');
    await page.getByPlaceholder('请输入密码').fill(initial);
    await send({step:'login',method:'POST',path:login},()=>page.locator('.login-form button.btn').click());
    await page.waitForURL(url=>!url.hash.startsWith('#/login'));
    await home('initial');
    await witness('login','read',{verified:true,stage,administrator:false});
  }
  async function signOut(){
    checkedStage=undefined;await home('reset');
    await page.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await send({step:'logout',method:'DELETE',path:login},()=>page.locator('.avatar-menu:visible').getByText('退出登录',{exact:true}).click());
    await page.waitForURL(url=>url.hash.startsWith('#/login'));
    await page.getByPlaceholder('请输入用户名').waitFor();
    await witness('logout','read',{verified:true,loggedOut:true});
  }
  const view=createColumnPage(page,ids,async(step,trigger)=>{
    const save=step==='save-columns';
    check(matches() && stage===(save?'initial':'restored'),'change');
    checkedStage=undefined;
    await send(save?{step,method:'PUT',path:table,body:{tableId:30006,columnList:columns}}:{step,method:'DELETE',path:prefs},trigger);
  });
  async function verify(next:Stage,fresh:boolean){
    stage=next;
    await page.bringToFront();
    if(!fresh){
      await expect.poll(()=>{guard();return matches();},{timeout:55000}).toBe(true);
      await quiet();
    }
    checkedStage=next;
    const before=lists;
    await view.inspect(stage,fresh);
    await quiet();
    check(matches() && lists>before && reads>0,'recheck');
    return {stage,verified:true,reads,lists,fresh};
  }
  async function change(save:boolean){
    if(save)await view.save();else await view.reset();
    const next=save?'saved':'reset';
    await verify(next,false);
    const report=await verify(next,true);
    await witness(save?'save-columns':'reset-columns','read',{...report,tableId:30006,count:save?3:0});
  }
  async function state(){
    guard();
    check(!ticket && snapshot && new URL(page.url()).origin===site,'no-state');
    return {state:await ctx.storageState(),session:await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage)))};
  }
  return {signIn,signOut,change,verify,state,transition:()=>{guard();checkedStage=undefined;},close:async()=>{closed=true;await ctx.close();}};
}
