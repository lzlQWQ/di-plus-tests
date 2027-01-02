import { expect,test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,readFileSync,lstatSync,writeFileSync,readdirSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin } from './context';
import { createColumnAdmin } from './brand-admin';
import { createColumnDesign } from './personal-design';
import { columnViewer,type Keys,type Witness } from './personal-viewer';

const batch='DEMO-PC-0102A';
const planHash=process.env.DI_PC_PLAN||'';
const seal=process.env.DI_PC_SEAL||'';
const root=path.resolve(__dirname,'../../../../..');
const home=path.join(root,'output/playwright/personal-0102-55');
const archive=path.join(home,batch);
const signed=path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放/实测分界55/windows/w0028');
const note=(stepId:string,data:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,actor:'个人列演练',batch,...data}));
const at=()=>new Date().toISOString();
function check(ok:unknown,part:string):asserts ok {if(!ok)throw Object.assign(Error('演练保护条件不符'),{part});}
function safe(file:string){
  const stats=lstatSync(file);
  check(stats.isFile() && !stats.isSymbolicLink() && stats.nlink===1,'file');
  return readFileSync(file);
}
const digest=(file:string)=>createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
const read=(file:string)=>JSON.parse(safe(file).toString('utf8'));
const file=(step:string,phase:string)=>path.join(archive,step+'-'+phase+'.json');
function checkSeal(){
  check([planHash,seal].every(h=>/^[A-F0-9]{64}$/.test(h)) && !lstatSync(signed).isSymbolicLink() &&
    readdirSync(signed).sort().join(',')==='open.dpapi,open.json','signature');
  const row=read(path.join(signed,'open.json'));
  check(row.signature===seal && row.kind==='open' && digest(path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放/实测窗口55/requests/0028-plan.json'))===planHash &&
    row.cipher===digest(path.join(signed,'open.dpapi')) && process.env.DI_ROLE_APPLY===batch,'opening');
}
function protectedState(value:string,decrypt=false){
  const result=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
    '$s=[Console]::In.ReadToEnd();'+(decrypt?'[System.Net.NetworkCredential]::new("",(ConvertTo-SecureString $s)).Password':
    'ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)')],
  {input:value,encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:16000000});
  check(result.status===0 && !result.stderr && (decrypt || /^01000000[0-9a-f]+$/i.test(result.stdout.trim())),'local-session');
  return result.stdout.trim();
}

const steps=('create-role create-viewer begin-ranges begin-fields begin-menu login save-columns publish full-fields revoke-fields restore-fields '+
  'reset-columns logout retire-menu retire-fields retire-ranges disable-viewer unbind-viewer unpublish').split(' ');
