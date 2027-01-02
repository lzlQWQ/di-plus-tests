import { expect, test, type BrowserContext } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, site } from './context';
import { createOrdinaryItemStaff } from './ordinary-item-staff';
import { createOrdinaryItemViewer } from './ordinary-item-viewer';
import { createOrdinaryNetwork, itemSample, itemSteps, type OrdinaryNetwork } from './ordinary-item-network';
import { ordinaryItemPages } from './ordinary-item-pages';

const batch = 'DEMO-MA-0102A';
const steps = ['create-viewer', 'login', ...itemSteps, 'logout', 'disable-viewer', 'unbind-viewer'];
const env = process.env;
const root = path.resolve(__dirname, '../../../../..');
const home = path.join(root, 'output/playwright/order-1231/ordinary-item-0102');
const archive = path.join(home, batch);
const authority = path.join(root, 'output/DiPlus续办验收-20261231/接续复核/开放');
const baseline = path.join(home, 'before.json');
const hex = /^[A-F0-9]{64}$/;
function check(ok: unknown, issue: string): asserts ok {
  if (!ok) throw Object.assign(Error('普通管理员实办核验中止'), { issue });
}
function safe(file: string) {
  const s = lstatSync(file);
  check(s.isFile() && s.nlink === 1 && !s.isSymbolicLink() && realpathSync.native(file) === file, 'file');
  return readFileSync(file);
}
const sha = (file: string) => createHash('sha256').update(safe(file)).digest('hex').toUpperCase();
const read = (file: string) => JSON.parse(safe(file).toString('utf8'));
const note = (stepId: string, facts: object) => console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, batch, ...facts }));

