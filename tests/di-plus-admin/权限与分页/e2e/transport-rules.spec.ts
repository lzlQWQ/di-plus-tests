import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, site } from './context';
import { createTransportDesign } from './transport-rules-design';
import { transportNetwork } from './transport-rules-network';
import { createTransportPages, transportBatch as batch, transportSteps, type TransportState } from './transport-rules-pages';

const label = '0038';
const env = process.env;
const steps = Object.freeze([transportSteps[0], 'publish', ...transportSteps.slice(1), 'remove'] as const);
const root = path.resolve(__dirname, '../../../../..');
const home = path.join(root, 'output/playwright/order-1231/transport-rules-0102');
const archive = path.join(home, batch);
const baseline = path.join(home, 'before.json');
const authority = path.join(root, 'output/DiPlus续办验收-20261231/接续复核/开放');
const signed = path.join(authority, '实测分界55/windows/w' + label);

const hex = /^[0-9A-F]{64}$/;
const fresh = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{15,18}$/.test(s) && BigInt(s) < 2n**63n;
const note = (stepId: string, facts: object) =>
  console.log('[TEST_CONTEXT]', JSON.stringify({stepId, batch, ...facts}));

function check(ok: unknown, issue: string): asserts ok {
  if (!ok) throw Object.assign(Error('运输方式字段规则核验未通过'), {issue});
}
function safe(file: string) {
  const stat = lstatSync(file);
  check(stat.isFile() && stat.nlink === 1 && !stat.isSymbolicLink() && realpathSync.native(file) === file, 'file');
  return readFileSync(file);
}
const sha = (file: string) => createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
const read = (file: string) => JSON.parse(safe(file).toString('utf8'));
const doc = (name: string) => path.join(archive, name + '.json');

function diagnosis(err: unknown) {
  const e = err as {stack?: string; issue?: string};
  const frames = [...String(e?.stack || '').matchAll(/(transport-rules[\w.-]*\.ts):(\d+):/g)]
    .slice(0, 8).map(m => m[1] + '-' + m[2]);
  const issue = /^[a-z][a-zA-Z0-9-]{1,64}$/.test(e?.issue || '') ? e.issue : 'stage';
  return {frames, issue};
}

function seal() {
  const plan = path.join(home, label + '-plan.json');
  check(env.DI_DV_APPLY === batch && env.DI_DV_WAIT_CHECKPOINT === '1' && !env.DI_DV_PREFLIGHT &&
    env.DI_DV_BATCH === batch && env.DI_DV_WITNESS_DIR === archive && env.DI_DV_WINDOW === label &&
    sha(baseline) === env.DI_DV_BEFORE && hex.test(env.DI_DV_SEAL || '') && sha(plan) === env.DI_DV_PLAN &&
    sha(path.join(authority, '实测窗口55/requests', label + '-plan.json')) === env.DI_DV_PLAN, 'plan');
  const approved = read(plan);
  check(approved.batch === batch && approved.number === Number(label) && approved.prior === env.DI_DV_PRIOR &&
    same(approved.steps, steps), 'steps');
  check(realpathSync.native(signed) === signed && readdirSync(signed).sort().join(',') === 'open.dpapi,open.json', 'window');
  const ticket = read(path.join(signed, 'open.json'));
  check(ticket.kind === 'open' && ticket.signature === env.DI_DV_SEAL &&
    ticket.cipher === sha(path.join(signed, 'open.dpapi')), 'approval');
}

test.use({channel:''});

