import { expect, test, type BrowserContext } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { scenarioRunDir } from '../../../../playwright.shared';
import { admin, site } from './context';
import { createMultiRoleStaff, multiSteps } from './multi-role-staff';
import { createMultiRoleViewer } from './multi-role-viewer';

const batch = 'DEMO-MR-0102A';
const label = '0037';
const env = process.env;
const steps = Object.freeze([...multiSteps]);
const observations = new Set(['login', 'drop-fields', 'hide-fields', 'restore-fields', 'self-only-ranges', 'restore-ranges']);
const root = path.resolve(__dirname, '../../../../..');
const home = path.join(root, 'output/playwright/order-1231/multi-role-0102');
const archive = path.join(home, batch);
const baseline = path.join(home, 'before.json');
const authority = path.join(root, 'output/DiPlus续办验收-20261231/接续复核/开放');
const signed = path.join(authority, '实测分界55/windows/w' + label);
const recovery = path.join(home, 'interrupted.dpapi');
const hex = /^[0-9A-F]{64}$/;
const fresh = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{15,18}$/.test(s) && BigInt(s) < 2n**63n;
const note = (stepId: string, facts: object) =>
  console.log('[TEST_CONTEXT]', JSON.stringify({stepId, batch, ...facts}));

function check(ok: unknown, issue: string): asserts ok {
  if (!ok) throw Object.assign(Error('多角色与本人兼部门核验未通过'), {issue});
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
  const e = err as {stack?: string; issue?: string; staffFrames?: string[]};
  const frames = [...String(e?.stack || '').matchAll(/(multi-role[\w.-]*\.ts):(\d+):/g)]
    .slice(0, 8).map(m => m[1] + '-' + m[2]);
  const staffFrames = Array.isArray(e?.staffFrames)
    ? e.staffFrames.filter(line => /^\d{1,5}$/.test(line)).slice(0, 5) : undefined;
  const issue = /^[a-z][a-zA-Z0-9-]{1,64}$/.test(e?.issue || '') ? e.issue : 'stage';
  return {frames, staffFrames, issue};
}

function seal() {
  const plan = path.join(home, label + '-plan.json');
  check(env.DI_MR_APPLY === batch && env.DI_MR_WAIT_CHECKPOINT === '1' && !env.DI_MR_PREFLIGHT &&
    env.DI_MR_BATCH === batch && env.DI_MR_WITNESS_DIR === archive && env.DI_MR_WINDOW === label &&
    sha(baseline) === env.DI_MR_BEFORE && hex.test(env.DI_MR_SEAL || '') && sha(plan) === env.DI_MR_PLAN &&
    sha(path.join(authority, '实测窗口55/requests', label + '-plan.json')) === env.DI_MR_PLAN, 'plan');
  const approved = read(plan);
  check(approved.batch === batch && approved.number === Number(label) && approved.prior === env.DI_MR_PRIOR &&
    same(approved.steps, steps), 'steps');
  check(realpathSync.native(signed) === signed && readdirSync(signed).sort().join(',') === 'open.dpapi,open.json', 'window');
  const ticket = read(path.join(signed, 'open.json'));
  check(ticket.kind === 'open' && ticket.signature === env.DI_MR_SEAL &&
    ticket.cipher === sha(path.join(signed, 'open.dpapi')), 'approval');
}

// 只在已核身份的普通岗发生中断且未退出时保存本机受保护的会话。不得自动重试或覆盖原回执。
async function saveInterrupted(ctx: BrowserContext, userId: string) {
  if (!fresh(userId) || !existsSync(doc('login-ack')) || existsSync(doc('logout-sent'))) return false;
  seal();
  const ack = read(doc('login-ack'));
  check(ack.batch === batch && ack.userId === userId && ack.code === 0 && ack.status === 200, 'session-owner');
  const state = await ctx.storageState();
  const origins = state.origins.filter(o => o.origin === site);
  if (origins.length !== 1 || !origins[0].localStorage.some(x => x.name.endsWith(':user_token') && x.value)) return false;
  const input = Buffer.from(JSON.stringify({batch, userId, origins, cookies: []})).toString('base64');
  const protectedState = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$s=[Console]::In.ReadToEnd();[Console]::Write((ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)))'],
    {input, windowsHide: true, timeout: 15_000, encoding: 'utf8'});
  check(protectedState.status === 0 && !protectedState.stderr &&
    /^[0-9a-f]{120,}$/i.test(protectedState.stdout), 'session-protection');
  writeFileSync(recovery, protectedState.stdout, {flag: 'wx', flush: true});
  return true;
}

