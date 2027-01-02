import { test, expect } from '@playwright/test';
import { runAllocationContractTests } from './annual-allocation-run';
import { allocationProfile } from './annual-allocation-profile';

test('ALCHECK-208 设计师分配验收脚本自检，离线验证阶段、版本、回执与工作簿身份', async () => {
  const result = await runAllocationContractTests();
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'allocation-contract', ...result }));
  expect(result).toEqual({ offline: true, stages: 14, actions: 12, refused: 166 });
});

test('ALCHECK-208 撤销导入不应影响分配行的手工编辑范围', () => {
  const code = 'ext_8607230000000123';
  const before = allocationProfile('base', '');
  const full = allocationProfile('editable', code);
  const revoked = allocationProfile('revoked', code);
  expect(full).toEqual({
    ...before,
    fields: { ...before.fields, ['annualAllocation.' + code]: { canView: true, canEdit: true } },
  });
  expect(full.commands).toContain('annual:allocation:import');
  expect(revoked).toEqual({
    ...full,
    commands: full.commands.filter(item => item !== 'annual:allocation:import'),
  });
  expect(revoked.commands).toContain('annual:allocation:update');
  expect(revoked.ranges).toEqual([1, 101, 1098, 1099].map(dataScopeType => ({
    dataScopeType, viewType: dataScopeType === 101 ? 1 : 0, departmentIds: [],
  })));
  expect(allocationProfile('restored', code)).toEqual(full);
  expect(allocationProfile('empty', '')).toEqual({ commands: [], ranges: [], fields: {} });
  expect(() => allocationProfile('editable', code + '_new')).toThrow();
});