test('DV-38 运输方式正则与数值边界、真实模板导入和清值撤列', async ({browser}, info) => {
  test.setTimeout(3_600_000);
  const preview = env.DI_DV_PREFLIGHT === '1' && !env.DI_DV_APPLY;
  check(!info.retry && info.config.workers === 1 && !info.project.retries && info.project.use.headless &&
    info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off' &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && !env.DI_ROLE_APPLY && env.AUTH_ENABLED !== 'true' &&
    env.TEST_RUN_DIR && env.BASE_URL === site && env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
    env.DI_DV_BATCH === batch && env.DI_DV_WITNESS_DIR === archive && env.DI_DV_WINDOW === label &&
    batch === 'DEMO-DV-0102A' && steps.length === 10 && new Set(steps).size === steps.length, 'runtime');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  check(realpathSync.native(home) === home && !existsSync(archive) &&
    sha(baseline) === env.DI_DV_BEFORE && hex.test(env.DI_DV_HISTORY || '') &&
    hex.test(env.DI_DV_PRIOR || ''), 'baseline');
  const before = read(baseline);
  check(before.batch === batch && before.step === 'before' && before.verified === true && before.readOnly === true &&
    before.tlsPinned === true && before.actorVerified === true && before.collisionCount === 0 &&
    before.activeHooks === 0 && before.queued === 0 && before.revision === 0 && before.window === label &&
    before.operatorId === '1' && before.prior === env.DI_DV_PRIOR &&
    before.historySha256 === env.DI_DV_HISTORY, 'initial');
  if (!preview) seal();

  let state: TransportState = {id:'',version:-1,disabled:false,text:'',number:'',textCode:'',numberCode:'',revision:0};
  let index = 0, phase = 0, stage = 'preflight';
  const uploads = new Set<string>();
  async function witness(step: string, part: 'sent'|'ack'|'read', facts: Record<string, unknown>) {
    check(!preview && step === stage && steps[index] === step && part === ['sent','ack','read'][phase], 'sequence');
    seal();
    if (part === 'sent') {
      check(typeof facts.method === 'string' && typeof facts.path === 'string', 'request');
      if (index >= 2 && index <= 7) {
        check(typeof facts.sha256 === 'string' && hex.test(facts.sha256) && !uploads.has(facts.sha256) &&
          typeof facts.exportedAt === 'string' && Date.parse(facts.exportedAt) <= Date.now(), 'workbook');
        uploads.add(facts.sha256);
      }
    } else if (part === 'ack') {
      check(facts.status === 200 && facts.code === (step.startsWith('reject-') ? 30001 : 0), 'ack');
    } else {
      check(facts.verified === true && fresh(state.id) && state.revision === (index === 0 ? 0 : index === 9 ? 2 : 1) &&
        state.version === [0,0,0,0,0,1,2,3,4,4][index] && state.disabled === (index >= 8), 'readback');
    }
    const line = JSON.stringify({...facts, step, phase:part, batch, at:new Date().toISOString()}) + '\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|[?&]key=|\b1[3-9]\d{9}\b/i.test(line), 'private');
    for (const dir of [archive,runDir]) {
      check(realpathSync.native(dir) === dir, 'evidence-path');
      writeFileSync(path.join(dir, step + '-' + part + '.json'), line, {flag:'wx', flush:true});
    }
    phase++;
    if (part !== 'read') return;
    const checkpoint = doc(step + '-checkpoint');
    await expect.poll(() => existsSync(checkpoint), {timeout:270_000}).toBe(true);
    const v = read(checkpoint);
    check(v.verified === true && v.step === step && v.batch === batch, 'database');
    seal();
    phase = 0;
    index++;
    note('verified', {step, index, ...state});
  }

  // 每步只打开一个隔离页面。发布后重新进入业务页读取运行时定义，撤列前核实已清值和停用。
  async function run(step: typeof steps[number] | 'preflight') {
    if (step === 'publish' || step === 'remove' || step === 'preflight') {
      const ctx = await admin(browser,1440);
      const design = createTransportDesign(ctx,witness);
      try {
        if (step === 'preflight') await design.preflight();
        else if (step === 'publish') {
          check(state.revision === 0 && !state.textCode && !state.numberCode && fresh(state.id), 'initial-layout');
          const {textCode,numberCode} = await design.publish();
          check(textCode !== numberCode && [textCode,numberCode].every(code => code.startsWith('ext_') &&
            fresh(code.slice(4))), 'codes');
          state = {...state, textCode, numberCode, revision:1};
          return;
        } else {
          check(state.revision === 1 && state.version === 4 && state.disabled && !state.text && !state.number, 'cleanup');
          await design.remove({textCode:state.textCode,numberCode:state.numberCode});
          state = {...state, revision:2};
          return;
        }
      } finally {
        try { await design.close(); } finally { await ctx.close(); }
      }
    }
    const ctx = await admin(browser,1440,true);
    const network = await transportNetwork(ctx,state,witness).catch(async err => { await ctx.close(); throw err; });
    try {
      const pages = createTransportPages(network.page,network.io);
      if (step === 'preflight') {
        const ready = await pages.preflight();
        await network.ready();
        check(ready.writes === 0 && ready.collisions === 0, 'collision');
      } else {
        network.begin(step);
        const observed = await pages.step(step);
        const after = await network.finish();
        const {id, version, disabled, text, number} = after;
        check(same(observed,{id, version, disabled, text, number}), 'mismatch');
        state = after;
      }
    } finally { await network.close(); }
  }

  try {
    await run('preflight');
    if (preview) {
      note('ready', {writes:0, collisions:0, revision:0});
      return;
    }
    seal();
    mkdirSync(runDir,{recursive:true});
    mkdirSync(archive);
    for (const step of steps) {
      seal();
      stage = step;
      check(!phase && steps[index] === step && ['sent','ack','read','checkpoint'].every(k =>
        !existsSync(doc(step + '-' + k))), 'step-exists');
      note('begin',{stage,index:index+1, ...state});
      await run(step);
      await witness(step,'read',{...state,verified:true});
    }
    check(index === steps.length && !phase && uploads.size === 6, 'incomplete');
    note('complete',{steps:index,templates:uploads.size, ...state});
  } catch (err) {
    note('stopped',{stage,index,phase,...diagnosis(err)});
    throw Error('运输方式验收已停止，请先核对原始回执和数据库状态');
  }
});
