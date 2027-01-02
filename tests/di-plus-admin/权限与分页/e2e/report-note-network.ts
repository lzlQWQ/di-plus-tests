import type { BrowserContext, Page, Request, Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';
import { noteSteps, noteValues, type NoteStep, type NoteBody } from './report-note-concurrency';

const batch='DEMO-RN-0102A', fieldName=batch+'-跟踪备注';
const orderId='860724000002400', orderNo='DEMO-MO-PLAN', sourceField='ext_860725000000801';
const lines=['S','M','L','S','M','L'].map((size,i)=>({
  id:String(BigInt(orderId)+BigInt(i+1)),size,po:i<3?'淘宝':'海外',quantity:[50,100,50,25,50,25][i],
}));
const lineA=lines[0].id,lineB=lines[3].id;
const list='/admin/order/track/page', save='/admin/order/track/notes';
const schema='/admin/pageFields/orderTrackNote/extensions', designPath='/admin/system/pageDesign/orderTrackNote';
const source='/admin/pageFields/productionOrder/extensions', feedback='/admin/support/feedback/page';
const login='/admin/login', version=login+'/permission-version';
const support=[login,version,'/admin/support/message/unread-count','/admin/support/dict/data/list',
  '/admin/support/tableColumn/30979','/admin/support/tableColumn/30980'];
const staticFile=/^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
type Design='publish'|'remove';
type Step=NoteStep|Design;
type Slot={step:NoteStep;body:NoteBody;expectedCode:0|30001};
type Witness=(step:Step,phase:'sent'|'ack',facts:Record<string,unknown>)=>void|Promise<void>;
type Result={status:number;code:number;data?:unknown;msg?:string};
type Trigger=()=>Promise<unknown>;
type Ticket={step:Step;page:Page;path:string;body?:NoteBody;expected:number;request?:Request;reply?:Result};
type Cell={version:number;value:string};
type Reading={identity:boolean;schema:number;design:number;summary:number;details:number;observed:Map<string,Cell>};
const blank=():Cell=>({version:0,value:''});
const steps:readonly Step[]=['publish',...noteSteps,'remove'];
const assumedVersions:Record<NoteStep,number>={
  'create-a':0,'reject-create-a':0,'create-b':0,'update-a':1,'reject-update-a':1,'clear-a':2,'clear-b':1,
};
function check(ok:unknown,issue:string):asserts ok {
  if (!ok) throw Object.assign(Error('报表备注请求或回读不符'),{issue});
}
const issue=(e:any)=>/^[a-zA-Z][a-zA-Z0-9-]{1,64}$/.test(e?.issue||'') ? e.issue as string : 'report-network';

function preflight(s:any):string {
  check(s?.batch===batch && s.verified===true && s.readOnly===true && s.actorVerified===true &&
    /^[0-9a-f]{64}$/i.test(s.actorSha256) && s.orderId===orderId && s.orderNo===orderNo &&
    s.lineA===lineA && s.lineB===lineB && s.sourceField===sourceField && s.blockSourceSchema===true &&
    s.fieldName===fieldName && s.collisionCount===0 && s.revision===0 && s.activeHooks===0 && s.queued===0,'report-scope');
  check(Array.isArray(s.rows) && s.rows.length===lines.length && lines.every(({id})=>
    s.rows.some((r:any)=>r.id===id && r.version===0 && same(r.fields,{}))),'report-before');
  check(same(noteSteps,['create-a','reject-create-a','create-b','update-a','reject-update-a','clear-a','clear-b']) &&
    same(noteSteps.map(k=>noteValues[k]),['甲初','甲迟','乙初','甲改','甲旧','',''].map(v=>v?batch+'-'+v:'')),'report-samples');
  return s.actorSha256.toLowerCase();
}
function appearance(a:any) {
  check(a==null || typeof a==='object' && !Array.isArray(a),'report-appearance');
  for(const [key,v] of Object.entries(a??{})) {
    check(['order','hidden','formHidden','buttons','requiredFields','clientOnlyFields','aliases','flows','valueRules','preset'].includes(key) &&
      (v==null || same(v,[]) || same(v,{})),'report-layout-occupied');
  }
}
function field(raw:any,creating:boolean) {
  const {code,rule,dictionary,...rest}=raw;
  check(rule==null && dictionary==null && same(rest,{name:fieldName,kind:'TEXT',anchor:'record',
    searchable:true,inList:true,active:true,required:false,serverValidate:true}),'report-field');
  if(creating)check(code==null || code==='','report-new-code');
  else check(typeof code==='string' && /^ext_[1-9]\d{15,18}$/.test(code) && BigInt(code.slice(4))<9223372036854775808n,'report-code');
  return code as string;
}

// 只允许在同一张演示订单的两条同色同码配码行上做备注版本竞争。
// 从未发送订单更新。备注提交键始终由订单号对应的主键和配码行主键组成。
export async function createReportNetwork(ctx:BrowserContext,before:unknown,witness:Witness) {
  const actor=preflight(before);
  const environment=()=>process.env.BASE_URL===site && process.env.QA_DI_REF_DEV==='verified-original-di-plus';
  check(environment() && !ctx.pages().length && typeof witness==='function','report-context');
  const first=await ctx.newPage();
  const second=await ctx.newPage().catch(async e=>{await first.close();throw e;});
  const pages=[first,second] as const;
  const state=new Map<Page,Reading>();
  let failed='',permission='',session='',code='',index=0,revision=0,active=0,last=Date.now(),blockedSource=0;
  let ticket:Ticket|undefined,busy=false,closed=false;
  const cells=new Map(lines.map(({id})=>[id,blank()]));
  const deny=(why:string)=>{failed ||=why;};
  const extra=()=>deny('report-popup');
  const clean=()=>check(!failed && !closed && ctx.pages().length===2 && pages.every(p=>!p.isClosed()),failed||'report-pages');
  const gate=()=>{clean();check(environment() && process.env.DI_NOTE_APPLY===batch,'report-apply');};
  function remember(value:string) {
    check(!code || code===value,'report-changed-code');
    code=value;
  }
  function publication(doc:any,write=false) {
    const adding=write && revision===0,removing=write && revision===1;
    check(doc?.revision===revision && Array.isArray(doc.fields) && doc.fields.length===Number(adding || !write && revision===1) &&
      same(doc.actions,[]) && Object.keys(doc).every(k=>['revision','actions','fields','removed','appearance'].includes(k)) &&
      same(doc.removed??[],removing?[code]:[]),'report-publication');
    appearance(doc.appearance);
    if(doc.fields.length) {
      const value=field(doc.fields[0],adding);
      if(!adding)remember(value);
    }
  }
  function details(data:any,split:boolean,r:Reading) {
    const rows:any[]=data.list;
    check(Array.isArray(rows) && Number(data.total)===rows.length && rows.length===(split?6:1) &&
      rows.every(x=>x.orderId===orderId && x.orderNo===orderNo && x.price==null && !x.lines?.length &&
        same(x.extensions,{[sourceField]:['华东一组']})),'report-owner');
    if(!split) {
      check(rows[0].id===orderId && Number(rows[0].quantity)===300 && rows[0].note==null,'report-summary');
      r.summary++; r.observed.clear();
      return;
    }
    const observed=new Map<string,Cell>();
    for(const line of lines) {
      const row=rows.find(x=>x.id===line.id);
      check(row && row.itemCode==='DEMO-KH-04' && row.po===line.po && row.size===line.size &&
        row.color==='焦糖' && Number(row.quantity)===line.quantity,'report-line');
      const c=revision===1 ? cells.get(line.id)! : blank();
      check(same(row.note,{version:c.version,extensions:c.value?{[code]:[c.value]}:{}}),'report-note-readback');
      if(line.id===lineA || line.id===lineB)check(row.canOperate===true,'report-line-right');
      observed.set(line.id,{...c});
    }
    r.observed=observed;r.details++;
  }
  function inspect(url:URL,data:any,r:Reading) {
    const p=url.pathname;
    if(p===login) {
      check(typeof data?.id==='string' && sha(data.id)===actor && data.administratorFlag===true &&
        data.disabledFlag===false && data.permissionVersion && (!permission || permission===String(data.permissionVersion)),
        'report-actor');
      permission=String(data.permissionVersion); r.identity=true;
    } else if(p===version)check(r.identity && String(data)===permission,'report-permission');
    else if(p===feedback)check(Number(data.total)===0 && same(data.list,[]),'report-feedback');
    else if(p===list)details(data,url.searchParams.get('split')==='true',r);
    else if(p===designPath) {
      publication(data.page);
      check(same(data.usedFields??[],[]),'report-used-fields');
      r.design=revision;
    } else if(p===schema) {
      check(data?.revision===revision && Array.isArray(data.fields) && data.fields.length===Number(revision===1) &&
        same(data.buttons??[],[]) && same(data.staffFilters??[],[]),'report-schema');
      appearance(data.appearance);
      if(revision===1) {
        const col=data.fields[0];
        check(col.create===true && col.edit===true && same(col.options,[]),'report-visibility');
        remember(field(col.field,false));
      }
      r.schema=revision;
    }
  }
  function limit(url:URL,page:Page,r:Reading) {
    const p=url.pathname,q=url.searchParams;
    if(p===list) {
      check(r.identity && q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize')??'') &&
        [...q.keys()].every(k=>['pageNum','pageSize','orderId','split','keyword'].includes(k)) &&
        q.get('orderId')===orderId && ['false','true'].includes(q.get('split')||'') &&
        (!q.has('keyword') || q.get('keyword')===orderNo),'report-query');
    } else if(p===feedback) {
      check(q.size===2 && q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize')??''),'report-feedback-query');
      q.set('startDate','2000-01-02'); q.set('endDate','2000-01-01');
    } else if(p===schema || p===designPath) {
      check(!url.search && r.identity && (p===schema || page===first && r.details>0),'report-design-scope');
    } else check(!url.search && (support.includes(p) || /^\/admin\/support\/helpDoc\/list\/\d+$/.test(p)),
      'report-unlisted');
  }
  function expected(step:NoteStep) {
    const id=step.endsWith('-b')?lineB:lineA;
    const value=noteValues[step],v=assumedVersions[step],reject=step.startsWith('reject-');
    const page=reject?second:first;
    const r=state.get(page)!;
    check(revision===1 && code && r.identity && r.schema===1 && r.observed.get(id)?.version===v &&
      cells.get(id)?.version===v+Number(reject),'report-note-version');
    // 两次竞争均须在另一窗口先看到相同旧版本。失败请求只能使用该旧快照。
    if(step==='create-a'||step==='update-a') {
      const other=state.get(second)!;
      check(other.identity && other.schema===1 && same(other.observed.get(id),cells.get(id)),'report-pair');
    }
    return {page,body:{orderId,id,version:v,extensions:{[code]:value?[value]:[]}},expected:reject?30001:0};
  }
  function validate(t:Ticket,body:unknown) {
    gate();
    const r=state.get(t.page)!;
    check(t===ticket && t.step===steps[index] && r.identity && r.summary>0 && r.details>0 &&
      r.schema===revision && blockedSource>0,'report-step');
    if(t.step==='publish' || t.step==='remove') {
      check(t.page===first && t.path===designPath && r.design===revision && r.observed.size===6 &&
        (t.step==='publish'?revision===0 && !code:revision===1 && code &&
          cells.get(lineA)?.version===3 && cells.get(lineB)?.version===2) &&
        lines.every(({id})=>!cells.get(id)?.value && same(r.observed.get(id),cells.get(id))),'report-design-state');
      publication(body,true);
    } else {
      const target=expected(t.step);
      check(t.page===target.page && t.path===save && same(body,target.body) && same(body,t.body) &&
        target.expected===t.expected,'report-note-body');
    }
  }
  async function acknowledge(t:Ticket,reply:Result) {
    check(ticket===t && !t.reply && reply.status===200 && reply.code===t.expected && reply.data==null &&
      (!t.expected || reply.code===30001 && reply.msg==='备注已变更，请刷新后重试'),'report-ack');
    await witness(t.step,'ack',{status:reply.status,code:reply.code});
    if(t.path===designPath) revision++;
    else if(!t.expected && t.body) {
      cells.set(t.body.id,{version:t.body.version+1,value:noteValues[t.step as NoteStep]});
    }
    t.reply=reply;
  }
  async function guard(route:Route) {
    const req=route.request(),url=new URL(req.url()),method=req.method(),p=url.pathname;
    let tracked=false;
    try {
      clean();
      const frame=req.frame(),page=frame.page(),r=state.get(page);
      check(r && frame===page.mainFrame() && !req.redirectedFrom() && !url.username && !url.password && !url.hash,
        'report-origin');
      if(method==='GET' && url.origin===site && staticFile.test(p) && !req.postDataBuffer())return await route.continue();
      check(url.origin===api && url.searchParams.size===new Set(url.searchParams.keys()).size,'report-api');
      const intent=method==='OPTIONS'?req.headers()['access-control-request-method']:method;
      const t=ticket;
      if(intent==='GET') {
        if(p===source) {
          // 原生产单布局可能附带人员候选。保留页面的原生加载告警，不请求、不模拟。
          check(!url.search && !req.postDataBuffer(),'report-source');
          blockedSource++;
          return await route.abort('blockedbyclient');
        }
        limit(url,page,r);
      } else {
        gate();
        check(intent==='PUT' && t && !t.request && t.page===page && t.path===p && !url.search,'report-write');
      }
      if(method==='OPTIONS')return await route.continue({url:url.href});
      active++;tracked=true;
      const headers=await req.allHeaders();
      check(['xhr','fetch'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        /^Bearer [^\s,]+$/.test(headers.authorization||'') &&
        !Object.keys(headers).some(k=>/^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)),
        'report-headers');
      const fingerprint=sha(headers.authorization);
      check(!session || session===fingerprint,'report-session');
      session=fingerprint;
      if(method==='GET')check(!req.postDataBuffer(),'report-get-body');
      else {
        check(method==='PUT' && t && !t.request && headers.origin===site &&
          /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']||''),'report-json');
        t.request=req;
        const raw=req.postDataBuffer(),body=req.postDataJSON();
        check(raw && raw.length<4096 && raw.equals(Buffer.from(JSON.stringify(body))),'report-payload');
        validate(t,body);
        await witness(t.step,'sent',{method,path:p,sha256:sha(raw),...(p===save?
          {id:body.id,orderId:body.orderId,version:body.version}:{})});
        validate(t,body);
      }
      clean();
      const res=await route.fetch({url:url.href,maxRetries:0,maxRedirects:0,timeout:30000});
      try {
        check(res.status()===200 && res.url()===url.href && res.headers()['content-type']?.includes('application/json'),
          'report-http');
        const {code:business,data,msg}=await res.json();
        if(method==='GET') {
          check(business===0,'report-read-code');
          inspect(url,data,r);
        } else {
          check(t && t.request===req,'report-reply');
          await acknowledge(t,{status:res.status(),code:business,data,msg});
        }
        await route.fulfill({response:res});
      } finally { await res.dispose(); }
    } catch(e) {
      deny(issue(e));
      await route.abort('blockedbyclient').catch(()=>{});
    } finally { if(tracked){active--;last=Date.now();} }
  }
  async function quiet(page?:Page) {
    check(!page || state.has(page),'report-page');
    for(let i=0;i<360;i++) {
      clean();
      if(!active && Date.now()-last>480 && (!page || state.get(page)!.identity))return;
      await first.waitForTimeout(100);
    }
    check(false,'report-pending');
  }
  async function send(t:Ticket,click:Trigger) {
    gate();
    check(!busy && !ticket && t.step===steps[index],'report-order');
    busy=true;
    try {
      await quiet(t.page);
      const r=state.get(t.page)!,n=r.details;
      ticket=t;
      await click();
      for(let i=0;i<470;i++) {
        clean();
        if(t.reply && (t.path===designPath ? r.design===revision && r.schema===revision && code :
          t.expected!==0 || r.details>n))break;
        await t.page.waitForTimeout(100);
      }
      await quiet(t.page);
      check(t.reply && (t.path===designPath ? r.design===revision && r.schema===revision && code :
        t.expected!==0 || r.details>n),'report-missing-receipt');
      index++;
      return t.reply;
    } catch(e) {
      deny(issue(e));
      check(false,failed);
    } finally { ticket=undefined;busy=false; }
  }
  async function design(step:Design,click:Trigger) {
    check(step==='publish'||step==='remove','report-design-step');
    await send({step,path:designPath,page:first,expected:0},click);
    return code;
  }
  async function transaction(slot:Slot,click:Trigger) {
    check(noteSteps.includes(slot.step) && slot.step===steps[index],'report-slot');
    const target=expected(slot.step);
    check(same(target.body,slot.body) && slot.expectedCode===target.expected,'report-slot-body');
    return send({step:slot.step,path:save,page:target.page,expected:target.expected,body:structuredClone(slot.body)},click);
  }
  async function close() {
    if(closed)return;
    closed=true;
    try { await Promise.all(pages.map(p=>p.close())); }
    finally { ctx.off('page',extra);await ctx.unroute('**/*',guard); }
  }
  for(const p of pages) {
    state.set(p,{identity:false,schema:-1,design:-1,summary:0,details:0,observed:new Map()});
    p.on('pageerror',()=>deny('report-page-error'));
    p.on('dialog',d=>{deny('report-dialog');void d.dismiss().catch(()=>{});});
    p.on('download',d=>{deny('report-download');void d.cancel().catch(()=>{});});
    p.on('filechooser',()=>deny('report-picker'));
  }
  ctx.on('page',extra);
  try { await ctx.route('**/*',guard);clean(); }
  catch(e){await close();throw e;}
  return Object.freeze({pages,design,transaction,quiet,close});
}
