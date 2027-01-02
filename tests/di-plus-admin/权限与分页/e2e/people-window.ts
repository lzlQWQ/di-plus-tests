import { expect, type BrowserContext } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scenarioRunDir } from '../../../../playwright.shared';
import { site } from './context';
import { batch, check, note, same, steps, validId, writes, type Row, type State, type Step } from './people-contract';
import type { Journal } from './people-guard';

const archive = path.resolve(__dirname, '../../../../../output/playwright/people-0102-55', batch);
const parent = path.dirname(archive);
const scenario = path.resolve(__dirname, '..');
const actor = (step: Step) => /^(login|logout|create-[ab]$|assign-|clear-|disable-[ab]$|export-)/.test(step)
  ? '专属普通成员' : '原开发库测试管理员';
const file = (step: Step, phase: string) => path.join(archive, step + '-' + phase + '.json');

function read(file: string) {
  check(lstatSync(file).isFile(), '回执目录不得经过链接');
  return JSON.parse(readFileSync(file, 'utf8'));
}

// 只保存在本批首个实办 attempt，独立见证和原生报告都不包含恢复材料。
function protectedText(input: string, protect: boolean) {
  const command = '$s=[Console]::In.ReadToEnd();' + (protect ?
    '[Console]::Write((ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)))' :
    '[Console]::Write([System.Net.NetworkCredential]::new("",(ConvertTo-SecureString $s)).Password)');
  const result = spawnSync('pwsh.exe', ['-NoProfile','-NonInteractive','-Command',command],
    { input, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1_000_000 });
  check(result.status === 0 && !result.stderr && result.stdout.trim(), '同用户保护存储不可用');
  return result.stdout;
}

function stateAt(index: number, record: any): State {
  const past = (step: Step) => index >= steps.indexOf(step);
  const key = (step: Step, name: string): string => {
    const id = record[name] ?? '';
    check(past(step) ? validId(id) : id === '', '接续主键与阶段不符');
    return id;
  };
  const roleId = key('create-role','roleId'), userId = key('create-viewer','userId'), peerId = key('create-peer','peerId');
  const row = (letter: 'a' | 'b'): Row => {
    const id = key(letter === 'a' ? 'create-a' : 'create-b', 'group' + letter.toUpperCase());
    const assigned = past(letter === 'a' ? 'assign-a' : 'assign-b');
    const cleared = past(letter === 'a' ? 'clear-a' : 'clear-b');
    const disabled = past(letter === 'a' ? 'disable-a' : 'disable-b');
    return { id, code: batch + '-' + letter.toUpperCase(), disabled,
      version: Number(assigned) + Number(cleared) + Number(disabled),
      value: assigned && !cleared ? (letter === 'a' ? [userId,peerId] : [userId]) : [] };
  };
  const a = row('a'), b = row('b');
  const ids = [roleId, userId, peerId, a.id, b.id].filter(Boolean);
  check(new Set(ids).size === ids.length && (index < 0 || /^ext_[1-9]\d{15,18}$/.test(record.fieldCode)), '接续标识不符');
  return { roleId, userId, peerId, a, b, fieldCode: record.fieldCode ?? '', revision: 2 + Number(past('add')) + Number(past('remove')),
    rights: !past('begin-fields') || past('retire-fields') ? 'none' : past('revoke-name') && !past('restore-name') ? 'denied' : 'full',
    signedIn: past('login') && !past('logout'), peerDisabled: past('retire-peer') || past('disable-peer') && !past('enable-peer'),
    disabled: past('disable-viewer'), detached: past('unbind-viewer') };
}