test('MR-02 双角色授权叠加、撤回最后姓名来源与本人兼指定部门', async ({browser}, info) => {
  test.setTimeout(3_600_000);
  const preview = env.DI_MR_PREFLIGHT === '1' && !env.DI_MR_APPLY;
  check(!info.retry && info.config.workers === 1 && !info.project.retries && info.project.use.headless &&
    info.project.use.trace === 'off' && info.project.use.video === 'off' && info.project.use.screenshot === 'off' &&
    !env.DEBUG && !env.PWDEBUG && !env.GT_EXECUTE && !env.DI_ROLE_APPLY && env.AUTH_ENABLED !== 'true' &&
    env.TEST_RUN_DIR && env.BASE_URL === site && env.QA_DI_REF_DEV === 'verified-original-di-plus' &&
    env.DI_MR_BATCH === batch && env.DI_MR_WITNESS_DIR === archive && env.DI_MR_WINDOW === label &&
    steps.length === 23 && new Set(steps).size === steps.length, 'runtime');
  const runDir = scenarioRunDir(path.resolve(__dirname, '..'));
  check(realpathSync.native(home) === home && !existsSync(archive) && !existsSync(recovery) &&
    sha(baseline) === env.DI_MR_BEFORE && hex.test(env.DI_MR_HISTORY || '') &&
    hex.test(env.DI_MR_PRIOR || ''), 'baseline');
  const before = read(baseline);
  check(before.batch === batch && before.verified === true && before.readOnly === true &&
    before.tlsPinned === true && before.actorVerified === true && before.collisionCount === 0 &&
    before.activeHooks === 0 && before.queued === 0 && before.step === 'before' && before.window === label &&
    before.departmentId === '860723000000011' && before.operatorId === '1' && before.prior === env.DI_MR_PRIOR &&
    before.historySha256 === env.DI_MR_HISTORY, 'initial');
  const samples = [before.sampleIds?.a, before.sampleIds?.c, before.sampleIds?.u];
  check(samples.every(fresh) && new Set(samples).size === 3, 'samples');
  if (!preview) seal();

  const ids = {roleId: '', roleBId: '', userId: ''};
  const issued = {...ids};
  const first = {roleId: 'create-role', roleBId: 'create-role-b', userId: 'create-viewer'};
  let index = 0, phase = 0, stage = 'preflight';
  let user: BrowserContext | undefined, operator: BrowserContext | undefined;
  let staff: Awaited<ReturnType<typeof createMultiRoleStaff>> | undefined;
  let viewer: Awaited<ReturnType<typeof createMultiRoleViewer>> | undefined;

  function verifyKeys(part: string) {
    for (const name of Object.keys(first) as (keyof typeof first)[]) {
      const created = steps.indexOf(first[name]);
      if (index < created || index === created && part === 'sent') check(!ids[name], 'early-id');
      else if (index === created && part !== 'sent') {
        if (part === 'ack' && name === 'userId' && !ids[name]) continue;
        check(fresh(ids[name]) && !samples.includes(ids[name]) && (!issued[name] || issued[name] === ids[name]), 'new-id');
        issued[name] = ids[name];
      } else check(!!issued[name] && ids[name] === issued[name], 'changed-id');
    }
    const present = Object.values(ids).filter(Boolean);
    check(new Set(present).size === present.length, 'key-collision');
  }

  async function witness(step: string, part: 'sent'|'ack'|'read', facts: Record<string, unknown>) {
    check(!preview && step === stage && steps[index] === step && part === ['sent','ack','read'][phase], 'sequence');
    seal();
    verifyKeys(part);
    if (part === 'sent') check(typeof facts.method === 'string' && typeof facts.path === 'string', 'request');
    if (part === 'ack') check(facts.status === 200 && facts.code === 0, 'ack');
    if (part === 'read') {
      check(facts.verified === true, 'readback');
      if (step === 'logout') check(facts.loggedOut === true, 'logout');
      if (observations.has(step)) {
        check(viewer && (step !== 'login' || facts.administrator === false), 'ordinary');
        const proof = step === 'login' ? facts.viewer : await viewer.verify(step).catch((err: unknown) => {
          note('viewer-stopped', {step, ...diagnosis(err)});
          throw err;
        });
        const v = proof as Record<string, unknown>;
        const self = step === 'self-only-ranges';
        check(v?.verified === true && v.stage === step && v.readOnly === true &&
          same(v.counts, [1, self ? 0 : 1, 0, 0]) && v.nameVisible === (step !== 'hide-fields') &&
          typeof v.identityReads === 'number' && v.identityReads > 0 && v.queries === 4 &&
          v.targetId === (self ? '' : before.sampleIds.a), 'effective-access');
        facts = {...facts, viewer: v};
        note('observed', {step, counts: v.counts, nameVisible: v.nameVisible, queries: v.queries});
      }
    }
    const line = JSON.stringify({...facts, ...ids, step, phase: part, batch, at: new Date().toISOString()}) + '\n';
    check(!/password|authorization|token|cookie|secret|https?:\/\/|[?&]key=|\b1[3-9]\d{9}\b/i.test(line), 'private');
    for (const dir of [archive, runDir]) {
      check(realpathSync.native(dir) === dir, 'evidence-path');
      writeFileSync(path.join(dir, step + '-' + part + '.json'), line, {flag: 'wx', flush: true});
    }
    phase++;
    if (part !== 'read') return;
    const checkpoint = doc(step + '-checkpoint');
    await expect.poll(() => existsSync(checkpoint), {timeout: 270_000}).toBe(true);
    const v = read(checkpoint);
    check(v.verified === true && v.step === step && v.batch === batch, 'database');
    seal();
    phase = 0;
    index++;
    note('verified', {step, index, ...ids});
  }

  try {
    operator = await admin(browser, 1440);
    staff = await createMultiRoleStaff(operator, ids, witness);
    const ready = await staff.preflight();
    check(ready.writes === 0 && ready.collisions === 0 && ready.verifiedDepartments === 2 &&
      ready.plannedMembers === 1, 'staff-check');
    if (preview) {
      note('ready', ready);
      return;
    }
    seal();
    mkdirSync(runDir, {recursive: true});
    mkdirSync(archive);
    user = await browser.newContext({acceptDownloads: false, serviceWorkers: 'block', locale: 'zh-CN',
      viewport: {width: 1440, height: 960}});
    await user.routeWebSocket('**/*', socket => socket.close());
    while (index < steps.length) {
      seal();
      const start = index;
      stage = steps[index];
      check(!phase && ['sent','ack','read','checkpoint'].every(k => !existsSync(doc(stage + '-' + k))), 'step-exists');
      note('begin', {stage, index: index + 1, ...ids});
      if (stage === 'login') {
        check(!viewer && fresh(ids.roleId) && fresh(ids.roleBId) && fresh(ids.userId), 'account');
        viewer = await createMultiRoleViewer(user, ids, witness, before.sampleIds.a);
        await viewer.login(staff.takeInitial());
      } else if (stage === 'logout') {
        check(viewer, 'session');
        await viewer.logout();
      } else await staff.step(stage);
      check(index === start + 1 && phase === 0, 'unsettled');
    }
    note('complete', {steps: index, observations: observations.size, ...ids});
  } catch (err) {
    const saved = !preview && !!user && await saveInterrupted(user, ids.userId).catch(() => false);
    note('stopped', {stage, index, phase, saved, ...diagnosis(err)});
    throw Error('多角色验收已停止，请先核对原始回执和数据库状态');
  } finally {
    await viewer?.close().catch(() => {});
    await staff?.close().catch(() => {});
    for (const ctx of [user, operator]) await ctx?.close();
  }
});
