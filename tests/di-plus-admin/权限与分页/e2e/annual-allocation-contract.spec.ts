import { test, expect } from '@playwright/test';
import { runAllocationContractTests } from './annual-allocation-run';

test('ALCHECK-208 设计师分配验收脚本自检，离线验证阶段、版本、回执与工作簿身份', async () => {
  const result = await runAllocationContractTests();
  console.log('[TEST_CONTEXT]', JSON.stringify({ stepId: 'allocation-contract', ...result }));
  expect(result).toEqual({ offline: true, stages: 14, actions: 12, refused: 166 });
});
