import type { BrowserContext } from '@playwright/test';
import { isDeepStrictEqual as same } from 'node:util';
import { check, digest, fresh } from './annual-draft-contract';
import {
  allocationActions, allocationBatch, allocationPages, allocationSample, allocationSteps,
  type AllocationConfig, type AllocationRuntime, type AllocationState, type AllocationStep,
} from './annual-allocation-pages';
import { issue, openAllocation, type Window } from './annual-allocation-network';

export const allocationStages = Object.freeze([
  'create-plan','approve-plan','create-allocation','add','preview','revoked','touch','reject',
  'save','clear','void-allocation','remove','revoke-plan','void-plan',
] as const);
export type AllocationStage = typeof allocationStages[number];
type PreviewStage = 'preview'|'revoked';
type Phase = 'sent'|'ack'|'read';
type Verified = boolean|Promise<boolean>;
type Facts = Record<string,unknown>;
export type AllocationDependencies = {
  viewer:BrowserContext;
  admin:BrowserContext;
  config:AllocationConfig;
  /** 仅从已核对过的第二次原生预览请求调用。必须等到撤权回读和数据库检查均通过才返回。 */
  revokeImport:()=>Promise<void>;
  witness:(step:AllocationStep, phase:Phase, facts:Facts)=>void|Promise<void>;
  checkpoint:(step:AllocationStep, doc:AllocationState)=>Verified;
  verifyPreview:(stage:PreviewStage, doc:AllocationState, facts:Facts)=>Verified;
};

const isReview = (k:AllocationStage):k is PreviewStage => k==='preview' || k==='revoked';
const isDesign = (k:AllocationStep) => k==='add' || k==='touch' || k==='remove';
const isHash = (v:unknown) => typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
function validateOrder(index:number,key:AllocationStage) {
  check(Number.isSafeInteger(index) && index>=0 && index<allocationStages.length &&
    key===allocationStages[index],'run-order');
}

// 以已完成数据库核验的上一步为基准。新键只接受对应创建回执，已有键在后续步骤不可替换。
function validateChange(step:AllocationStage,previous:AllocationState,s:AllocationState,ack:Facts,operator:string) {
  const expected={...previous};
  switch (step) {
    case 'create-plan':
      check(fresh(ack.planId) && fresh(s.lineId) && /^YA\d{10,18}$/.test(s.number),'plan-keys');
      Object.assign(expected,{planId:ack.planId,lineId:s.lineId,number:s.number,planVersion:0,planStatus:'DRAFT'});
      break;
    case 'approve-plan': Object.assign(expected,{planVersion:1,planStatus:'APPROVED'}); break;
    case 'create-allocation':
      check(fresh(ack.allocationId) && fresh(s.allocationLineId) && /^AA\d{10,18}$/.test(s.allocationNo),'allocation-keys');
      Object.assign(expected,{allocationId:ack.allocationId,allocationLineId:s.allocationLineId,
        allocationNo:s.allocationNo,version:0,status:'DRAFT'});
      break;
    case 'add':
      check(/^ext_[1-9]\d{15,18}$/.test(s.fieldCode),'field-key');
      Object.assign(expected,{fieldCode:s.fieldCode,revision:1});
      break;
    case 'touch': expected.revision=2; break;
    case 'save': Object.assign(expected,{version:1,value:allocationSample}); break;
    case 'clear': Object.assign(expected,{version:2,value:''}); break;
    case 'void-allocation': Object.assign(expected,{version:3,status:'VOID'}); break;
    case 'remove': expected.revision=3; break;
    case 'revoke-plan': Object.assign(expected,{planVersion:2,planStatus:'DRAFT'}); break;
    case 'void-plan': Object.assign(expected,{planVersion:3,planStatus:'VOID'}); break;
    case 'preview': case 'revoked': case 'reject': break;
  }
  const ids=[operator,s.planId,s.lineId,s.allocationId,s.allocationLineId,s.fieldCode.slice(4)].filter(Boolean);
  check(same(s,expected) && ids.every(id=>fresh(id) && BigInt(id)<9223372036854775808n) &&
    new Set(ids).size===ids.length,'run-state');
}

