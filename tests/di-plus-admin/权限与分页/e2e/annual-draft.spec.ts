import { test, expect } from '@playwright/test';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { actions, batch, check, digest, empty, fresh, name, note, progress, sample, steps, type Step } from './annual-draft-contract';
import { issue, openWindow, type Run, type Window } from './annual-draft-network';
import { pages } from './annual-draft-pages';

function json(file:string) {
  const info=lstatSync(file);
  check(!info.isSymbolicLink() && info.isFile() && info.nlink===1,'receipt-file');
  return JSON.parse(readFileSync(file,'utf8'));
}

test('AY-208 年度企划已存明细二次预览，换版拒存，重导保存、清空并作废原单',async ({browser},info)=>{
  test.setTimeout(1_500_000);
  const env=process.env;
  const preview=env.DI_ANNUAL_PREVIEW==='1';
  const resume=env.DI_ANNUAL_RESUME as Step|undefined;
  const root=env.DI_ROLE_WITNESS_DIR;
  const runDir=scenarioRunDir(path.resolve(__dirname,'..'));
  const parent=path.resolve(__dirname,'../../../../../output/playwright/annual-0102-55');
  check(root && root===path.join(parent,batch) && !lstatSync(parent).isSymbolicLink() &&
    env.DI_ROLE_BATCH===batch && env.TEST_RUN_DIR && !env.DI_AXIS_NATIVE, 'window-path');
  check(info.retry===0 && !info.project.retries && info.config.workers===1 && !env.DEBUG && !env.PWDEBUG &&
    info.project.use.trace==='off' && info.project.use.video==='off' && info.project.use.screenshot==='off' &&
    info.project.use.headless && info.project.use.channel==='msedge','mode');
  check(preview ? !env.DI_ROLE_APPLY && !resume :
    !env.DI_ANNUAL_PREVIEW && env.DI_ROLE_APPLY===batch && env.DI_ROLE_WAIT_CHECKPOINT==='1','approval');
  check(!resume ? !existsSync(root) : steps.includes(resume) && !lstatSync(root).isSymbolicLink(), 'replay');
  const prior=json(path.join(parent,'before.json'));
  check(prior.batch===batch && prior.verified && prior.readOnly && prior.tlsPinned && prior.actorVerified &&
    prior.automationEmpty && prior.collisionCount===0 && prior.queued===0 && prior.activeHooks===0 &&
    prior.activeDemo===0 && prior.revision===0 && prior.layouts===219 && prior.designKey && prior.unrelatedHash,
  'before');
  check(same(prior.source,{productYear:'2027',seasonId:'90',seriesId:'860723000000050',
    middleId:'860723000000100',categoryId:'860723000000101'}) &&
    ['2027','2027年'].includes(prior.sourceLabels.productYear) &&
    same(prior.sourceLabels,{productYear:prior.sourceLabels.productYear,seasonId:'秋季',
      seriesId:'DEMO · 秋日工装',middleId:'DEMO · 工装系列',categoryId:'DEMO · 外套'}),'source-selection');
  const plan=preview ? null : json(path.join(parent,'0022-plan.json'));
  if (plan) check(plan.batch===batch && plan.number===22 && same(plan.steps,steps) && plan.prior===prior.prior &&
    plan.actors.length===1 && same(plan.tables,{annual_plan:'I',annual_quota:'I'}) &&
    plan.layouts.length===1 && plan.layouts[0].resource==='annualPlan' && plan.layouts[0].revision===0 &&
    same(plan.layouts[0].steps,['add','touch','remove']),'plan');
  check(spawnSync('python',['-E','-P','-B','-c','import openpyxl'],{windowsHide:true,timeout:12000}).status===0,'xlsx');
  const file=(key:string)=>path.join(root,key+'.json');
  const s=empty(prior);
  let index=0,stage='before';
  function record(key:string,row:object) {
    for (const dir of [root!,runDir]) {
      check(!lstatSync(dir).isSymbolicLink(),'scope');
      writeFileSync(path.join(dir,key+'.json'),JSON.stringify(row)+'\n',{flag:'wx',flush:true});
    }
  }
  function waitTurn(step:Step) {
    check(!preview && steps[index]===step && json(file('actor')).digest===run.actor,'step');
    check(!steps.slice(index).some(k=>['sent','ack','read','checkpoint'].some(v=>existsSync(file(k+'-'+v)))),'no-replay');
    if (index>0) check(json(file(steps[index-1]+'-checkpoint')).verified===true,'checkpoint');
  }
  const run:Run={s,prior,actor:'',expectedActor:plan?.actors[0],
    witness(step,phase,details) {
      check(!preview && steps[index]===step && json(file('actor')).digest===run.actor,'owner');
      if (phase==='sent') waitTurn(step);
      const body={step,phase,batch,at:new Date().toISOString(),...details};
      record(step+'-'+phase,body);
      note(step+'-'+phase,body);
    }};
  async function windowFor(allowed:Step|undefined,action:(w:Window)=>Promise<void>) {
    const w=await openWindow(browser,run,allowed);
    try {
      await pages(w,run).visit();
      await action(w);
      await w.quiet();
    } catch (e) {
      note('page-hold',{stage,part:w.current(),issue:issue(e),...w.counts,
        lines:[...String((e as Error).stack).matchAll(/annual-draft[-.](\w+)\.ts:(\d+)/g)].map(m=>m[1]+'-'+m[2]),
        problem:['strict mode','toHaveCount','toHaveText','toBeVisible','toHaveValue','Timeout','not editable','not enabled','is not a function'].filter(tag=>String(e).includes(tag))});
      throw e;
    } finally { await w.close(); }
  }
  async function verify(step:Step) {
    stage=step+'-read';
    await windowFor(undefined,async w=>{
      const ui=pages(w,run);
      if (s.planId) await ui.open();
      if (step==='add' || step==='touch' || step==='remove') {
        if (s.planId) {
          await w.page.locator('.record-panel-footer:visible').getByRole('button',{name:/关\s*闭/}).click();
          await w.page.locator('.record-panel:visible').waitFor({state:'hidden'});
        }
        await ui.draft(false);
        await ui.editor();
      }
    });
    run.witness(step,'read',{...s,verified:true});
  }
  async function checkpoint(step:Step) {
    stage=step+'-checkpoint';
    const target=file(step+'-checkpoint');
    await expect.poll(()=>existsSync(target),{timeout:270000}).toBe(true);
    const result=json(target);
    check(result.verified===true && result.step===step && result.batch===batch,'audit');
    note(stage,{verified:true});
  }
  async function finish(step:Step) {
    await verify(step);
    await checkpoint(step);
    index++;
  }
  async function restore(last:Step) {
    const actor=json(file('actor'));
    check(actor.batch===batch && actor.before===digest(prior) && actor.plan===digest(plan),'resume-actor');
    run.actor=actor.digest;
    const end=steps.indexOf(last);
    check(!steps.slice(end+1).some(step=>['sent','ack','read','checkpoint'].some(k=>existsSync(file(step+'-'+k)))),'later-receipt');
    for (;index<=end;index++) {
      const step=steps[index];
      const sent=json(file(step+'-sent')),ack=json(file(step+'-ack'));
      check(sent.batch===batch && sent.step===step && sent.phase==='sent' && sent.method===actions[step][0] &&
        sent.path===actions[step][1] && ack.batch===batch && ack.step===step && ack.phase==='ack' &&
        ack.status===200 && ack.code===(step==='reject'?30001:0) && sent.at<=ack.at,'resume-ack');
      progress(s,step,ack.planId);
      check(ack.revision===s.revision && ack.version===s.version && ack.planId===s.planId,'restored-state');
      if (!existsSync(file(step+'-read'))) {
        check(step===last && !existsSync(file(step+'-checkpoint')),'missing-evidence');
        await verify(step);
      }
      const observed=json(file(step+'-read'));
      check(observed.batch===batch && observed.step===step && observed.phase==='read' && observed.verified===true,'receipt');
      if (step==='add') {
        check(/^ext_[1-9]\d{15,18}$/.test(observed.fieldCode),'restored-field');
        s.fieldCode=observed.fieldCode;
      }
      if (step==='create') {
        check(fresh(observed.lineId) && /^YA\d{10,18}$/.test(observed.number),'restored-line');
        s.lineId=observed.lineId;
        s.number=observed.number;
      }
      for (const key of Object.keys(s) as (keyof typeof s)[]) check(observed[key]===s[key],'restored-detail');
      await checkpoint(step);
    }
    // 换版一旦落地，丢失旧页签就不能再由新页构造原稿，不能补发或冒充真实拒绝。
    check(last!=='touch','stale-tab-lost');
  }
  try {
    mkdirSync(runDir,{recursive:true});
    note('before',{preview,resume:resume??null,name,value:sample,source:prior.source,labels:prior.sourceLabels,
      expected:'换版后原单拒绝保存，重导保存，清空后作废并移除临时列'});
    if (resume) await restore(resume);
    else {
      stage='preflight';
      // 年度表单有未存改动时会禁用列设置。先验证录单选择，再用空白新稿预览列。
      await windowFor(undefined,w=>pages(w,run).draft(true));
      await windowFor(undefined,async w=>{
        const ui=pages(w,run);
        await ui.draft(false);
        await ui.publish('add',true);
      });
      note('preflight',{verified:true,writes:0});
      if (preview) return;
      mkdirSync(root);
      record('actor',{batch,digest:run.actor,before:digest(prior),plan:digest(plan)});
    }
    while (index<steps.length) {
      const step=steps[index];
      stage=step;
      waitTurn(step);
      if (step==='touch') {
        // 两个浏览器上下文同一已核身份，任一时刻只允许当前步骤发起一次写入。
        await windowFor('reject',async original=>{
          const old=pages(original,run);
          await old.open();
          record('sheet-before',await old.sheet('reject'));
          await windowFor('touch',async w=>{
            const editor=pages(w,run);
            await editor.draft(false);
            await editor.publish('touch');
          });
          await finish('touch');
          stage='reject';
          waitTurn('reject');
          await old.submit('reject');
        });
        await finish('reject');
        continue;
      }
      check(step!=='reject','old-tab-only');
      await windowFor(step,async w=>{
        const ui=pages(w,run);
        if (step==='add' || step==='remove') {
          await ui.draft(false);
          await ui.publish(step);
        } else if (step==='create') {
          await ui.draft(true);
          await ui.submit(step);
        } else if (step==='void') {
          await ui.cancel();
        } else {
          await ui.open();
          if (step==='save') record('sheet-after',await ui.sheet(step));
          await ui.submit(step);
        }
      });
      await finish(step);
    }
    check(s.status==='VOID' && s.version===3 && !s.value && s.revision===3 &&
      ['before','after'].every((v,i)=>{
        const proof=json(file('sheet-'+v));
        return proof.revision===i+1 && proof.version===0 && proof.lineId===s.lineId && proof.fieldCode===s.fieldCode &&
          proof.value===sample && proof.previews===2;
      }),'final');
    note('complete',{...s,steps:8,previews:4,exports:2,retired:true});
  } catch (err) {
    note('hold',{stage,issue:issue(err),index,unconfirmed:steps.filter(k=>existsSync(file(k+'-sent')) && !existsSync(file(k+'-ack')))});
    throw Error('年度企划停在 '+stage+'，请核对本批回执和服务器实际状态');
  }
});
