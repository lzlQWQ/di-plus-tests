/** @author lzl */
import path from 'node:path';
import { defineWebScenario } from '../../../../playwright.shared';

export default defineWebScenario(path.resolve(__dirname, '..'), { basic: true });