export function prepareWindow() {
  const env = process.env;
  const apply = env.DI_ROLE_APPLY === batch;
  const resume = env.DI_MP_RESUME as Step | undefined;
  const run = scenarioRunDir(scenario);
  const temp = path.resolve(scenario, 'temp');
  check(env.DI_ROLE_BATCH === batch && env.BASE_URL === site && env.TEST_RUN_DIR && !env.DEBUG && !env.PWDEBUG &&
    !env.AUTH_ENABLED?.match(/^true$/i) && path.dirname(run) === temp && /^attempt-[\w.+-]+$/.test(path.basename(run)) &&
    (apply ? !env.DI_MP_PRECHECK && env.DI_ROLE_WITNESS_DIR === archive && env.DI_ROLE_WAIT_CHECKPOINT === '1' :
      !env.DI_ROLE_APPLY && env.DI_MP_PRECHECK === batch && !resume), '只允许专属预检或已开窗独立见证的实办');
  check(lstatSync(parent).isDirectory() && (!!resume === existsSync(archive)), '已有同批回执或接续目录缺失');
  const before = read(path.join(parent, 'before.json'));
  check(before.batch === batch && before.verified && before.readOnly && before.actorVerified && before.revision === 2 &&
    before.tlsPinned && before.activeDemo === 0 && before.originalDepartment && before.activeMembers === 0 &&
    before.automationEmpty === true && before.collisionCount === 0 && before.activeHooks === 0 && before.queued === 0 &&
    Array.isArray(before.menuIds) && before.menuIds.length > 0 && before.menuIds.every(Number.isSafeInteger),
  '原开发库只读核验未通过');
  const index = resume ? steps.indexOf(resume) + 1 : 0;
  const recovery = env.DI_MP_RECOVERY_DIR || run;
  if (resume) {
    check(index > 0 && index < steps.length && lstatSync(archive).isDirectory() && recovery !== run &&
      path.dirname(recovery) === temp && /^attempt-[\w.+-]+$/.test(path.basename(recovery)) && lstatSync(recovery).isDirectory() &&
      same(read(path.join(recovery, 'add-sent.json')), read(file('add','sent'))), '接续必须引用本批首次实办目录');
  } else check(!env.DI_MP_RECOVERY_DIR, '首办不得指定旧运行目录');
  let state = stateAt(-1, {});
  for (const [i, step] of steps.entries()) {
    const phases = ['sent','ack','read','checkpoint'];
    check(phases.every(p => !existsSync(path.join(run, step + '-' + p + '.json'))), '本轮运行目录已有回执');
    if (i >= index) {
      check(phases.every(p => !existsSync(file(step,p))) && !existsSync(path.join(parent,'db-' + step + '.json')),
        '已发或已核账，不可重放');
      continue;
    }
    const [sent, ack, result, checkpoint] = phases.map(p => read(file(step,p)));
    const db = read(path.join(parent, 'db-' + step + '.json'));
    check([sent, ack, result, checkpoint, db].every(d => d.batch === batch && d.step === step)
      && sent.phase === 'sent' && sent.method === writes[step][0] && sent.path === writes[step][1] && ack.phase === 'ack'
      && ack.status === 200 && ack.code === 0 && result.phase === 'read' && result.verified === true &&
      checkpoint.verified === true && db.readOnly && db.actorMatches && db.noOtherGrants && db.unexpectedLinks === 0,
    '无法确认逐步发送、应答和见证，禁止重放');
    const next = stateAt(i, result);
    check(same(result.state, next) && next.revision === db.revision && next.revision === result.revision &&
      [state.roleId,state.userId,state.peerId,state.a.id,state.b.id,state.fieldCode].every((id,j) =>
        !id || [next.roleId,next.userId,next.peerId,next.a.id,next.b.id,next.fieldCode][j] === id), '接续快照与历史不符');
    state = next;
  }
  const start = path.join(recovery, 'mp-start.dpapi'), session = path.join(recovery, 'mp-session.dpapi');
  function save(file: string, content: object) {
    const input = Buffer.from(JSON.stringify({ batch, roleId: state.roleId, ...content })).toString('base64');
    const cipher = protectedText(input, true);
    check(protectedText(cipher, false) === input, '保护材料回读失败');
    writeFileSync(file, cipher, { flag:'wx' });
  }
  function load(file: string) {
    check(lstatSync(file).isFile(), '接续材料不可用');
    const data = JSON.parse(Buffer.from(protectedText(readFileSync(file, 'utf8'), false), 'base64').toString());
    check(data.batch === batch && data.roleId === state.roleId, '接续身份不符');
    return data;
  }
  let initial = '';
  let storageState: Awaited<ReturnType<BrowserContext['storageState']>> | undefined;
  if (index > steps.indexOf('create-viewer') && index <= steps.indexOf('login')) initial = load(start).initial;
  if (state.signedIn) {
    const saved = load(session);
    check(saved.userId === state.userId && saved.site === site, '接续普通成员不符');
    storageState = saved.storageState;
  }
  const journal: Journal = {
    apply, state, index, menuIds: before.menuIds.map(String),
    protectInitial(value) { save(start, { initial: value }); initial = value; },
    loginSecret() { check(initial && !state.signedIn, '普通成员已登录或不可恢复'); return initial; },
    evidence(step, phase, facts) {
      const { roleId, userId, peerId, a, b, fieldCode, revision } = state;
      const row = { ...facts, batch, step, phase, roleId, userId, peerId, groupA: a.id, groupB: b.id, fieldCode, revision,
        at: new Date().toISOString() };
      check(apply && steps[journal.index] === step && lstatSync(archive).isDirectory() && lstatSync(run).isDirectory(),
        '证据目录或阶段不符');
      const filename = step + '-' + phase + '.json';
      const json = JSON.stringify(row) + '\n';
      writeFileSync(path.join(run,filename), json, { flag:'wx' });
      check(!existsSync(file(step,phase)), '已有回执');
      writeFileSync(file(step,phase) + '.tmp', json, { flag:'wx' });
      renameSync(file(step,phase) + '.tmp', file(step,phase));
      note(step + '-' + phase, { actor: actor(step), ...row });
    },
    async checkpoint(step, viewer, facts) {
      const expected = stateAt(journal.index, { ...state, groupA: state.a.id, groupB: state.b.id });
      check(same(state, expected), '回读的版本、主键、权限或记录值与阶段不符');
      if (step === 'login') {
        const { origins } = await viewer.context().storageState();
        const origin = origins.find(o => o.origin === site);
        check(origin && origin.localStorage.some(item => item.name.endsWith(':user_token') && item.value), '普通会话未建立');
        save(session, { userId: state.userId, site, storageState: { cookies: [], origins: [origin] } });
        initial = '';
        check(load(start).initial, '初始材料非本批');
        unlinkSync(start);
      } else if (step === 'logout') {
        check(load(session).userId === state.userId, '会话材料非本批');
        unlinkSync(session);
      }
      journal.evidence(step, 'read', { ...facts, verified: true, state });
      const path = file(step,'checkpoint');
      await expect.poll(() => existsSync(path), { timeout: 90_000 }).toBe(true);
      const witness = read(path);
      check(witness.batch === batch && witness.step === step && witness.verified === true, '独立核验失败');
      journal.index++;
    },
  };
  function begin() {
    if (!apply || resume) return;
    mkdirSync(run, { recursive:true });
    check(!existsSync(start) && !existsSync(session), '禁止覆盖恢复材料');
    mkdirSync(archive);
  }
  return { journal, begin, storageState };
}