const viewerSteps=['login','save-columns','reset-columns','logout'];
const designSteps=['publish','unpublish'];
const isAdmin=(s:string)=>!viewerSteps.includes(s)&&!designSteps.includes(s);
test('PC-204 个人列隐藏与公司发布、撤权、复授和恢复默认',async({browser},info)=>{
  test.setTimeout(2000000);
  check(!info.retry && info.config.workers===1 && !info.project.retries && info.project.use.trace==='off' &&
    info.project.use.video==='off' && info.project.use.screenshot==='off' && info.project.use.headless &&
    !process.env.DEBUG && !process.env.PWDEBUG && process.env.DI_ROLE_BATCH===batch && process.env.TEST_RUN_DIR,'runtime');
  const pre=process.env.DI_PC_PREFLIGHT==='1' && !process.env.DI_ROLE_APPLY;
  const beforeRun=read(path.join(home,'before.json'));
  check(beforeRun.batch===batch && beforeRun.verified && beforeRun.readOnly && beforeRun.actorVerified &&
    beforeRun.collisionCount===0 && beforeRun.activeHooks===0 && beforeRun.queued===0 && beforeRun.revision===6 &&
    beforeRun.columns===0 && !lstatSync(home).isSymbolicLink(),'precheck');
  if(!pre){
    const plan=path.join(home,'0028-plan.json');
    check(digest(plan)===planHash && JSON.stringify(read(plan).steps)===JSON.stringify(steps),'plan');
    checkSeal();
  }
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const ids:Keys={fieldCode:'',roleId:'',userId:''};
  const phases=['sent','ack','read'];
  const stages={login:'initial', 'save-columns':'saved',publish:'published','full-fields':'full','revoke-fields':'revoked','restore-fields':'restored','reset-columns':'reset'} as const;
  let designContext:Awaited<ReturnType<typeof admin>>|undefined;
  let index=0,phase=0,progress='preflight';
  let mgr:Awaited<ReturnType<typeof createColumnAdmin>>|undefined;
  let viewer:Awaited<ReturnType<typeof columnViewer>>|undefined;
  let ctx:Awaited<ReturnType<typeof admin>>|undefined;
  const evidence=(name:string,row:object)=>{
    const line=JSON.stringify(row)+'\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|\b1[3-9]\d{9}\b/i.test(line),'sensitive');
    for(const dir of [archive,runDir]){
      check(!lstatSync(dir).isSymbolicLink(),'directory');
      writeFileSync(path.join(dir,name+'.json'),line,{flag:'wx',flush:true});
    }
  };
  const stash=(kind:string,value:unknown)=>{
    const data=Buffer.from(JSON.stringify({batch,kind,value,role:ids.roleId})).toString('base64');
    writeFileSync(path.join(home,batch+'-'+kind+'.dpapi'),protectedState(data),{flag:'wx',flush:true});
  };
  const restore=(kind:string)=>{
    const value=protectedState(safe(path.join(home,batch+'-'+kind+'.dpapi')).toString('utf8'),true);
    const data=JSON.parse(Buffer.from(value,'base64').toString('utf8'));
    check(data.batch===batch && data.role===ids.roleId && data.kind===kind,'resume-identity');
    return data.value;
  };
  function audit(step:string){
    const mark=read(file(step,'checkpoint'));
    check(mark.verified===true && mark.step===step && mark.batch===batch && read(path.join(home,'db-'+step+'.json')).step===step,'checkpoint');
  }
  const witness:Witness=async(step,part,details)=>{
    checkSeal();
    check(steps[index]===step && phases[phase]===part && !existsSync(file(step,part)),'order');
    if(part==='sent' && index) audit(steps[index-1]);
    const row={...details,...ids,step,phase:part,batch,at:at()};
    evidence(step+'-'+part,row);
    phase++;
    if(step==='create-viewer' && part==='ack')stash('first',mgr!.takeInitial());
    if(part==='read'){
      if(step==='login')stash('session',await viewer!.state());
      await expect.poll(()=>existsSync(file(step,'checkpoint')),{timeout:270000}).toBe(true);
      audit(step);
      note('verified',{step,index:index+1,fieldCode:ids.fieldCode});
      index++;phase=0;
    }
  };

  async function design(preview:boolean,key?:'publish'|'unpublish'){
    designContext=await admin(browser,1440);
    try{
      const tools=await createColumnDesign(designContext,ids,witness);
      if(preview)await tools.preflight();
      else await tools.step(key!);
    }finally{await designContext.close();designContext=undefined;}
  }
  async function verify(previous:string,reattach=false){
    const stage=stages[previous as keyof typeof stages];
    if(!stage)return;
    progress='view-'+stage;
    if(!viewer)viewer=await columnViewer(browser,ids,witness,restore('session'));
    const proved=existsSync(file(stage,'view'));
    if(proved)check(read(file(stage,'view')).verified===true && reattach,'already');
    const report=await viewer.verify(stage,reattach||stage==='initial');
    if(!proved)evidence(stage+'-view',{batch,at:at(),...report});
    note('view-verified',report);
  }
  try{
    mkdirSync(runDir,{recursive:true});
    ctx=await admin(browser,1366);
    mgr=await createColumnAdmin(ctx,ids,witness);
    if(pre){
      check(!existsSync(archive),'used');
      const result=await mgr.preflight();
      await design(true);
      note('prechecked',{...result,revision:6});
      return;
    }
    if(!existsSync(archive)){
      check(!process.env.DI_PC_FROM,'absent');
      mkdirSync(archive);
    }else{
      check(!lstatSync(archive).isSymbolicLink(),'link');
      for(const step of steps) {
        if(!existsSync(file(step,'sent')))break;
        for(const part of phases){
          const prior=read(file(step,part));
          check(prior.batch===batch && prior.step===step && prior.phase===part,'receipt');
          if(part==='ack')check(prior.status===200 && prior.code===0,'ack');
          if(part==='read'){
            check(prior.verified===true,'read');
            for(const k of Object.keys(ids) as (keyof Keys)[]){
              check(typeof prior[k]==='string' && (!ids[k]||ids[k]===prior[k]),'prior-key');
              ids[k]=prior[k];
            }
          }
        }
        audit(step);index++;
      }
      check(process.env.DI_PC_FROM===(steps[index-1]||'start') && index<steps.length,'resume-point');
      check(steps.slice(index).every(s=>[...phases,'checkpoint'].every(k=>!existsSync(file(s,k)))),'out-of-sequence');
    }
    const begin=index;
    if(!index)await mgr.preflight();
    else if(index<steps.length-1)await mgr.resume(steps.slice(0,index).filter(isAdmin));
    while(index<steps.length){
      checkSeal();
      const next=steps[index],prev=steps[index-1];
      await verify(prev,begin===index);
      progress=next;
      note('begin',{index:index+1,step:next});
      const before=index;
      if(designSteps.includes(next)){
        viewer?.transition();
        await design(false,next as 'publish'|'unpublish');
      } else if(next==='login'){
        viewer=await columnViewer(browser,ids,witness);
        await viewer.signIn(restore('first'));
      } else if(viewerSteps.includes(next)){
        check(viewer,'viewer');
        if(next==='logout'){
          await viewer.signOut();
          await viewer.close();
          viewer=undefined;
        }else await viewer.change(next==='save-columns');
      }else{
        viewer?.transition();
        await mgr.step(next);
      }
      check(index===before+1 && phase===0,'advance');
    }
    for(const stage of Object.values(stages)) check(read(file(stage,'view')).verified===true,'missing-stage');
    note('complete',{steps:index,stageCount:Object.keys(stages).length,retired:true});
  }catch(e){
    const lines=[...String((e as Error).stack).matchAll(/(?:brand|personal)-([-\w.]+)\.ts:(\d+)/g)].map(m=>m[1]+'-'+m[2]);
    const known=String((e as Error).message).match(/管理员阶段 [a-zA-Z-]+ 核验未通过，请按已发回执定位 [\d,]+/);
    note('stopped',{progress,index,phase,lines,part:(e as any).part,admin:known?.[0],kind:['Timeout','toHaveCount','toBeVisible','toHaveText','toContainText','strict mode'].filter(x=>String(e).includes(x))});
    throw Error('个人列核验中止，核对原回执，禁止重复发出已送请求');
  }finally{
    await viewer?.close();
    await mgr?.close();
    await ctx?.close();
  }
});