test('MA-292 非超级管理员以原 ADMIN 角色办设计款转正、允许与取消下单、正式款编辑及退回停用', async ({ browser }, info) => {
  test.setTimeout(4_200_000);
  const preview = env.DI_MA_PREFLIGHT === '1' && !env.DI_MA_APPLY;
  const number = env.DI_MA_WINDOW;
  check((preview || !env.DI_MA_PREFLIGHT && env.DI_MA_APPLY === batch) && (number === '0034' || number === '0035') &&
    !info.retry && !info.project.retries && info.config.workers === 1 && info.project.use.headless &&
    info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off' &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && !env.DI_ROLE_APPLY && env.AUTH_ENABLED !== 'true' &&
    env.TEST_RUN_DIR && env.BASE_URL === site && env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
    env.DI_MA_WINDOW_DIR === archive && env.DI_ADMIN_STATE, 'runtime');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  check(realpathSync.native(home) === home && !existsSync(archive) && sha(baseline) === env.DI_MA_BEFORE, 'baseline');
  const before = read(baseline);
  check(before.batch === batch && before.window === number && before.operatorId === '1' && before.roleId === '1' &&
    before.step === 'before' && before.verified === true && before.actorVerified === true && before.readOnly === true &&
    before.adminMembers === 4 && before.collisionCount === 0 && before.activeHooks === 0 && before.queued === 0 &&
    typeof before.departmentId === 'string' && /^[1-9]\d{0,18}$/.test(before.departmentId) &&
    before.actorSha256 === createHash('sha256').update('1').digest('hex'), 'before');
  const ids = { roleId: '1', userId: '', departmentId: before.departmentId as string };
  const signed = path.join(authority, '实测分界55/windows/w' + number);
  const plan = path.join(home, number + '-plan.json');
  function seal() {
    check(!preview && !env.DI_MA_PREFLIGHT && env.DI_MA_APPLY === batch && env.DI_MA_WINDOW === number &&
      env.DI_MA_WINDOW_DIR === archive && sha(baseline) === env.DI_MA_BEFORE && hex.test(env.DI_MA_SEAL ?? '') &&
      env.DI_MA_PRIOR && sha(plan) === env.DI_MA_PLAN &&
      sha(path.join(authority, '实测窗口55/requests', number + '-plan.json')) === env.DI_MA_PLAN, 'plan');
    const approved = read(plan);
    check(approved.batch === batch && approved.number === Number(number) && approved.prior === env.DI_MA_PRIOR &&
      JSON.stringify(approved.steps) === JSON.stringify(steps), 'steps');
    check(realpathSync.native(signed) === signed && readdirSync(signed).sort().join(',') === 'open.dpapi,open.json', 'window');
    const receipt = read(path.join(signed, 'open.json'));
    check(receipt.kind === 'open' && receipt.signature === env.DI_MA_SEAL &&
      receipt.cipher === sha(path.join(signed, 'open.dpapi')), 'approval');
  }
  if (!preview) seal();
  let index = 0, part = 0, stage = 'preflight', itemId = '';
  let operator: BrowserContext | undefined, ordinary: BrowserContext | undefined;
  let staff: Awaited<ReturnType<typeof createOrdinaryItemStaff>> | undefined, net: OrdinaryNetwork | undefined;
  const witness = async (step: string, phase: 'sent' | 'ack' | 'read', facts: Record<string, unknown>) => {
    check(!preview && steps[index] === stage && step === stage && ['sent','ack','read'][part] === phase, 'sequence');
    seal();
    if (step !== 'create-viewer' || phase === 'read') {
      check(/^[1-9]\d{15,18}$/.test(ids.userId) && ids.userId !== ids.departmentId, 'member');
    }
    if (phase === 'sent') check(typeof facts.method === 'string' && typeof facts.path === 'string', 'request');
    if (phase === 'ack') {
      check(facts.status === 200 && facts.code === 0, 'ack');
      if (step === 'create') {
        check(!itemId && typeof facts.itemId === 'string' && /^[1-9]\d{15,18}$/.test(facts.itemId) &&
          !Object.values(ids).includes(facts.itemId), 'new-item');
        itemId = facts.itemId;
      }
      if (itemSteps.some(s => s === step)) check(itemId && facts.itemId === itemId, 'same-item');
    }
    if (phase === 'read') check(facts.verified === true, 'readback');
    const line = JSON.stringify({ ...facts, ...ids, batch, step, phase, at: new Date().toISOString() }) + '\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|[?&]key=|\b1[3-9]\d{9}\b/i.test(line), 'private');
    for (const dir of [archive, runDir]) {
      check(realpathSync.native(dir) === dir, 'evidence-path');
      writeFileSync(path.join(dir, step + '-' + phase + '.json'), line, { flag: 'wx', flush: true });
    }
    part++;
    if (phase !== 'read') return;
    const checkpoint = path.join(archive, step + '-checkpoint.json');
    await expect.poll(() => existsSync(checkpoint), { timeout: 270_000 }).toBe(true);
    const result = read(checkpoint);
    check(result.batch === batch && result.step === step && result.verified === true, 'checkpoint');
    seal();
    index++;
    part = 0;
    note('verified', { step, index, ...ids, itemId, version: facts.version });
  };
  async function perform(step: string, action: () => Promise<void>) {
    seal();
    const start = index;
    check(!part && steps[index] === step && !existsSync(path.join(archive, step + '-checkpoint.json')), 'next-step');
    stage = step;
    note('begin', { step, index, ...ids, itemId });
    await action();
    check(!part && index === start + 1, 'unfinished');
  }
  try {
    operator = await admin(browser, 1440);
    staff = await createOrdinaryItemStaff(operator, ids, witness);
    const ready = await staff.preflight();
    check(ready.writes === 0 && !ready.collisions && ready.verifiedDepartments === 1 && ready.plannedMembers === 1 &&
      ready.members === 4 && ready.originalMembers === 4 && ready.membersUnchanged && ready.grantsUnchanged, 'preflight');
    note('preflight', { ...ready, roleId: ids.roleId, departmentId: ids.departmentId, sample: itemSample, preview });
    if (preview) return;
    seal();
    mkdirSync(runDir, { recursive: true });
    mkdirSync(archive);
    ordinary = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 960 } });
    await ordinary.routeWebSocket('**/*', socket => socket.close());
    await perform('create-viewer', () => staff!.step('create-viewer'));
    const viewer = createOrdinaryItemViewer(ordinary, ids, witness);
    await perform('login', () => viewer.login(staff!.takeInitial()));
    net = await createOrdinaryNetwork(ordinary, ids, witness, viewer.verifyLogin);
    const pages = ordinaryItemPages(net);
    stage = 'item-preflight';
    await pages.preflight();
    check(net.verified().version === -1, 'fresh');
    for (const step of itemSteps) {
      await perform(step, async () => {
        const facts = await pages.step(step);
        await net!.quiet();
        const proof = net!.verified();
        check(facts.id === itemId && facts.version === itemSteps.indexOf(step) &&
          (Object.keys(proof) as (keyof typeof proof)[]).every(k => facts[k] === proof[k]), 'item-proof');
        await witness(step, 'read', { ...facts, verified: true });
      });
    }
    check(net.verified().version === 6, 'retired-item');
    await net.close();
    net = undefined;
    await perform('logout', () => viewer.logout());
    for (const step of ['disable-viewer','unbind-viewer']) await perform(step, () => staff!.step(step));
    check(index === steps.length && !part && itemId && ids.userId, 'completion');
    note('complete', { steps: index, ...ids, itemId, version: 6, disabled: true, bound: false });
  } catch (error) {
    const e = error as { stack?: string; issue?: string };
    const frames = [...String(e?.stack ?? '').matchAll(/(ordinary-item[\w.-]*\.ts):(\d+):/g)]
      .slice(0, 7).map(m => m[1] + '-' + m[2]);
    const reason = /^[A-Za-z0-9-]{1,64}$/.test(e?.issue ?? '') ? e.issue : 'stage';
    note('stopped', { stage, index, part, reason, frames });
    throw Error('普通管理员实办已停止，请核对发送记录、页面回执和数据库核验结果');
  } finally {
    try { await net?.close(); }
    finally {
      try { await staff?.close(); }
      finally {
        try { await ordinary?.close(); }
        finally { await operator?.close(); }
      }
    }
  }
});
