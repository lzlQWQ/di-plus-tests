import { expect, type Locator, type Request, type Page } from '@playwright/test';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const name = 'DEMO-RA-0102E', id = '2714';
const once = 'smRoleModule/updatePermission', many = 'smRoleModule/updatePermissionList';
const unlink = 'smRoleModule/delete';
const target = 'type=1&roleId=' + id + '&moduleId=34';
const stages = ['preview', 'grant', 'revoke', 'restore', 'clear', 'unlink', 'verify'] as const;
type Action = typeof stages[number];
type Note = (stepId: string, facts: object) => void;

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('旧站员工查询授权前置不符');
}

// 每次只准一笔，在下一笔之前从测试库单独验收。旧部署空模块关联无授权人时，审计核到角色和单项授权人。
function receipt(action: Action) {
  const file = realpathSync(process.env.DI_OLD_PROOF ?? '');
  const age = Date.now() - statSync(file).mtimeMs;
  check(path.dirname(file) === realpathSync(path.resolve(__dirname, '../../../../../output/playwright/legacy-schema-20270101-231638-+0900'))
    && /^role-receipt-\d{8}-\d{6}-\d{6}\.json$/.test(path.basename(file)) && age >= 0 && age < 150000);
  const proof = JSON.parse(readFileSync(file, 'utf8'));
  const role = proof.roles[0];
  check(proof.ctx.isolated === 1 && proof.ctx.ro === 1 && proof.ctx.is_cy === 1 && proof.loginMatches === 1 &&
    proof.rolePrefix === name && proof.roles.length === 1 && role.actorMatch === 1 && role.roleId === id &&
    role.name === name && role.members === 0 && role.children === 0 && role.priceGrants === 0 &&
    role.dataGrants === 0 && role.reportGrants === 0 && role.deleteAudit === 0);
  for (const op of ['updatePermission', 'updatePermissionList', 'delete']) {
    check(proof.capabilities.some((r: any) => r.moduleCode === 'smRoleModule' && r.actionCode === op));
  }
  const expected = Math.max(0, Math.min(4, stages.indexOf(action) - 1));
  const events = proof.audit.filter((a: any) => a.category === 'ROLE_MODULE');
  check(events.every((a: any) => a.success === 1 && a.events === a.actorMatches));
  check(events.reduce((n: number, a: any) => n + a.events, 0) === expected);
  const hasLink = expected > 0 && action !== 'verify', selected = expected % 2 === 1;
  check(role.moduleGrants.length === Number(hasLink));
  const link = role.moduleGrants[0];
  if (hasLink) {
    check(link.moduleCode === 'baEmployee' && /^[1-9]\d*$/.test(link.roleModuleId) &&
      (link.moduleActorMatch == null || link.moduleActorMatch === 1) &&
      (selected ? link.grantCode === 'query' && link.grantActorMatch === 1 : link.grantCode == null));
  }
  return { selected, link: link?.roleModuleId as string | undefined };
}

export function employeeGrant(note: Note) {
  const action = process.env.DI_OLD_EMPLOYEE_ACTION as Action;
  check(stages.includes(action) && process.env.DI_OLD_ROLE === name && process.env.DI_OLD_ROLE_ID === id);
  const { selected, link } = receipt(action);
  const write = !['preview', 'verify'].includes(action);
  const next = !selected;
  if (write) check(process.env.DI_EMPLOYEE_APPLY === [name, id, action].join('/'));
  let sent = false, armed = false, primary = '', read: Request | undefined;
  const recheck = () => {
    const proof = receipt(action);
    check(proof.selected === selected && proof.link === link && !sent && write);
  };
  return {
    selected, link, action, writes: () => Number(sent),
    detail: (r: Request) => { read = r; },
    accept: (key: string, req: Request, u: URL) => {
      if (![once, many].includes(key)) return false;
      check(armed && key === primary && req.method() === 'POST' && action !== 'unlink');
      recheck();
      if (key === once) {
        check(!u.search && req.postData() === target + '&grantCode=query&selected=' + Number(next));
      } else {
        check(u.search === '?' + target && req.postData() === JSON.stringify([{ grantCode: 'query', selected: next }]));
      }
      armed = false;
      sent = true;
      note('sent', { action, key, moduleId: 34, grantCode: 'query', selected: next });
      return true;
    },
    async run(page: Page, modal: Locator, query: Locator) {
      await expect(query).toBeVisible();
      await expect(query.locator('input[type=checkbox]')).toBeChecked({ checked: selected });
      const save = modal.locator('button:visible').filter({ hasText: /^\s*保\s*存\s*$/ });
      const manual = await save.count();
      check(manual <= 1 && read);
      note('check', { action, link, selected, manual, moduleId: 34, grantCode: 'query' });
      if (!write) return;
      if (action === 'unlink') {
        // A9 没有独立删除空关联的按钮。仅用同角色原生请求的当前身份调用已授权清退接口，绝不删除角色或权限。
        check(link === '223533' && process.env.DI_OLD_EMPTY_LINK === link && !selected);
        const url = new URL(read.url());
        check(url.pathname === '/smagar/smRoleModule/getPermissionByModuleCode' && !url.search);
        url.pathname = '/smagar/' + unlink;
        const headers = await read.allHeaders();
        const passed = Object.fromEntries(Object.entries(headers).filter(([k]) =>
          ['smagar-token', 'x-requested-with', 'origin', 'referer'].includes(k)));
        check(passed['smagar-token'] && passed.origin === url.origin);
        recheck();
        sent = true;
        note('sent', { action, key: unlink, emptyRoleModuleId: link });
        const res = await page.context().request.post(url.href, { headers: passed, form: { ids: link }, maxRetries: 0, maxRedirects: 0 });
        try {
          const body = await res.json();
          note('ack', { http: res.status(), code: Number(body.code) });
          check(res.status() === 200 && body.code === 0);
        } finally { await res.dispose(); }
        return;
      }
      primary = manual ? many : once;
      const hit = page.waitForResponse(r => new URL(r.url()).pathname === '/smagar/' + primary, { timeout: 14000 });
      const click = async () => {
        armed = true;
        await query.click();
        if (manual) await save.click();
      };
      const [res] = await Promise.all([hit, click()]);
      const body = await res.json();
      note('ack', { http: res.status(), code: Number(body.code) });
      check(sent && !armed && res.ok() && body.code === 0);
      await expect(query.locator('input[type=checkbox]')).toBeChecked({ checked: next });
    },
  };
}
