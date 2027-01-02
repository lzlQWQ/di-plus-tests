import { expect,test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,readFileSync,lstatSync,writeFileSync,readdirSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin } from './context';
import { createBrandAdmin } from './brand-admin';
import { publishBrand } from './brand-publish';
import { brandViewer,type BrandWitness,type BrandKeys } from './brand-viewer';
import type { BrandStage } from './brand-profile';

const batch='DEMO-BR-0102A';
const planHash='430EA68735C1D35B0FED044439A32C7641AE057200DB85F55187BCCCE91C619B';
const root=path.resolve(__dirname,'../../../../..');
const home=path.join(root,'output/playwright/brand-0102-55');
const archive=path.join(home,batch);
const signed=path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放/实测分界55/windows/w0025');
const seal='E52605F6E6C3CDE08F1827BE557A53AE85221F6F99051BD452ABF97EC88D20D2';
const note=(stepId:string,data:object)=>console.log('[TEST_CONTEXT]',JSON.stringify({stepId,actor:'品牌演练',batch,...data}));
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
  check(process.env.DI_BRAND_SEAL===seal && !lstatSync(signed).isSymbolicLink() &&
    readdirSync(signed).sort().join(',')==='open.dpapi,open.json','signature');
  const row=read(path.join(signed,'open.json'));
  check(row.signature===seal && row.kind==='open' && digest(path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放/实测窗口55/requests/0025-plan.json'))===planHash &&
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

test('BR-022 同名跨部门多人列的授权、业务引用及原稿恢复',async({browser},info)=>{
  test.setTimeout(3200000);
  check(!info.retry && info.config.workers===1 && !info.project.retries && info.project.use.trace==='off' &&
    info.project.use.video==='off' && info.project.use.screenshot==='off' && info.project.use.headless &&
    !process.env.DEBUG && !process.env.PWDEBUG && process.env.DI_ROLE_BATCH===batch && process.env.TEST_RUN_DIR,'runtime');
  const plan=path.join(home,'0025-plan.json');
  check(!lstatSync(home).isSymbolicLink() && digest(plan)===planHash,'plan');
  const steps:string[]=read(plan).steps;
  checkSeal();
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const ids:BrandKeys={fieldCode:'',roleId:'',userA:'',userB:'',userC:'',userId:'',brandA:'',brandB:''};
  const phases=['sent','ack','read'];
  const stages:Record<string,BrandStage>={'full-fields':'full','selfScope-ranges':'selfScope','noName-ranges':'noName',
    'noDirectory-fields':'noDirectory','editDraft-menu':'editDraft','empBDisabled-ranges':'empBDisabled','enable-b':'restored',
    'preview-menu':'preview','previewRevoke-menu':'previewRevoke'};
  let index=0,phase=0,progress='preflight';
  let mgr:Awaited<ReturnType<typeof createBrandAdmin>>|undefined;
  let viewer:Awaited<ReturnType<typeof brandViewer>>|undefined;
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
  const witness:BrandWitness=async(step,part,details)=>{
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

  async function checkViews(previous:string) {
    const stage=stages[previous];
    if(!stage) return;
    if(existsSync(file(stage,'view'))){
      const result=read(file(stage,'view'));
      check(result.stage===stage && result.verified && result.batch===batch,'business-proof');
      return;
    }
    progress='view-'+stage;
    if(!viewer)viewer=await brandViewer(browser,ids,witness,restore('session'));
    const report=await viewer.verify(stage);
    evidence(stage+'-view',{batch,at:at(),verified:true,...report});
    note('view-verified',report);
  }
  try{
    mkdirSync(runDir,{recursive:true});
    if(!existsSync(archive)){
      check(!process.env.DI_BRAND_FROM,'absent');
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
            for(const k of Object.keys(ids) as (keyof BrandKeys)[]){
              check(typeof prior[k]==='string' && (!ids[k]||ids[k]===prior[k]),'prior-key');
              ids[k]=prior[k];
            }
          }
        }
        audit(step);index++;
      }
      check(process.env.DI_BRAND_FROM===(steps[index-1]||'start') && index<steps.length,'resume-point');
      check(steps.slice(index).every(s=>[...phases,'checkpoint'].every(k=>!existsSync(file(s,k)))),'out-of-sequence');
    }
    ctx=await admin(browser,1366);
    const begin=index;
    mgr=await createBrandAdmin(ctx,ids,witness);
    if(begin===0)await mgr.preflight();
    else if(begin<47)await mgr.resume(steps.slice(0,index));
    while(index<steps.length){
      checkSeal();
      const next=steps[index],prev=steps[index-1];
      await checkViews(prev);
      progress=next;
      note('begin',{index:index+1,step:next});
      const before=index;
      if(next==='add'||next==='remove')await publishBrand(browser,next,ids,witness);
      else if(next==='login'){
        viewer=await brandViewer(browser,ids,witness);
        await viewer.signIn(restore('first'));
      }else if(['brand-a','brand-b','clear-a','clear-b','disable-brand-a','disable-brand-b','logout'].includes(next)){
        if(!viewer)viewer=await brandViewer(browser,ids,witness,restore('session'));
        if(next==='logout'){
          await viewer.signOut();
          await viewer.close();
          viewer=undefined;
        }else await viewer.sample(next);
      }else{
        if(viewer && next!=='previewRevoke-menu'){
          await viewer.close();
          viewer=undefined;
        }
        // 原会话跨授权档复用。预览撤权必须保持原抽屉直到真实换权。
        check(next!=='previewRevoke-menu'||viewer,'preview-required');
        await mgr.step(next);
      }
      check(index===before+1 && phase===0,'advance');
    }
    for(const stage of Object.values(stages)) check(read(file(stage,'view')).verified===true,'missing-stage');
    note('complete',{steps:index,stageCount:Object.keys(stages).length,retired:true});
  }catch(e){
    const lines=[...String((e as Error).stack).matchAll(/brand-([-\w.]+)\.ts:(\d+)/g)].map(m=>m[1]+'-'+m[2]);
    const known=String((e as Error).message).match(/管理员阶段 [a-zA-Z-]+ 核验未通过，请按已发回执定位 [\d,]+/);
    note('stopped',{progress,index,phase,lines,part:(e as any).part,admin:known?.[0],kind:['Timeout','toHaveCount','toBeVisible','toHaveText','toContainText','strict mode'].filter(x=>String(e).includes(x))});
    throw Error('品牌核验中止，核对原回执，禁止重复发出已送请求');
  }finally{
    await viewer?.close();
    await mgr?.close();
    await ctx?.close();
  }
});