function journal(step:AllocationStep,record:AllocationDependencies['witness']) {
  let phase:Phase|'busy'|'done'='sent';
  let ack:Facts={};
  async function accept(key:AllocationStep,part:Phase,facts:Facts) {
    check(key===step && part===phase,'receipt-order');
    phase='busy';
    if (part==='sent') {
      const [method,path]=allocationActions[step];
      const revision=step==='reject' ? 1 : step==='save' ? 2 : undefined;
      check(facts.method===method && facts.path===path && isHash(facts.sha256) &&
        facts.rowImportRevision===revision,'receipt-request');
    } else if (part==='ack') {
      check(facts.status===200 && facts.code===(step==='reject' ? 30001 : 0) &&
        (step==='create-plan' ? fresh(facts.planId) : facts.planId===undefined) &&
        (step==='create-allocation' ? fresh(facts.allocationId) : facts.allocationId===undefined),'receipt-response');
      ack={...facts};
    } else check(facts.verified===true,'receipt-read');
    await record(key,part,structuredClone(facts));
    phase=part==='sent' ? 'ack' : part==='ack' ? 'read' : 'done';
  }
  return {accept,ack:()=>{check(phase==='read','missing-ack');return {...ack};}};
}

type ReviewFact={step:'preview'|'confirm'; sha256:string; status:number; code:number};
function reviewEvidence(stage:AllocationStage,s:AllocationState,w:Pick<Window,'counts'>,events:ReviewFact[]) {
  const count=stage==='preview' ? 1 : 2;
  const revision=stage==='save' ? 2 : 1;
  const last=stage==='revoked' ? 30005 : 0;
  check(w.counts.exports===1 && w.counts.previews===count && w.counts.details>0 && events.length===count &&
    events.every((r,i)=>r.step===(i ? 'confirm':'preview') && r.status===200 &&
      r.code===(i ? last : 0) && isHash(r.sha256) && r.sha256===events[0].sha256),'review-evidence');
  return {revision,allocationId:s.allocationId,allocationLineId:s.allocationLineId,fieldCode:s.fieldCode,
    exported:w.counts.exports,previews:count,sha256:events[0].sha256,status:200,code:last,
    filled:count===2 && last===0};
}

/**
 * 上层提供已登录且没有打开页面的独立上下文，并负责角色授权、核库和最终上下文销毁。
 * add 后授予新列编辑权。revoked 确认请求在途时只撤导入，核实拒绝后恢复，再执行 touch。
 * touch 在同一普通岗页面确认旧表后，独立管理员窗口换版。reject 必须使用该普通岗原页。
 * 每次只执行一个阶段。失败即停止，不能在同一执行器重发或跳步。
 */
