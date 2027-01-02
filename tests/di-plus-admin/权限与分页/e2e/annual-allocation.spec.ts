import { expect, test, type BrowserContext } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, site } from './context';
import { allocationBatch as batch, allocationItemName, allocationName, allocationSample, allocationSteps, type AllocationStep, type AllocationState } from './annual-allocation-pages';
import { createAllocationRun } from './annual-allocation-run';
import { createAllocationStaff } from './annual-allocation-staff';
import { createAllocationViewer } from './annual-allocation-viewer';
import { issue } from './annual-allocation-network';
import { check, fresh } from './annual-draft-contract';

const steps = ('create-role create-viewer begin-ranges begin-fields begin-menu login create-plan approve-plan create-allocation add '+
  'full-fields revoke-menu restore-menu touch reject save clear void-allocation restore-fields remove revoke-plan void-plan '+
  'logout retire-menu retire-fields retire-ranges disable-viewer unbind-viewer').split(' ');
const root = path.resolve(__dirname,'../../../../..');
const home = path.join(root,'output/playwright/order-1231/alloc-0102');
const archive = path.join(home,batch);
const authority = path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放');
const signed = path.join(authority,'实测分界55/windows/w0033');
const env = process.env;
function safe(file:string) {
  const s=lstatSync(file);
  check(s.isFile() && s.nlink===1 && !s.isSymbolicLink() && realpathSync.native(file)===file,'unsafe-file');
  return readFileSync(file);
}
const digest=(file:string)=>createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
const read=(file:string)=>JSON.parse(safe(file).toString('utf8'));
function seal() {
  const plan=path.join(home,'0033-plan.json');
  check(env.DI_ROLE_APPLY===batch && env.DI_ROLE_WAIT_CHECKPOINT==='1' &&
    /^[A-F0-9]{64}$/.test(env.DI_AL_SEAL||'') && digest(plan)===env.DI_AL_PLAN &&
    digest(path.join(authority,'实测窗口55/requests/0033-plan.json'))===env.DI_AL_PLAN,'plan-id');
  const approved=read(plan);
  check(approved.batch===batch && approved.number===33 && approved.prior===env.DI_ALLOC_PRIOR &&
    JSON.stringify(approved.steps)===JSON.stringify(steps),'plan-steps');
  check(realpathSync.native(signed)===signed && readdirSync(signed).sort().join(',')==='open.dpapi,open.json','window');
  const receipt=read(path.join(signed,'open.json'));
  check(receipt.kind==='open' && receipt.signature===env.DI_AL_SEAL && receipt.cipher===digest(path.join(signed,'open.dpapi')),'open');
}

// Edge 的下载中心会打开第二个页面。此用例用 Playwright 自带的无头 Chromium，严格保留单页校验。
test.use({channel:''});

