import { test } from '@playwright/test';
import { admin } from './context';
import { check, note, steps, type Step } from './people-contract';
import { administration } from './people-admin';
import { forms } from './people-forms';
import { guardedPages } from './people-guard';
import { prepareWindow } from './people-window';

test('MP-020 尺码组多人复核、姓名撤权、停复、筛选与导出', async ({ browser }, info) => {
  test.setTimeout(1_700_000);
  check(info.retry === 0 && info.project.retries === 0 && info.config.workers === 1 && info.project.repeatEach === 1 &&
    info.project.use.trace === 'off' && info.project.use.screenshot === 'off' && info.project.use.video === 'off'
    && info.project.use.headless === true, '仅允许单进程无头零重试，禁止录制');
  const { journal, begin, storageState } = prepareWindow();
  const { state, apply } = journal;
  const { a, b } = state;
  const ctx = await admin(browser, 1366);
  const ordinary = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', storageState,
    locale: 'zh-CN', viewport: { width: 1366, height: 900 } });
  let phase = 'precheck';
  try {
    await ordinary.routeWebSocket('**/*', socket => socket.close());
    const page = await ctx.newPage(), manager = await ctx.newPage(), viewer = await ordinary.newPage();
    const { driver, install } = guardedPages(page, manager, viewer, journal);
    await install(ctx);
    await install(ordinary);
    const group = forms(driver);
    // 每步从已核实的主键与权限快照重新定位页面，不能复用上一笔的角色或勾选。
    const account = () => administration(driver, group.inspect);
    if (!journal.index) {
      await account().createRole(true);
      await account().newMember(true, false);
      await account().newMember(true, true);
      await group.precheck();
      driver.guard();
      note('precheck', { actor: '管理员', unique: true, revision: state.revision, writes: 0, apply });
      if (!apply) return;
    }
    if (journal.index && state.roleId) await account().selectOwned();
    begin();
    const operations: Record<Step, () => Promise<void>> = {
      add: () => group.design('add'),
      'create-role': () => account().createRole(),
      'create-viewer': () => account().newMember(false, false),
      'create-peer': () => account().newMember(false, true),
      'begin-ranges': () => account().setRanges(true),
      'begin-fields': () => account().setFields('begin-fields'),
      'begin-menu': () => account().menu('begin-menu'),
      login: () => account().login(),
      'create-a': () => group.create(a),
      'create-b': () => group.create(b),
      'assign-a': () => group.assign(a, false),
      'assign-b': () => group.assign(b, false),
      'export-full': async () => { await group.inspect('full'); await group.download('export-full'); },
      'revoke-name': () => account().setFields('revoke-name'),
      'restore-name': () => account().setFields('restore-name'),
      'disable-peer': () => account().peerStatus('disable-peer'),
      'export-partial': () => group.download('export-partial'),
      'enable-peer': () => account().peerStatus('enable-peer'),
      'export-restored': () => group.download('export-restored'),
      'clear-a': () => group.assign(a, true),
      'clear-b': () => group.assign(b, true),
      'disable-a': () => group.disable(a),
      'disable-b': () => group.disable(b),
      logout: () => account().logout(),
      'retire-menu': () => account().menu('retire-menu'),
      'retire-fields': () => account().setFields('retire-fields'),
      'retire-ranges': () => account().setRanges(false),
      'disable-viewer': () => account().retireMember(false),
      'unbind-viewer': () => account().retireMember(true),
      'retire-peer': () => account().peerStatus('retire-peer'),
      remove: () => group.design('remove'),
    };
    for (const step of steps.slice(journal.index)) {
      phase = step;
      driver.guard();
      await operations[step]();
      check(journal.index === steps.indexOf(step) + 1, '操作后缺少回读或见证');
    }
    driver.guard();
    check(journal.index === steps.length && !state.signedIn && state.disabled && state.detached && state.peerDisabled &&
      state.revision === 4 && [a,b].every(r => r.disabled && !r.value.length && r.version === 3), '本批清退未完成');
    note('completed', { actor: '本批回读', verifiedSteps: journal.index, state });
  } catch (error) {
    const lines = error instanceof Error ? [...(error.stack ?? '').matchAll(/people-[\w.-]+\.ts:\d+/g)].slice(0, 7).map(m => m[0]) : [];
    note('interrupted', { actor: '本批守卫', phase, lines, verifiedSteps: journal.index, state });
    throw Error('停止后续动作，按本批见证核账，禁止重放。阶段 ' + phase);
  } finally {
    await Promise.all([ordinary.close(), ctx.close()]);
  }
});
