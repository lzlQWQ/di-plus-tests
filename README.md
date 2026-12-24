# di-plus-tests

Playwright + TypeScript Web 场景测试工程，使用 Node.js 22。

## 初始化检查

```powershell
npm install
npx playwright install
npm run typecheck
npm run test:list
npm run test:smoke
```

初始化已生成本地 .env；后续安装使用 npm ci 和锁文件。框架自检在 tests/basic/框架自检/，使用本地页面，不证明业务系统通过。

## 场景执行

默认场景为 tests/di-plus-admin/示例场景/，脚本及配置在 e2e/，auth.setup.ts 在场景根。

```powershell
npm run test:app
npm run test:app -- --grep "E2E-001"
```

默认后台无头。明确需要展示或调试时使用 test:headed、test:ui 或 test:debug；认证及重试继承显示方式。

新增场景创建自己的轻量配置，调用 playwright.shared.ts 的 defineWebScenario，并在 package.json 添加直接指定该配置的 npm 命令。默认根配置只收集本场景，API 与 E2E 不混收。CI 保留禁止 only、两次重试和单 worker。

## 认证与业务

.env 使用真实 BASE_URL、APP_PATH 和页面特有 APP_READY_SELECTOR。启用 AUTH_ENABLED 后，依据实际系统完善登录、租户、验证码或 SSO，并配置仅登录成功后可见的成功标记。凭据使用工程安全来源。

认证成功后状态保存到本轮场景 temp/attempt-XX/auth.json，业务项目读取同一路径。跨浏览器会话不兼容时分别适配认证；sessionStorage 不能假定由 storageState 保存。业务断言验证最终结果，模板或跳过不算通过。

## 结果与临时文件

场景 temp/ 保存原生 JSON、必要日志、登录态及临时样本，关闭 HTML、截图、视频和 trace。执行代理为各轮设置 TEST_RUN_DIR，依据真实输出更新 e2e/测试结果.md，记录前置、实际入参、结果、异常和复验，核对后删除整个 temp/。

默认保留业务数据，其关键编号写入结果。代码及 test-cases.md 可提交，temp/ 和测试结果.md 默认忽略。