export function createAllocationRun(dependencies:AllocationDependencies) {
  const {viewer,admin,witness,checkpoint,verifyPreview,revokeImport}=dependencies;
  const prior=structuredClone(dependencies.config);
  check(viewer!==admin && !viewer.pages().length && !admin.pages().length && fresh(prior.operatorId) &&
    [witness,checkpoint,verifyPreview,revokeImport].every(f=>typeof f==='function'),'run-input');
  let index=0, busy=false, closed=false;
  let ordinary:Window|undefined, designer:Window|undefined, last:Window|undefined;
  let active:ReturnType<typeof journal>|undefined;
  let reviews:ReviewFact[]=[];
  let removal:'pending'|'running'|'verified'='pending';
  function current() {
    check(ordinary && !ordinary.page.isClosed() && ordinary.page.context()===viewer,'ordinary-window');
    return ordinary;
  }
  const runtime:AllocationRuntime={
    // 发布动作会核对上下文相互独立。关闭的业务页只保留引用，不再允许发请求。
    get page() { check(last,'missing-page'); return last.page; },
    quiet:()=>current().quiet(),
    picker:()=>current().picker(),
    download:()=>current().download(),
    write:(input,click)=>current().write(input,click),
    async review(input,click) {
      const sha256=digest(input.file);
      const result=await current().review(input,click);
      reviews.push({step:input.step,sha256,status:result.status,code:result.code});
      return result;
    },
  };
  const pages=allocationPages(runtime,prior);
  let verified=pages.snapshot();
  async function revokeDuringConfirm() {
    const w=current();
    check(busy && !closed && !active && !designer && allocationStages[index]==='revoked' &&
      removal==='pending' && reviews.length===1 && reviews[0].step==='preview' && reviews[0].code===0 &&
      w.counts.previews===1 && same(verified,pages.snapshot()),'revoke-order');
    removal='running';
    await revokeImport();
    check(busy && !closed && !active && !designer && allocationStages[index]==='revoked' &&
      current()===w && reviews.length===1 && w.counts.previews===1 && same(verified,pages.snapshot()),
      'revoke-window');
    removal='verified';
  }
  async function open(allowed:AllocationStep|'revoked',administrator=false) {
    const ctx=administrator ? admin : viewer;
    check(!ctx.pages().length && (administrator ? !designer : !ordinary) &&
      administrator===(allowed!=='revoked' && isDesign(allowed)),'run-window');
    const w=await openAllocation(ctx,{
      prior,actor:{id:administrator ? '1' : prior.operatorId,administrator},
      revokeImport:allowed==='revoked' ? revokeDuringConfirm : undefined,
      async witness(step,phase,facts) {
        check(active && busy && !closed && step===allowed && allocationStages[index]===step,'window-receipt');
        await active.accept(step,phase,facts);
      },
    },allowed);
    if (administrator) designer=w;
    else { last=ordinary=w; reviews=[]; }
    w.connect(pages.snapshot,pages.limit);
    check(w.page.context()===ctx && ctx.pages().length===1,'window-owner');
    return w;
  }
  async function finishWindow(administrator:boolean) {
    const w=administrator ? designer : ordinary;
    if (!w) return;
    await w.close();
    check(w.page.isClosed() && !(administrator ? admin : viewer).pages().length,'window-release');
    if (administrator) designer=undefined;
    else ordinary=undefined;
  }
  async function release() {
    const results=await Promise.allSettled([finishWindow(false),finishWindow(true)]);
    check(results.every(r=>r.status==='fulfilled'),'run-close');
  }
  async function preview(stage:PreviewStage) {
    const w=stage==='preview' ? await open('revoked') : current();
    if (stage==='preview') {
      await pages.reopen();
      await pages.preview();
    } else {
      // 先在原页点确认。撤权只能由这一请求的拦截器触发，失去确认框或仅有本地提示均不得通过。
      await pages.confirm('revoked');
      check(removal==='verified','revoke-missing');
    }
    await w.quiet();
    const doc=pages.snapshot();
    validateChange(stage,verified,doc,{},prior.operatorId);
    const facts=reviewEvidence(stage,doc,w,reviews);
    if (stage==='revoked') await finishWindow(false);
    check(await verifyPreview(stage,{...doc},facts)===true,'review-checkpoint');
    return doc;
  }
  async function importDraft(allowed:'reject'|'save') {
    const w=await open(allowed);
    await pages.reopen();
    await pages.preview();
    await pages.confirm();
    await w.quiet();
    return w;
  }
  async function business(step:AllocationStep) {
    const ticket=active=journal(step,witness);
    let evidence:Facts|undefined;
    if (step==='add' || step==='touch' || step==='remove') {
      if (step==='touch') {
        const w=await importDraft('reject');
        evidence=reviewEvidence(step,verified,w,reviews);
      }
      const w=await open(step,true);
      await pages.publish(step,w);
      await w.quiet();
      check(w.counts.designs>=2,'publish-reads');
      await finishWindow(true);
      if (step==='touch') await current().quiet();
    } else {
      const w=step==='reject' ? current() : step==='save' ? await importDraft('save') : await open(step);
      if (step==='reject' || step==='save') evidence=reviewEvidence(step,verified,w,reviews);
      switch (step) {
        case 'create-plan': await pages.createPlan(); break;
        case 'approve-plan': await pages.approvePlan(); break;
        case 'create-allocation': await pages.createAllocation(); break;
        case 'reject': case 'save': await pages.submit(step); break;
        case 'clear': await pages.clear(); break;
        case 'void-allocation': await pages.voidAllocation(); break;
        case 'revoke-plan': await pages.revokePlan(); break;
        case 'void-plan': await pages.voidPlan(); break;
      }
      // quiet 只有在本窗口已核实登录身份、未出现额外页面、会话与请求均正常时才成功。
      await w.quiet();
      await finishWindow(false);
    }
    const doc=pages.snapshot();
    validateChange(step,verified,doc,ticket.ack(),prior.operatorId);
    await ticket.accept(step,'read',{...doc,verified:true,...(evidence ? {review:evidence} : {})});
    check(await checkpoint(step,{...doc})===true,'db-checkpoint');
    return doc;
  }
  async function step(key:AllocationStage) {
    check(!busy && !closed,'run-inactive');
    validateOrder(index,key);
    busy=true;
    try {
      const doc=isReview(key) ? await preview(key) : await business(key);
      verified={...doc};
      index++;
      return {...verified};
    } catch (error) {
      closed=true;
      await release();
      check(false,issue(error));
    } finally {
      active=undefined;
      busy=false;
    }
  }
  return Object.freeze({
    step,
    snapshot:()=>({...verified}),
    next:():AllocationStage|undefined=>closed ? undefined : allocationStages[index],
    async close() {
      check(!busy,'run-active');
      closed=true;
      await release();
    },
  });
}

