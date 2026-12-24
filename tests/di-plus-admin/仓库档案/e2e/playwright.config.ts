/** @author lzl */
import path from 'node:path';
import { defineWebScenario } from '../../../../playwright.shared';

process.env.AUTH_ENABLED = 'true';
const config = defineWebScenario(path.resolve(__dirname, '..'));
if (!process.env.BASE_URL || !process.env.E2E_USERNAME || !process.env.E2E_PASSWORD) {
  throw new Error('请配置管理端地址与测试账号');
}
export default {
  ...config,
  workers: 1,
  timeout: 120000,
  use: { ...config.use, actionTimeout: 12000, navigationTimeout: 20000 },
};
