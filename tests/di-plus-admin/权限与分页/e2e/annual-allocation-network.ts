import type { BrowserContext, Request, Route } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { api, site } from './context';
import { check, digest, fresh, keys, type Key } from './annual-draft-contract';
import {
  allocationBatch as batch, allocationName, allocationItemName, allocationSample,
  type AllocationRuntime, type AllocationState, type AllocationStep, type AllocationWrite,
  type AllocationReview, type AllocationResult,
} from './annual-allocation-pages';

const plan = '/admin/annual/plan', allocation = '/admin/annual/allocation';
const design = '/admin/system/pageDesign/annualAllocation';
const source = '/admin/pageFields/annualPlan', target = '/admin/pageFields/annualAllocation';
const login = '/admin/login', permission = login + '/permission-version';
const feedback = '/admin/support/feedback/page';
const support = [login, permission, '/admin/support/message/unread-count', '/admin/support/dict/data/list'];
const staticFile = /^\/(?:$|(?:@vite|@id|node_modules|src|\.vite|assets|public|brand|fonts|icons|static|images|img|locales|theme)\/|(?:favicon|logo)[-.\w]*$)/;
const actions = {
  'create-plan': ['POST',plan], 'approve-plan': ['PUT',plan+'/approval'],
  'create-allocation': ['POST',allocation], add: ['PUT',design], touch: ['PUT',design],
  reject: ['PUT',allocation], save: ['PUT',allocation], clear: ['PUT',allocation],
  'void-allocation': ['PUT',allocation+'/cancellation'], remove: ['PUT',design],
  'revoke-plan': ['PUT',plan+'/revocation'], 'void-plan': ['PUT',plan+'/cancellation'],
} as const satisfies Record<AllocationStep, readonly [string,string]>;

export type Run = {
  prior:{source:Record<Key,string>;sourceLabels:Record<Key,string>;operatorId:string;operatorName:string};
  actor:{id:string;administrator:boolean};
  revokeImport?:()=>Promise<void>;
  witness:(step:AllocationStep, phase:'sent'|'ack', facts:Record<string,unknown>)=>void|Promise<void>;
};
type Slot = ({write:AllocationWrite} | {review:AllocationReview}) & {
  request?:Request;result?:AllocationResult;reject?:(error:Error)=>void;
};
export const issue = (e:any) => /^[a-zA-Z][a-zA-Z0-9-]{1,64}$/.test(e?.issue ?? '') ? e.issue : 'runtime';
const extension = /^ext_[1-9]\d{15,18}$/;

