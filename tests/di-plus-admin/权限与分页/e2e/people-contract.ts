import type { Locator, Page, Response } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';

export const same = isDeepStrictEqual;
export const sameSet = (a: string[], b: string[]) => same([...a].sort(), [...b].sort());
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{15,18}$/.test(id);
export const batch = 'DEMO-MP-0102A';
export const moduleCode = 'productSizeGroup';
export const layout = '/admin/system/pageDesign/' + moduleCode;
export const workspace = '/admin/pageFields/' + moduleCode;
export const catalog = '/admin/product/size-group';
export const roles = '/admin/role', fields = roles + '/field-permissions', roleList = roles + '/list';
export const users = '/admin/user', userPage = users + '/page';
export const field = { name: '组别复核人0102A', kind: 'USERS', anchor: 'record', searchable: true, inList: true,
  active: true, required: false, serverValidate: true };
export const departmentId = '860723000000011', departmentName = 'DEMO · 商品开发部';
export const member = { username: batch + '-U', realName: '林霁', phone: '19900001008' };
export const peer = { username: batch + '-P', realName: '乔澜', phone: '19900001009' };
export const payload = { roleName: '尺码复核岗0102A', roleCode: batch, remark: '多人复核 ' + batch };
export const commands = ['system:user:query', ...['query', 'add', 'update', 'disabled', 'export'].map(k => 'product:sizeGroup:' + k)];
export const writes = {
  add: ['PUT', layout], 'create-role': ['POST', roles], 'create-viewer': ['POST', users], 'create-peer': ['POST', users],
  'begin-ranges': ['PUT', roles + '/dataScope'], 'begin-fields': ['PUT', fields], 'begin-menu': ['PUT', roles + '/menu'],
  login: ['POST', '/admin/login'], 'create-a': ['POST', catalog], 'create-b': ['POST', catalog],
  'assign-a': ['PUT', workspace + '/values'], 'assign-b': ['PUT', workspace + '/values'],
  'export-full': ['GET', workspace + '/export'], 'revoke-name': ['PUT', fields], 'restore-name': ['PUT', fields],
  'disable-peer': ['PUT', users + '/status'], 'export-partial': ['GET', workspace + '/export'],
  'enable-peer': ['PUT', users + '/status'], 'export-restored': ['GET', workspace + '/export'],
  'clear-a': ['PUT', workspace + '/values'], 'clear-b': ['PUT', workspace + '/values'],
  'disable-a': ['PUT', catalog + '/disabled'], 'disable-b': ['PUT', catalog + '/disabled'],
  logout: ['DELETE', '/admin/login'], 'retire-menu': ['PUT', roles + '/menu'], 'retire-fields': ['PUT', fields],
  'retire-ranges': ['PUT', roles + '/dataScope'], 'disable-viewer': ['PUT', users + '/status'],
  'unbind-viewer': ['DELETE', roles + '/user'], 'retire-peer': ['PUT', users + '/status'], remove: ['PUT', layout],
} as const;
export type Step = keyof typeof writes;
export const steps = Object.keys(writes) as Step[];
export type Row = { code: string; id: string; version: number; value: string[]; disabled: boolean };
export type Rights = 'none' | 'full' | 'denied';
export type State = { a: Row; b: Row; userId: string; peerId: string; roleId: string; fieldCode: string; revision: number;
  rights: Rights; signedIn: boolean; peerDisabled: boolean; disabled: boolean; detached: boolean };
export type Menu = { id: string; parentId?: string; contextMenuId?: string; webPerms?: string; apiPerms?: string };
export type Validator = (body: any, url: URL) => void;
export type Driver = {
  page: Page; manager: Page; viewer: Page; state: State; explicit: Map<Page,string>; confirmed: Set<Page>;
  guard(): void; submit(step: Step, body: object, action: Locator, validate?: Validator): Promise<any>;
  verified(step: Step, facts?: object): Promise<void>;
  menuIds: string[]; menus: Menu[]; loginSecret(): string;
};
export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
export function note(stepId: string, data: object) {
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId, batch, actor: '专属普通成员', ...data }));
}
export function button(root: Locator, label: string) {
  return root.locator('button:visible').filter({ hasText: new RegExp('^\\s*' + [...label].join('\\s*') + '\\s*$') });
}
export async function data(response: Response) {
  check(response.status() === 200 && response.headers()['content-type']?.includes('application/json'), '接口未返回正常 JSON');
  const body = await response.json();
  check(body.code === 0, '业务未成功，先核对结果，禁止重试');
  return body.data;
}
export type Key = { resourceCode: string; fieldCode: string };
export const keyOf = (entry: Key) => entry.resourceCode + '.' + entry.fieldCode;
export function fieldPlan(code: string, rights: Rights) {
  const enabled = rights !== 'none';
  return [
    ...['code', 'name', 'disabledFlag', code].map(fieldCode => ({
      resourceCode: moduleCode, fieldCode, canView: enabled, canEdit: enabled,
    })),
    { resourceCode: 'systemUser', fieldCode: 'realName', canView: rights === 'full', canEdit: false },
  ];
}
export function viewerIdentity(info: any, state: State) {
  check(info.id === state.userId && info.username === member.username && info.realName === member.realName
    && info.departmentId === departmentId && info.disabledFlag === false && info.administratorFlag === false
    && info.permissionVersion && (info.roleIdList == null || same(info.roleIdList, [state.roleId])), '普通登录身份不符');
  const perms = new Set<string>();
  for (const point of info.menuList) for (const key of [point.webPerms, point.apiPerms]) {
    if (typeof key === 'string' && key.includes(':')) perms.add(key);
  }
  check(sameSet([...perms], commands), '普通角色菜单边界不符');
  const expected = fieldPlan(state.fieldCode, state.rights).filter(f => f.canView);
  const granted = [];
  for (const grant of info.fieldPermissions) {
    if (!grant.canView && !grant.canEdit) continue;
    const rule = expected.find(row => keyOf(row) === keyOf(grant));
    check(rule && grant.canView === true && grant.canEdit === rule.canEdit, '普通成员字段边界不符');
    granted.push(keyOf(grant));
  }
  check(sameSet(granted, expected.map(keyOf)), '普通成员字段授权不完整');
}