test('AL-208 设计师分配原单撤销导入、换版拒存、重导及额度释放',async({browser},info)=>{
  test.setTimeout(3_600_000);
  const preview=env.DI_AL_PREFLIGHT==='1' && !env.DI_ROLE_APPLY;
  check(!info.retry && info.config.workers===1 && !info.project.retries && info.project.use.trace==='off' &&
    info.project.use.video==='off' && info.project.use.screenshot==='off' && info.project.use.headless &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && env.TEST_RUN_DIR && env.BASE_URL===site &&
    env.DI_ROLE_BATCH===batch && env.DI_ROLE_WITNESS_DIR===archive && env.QA_DI_REF_DEV==='verified-original-di-plus','runtime');
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const before=read(path.join(home,'before.json'));
  check(realpathSync.native(home)===home && before.batch===batch && before.verified && before.readOnly &&
    before.actorVerified && before.collisionCount===0 && before.activeHooks===0 && before.queued===0 && before.revision===0 &&
    before.prior===env.DI_ALLOC_PRIOR && !existsSync(archive),'initial');
  if (!preview) seal();
  const ids={roleId:'',userId:'',fieldCode:''};
  const note=(stepId:string,data:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,batch,...data}));
  let index=0,phase=0,stage='preflight';
  let user:BrowserContext|undefined,designer:BrowserContext|undefined,operator:BrowserContext|undefined;
  let staff:Awaited<ReturnType<typeof createAllocationStaff>>|undefined;
  let viewer:ReturnType<typeof createAllocationViewer>|undefined;
  let flow:ReturnType<typeof createAllocationRun>|undefined;
  let last:AllocationState={
    planId:'',lineId:'',number:'',planStatus:'',planVersion:-1,
    allocationId:'',allocationLineId:'',allocationNo:'',status:'',version:-1,
    fieldCode:'',revision:0,value:'',
  };
  let initial='';
  const doc=(key:string)=>path.join(archive,key+'.json');
  function evidence(name:string,facts:object) {
    const line=JSON.stringify({...facts,batch,at:new Date().toISOString()})+'\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|\b1[3-9]\d{9}\b/i.test(line),'sensitive');
    for(const dir of [archive,runDir]) {
      check(realpathSync.native(dir)===dir,'evidence-path');
      writeFileSync(path.join(dir,name+'.json'),line,{flag:'wx',flush:true});
    }
  }
  const witness=async(step:string,part:'sent'|'ack'|'read',facts:Record<string,unknown>)=>{
    check(!preview && step===steps[index] && part===['sent','ack','read'][phase],'ticket-order');
    seal();
    if(step==='add' && part==='read') {
      check(typeof facts.fieldCode==='string' && /^ext_[1-9]\d{15,18}$/.test(facts.fieldCode) && !ids.fieldCode,'new-field');
      ids.fieldCode=facts.fieldCode;
    }
    if(part==='read' && allocationSteps.includes(step as AllocationStep)) {
      const {review,verified,...state}=facts;
      check(verified===true && (!review || ['touch','reject','save'].includes(step)),'business-result');
      last=state as AllocationState;
    }
    const row=part==='read'?{...last,...facts,...ids}:{...facts,...ids};
    evidence(step+'-'+part,{...row,step,phase:part});
    phase++;
    if(step==='create-viewer' && part==='ack') initial=staff!.takeInitial();
    if(part==='read') {
      await expect.poll(()=>existsSync(doc(step+'-checkpoint')),{timeout:270000}).toBe(true);
      const v=read(doc(step+'-checkpoint'));
      check(v.verified && v.step===step && v.batch===batch,'db-check');
      phase=0;index++;
      note('verified',{step,index,...ids,planId:last?.planId,allocationId:last?.allocationId,version:last?.version});
    }
  };
  try {
    operator=await admin(browser,1440);
    staff=await createAllocationStaff(operator,ids,witness);
    note('preflight',{name:allocationName,item:allocationItemName,sample:allocationSample,revision:before.revision});
    const ready=await staff.preflight();
    check(ready.writes===0 && ready.collisions===0 && ready.verifiedDepartments===1,'staff-check');
    if(preview) {note('ready',ready);return;}
    seal();
    mkdirSync(runDir,{recursive:true});
    mkdirSync(archive);
    user=await browser.newContext({acceptDownloads:true,serviceWorkers:'block',locale:'zh-CN',viewport:{width:1440,height:960}});
    await user.routeWebSocket('**/*',socket=>socket.close());
    designer=await admin(browser,1440);
    while(index<steps.length) {
      seal();
      const start=index;
      stage=steps[index];
      note('begin',{stage,index:index+1,...ids});
      if(stage==='login') {
        check(fresh(ids.userId) && fresh(ids.roleId) && initial.length>5,'created-account');
        viewer=createAllocationViewer(user,ids,witness);
        try {await viewer.login(initial);} finally {initial='';}
        flow=createAllocationRun({
          viewer:user,admin:designer,config:{operatorId:ids.userId,operatorName:'苏棠',source:before.source,sourceLabels:before.sourceLabels},
          witness,
          async revokeImport() {
            check(stage==='revoke-menu' && steps[index]==='revoke-menu' && phase===0,'revoke-order');
            await staff!.step('revoke-menu');
            check(steps[index]==='restore-menu' && phase===0,'revoke-verified');
          },
          checkpoint:(step,docState)=>(steps[index-1]===step &&
            !!last && docState.version===last.version && docState.fieldCode===ids.fieldCode &&
            read(doc(step+'-checkpoint')).verified===true),
          verifyPreview:(key,state,facts)=>{
            check(state.allocationId===last?.allocationId && state.fieldCode===ids.fieldCode && state.version===0 &&
              steps[index]===(key==='preview'?'revoke-menu':'restore-menu') &&
              facts.code===(key==='preview'?0:30005) && facts.filled===false,'preview-scope');
            evidence(key,{...facts,step:key});
            note(key,{code:facts.code,previews:facts.previews,allocationId:state.allocationId});
            return true;
          },
        });
      } else if(stage==='logout') {
        check(viewer && flow && !flow.next(),'business-complete');
        await flow.close();
        flow=undefined;
        await viewer.logout();
      } else if(allocationSteps.includes(stage as AllocationStep)) {
        check(flow && viewer && flow.next()===stage,'stage-order');
        await flow.step(stage as AllocationStep);
      } else {
        if(stage==='revoke-menu') {
          check(flow && viewer && phase===0,'permission-review');
          await viewer.verify('editable');
          await flow.step('preview');
          await flow.step('revoked');
          await viewer.verify('revoked');
        } else await staff.step(stage);
        if(stage==='restore-menu')await viewer!.verify('restored');
        if(stage==='restore-fields')await viewer!.verify('base');
      }
      check(index===start+1 && phase===0,'unsettled-step');
    }
    check(!initial && last?.status==='VOID' && last.planStatus==='VOID' && last.revision===3,'retirement');
    note('complete',{steps:index,...ids,planId:last.planId,allocationId:last.allocationId,revision:last.revision});
  } catch (err) {
    const frames=[...String((err as Error).stack).matchAll(/(annual-allocation[\w.-]*\.ts):(\d+):/g)].slice(0,5).map(m=>m[1]+'-'+m[2]);
    note('stopped',{stage,index,phase,reason:issue(err),frames});
    throw Error('设计师分配验收已停止，请核对原始回执');
  } finally {
    initial='';
    await flow?.close().catch(()=>{});
    await staff?.close().catch(()=>{});
    for (const c of [operator,user,designer]) await c?.close();
  }
});
