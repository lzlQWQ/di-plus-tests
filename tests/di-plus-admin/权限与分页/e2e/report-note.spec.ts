import { test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, site } from './context';
import { createReportNetwork } from './report-note-network';
import { createReportNoteDesign } from './report-note-design';
import { createReportNoteConcurrency, noteSteps, openReportNoteDetails } from './report-note-concurrency';

const env=process.env, batch='DEMO-RN-0102A';
const root=path.resolve(__dirname,'../../../../..');
const home=path.join(root,'output/playwright/report-0102-55');
const archive=path.join(home,batch);
const authority=path.join(root,'output/DiPlus续办验收-20261231/接续复核/开放');
const signed=path.join(authority,'实测分界55/windows/w0034');
const steps=['publish',...noteSteps,'remove'];
function check(ok:unknown,issue:string):asserts ok {
  if(!ok) throw Object.assign(Error('报表备注验收中止'),{issue});
}
function safe(file:string) {
  const stat=lstatSync(file);
  check(stat.isFile() && stat.nlink===1 && !stat.isSymbolicLink() && realpathSync.native(file)===file,'file');
  return readFileSync(file);
}
const json=(file:string)=>JSON.parse(safe(file).toString('utf8'));
const sha=(file:string)=>createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
function seal() {
  const plan=path.join(home,'0034-plan.json');
  check(env.DI_NOTE_APPLY===batch && /^[A-F0-9]{64}$/.test(env.DI_NOTE_SEAL||'') &&
    sha(plan)===env.DI_NOTE_PLAN && sha(path.join(authority,'实测窗口55/requests/0034-plan.json'))===env.DI_NOTE_PLAN,'plan');
  const data=json(plan);
  check(data.batch===batch && data.number===34 && data.prior===env.DI_NOTE_PRIOR &&
    JSON.stringify(data.steps)===JSON.stringify(steps),'steps');
  check(realpathSync.native(signed)===signed && readdirSync(signed).sort().join(',')==='open.dpapi,open.json','window');
  const receipt=json(path.join(signed,'open.json'));
  check(receipt.kind==='open' && receipt.signature===env.DI_NOTE_SEAL &&
    receipt.cipher===sha(path.join(signed,'open.dpapi')),'open');
}

test('RN-210 同一配码两窗首次填写和修改冲突、跨 PO 隔离及清值撤列',async({browser},info)=>{
  test.setTimeout(1_800_000);
  const preview=env.DI_NOTE_PREFLIGHT==='1' && !env.DI_NOTE_APPLY;
  check(!info.retry && !info.project.retries && info.config.workers===1 && info.project.use.headless &&
    info.project.use.trace==='off' && info.project.use.video==='off' && info.project.use.screenshot==='off' &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && !env.DI_ROLE_APPLY && env.TEST_RUN_DIR &&
    env.QA_DI_REF_DEV==='verified-original-di-plus' && env.BASE_URL===site,'runtime');
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const baseline=path.join(home,'before.json'), gate=path.join(home,'note_window.py');
  check(realpathSync.native(home)===home && !existsSync(archive) && sha(baseline)===env.DI_NOTE_BEFORE,'baseline');
  const before=json(baseline);
  if(!preview)seal();
  let index=0,part=0;
  const witness=async(step:string,phase:'sent'|'ack'|'read',facts:object)=>{
    check(!preview && steps[index]===step && ['sent','ack','read'][part]===phase,'order');
    seal();
    const payload=JSON.stringify({...facts,batch,step,phase,at:new Date().toISOString()})+'\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|[?&]key=/i.test(payload),'private');
    for(const dir of [archive,runDir]) {
      check(realpathSync.native(dir)===dir,'path');
      writeFileSync(path.join(dir,step+'-'+phase+'.json'),payload,{flag:'wx',flush:true});
    }
    part++;
    if(phase!=='read')return;
    check(sha(gate)===env.DI_NOTE_WITNESS && sha(baseline)===env.DI_NOTE_BEFORE,'witness');
    const files=['sent','ack','read'].map(key=>path.join(archive,step+'-'+key+'.json'));
    const pins=files.map(sha);
    let stdout='';
    // 只有独立只读校验超时、未留回执、原请求证据未变时才可重查。两窗和原草稿保持不动。
    for(let attempt=0;attempt<2;attempt++) {
      seal();
      check(sha(gate)===env.DI_NOTE_WITNESS && sha(baseline)===env.DI_NOTE_BEFORE &&
        !existsSync(path.join(archive,step+'-checkpoint.json')) && files.every((f,i)=>sha(f)===pins[i]),'checkpoint');
      try {
        ({stdout}=await promisify(execFile)('C:\\ProgramData\\miniconda3\\python.exe',
          ['-I','-B','-X','utf8',gate,'checkpoint',step],{cwd:root,timeout:160_000,windowsHide:true,encoding:'utf8'}));
        break;
      } catch(err:any) {
        const frames=String(err.stderr||'').match(/[a-zA-Z_-]+\.py#\d+/g);
        console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'checkpoint-error',step,frames,attempt}));
        if(attempt || !err.killed) check(false,'checkpoint');
      }
    }
    const result=JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!);
    const observed=json(path.join(archive,step+'-checkpoint.json'));
    check(result.verified && result.step===step && observed.verified && observed.step===step,'database');
    console.log('[TEST_CONTEXT]',JSON.stringify({stepId:step,batch,verified:true,revision:observed.revision,
      aVersion:observed.aVersion,bVersion:observed.bVersion,values:observed.values}));
    index++;part=0;
  };
  const ctx=await admin(browser,1440);
  let net:Awaited<ReturnType<typeof createReportNetwork>>|undefined;
  try {
    net=await createReportNetwork(ctx,before,witness);
    const {orderId,orderNo,lineA,lineB,fieldName}=before;
    const order={orderId,orderNo,lineA,lineB};
    await openReportNoteDetails(net.pages[0],order,net.quiet);
    if(preview) {
      await net.quiet();
      console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'preflight',batch,rows:6,writes:0}));
      return;
    }
    seal();
    mkdirSync(runDir,{recursive:true});
    mkdirSync(archive);
    const design=createReportNoteDesign(net.pages[0],net.design);
    const fieldCode=await design.publish();
    const runner=createReportNoteConcurrency(net.pages,{...order,fieldName,fieldCode,revision:1},net.transaction,net.quiet);
    await witness('publish','read',{...runner.snapshot(),verified:true});
    for(const step of noteSteps) {
      const facts=await runner.step(step);
      await net.quiet();
      await witness(step,'read',{...facts,verified:true});
    }
    const saved=runner.snapshot();
    check(saved.aVersion===3 && saved.bVersion===2 && !saved.aValue && !saved.bValue,'clear');
    await design.remove(fieldCode);
    await net.quiet();
    await witness('remove','read',{...saved,revision:2,verified:true});
    check(index===steps.length && part===0,'complete');
  } catch(e:any) {
    const frames=[...String(e?.stack||'').matchAll(/(report-note[\w.-]*\.ts):(\d+):/g)].slice(0,6).map(m=>m[1]+'-'+m[2]);
    const reason=/^[a-z-]{1,54}$/.test(e?.issue || '')?e.issue:'stage';
    console.log('[TEST_CONTEXT]',JSON.stringify({stepId:'stopped',batch,index,part,reason,frames}));
    throw Error('报表批注验收已停，请先核对发送和回执记录');
  } finally {
    try { await net?.close(); } finally { await ctx.close(); }
  }
});
