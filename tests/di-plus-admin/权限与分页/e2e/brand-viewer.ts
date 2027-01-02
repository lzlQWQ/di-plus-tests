import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api,site } from './context';
import { brandGrants,type BrandStage } from './brand-profile';
import { brandSamples } from './brand-samples';
import { createBrandView } from './brand-verify';
import { verifyBrandBook } from './brand-workbook';

const batch='DEMO-BR-0102A', username=batch+'-U',login='/admin/login', base='/admin/product/brand', pf='/admin/pageFields/productBrand';
const meta=[login,login+'/two-factor',login+'/permission-version','/admin/support/message/unread-count','/admin/support/dict/data/list'];
const shared=(p:string)=>meta.includes(p) || /^\/admin\/support\/(?:tableColumn|helpDoc\/list)\/\d+$/.test(p);
const native=/^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const note=(stepId:string, facts:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,actor:'专属品牌普通岗',...facts}));
export type BrandKeys={roleId:string;fieldCode:string;userA:string;userB:string;userC:string;userId:string;brandA:string;brandB:string};
export type BrandWitness=(step:string,phase:'sent'|'ack'|'read',facts:Record<string,unknown>)=>Promise<void>;
type Session={state:Awaited<ReturnType<BrowserContext['storageState']>>;session:Record<string,string>};
type Ticket={step:string;method:string;path:string;body?:object;sent?:boolean;ack?:boolean};
function check(ok:unknown,part:string):asserts ok {if(!ok) throw Object.assign(Error('品牌普通岗核对未通过'),{part});}
export async function brandViewer(browser:Browser,ids:BrandKeys,witness:BrandWitness,saved?:Session) {
  if(saved) check(saved.state.origins.length===1 && saved.state.origins[0].origin===site &&
    saved.state.cookies.every(x=>x.domain==='127.0.0.1'),'state');
  const ctx=await browser.newContext({acceptDownloads:true,serviceWorkers:'block',locale:'zh-CN',viewport:{width:1440,height:960},storageState:saved?.state});
  await ctx.routeWebSocket('**/*',socket=>socket.close());
  const page=await ctx.newPage();
  if(saved) await page.addInitScript(({origin,session})=>{
    if(location.origin===origin) for (const [key,value] of Object.entries(session)) sessionStorage.setItem(key,value);
  },{origin:site,session:saved.session});
  const samples=brandSamples(page,{a:ids.userA,b:ids.userB,code:ids.fieldCode});
  let ticket:Ticket|undefined,stage:BrandStage='seed',snapshot:any,token='',fail='',active=0,last=0;
  let exporting=false,seenExport=false,closed=false;
  let view: ReturnType<typeof createBrandView>|undefined;
  let drawer: Awaited<ReturnType<ReturnType<typeof createBrandView>['openWorkspace']>>|undefined;
  let panel:Page|undefined;
  const hub='edge://downloads-hub/';
  const guard=()=>check(!fail && !closed && !page.isClosed() && ctx.pages().every(p=>p===page||p===panel),fail||'window');
  const block=(issue:string)=>{fail ||=issue;};
  // Edge 下载面板必须与本次真实导出一一对应。所有业务页之外的网络请求一律拦截。
  await ctx.route('**/*',async r=>{block('other-page-network');await r.abort('blockedbyclient');});
  ctx.on('page',p=>{
    if(!exporting || !seenExport || panel || !['','about:blank',hub].includes(p.url()))return block('popup');
    panel=p;
    let first=true;
    const initial=p.url();
    p.on('framenavigated',frame=>{
      if(frame!==p.mainFrame())return;
      if(frame.url()!==hub && !(first && initial==='' && frame.url()===''))block('other-navigation');
      first=false;
    });
  });
  page.on('download',d=>{if(!exporting || !d.url().startsWith('blob:'+site+'/')) {block('unexpected-download');void d.cancel().catch(()=>{});}});
  function identity(data:any) {
    check(data.id===ids.userId && data.username===username && data.realName==='苏晴' && data.departmentId==='2138644544172851201' &&
      !data.administratorFlag && data.disabledFlag===false && data.permissionVersion && (!data.roleIdList || same(data.roleIdList,[ids.roleId])),'member');
    if(token && data.token) check(token===data.token,'member-session');
    token ||= data.token||'';
    snapshot=data;
  }
  const matches=()=>{
    if(!snapshot) return false;
    const def=brandGrants(stage,ids.fieldCode);
    const leaves=new Set<string>();
    for(const m of snapshot.menuList) for(const k of [m.apiPerms,m.webPerms]) if(typeof k==='string' && k.includes(':')) leaves.add(k);
    const fields:Record<string,object>={};
    for(const f of snapshot.fieldPermissions) if(f.canView||f.canEdit){
      const k=f.resourceCode+'.'+f.fieldCode;
      check(!fields[k] && f.canView===true,'duplicate-grant');
      fields[k]={canView:f.canView,canEdit:f.canEdit};
    }
    return same([...leaves].sort(),Object.keys(def.leaves).sort()) && same(fields,def.fields);
  };
  const own=()=>[ids.brandA,ids.brandB].filter(Boolean);
  function limit(p:string,q:URLSearchParams){
    check(!q.size || [...new Set(q.keys())].every(k=>k==='ids'||q.getAll(k).length===1),'duplicate-params');
    if(shared(p)){check(!q.size,'support');return;}
    const keys=own();
    const values=q.getAll('ids').flatMap(v=>v.split(','));
    const keyword=q.get('keyword')||'';
    if(p===pf+'/export'){
      check(exporting && !seenExport && q.size===2 && keyword===batch && q.get('template')==='false','export');
      return;
    }
    if([base+'/options','/admin/product/item/extensions','/admin/product/item/options',pf+'/extensions','/admin/pageFields/productItem/extensions',...keys.map(k=>base+'/'+k)].includes(p)){
      check(!q.size,'detail');return;
    }
    if(p===pf+'/references'){
      check(q.get('view')==='list' && [...q.keys()].every(k=>k==='ids'||k==='view') && values.every(k=>keys.includes(k)),'reference');return;
    }
    check([base+'/page',pf+'/page','/admin/product/item/page'].includes(p),'read-path');
    if(p==='/admin/product/item/page') check(!q.has('designFlag')||q.get('designFlag')==='false','formal');
    const params=[...(p==='/admin/product/item/page'?['designFlag']:[]),'keyword','pageNum','pageSize','extensionFilter',...(p===pf+'/page'?['ids','page','size']:[])];
    check([...q.keys()].every(k=>params.includes(k)) && (q.get('pageNum')||q.get('page')||'1')==='1' &&
      /^[1-9]\d{0,2}$/.test(q.get('pageSize')||q.get('size')||'1') && values.every(k=>keys.includes(k)) &&
      ['',batch,batch+'-01',batch+'-02'].includes(keyword),'read-params');
    if(q.has('extensionFilter')){
      const val=JSON.parse(q.get('extensionFilter')!);
      const chosen=val[ids.fieldCode];
      check(same(Object.keys(val),[ids.fieldCode]) && Array.isArray(chosen) &&
        [[ids.userA],[ids.userB],[ids.userC],[ids.userA,ids.userB]].some(x=>same(x,chosen)),'filter');
    }
  }
  function inspect(p:string,data:any){
    if(p===login){identity(data);return;}
    if(shared(p))return;
    const keys=own();
    if(p===base+'/page' || p==='/admin/product/item/page'){
      check(Number(data.total)===data.list.length && data.list.every((x:any)=>p===base+'/page' && keys.includes(x.id)),'list-ownership');
    } else if(p==='/admin/product/item/extensions'){
      check(Number.isSafeInteger(data.revision) && ['fields','buttons','staffFilters'].every(k=>Array.isArray(data[k]) && !data[k].length),'item-schema');
    } else if(p===base+'/options')check(data.every((x:any)=>keys.includes(x.value)),'choices');
    else if(p===pf+'/page')check(data.rows.every((x:any)=>keys.includes(x.id)),'row-ownership');
    else if(p===pf+'/extensions'){
      check(data.revision===39 && data.fields.every((x:any)=>x.field.code===ids.fieldCode &&
        x.options.every((v:any)=>[ids.userA,ids.userB,ids.userC].includes(v.id))),'schema');
    } else if(p.startsWith(base+'/'))check(p===base+'/'+data.id && keys.includes(data.id),'owner');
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
        if(p===pf+'/export')seenExport=true;
      }else{
        check(process.env.DI_ROLE_APPLY===batch && write && !write.sent && write.method===m && write.path===p &&
          headers.origin===site && !q.size,'write');
        if(m==='DELETE') check(p===login && !request.postData() && matches(),'logout');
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
      const res=await route.fetch({maxRedirects:0,maxRetries:0,timeout:30000});
      try{
        check(res.status()===200 && res.url()===request.url(),'transport');
        if(p!==pf+'/export'){
          const {code,data}=await res.json();
          check(code===0,'response-'+String(Number(code)));
          if(write){
            if(write.step==='login'){identity(data);check(matches(),'initial-permissions');}
            else if(p===base){
              const key=write.step==='brand-a'?'brandA':'brandB';
              check(!ids[key] && typeof data==='string' && /^[1-9]\d{15,18}$/.test(data) && !Object.values(ids).includes(data),'new-key');
              ids[key]=data;
            }else if(p===pf+'/values')check(data===1,'changed-row');
            else check(data==null,'empty');
            await witness(write.step,'ack',{status:200,code:0});
            write.ack=true;
          }else inspect(p,data);
        }
        await route.fulfill({response:res});
      }finally{await res.dispose();}
    }catch(e){
      if(!closed && !fail) note('brand-deny',{stage,method:m,part:(e as any).part||'route',path:u.origin===api && /^\/admin\/[\w/-]+$/.test(p)?p.replace(/\d+/g,'#'):'other',params:[...q.keys()].filter(k=>/^[a-zA-Z]+$/.test(k))});
      block((e as any).part||'network');
      await route.abort('blockedbyclient').catch(()=>{});
    }finally{if(tracked){last=Date.now();active--;}}
  });
  async function quiet(){
    await expect.poll(()=>{guard();return !active && Date.now()-last>480;},{timeout:30000}).toBe(true);
  }
  async function home(next:BrandStage){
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
    await home('seed');
    await witness('login','read',{verified:true,stage,administrator:false});
  }
  async function signOut(){
    await home('disable');
    await page.locator('button[aria-label$="账户菜单"]:visible').first().click();
    await send({step:'logout',method:'DELETE',path:login},()=>page.locator('.avatar-menu:visible').getByText('退出登录',{exact:true}).click());
    await page.waitForURL(url=>url.hash.startsWith('#/login'));
    await page.getByPlaceholder('请输入用户名').waitFor();
    await witness('logout','read',{verified:true,loggedOut:true});
  }
  async function sample(step:string){
    const first=step.endsWith('-a'),index=first?0:1;
    const create=step.startsWith('brand-'),clear=step.startsWith('clear-');
    const key=first?'brandA':'brandB',id=ids[key];
    check(create?!id:!!id,'record');
    await home(create?'seed':clear?'clear':'disable');
    const values=first?[ids.userA,ids.userB]:[ids.userA];
    const code=batch+(first?'-01':'-02'),name=first?'演练杉木0102A':'演练杉木0102B';
    const body=create?{code,name,extensions:{[ids.fieldCode]:values}}:clear?
      {id,version:0,revision:39,values:{[ids.fieldCode]:[]}}:{id,version:1,disabledFlag:true};
    await send({step,body,method:create?'POST':'PUT',path:create?base:clear?pf+'/values':base+'/disabled'},
      ()=>create?samples.create(index):clear?samples.clear(index,id):samples.disable(index,id));
    await page.goto('about:blank');
    const [result]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='GET' && r.url().split('?')[0]===api+base+'/page').then(r=>r.json()),
      page.goto(site+'/#/business/product/brand/list',{waitUntil:'domcontentloaded'}),
    ]);
    await quiet();
    const row=result.data.list.find((r:any)=>r.id===ids[key]);
    const version=create?0:clear?1:2;
    check(matches() && row && row.code===code && row.name===name && row.version===version &&
      (stage!=='disable'||row.disabledFlag===true),'fresh-record');
    const tr=page.locator('tr.ant-table-row:visible[data-row-key="'+ids[key]+'"]');
    await expect(tr).toContainText(code);
    if(create) {
      await expect(tr).toContainText('韩禾');
      if(first)await expect(tr).toContainText('林柏');
    }else if(clear)await expect(tr).not.toContainText(/韩禾|林柏/);
    else await expect(tr).toContainText('停用');
    guard();
    await witness(step,'read',{verified:true,id:ids[key],version,assigned:create?values.length:0,disabled:!create&&!clear});
  }
  async function book(current:'full'|'selfScope'|'previewRevoke'){
    check(drawer && !exporting,'workspace');
    exporting=true;seenExport=false;
    try{
      const proof=await verifyBrandBook(page,drawer,ids,current);
      await quiet();
      if(panel)check(proof.outcome==='downloaded' && panel.url()===hub && !await panel.opener(),'download-panel');
      check(proof.outcome==='ui-blocked'||seenExport,'export-absent');
      return proof;
    }finally{exporting=false;}
  }
  async function verify(next:BrandStage){
    if(next==='previewRevoke'){
      check(stage==='preview' && drawer && view,'preview-lost');
      stage=next;
      await page.bringToFront();
      await expect.poll(()=>{guard();return matches();},{timeout:90000}).toBe(true);
      await quiet();
      return {stage:next,book:await book('previewRevoke')};
    }
    await home(next);
    view=createBrandView(page,ids);
    const report=await view.verify(next);
    await quiet();
    check(matches(),'stage-drift');
    if(next==='preview'||next==='full'||next==='selfScope'){
      drawer=await view.openWorkspace(next);
      await quiet();
      if(next==='preview')return {...report,preview:true};
      const file=await book(next);
      await view.closeWorkspace();
      return {...report,book:file};
    }
    return report;
  }
  async function state(){
    guard();
    check(!ticket && snapshot && new URL(page.url()).origin===site,'no-state');
    return {state:await ctx.storageState(),session:await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage)))};
  }
  return {signIn,signOut,sample,verify,state,close:async()=>{closed=true;await ctx.close();}};
}