// 每个窗口只接受一项持久化操作。授权撤回窗口只可预览，不能提交保存。
export async function openAllocation(ctx:BrowserContext, run:Run, allowed?:AllocationStep|'revoked') {
  const {prior, actor} = structuredClone({prior:run.prior,actor:run.actor});
  const revokeImport=run.revokeImport;
  check(allowed==='revoked' ? !actor.administrator && typeof revokeImport==='function' : revokeImport===undefined,
    'revoke-hook');
  check(!ctx.pages().length && batch === 'DEMO-AL-0102B' && process.env.BASE_URL === site && process.env.DI_ROLE_BATCH === batch &&
    (!allowed || allowed === 'revoked' || Object.hasOwn(actions,allowed)), 'window-scope');
  const page = await ctx.newPage();
  let snapshot:(()=>AllocationState)|undefined, narrow:((url:URL)=>string)|undefined;
  let failed = '', used = false, active = 0, last = Date.now(), stamp = '', version = '';
  let ticket:Slot|undefined, exporting = false, selecting = false, previewHash = '';
  let held=false;
  let createdPlan = '', createdAllocation = '';
  const counts = {planLists:0,planDetails:0,lists:0,details:0,designs:0,previews:0,exports:0};
  const schemas = new Set<string>();
  const deny = (reason:string) => { failed ||= reason; };
  const extra = () => deny('extra-page');
  ctx.on('page', extra);
  page.on('dialog', d=>{ deny('dialog'); void d.dismiss().catch(()=>{}); });
  page.on('filechooser', ()=>{ if (!selecting) deny('picker'); selecting=false; });
  page.on('download', d=>{
    if (!exporting || !d.url().startsWith('blob:'+site+'/') || d.suggestedFilename() !== '企划分配-设计师分配.xlsx') {
      deny('download'); void d.cancel().catch(()=>{});
    }
    exporting=false;
  });
  const clean = () => check(!failed && ctx.pages().length===1 && !page.isClosed(),failed || 'closed');
  const state = () => {
    check(snapshot && narrow,'not-connected');
    const s=snapshot();
    check(!createdPlan || !s.planId || s.planId===createdPlan,'plan-owner');
    check(!createdAllocation || !s.allocationId || s.allocationId===createdAllocation,'allocation-owner');
    return {...s,planId:createdPlan || s.planId,allocationId:createdAllocation || s.allocationId};
  };
  const canPreview = () => allowed==='reject' || allowed==='save' || allowed==='revoked';
  const book = (s:AllocationState,verb:'import'|'export') => allocation+'/'+s.allocationId+'/row-fields/'+verb+'?section=lines';
  const approved = () => {
    clean();
    check(process.env.DI_ROLE_APPLY===batch && process.env.DI_ROLE_BATCH===batch && version && stamp,'apply');
  };
  async function quiet() {
    for (let i=0;i<300;i++) {
      clean();
      if (version && !active && !ticket && Date.now()-last>400 &&
        !await page.locator('.ant-spin-spinning:visible,.ant-btn-loading:visible').count()) return;
      await page.waitForTimeout(100);
    }
    check(false,'pending');
  }

  function limit(url:URL,s:AllocationState) {
    const p = url.pathname, q = url.searchParams;
    if (!url.search && (support.includes(p) || /^\/admin\/support\/(?:tableColumn\/3222[0-3]|helpDoc\/list\/\d+)$/.test(p) ||
      [source+'/extensions',target+'/extensions',plan+'/extensions',allocation+'/extensions'].includes(p) ||
      actor.administrator && p===design || fresh(s.planId) && p===plan+'/'+s.planId ||
      fresh(s.allocationId) && p===allocation+'/'+s.allocationId)) return;
    if (p===feedback) {
      check(q.size===2 && q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? ''),'feedback');
      q.set('startDate','2000-01-01'); q.set('endDate','2000-01-01');
      return;
    }
    if ([plan+'/page',allocation+'/page',plan+'/options',allocation+'/options'].includes(p)) {
      check(narrow && narrow(url)===url.href && url.origin===api && url.pathname===p && !url.username &&
        !url.password && !url.hash && q.size===new Set(q.keys()).size,'scoped-url');
      if (p.endsWith('/page')) {
        const word=q.get('keyword');
        check(q.get('pageNum')==='1' && /^[1-9]\d{0,2}$/.test(q.get('pageSize') ?? '') &&
          [...q.keys()].every(k=>['pageNum','pageSize','keyword','planId'].includes(k)),'list-params');
        if (p===plan+'/page') check(!q.has('planId') && (word===allocationName || !!s.number && word===s.number),'plan-search');
        else check(fresh(s.planId) && q.get('planId')===s.planId &&
          (!word || word===batch || !!s.allocationNo && word===s.allocationNo),'allocation-search');
      } else {
        const key=q.get('source') || '', word=q.get('keyword');
        check([...q.keys()].every(k=>['source','parentId','keyword'].includes(k)),'option-params');
        if (p===allocation+'/options') {
          check(!q.has('parentId') && !!word && (key==='planId' && word===s.number ||
            key==='designerId' && word===prior.operatorName),'allocation-options');
        } else {
          check([...keys,'genderId','waveId'].includes(key) &&
            (key==='categoryId' ? q.get('parentId')===prior.source.middleId : !q.has('parentId')) &&
            (!word || word===prior.sourceLabels[key as Key]),'plan-options');
          if (keys.includes(key as Key)) q.set('keyword',prior.sourceLabels[key as Key]);
        }
      }
      return;
    }
    if ([source+'/page',target+'/page'].includes(p)) {
      const id=p.startsWith(source) ? s.planId : s.allocationId;
      check(fresh(id) && q.size===2 && q.get('ids')===id && ['150','1'].includes(q.get('size') || ''),'extension-owner');
      return;
    }
    if ([source+'/references',target+'/references','/admin/pageFields/productCategory/references',
      '/admin/pageFields/productItem/references'].includes(p)) {
      const own=p.startsWith(source) ? [s.planId] : p.startsWith(target) ? [s.allocationId] :
        p.includes('/productCategory/') ? [prior.source.middleId,prior.source.categoryId] : [];
      check(['detail','list'].includes(q.get('view') || '') && q.size===1+Number(q.has('ids')),'projection');
      const ids=(q.get('ids') || '').split(',').filter(Boolean);
      check(ids.length<=200 && ids.every(id=>/^[1-9]\d{0,18}$/.test(id) && own.includes(id)),'reference-owner');
      return;
    }
    check(canPreview() && exporting && !counts.exports && fresh(s.allocationId) && fresh(s.allocationLineId) &&
      s.status==='DRAFT' && s.version===0 && p+url.search===book(s,'export'),'unlisted');
  }

  function inspect(url:URL,data:any,s:AllocationState) {
    const p=url.pathname, q=url.searchParams;
    if (p===login) {
      check(data?.id===actor.id && data.administratorFlag===actor.administrator && data.disabledFlag===false &&
        data.permissionVersion && (actor.administrator ? actor.id==='1' : fresh(actor.id) &&
          actor.id===prior.operatorId && data.realName===prior.operatorName),'identity');
      check(!version || version===String(data.permissionVersion) || allowed==='revoked','login-version');
      version=String(data.permissionVersion);
    } else if (p===permission) {
      check(!version || String(data)===version || allowed==='revoked','permission-version');
    } else if (p===feedback) {
      check(Number(data.total)===0 && data.list.length===0,'feedback-not-empty');
    } else if (p===plan+'/page' || p===allocation+'/page') {
      const parent=p===plan+'/page', id=parent ? s.planId : s.allocationId;
      const expected=Number(!!id);
      check(Number(data.total)===expected && data.list.length===expected && (!expected ||
        data.list[0].id===id && (parent ? data.list[0].name===allocationName : data.list[0].planId===s.planId)),'list-owner');
      if (parent) counts.planLists++; else counts.lists++;
    } else if (p===plan+'/'+s.planId || p===allocation+'/'+s.allocationId) {
      const parent=p.startsWith(plan+'/'), row=data.lines?.[0];
      const line=parent ? s.lineId : s.allocationLineId;
      check(data.id===(parent ? s.planId : s.allocationId) && data.lines?.length===1 && fresh(row.id) &&
        (!line || row.id===line),'detail-owner');
      if (parent) {
        check((data.name==null && !actor.administrator || data.name===allocationName) &&
          /^YA\d{10,18}$/.test(data.number) && (!s.number || s.number===data.number) &&
          (row.quantity==null || row.quantity===1),'parent-detail');
        counts.planDetails++;
      } else {
        check(data.planId===s.planId && row.quotaId===s.lineId && row.designerId===prior.operatorId &&
          row.itemName===allocationItemName && !row.styleId && !row.styleIdLabel &&
          /^AA\d{10,18}$/.test(data.number) && (!s.allocationNo || s.allocationNo===data.number),'allocation-detail');
        counts.details++;
      }
    } else if (p===allocation+'/options') {
      const parent=q.get('source')==='planId';
      check(Array.isArray(data) && data.length<=1 && data.every(o=>o.value===(parent ? s.planId : prior.operatorId) &&
        o.label===(parent ? s.number : prior.operatorName)),'candidate');
    } else if (p===plan+'/options') {
      const k=q.get('source') as Key;
      check(Array.isArray(data) && data.length<=10000 && (!keys.includes(k) ||
        data.every(o=>o.value===prior.source[k] && o.label===prior.sourceLabels[k])),'source-choice');
    } else if (p.endsWith('/references')) {
      const ids=(q.get('ids') || '').split(',');
      check(data.rows.every((row:any)=>ids.includes(row.id)),'projection-owner');
    } else if (p===design) {
      check(Array.isArray(data.page?.fields) && data.page.fields.length<=1,'design');
      counts.designs++;
    } else if (p===source+'/extensions' || p===target+'/extensions') {
      schemas.add(p);
    }
  }

  function verifyWrite(w:AllocationWrite,body:any,s:AllocationState) {
    check(w.step===allowed && same([w.method,w.path],actions[w.step]) &&
      w.expectedCode===(w.step==='reject'?30001:0) && w.check(body)===true,'write-contract');
    const parent=w.path.startsWith(plan);
    check(schemas.has((parent?source:target)+'/extensions') && (parent ? counts.planLists : counts.lists),'read-first');
    if (w.step==='create-plan') {
      const {productYear,seasonId,seriesId,middleId,categoryId}=prior.source;
      check(!s.planId && !s.allocationId && same(body,{name:allocationName,productYear:Number(productYear),
        seasonId,lines:[{seriesId,middleId,categoryId,quantity:1}]}),'new-plan');
      return;
    }
    check(fresh(s.planId) && fresh(s.lineId),'parent-key');
    if (parent) {
      const v=w.step==='approve-plan'?0:w.step==='revoke-plan'?1:2;
      check(counts.planDetails && s.planVersion===v && s.planStatus===(v===1?'APPROVED':'DRAFT') &&
        (v===0 ? !s.allocationId : s.status==='VOID' && s.revision===3) &&
        same(body,{id:s.planId,version:v}),'parent-action');
      return;
    }
    check(s.planStatus==='APPROVED' && s.planVersion===1,'parent-status');
    if (w.step==='create-allocation') {
      check(!s.allocationId && counts.planDetails>0 && same(body,{planId:s.planId,planVersion:1,
        lines:[{quotaId:s.lineId,designerId:prior.operatorId,itemName:allocationItemName}]}),'new-allocation');
      return;
    }
    check(fresh(s.allocationId) && fresh(s.allocationLineId),'allocation-key');
    if (w.path===design) {
      const index=w.step==='add'?0:w.step==='touch'?1:2;
      check(actor.administrator && counts.designs && !s.value && body.revision===index &&
        s.revision===index && s.version===(index===2?3:0) && s.status===(index===2?'VOID':'DRAFT') &&
        same(body.removed ?? [],index===2?[s.fieldCode]:[]) && body.fields.length===Number(index!==2) &&
        (index===2 || body.fields[0].anchor==='rows.lines' && body.fields[0].kind==='TEXT' &&
          (index===0 ? !body.fields[0].code : body.fields[0].code===s.fieldCode)),'design-write');
      return;
    }
    check(s.status==='DRAFT' && extension.test(s.fieldCode) && s.revision===2 && counts.details,'allocation-draft');
    const key={id:s.allocationId,version:s.version};
    if (w.step==='void-allocation') {
      check(s.version===2 && !s.value && same(body,key),'cancel-allocation');
      return;
    }
    const clear=w.step==='clear';
    check(s.version===Number(clear) && s.value===(clear?allocationSample:'') &&
      (clear || counts.previews===2 && counts.exports===1) && same(body,{...key,removedIds:[],
        lines:[{id:s.allocationLineId,rowExtensions:{[s.fieldCode]:clear?[]:[allocationSample]}}],
        ...(clear?{}:{rowImportRevision:w.step==='reject'?1:2})}),'allocation-patch');
  }

  async function acknowledge(slot:Slot, result:AllocationResult,s:AllocationState) {
    const {status,code,data,msg}=result;
    if ('review' in slot) {
      check(code===slot.review.expectedCode && (code===0 ?
        same(data,{[s.allocationLineId]:{[s.fieldCode]:[allocationSample]}}) :
        code===30005 && data==null && allowed==='revoked'),'preview-response');
      counts.previews++;
    } else {
      const {step,expectedCode}=slot.write;
      check(code===expectedCode,'write-code');
      if (step==='create-plan') {
        check(fresh(data) && !s.planId,'plan-id');
        createdPlan=data;
      } else if (step==='create-allocation') {
        check(fresh(data) && data!==s.planId && data!==s.lineId && !s.allocationId,'allocation-id');
        createdAllocation=data;
      } else if (step==='reject') {
        check(code===30001 && data==null && msg==='页面设计已变更，请刷新后重试','reject-response');
      } else if (step==='save' || step==='clear') check(data===s.allocationId,'saved-key');
      else check(data==null,'empty-response');
      await run.witness(step,'ack',{status,code,...(createdPlan?{planId:createdPlan}:{}),
        ...(createdAllocation?{allocationId:createdAllocation}:{})});
    }
    slot.result=result;
  }

  async function guard(route:Route) {
    const req=route.request(), url=new URL(req.url()), method=req.method(), path=url.pathname;
    let tracked=false, heldAt='', checkpointAt='';
    try {
      clean();
      check(req.frame()===page.mainFrame() && !req.redirectedFrom() && !url.username && !url.password && !url.hash,'origin');
      if (method==='GET' && url.origin===site && staticFile.test(path) && !req.postDataBuffer()) return await route.continue();
      check(url.origin===api && !/%|;|\\/.test(path) && new Set(url.searchParams.keys()).size===url.searchParams.size,'api');
      const slot=ticket, s=state();
      const expected=slot && ('write' in slot ? slot.write.path : slot.review.path);
      if (method==='OPTIONS') {
        const intent=req.headers()['access-control-request-method'];
        if (expected===path+url.search && slot) {
          approved();
          check('write' in slot ? slot.write.step===allowed && same([intent,path],actions[slot.write.step]) && !url.search :
            canPreview() && intent==='POST' && expected===book(s,'import'),'preflight-write');
        } else {
          check(intent==='GET','preflight-read');
          limit(url,s);
        }
        return await route.continue({url:url.href});
      }
      active++; tracked=true;
      const headers=await req.allHeaders();
      check(['fetch','xhr'].includes(req.resourceType()) && !req.isNavigationRequest() &&
        !Object.keys(headers).some(k=>/^(?:x-|proxy-|forwarded$|content-encoding$|transfer-encoding$)/i.test(k)) &&
        /^Bearer [^\s,]+$/.test(headers.authorization || ''),'transport');
      const token=digest(headers.authorization);
      check(!stamp || stamp===token,'session');
      stamp=token;
      if (method==='GET') {
        check(!req.postDataBuffer(),'get-body');
        limit(url,s);
      } else {
        approved();
        check(slot && ticket===slot && !slot.request && !used && expected===path+url.search &&
          headers.origin===site && !exporting,'ticket');
        slot.request=req;
        if ('review' in slot) {
          const review=slot.review, first=counts.previews===0;
          check(method==='POST' && canPreview() && expected===book(s,'import') && counts.exports===1 &&
            !s.value && (allowed==='revoked' ? [1,2].includes(s.revision) : s.revision===(allowed==='reject'?1:2)) &&
            counts.details && fresh(s.allocationId) && fresh(s.allocationLineId) && extension.test(s.fieldCode) &&
            s.status==='DRAFT' && s.version===0 && counts.previews<2 &&
            review.step===(first?'preview':'confirm') && review.expectedCode===(!first && allowed==='revoked'?30005:0) &&
            review.file.length>500 && review.file.length<524288 && review.check(req)===true,'preview-scope');
          const sha=digest(review.file);
          check(first || previewHash===sha,'preview-file');
          previewHash=sha;
          if (!first && allowed==='revoked') {
            // 保持浏览器发出的原请求在途。权限版本轮询、原页面重载及其只读请求继续正常执行。
            check(!held && revokeImport && s.revision===1 && !req.failure(),'revoke-ticket');
            held=true;
            heldAt=new Date().toISOString();
            await revokeImport();
            checkpointAt=new Date().toISOString();
            check(!req.failure() && req.frame()===page.mainFrame() && token===stamp &&
              req.url()===url.href && same(state(),s) && digest(review.file)===sha &&
              previewHash===sha && counts.previews===1 && counts.exports===1 && !used,'revoke-drift');
          }
        } else {
          check(method===slot.write.method && !url.search &&
            /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] || ''),'json-write');
          const raw=req.postDataBuffer(), body=req.postDataJSON();
          check(raw && raw.length<=4000 && raw.equals(Buffer.from(JSON.stringify(body))),'canonical-json');
          verifyWrite(slot.write,body,s);
          used=true;
          await run.witness(slot.write.step,'sent',{method,path,sha256:digest(raw),
            ...(body.rowImportRevision==null?{}:{rowImportRevision:body.rowImportRevision})});
        }
        approved();
        check(ticket===slot && slot.request===req,'expired');
      }
      clean();
      if (heldAt) {
        console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'revoked-confirm',batch,inFlight:true,
          heldAt,checkpointAt,forwardedAt:new Date().toISOString()}));
      }
      const response=await route.fetch({url:url.href,maxRedirects:0,maxRetries:0,timeout:30_000});
      try {
        const status=response.status(), type=response.headers()['content-type'] || '';
        check(status===200,'http');
        if (method==='GET' && path+url.search===book(s,'export')) {
          check(exporting && !counts.exports && type.includes('spreadsheetml.sheet'),'export');
          counts.exports++;
        } else {
          check(type.includes('application/json'),'response-type');
          const {code,data,msg,message}=await response.json();
          if (method==='GET') {
            check(code===0,'read-code');
            inspect(url,data,s);
          } else {
            check(slot && slot.request===req,'response-owner');
            await acknowledge(slot,{status,code,data,...(code===0?{}:{msg:msg ?? message})},s);
          }
        }
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch (err) {
      deny(issue(err));
      const targetPath=url.origin===api && /^\/admin\/[a-zA-Z0-9/-]+$/.test(path) ? path.replace(/\d+/g,':id') : 'other';
      console.log('[TEST_CONTEXT]',JSON.stringify({batch,step:allowed || 'read',method,path:targetPath,reason:failed}));
      await route.abort('blockedbyclient').catch(()=>{});
      if (ticket?.request===req) ticket.reject?.(Object.assign(Error('确认请求未完成'),{issue:failed}));
    } finally { if (tracked) { active--; last=Date.now(); } }
  }
  await ctx.route('**/*',guard);
  async function send(slot:Slot,click:()=>Promise<void>):Promise<AllocationResult> {
    await quiet();
    approved();
    check(!used && !ticket && ('write' in slot ? slot.write.step===allowed : canPreview()),'submit');
    ticket=slot;
    try {
      // 仅此窗口的二次预览包含管理员操作及最长 270 秒的核库等待。实际网络转发仍限 30 秒。
      const timeout=allowed==='revoked' && 'review' in slot && slot.review.step==='confirm' ? 420_000 : 40_000;
      const denied=new Promise<never>((_,reject)=>{slot.reject=reject;});
      await Promise.race([denied,Promise.all([page.waitForResponse(r=>r.request()===slot.request,{timeout}),click()])]);
      clean();
      check(slot.result,'missing-receipt');
    } finally { slot.reject=undefined; ticket=undefined; }
    if (allowed==='revoked' && held) {
      await page.bringToFront();
      await page.waitForFunction(()=>!document.hidden && !document.documentElement.hasAttribute('data-di-return'),
        undefined,{timeout:20000});
    }
    await quiet();
    return slot.result;
  }
  const runtime:AllocationRuntime={
    page,quiet,
    write:(write,click)=>send({write},click),
    review:(review,click)=>send({review},click),
    download:()=>{approved();check(canPreview() && !exporting && !counts.exports && !used,'export-slot');exporting=true;},
    picker:()=>{approved();check(canPreview() && !selecting && counts.exports===1 && !counts.previews && !used,'picker-slot');selecting=true;},
  };
  return {...runtime,counts,
    connect(read:()=>AllocationState,limitQuery:(url:URL)=>string) {
      check(!snapshot && !narrow,'connected');
      snapshot=read; narrow=limitQuery;
    },
    async close() {
      await page.close();
      ctx.off('page',extra);
      await ctx.unroute('**/*',guard);
    },
  };
}
export type Window = Awaited<ReturnType<typeof openAllocation>>;
