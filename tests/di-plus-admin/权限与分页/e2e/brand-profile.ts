import type { FieldMap } from './axis-boundary';

export const brandStages = [
  'seed', 'full', 'selfScope', 'noName', 'noDirectory', 'editDraft', 'empBDisabled', 'restored',
  'preview', 'previewRevoke', 'clear', 'disable',
] as const;
export type BrandStage = typeof brandStages[number];
export function isBrandStage(stage: string): stage is BrandStage {
  return brandStages.some(key => key === stage);
}

type Departments = { deptA: string; deptB: string };
type Permissions = { fields: FieldMap; ids: string[]; leaves: Record<string, string> };
type Range = { dataScopeType: number; viewType: number; departmentIds: string[] };

function validId(id: string) {
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

// 只比对会话菜单和字段时可不传部门。写入范围必须提供两个独立的部门主键。
export function brandGrants(stage: BrandStage, code: string): Permissions;
export function brandGrants(stage: BrandStage, code: string, ids: Departments): Permissions & { ranges: Range[] };
export function brandGrants(stage: BrandStage, code: string, ids?: Departments) {
  if (!isBrandStage(stage) || typeof code !== 'string' || !code.startsWith('ext_') || !validId(code.slice(4))) {
    throw Error('品牌核对阶段或人员多选字段编码无效');
  }
  const view = { canView: true, canEdit: false };
  const edit = { canView: true, canEdit: true };
  const seed = stage === 'seed';
  const disable = stage === 'disable';
  const update = stage === 'editDraft' || stage === 'clear';
  const field = 'productBrand.' + code;
  const fields: FieldMap = {
    'productBrand.code': seed ? edit : view,
    'productBrand.name': seed ? edit : view,
  };
  const parents = ['563', '520', '532'];
  const leaves: Record<string, string> = { 'product:brand:query': '533' };
  if (disable) {
    fields['productBrand.disabledFlag'] = edit;
    leaves['product:brand:disabled'] = '537';
  } else {
    fields[field] = update ? edit : view;
    if (stage !== 'noName') fields['systemUser.realName'] = view;
    if (stage !== 'noDirectory' && stage !== 'previewRevoke') {
      parents.push('1', '4');
      leaves['system:user:query'] = '107';
    }
    if (seed) {
      fields[field + '_new'] = edit;
      leaves['product:brand:add'] = '534';
    }
    if (update) leaves['product:brand:update'] = '535';
    if (!seed && stage !== 'clear') {
      parents.push('553');
      fields['productItem.brands'] = view;
      leaves['product:item:query'] = '554';
      leaves['product:item:queryFormalItem'] = '5445';
    }
    // 文件预览打开时只撤员工查询，导出、实名以及原范围保持不变。
    if (stage === 'full' || stage === 'selfScope' || stage === 'preview' || stage === 'previewRevoke') {
      leaves['product:brand:export'] = '1306';
    }
  }
  const permissions = { fields, leaves, ids: [...parents, ...Object.values(leaves)].sort() };
  if (ids === undefined) return permissions;
  const { deptA, deptB } = ids;
  if (!validId(deptA) || !validId(deptB) || deptA === deptB) throw Error('品牌核对的甲乙部门主键无效或重复');
  const departmentIds = stage === 'selfScope' || stage === 'editDraft' ? [deptA]
    : [deptA, deptB].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
  return { ...permissions, ranges: [
    { dataScopeType: 1, viewType: 3, departmentIds },
    { dataScopeType: 103, viewType: 0, departmentIds: [] },
  ] };
}
