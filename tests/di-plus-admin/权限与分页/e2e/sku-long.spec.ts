import { expect, test } from '@playwright/test';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';
import { acknowledge, batch, empty, endpoints, id, money, ok, sample, steps, type State, type Step } from './sku-contract';
import { openWindow, safeIssue, type Run } from './sku-network';
import { pages } from './sku-pages';

function json(file: string) {
  ok(!lstatSync(file).isSymbolicLink() && lstatSync(file).isFile(), 'evidence-link');
  return JSON.parse(readFileSync(file,'utf8'));
}
function note(stepId: string, fields: Record<string, unknown>) {
  console.log('[TEST_CONTEXT]', JSON.stringify({stepId,batch,actor:'原开发库测试管理员',...fields}));
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('SKU-209 新品牌长名称、正式款长款号、单规格三价与冻结列', async ({ browser }, info) => {
  test.setTimeout(1_500_000);
  const preview = process.env.DI_SKU_PREVIEW === '1';
  const resume = process.env.DI_SKU_RESUME;
  const root = process.env.DI_ROLE_WITNESS_DIR;
  const runDir = scenarioRunDir(path.resolve(__dirname,'..'));
  ok(info.retry === 0 && !info.project.retries && info.config.workers === 1 && !process.env.DEBUG && !process.env.PWDEBUG &&
    info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off' &&
    info.project.use.headless && info.project.use.channel === 'msedge', 'execution-mode');
  ok(root && path.isAbsolute(root) && path.resolve(root) === root && path.basename(root) === batch &&
    path.basename(path.dirname(root)) === 'sku-long-0102-55' && !lstatSync(path.dirname(root)).isSymbolicLink()
    && process.env.DI_ROLE_BATCH === batch && process.env.TEST_RUN_DIR && !process.env.DI_AXIS_NATIVE, 'window');
  ok(preview ? !process.env.DI_ROLE_APPLY && !resume :
    process.env.DI_ROLE_APPLY === batch && process.env.DI_ROLE_WAIT_CHECKPOINT === '1' && !process.env.DI_SKU_PREVIEW, 'approval');
  const file = (name: string) => path.join(root,name + '.json');
  const prior = json(path.join(path.dirname(root),'before.json'));
  ok(prior.batch === batch && prior.verified === true && prior.readOnly && prior.tlsPinned && prior.actorVerified &&
    prior.automationEmpty && prior.collisionCount === 0 && prior.queued === 0 && prior.activeHooks === 0 && prior.layouts === 219 &&
    Object.keys(prior.hashes).length > 0, 'audit-before');
  ok(!resume ? !existsSync(root) : steps.includes(resume as Step) && existsSync(root) && !lstatSync(root).isSymbolicLink(), 'new-batch');
  const s = empty();
  const identity = {id:'',version:''};
  const actor = () => digest([batch,identity.id,identity.version]);
  let stage = 'start', stepIndex = 0;
  function record(name: string, row: object) {
    for (const dir of [root!,runDir]) {
      ok(!lstatSync(dir).isSymbolicLink(), 'evidence-scope');
      writeFileSync(path.join(dir,name + '.json'), JSON.stringify(row) + '\n', {flag:'wx',flush:true});
    }
  }
  const run: Run = {state:s, identity, note, witness(step, phase, data) {
    ok(!preview && step === steps[stepIndex] && actor() === json(file('actor')).digest, 'step-order');
    if (phase === 'sent') {
      ok(!steps.slice(stepIndex).some(k => ['sent','ack','read','checkpoint'].some(v => existsSync(file(k+'-'+v)))), 'no-replay');
      if (stepIndex) ok(json(file(steps[stepIndex-1]+'-checkpoint')).verified === true,'prior-checkpoint');
    }
    const row = {step,phase,batch,at:new Date().toISOString(),...data};
    record(step+'-'+phase,row);
    note(step+'-'+phase,row);
  }};
  async function read() {
    const w = await openWindow(browser,run);
    try { await pages(w,run).verify(); w.guard(); }
    finally { await w.close(); }
  }
  async function checkpoint(step: Step) {
    const target = file(step+'-checkpoint');
    await expect.poll(() => existsSync(target), {timeout:95_000}).toBe(true);
    const result = json(target);
    ok(result.step === step && result.batch === batch && result.verified === true, 'audit-failed');
    note(step+'-checkpoint',{verified:true});
  }
  async function verify(step: Step) {
    stage = step+'-read';
    await read();
    run.witness(step,'read',{verified:true,...s});
    await checkpoint(step);
  }
  const history = ['layout', 'layout-recheck', 'layout-scroll'];
  const latest = history.filter(name => existsSync(file(name))).at(-1);
  const layoutName = latest && resume === 'sku' && !json(file(latest)).verified
    ? history[history.indexOf(latest) + 1] : latest ?? history[0];
  ok(layoutName, 'layout-limit');
  async function measure() {
    stage = 'layout';
    const report = {phase:'start', failed:0, observations:[] as string[], verified:false, batch, itemId:s.itemId, skuId:s.skuId,
      brandLength:sample.brandName.length, codeLength:sample.code.length, decimals:4, noPhotos:true, noAttachments:true };
    const w = await openWindow(browser,run);
    try {
      await pages(w,run).layout(report);
      w.guard();
      report.verified = !report.failed;
    } catch (error) {
      report.failed++;
      note('layout-incomplete',{part:report.phase,reason:safeIssue(error)});
      w.guard();
    } finally {
      await w.close();
      record(layoutName,report);
    }
    note('layout-result',{verified:report.verified,failed:report.failed,observations:report.observations});
  }
  async function resumeAfter(step: Step) {
    // 只接续已有明确成功回执的窗口。绝不凭列表搜索结果认领旧记录，也不补发任何已送请求。
    const last = steps.indexOf(step);
    const savedActor = json(file('actor'));
    ok(savedActor.batch === batch && savedActor.before === digest(prior),'prior-actor');
    for (const name of steps.slice(last+1)) for (const phase of ['sent','ack','read','checkpoint'])
      ok(!existsSync(file(name+'-'+phase)), 'later-evidence');
    for (;stepIndex <= last;stepIndex++) {
      const name = steps[stepIndex];
      const sent = json(file(name+'-sent')), ack = json(file(name+'-ack'));
      ok(sent.batch === batch && sent.step === name && sent.phase === 'sent' && sent.method === endpoints[name][0]
        && sent.path === endpoints[name][1] && ack.batch === batch && ack.step === name && ack.phase === 'ack'
        && ack.status === 200 && ack.code === 0 && sent.at <= ack.at, 'unconfirmed-step');
      acknowledge(name, name === 'brand' ? ack.brandId : name === 'item' ? ack.itemId : name === 'sku' ? 1 : null,s);
      ok(s.brandId === ack.brandId && s.itemId === ack.itemId,'receipt-identity');
      if (!existsSync(file(name+'-read'))) {
        ok(stepIndex === last && !existsSync(file(name+'-checkpoint')), 'missing-prior');
        await verify(name);
      } else {
        const observed = json(file(name+'-read'));
        ok(observed.step === name && observed.phase === 'read' && observed.batch === batch && observed.verified === true, 'read-state');
        if (name === 'item') {
          ok([observed.itemColorId,observed.itemSizeId,observed.itemBrandId].every(id), 'missing-links');
          Object.assign(s,{itemColorId:observed.itemColorId,itemSizeId:observed.itemSizeId,itemBrandId:observed.itemBrandId,moneyExact:true});
        }
        if (name === 'sku') { ok(id(observed.skuId),'missing-sku'); s.skuId = observed.skuId; }
        for (const key of Object.keys(s) as (keyof State)[]) ok(isDeepStrictEqual(observed[key], s[key]),'receipt-state');
        await checkpoint(name);
      }
    }
    await read();
    ok(savedActor.digest === actor(), 'actor-changed');
  }
  try {
    mkdirSync(runDir,{recursive:true});
    note('preflight',{preview, resume:resume || null, brandLength:sample.brandName.length, code:sample.code, ...money,
      expected:'自动发号新品牌和正式款，单色单码，手填本批条码，保留停用历史'});
    if (resume) await resumeAfter(resume as Step);
    else {
      stage = 'empty';
      await read();
      note('empty',{verified:true,writes:0});
      if (preview) return;
      ok(!existsSync(root) && existsSync(path.join(path.dirname(root),'0017-plan.json')), 'plan');
      mkdirSync(root);
      record('actor',{batch,digest:actor(),before:digest(prior)});
    }
    for (;stepIndex < steps.length;stepIndex++) {
      const step = steps[stepIndex];
      if (step === 'stopitem' && !existsSync(file(layoutName))) await measure();
      stage = step;
      ok(actor() === json(file('actor')).digest,'same-actor');
      note(step+'-intent',{...s,method:endpoints[step][0],path:endpoints[step][1], ...(
        step === 'brand' ? {name:sample.brandName,auto:true} : step === 'item' ? {name:sample.itemName,...money,auto:true}
          : step === 'code' ? {code:sample.code} : step === 'sku' ? {barcode:sample.barcode,autoCount:0} : {disabledFlag:true})});
      const w = await openWindow(browser,run,step);
      try { await pages(w,run).act(step); w.guard(); }
      finally { await w.close(); }
      await verify(step);
    }
    const layout = json(file(layoutName));
    ok(s.brandDisabled && s.itemDisabled && s.skuDisabled && s.moneyExact && layout.itemId === s.itemId &&
      layout.skuId === s.skuId && layout.batch === batch, 'terminal-state');
    note('retired',{...s,layout:layout.verified});
    ok(layout.verified && layout.failed === 0,'layout-incomplete');
  } catch (e: any) {
    const frames = [...String(e.stack ?? '').matchAll(/sku-(?:long\.spec|contract|geometry|network|pages)\.ts:(\d+):\d+/g)]
      .slice(0,5).map(m=>m[0]);
    note('interrupted',{stage,reason:safeIssue(e),frames,priorSteps:stepIndex});
    throw Error('SKU-209 中断，先核对本批确认状态，禁止重发。阶段 ' + stage);
  }
});