/** 手动调用的纯离线自检。只使用内存样例，不创建浏览器、读取登录材料或生成业务回执。 */
export async function runAllocationContractTests() {
  const actor='2100000000000000001';
  const id='2100000000000000002',line='2100000000000000003';
  const batch='2100000000000000004',assignment='2100000000000000005';
  const column='ext_2100000000000000006';
  const hash=digest(['offline',allocationBatch]);
  let refused=0,accepted=0;
  async function refusedWith(reason:string,action:()=>unknown) {
    try { await action(); }
    catch (e) { check(issue(e)===reason,'offline-failure-reason'); refused++; return; }
    check(false,'offline-not-rejected');
  }
  const stages=allocationStages.filter((step):step is AllocationStep=>!isReview(step));
  check(same(stages,allocationSteps) && stages.length===12 && allocationStages.length===14,'offline-stages');
  function example(i:number):AllocationState {
    return {
      planId:i<0 ? '' : id,lineId:i<0 ? '' : line,number:i<0 ? '' : 'YA270102000001',
      planVersion:i<=0 ? i : i<12 ? 1 : i-10,
      planStatus:i<0 ? '' : i===0 || i===12 ? 'DRAFT' : i===13 ? 'VOID' : 'APPROVED',
      allocationId:i<2 ? '' : batch,allocationLineId:i<2 ? '' : assignment,
      allocationNo:i<2 ? '' : 'AA270102000001',fieldCode:i<3 ? '' : column,
      status:i<2 ? '' : i<10 ? 'DRAFT' : 'VOID',version:i<2 ? -1 : Math.min(3,Math.max(0,i-7)),
      revision:i<3 ? 0 : i<6 ? 1 : i<11 ? 2 : 3,value:i===8 ? allocationSample : '',
    };
  }
  for (const [i,key] of allocationStages.entries()) {
    const doc=example(i),prior=example(i-1);
    validateOrder(i,key);
    await refusedWith('run-order',()=>validateOrder(i,allocationStages[(i+1)%allocationStages.length]));
    const ack={status:200,code:key==='reject' ? 30001 : 0,
      ...(i===0 ? {planId:id} : i===2 ? {allocationId:batch} : {})};
    validateChange(key,prior,doc,ack,actor);
    accepted++;
    for (const change of [{version:doc.version+1},{revision:doc.revision+1},{planId:actor},
      {value:doc.value ? '' : '未经确认的值'}]) {
      await refusedWith('run-state',()=>validateChange(key,prior,{...doc,...change},ack,actor));
    }
    if (isReview(key)) continue;
    const [method,path]=allocationActions[key];
    const sent={method,path,sha256:hash,...(key==='reject' || key==='save' ? {rowImportRevision:key==='reject'?1:2} : {})};
    const phases:Phase[]=[];
    const slot=journal(key,(_step,phase)=>{phases.push(phase);});
    await refusedWith('missing-ack',slot.ack);
    await refusedWith('receipt-order',()=>slot.accept(key,'ack',ack));
    await slot.accept(key,'sent',sent);
    await refusedWith('receipt-order',()=>slot.accept(key,'sent',sent));
    await slot.accept(key,'ack',ack);
    check(same(slot.ack(),ack),'offline-ack');
    await slot.accept(key,'read',{...doc,verified:true});
    await refusedWith('receipt-order',()=>slot.accept(key,'read',{...doc,verified:true}));
    check(same(phases,['sent','ack','read']),'offline-phases');
    const sink=()=>{};
    await refusedWith('receipt-request',()=>journal(key,sink).accept(key,'sent',{...sent,path:path+'/items'}));
    await refusedWith('receipt-request',()=>journal(key,sink).accept(key,'sent',{...sent,rowImportRevision:3}));
    const invalid=journal(key,sink);
    await invalid.accept(key,'sent',sent);
    await refusedWith('receipt-response',()=>invalid.accept(key,'ack',{...ack,code:ack.code ? 0 : 30001}));
  }
  const w={counts:{exports:1,previews:2,details:1,planDetails:1,lists:1,planLists:0,designs:0}};
  for (const key of ['revoked','touch','reject','save'] as const) {
    const doc=example(allocationStages.indexOf(key));
    const initial:ReviewFact={step:'preview',status:200,code:0,sha256:hash};
    const confirm:ReviewFact={...initial,step:'confirm',code:key==='revoked' ? 30005 : 0};
    const fact=reviewEvidence(key,doc,w,[initial,confirm]);
    check(fact.filled===(key!=='revoked') && fact.revision===(key==='save'?2:1),'offline-review');
    await refusedWith('review-evidence',()=>reviewEvidence(key,doc,w,[initial]));
    await refusedWith('review-evidence',()=>reviewEvidence(key,doc,w,[initial,{...confirm,sha256:digest('changed')}]));
    await refusedWith('review-evidence',()=>reviewEvidence(key,doc,w,[initial,{...confirm,code:confirm.code?0:30005}]));
  }
  return {offline:true,stages:accepted,actions:stages.length,refused};
}
