# 产品基础与款工艺路线端到端测试用例

- 测试维度：e2e
- 被测工程、场景、环境及账号角色：`di-plus-admin` / 产品基础与款工艺路线（5 个页面 + 款号详情嵌入页签：套装部位档案、工艺说明、尺寸部位档案、款工艺路线、物料超数控制）/ 本地联调环境 `BASE_URL`（见 `di-plus-tests/.env`）/ 配置测试账号（具备全部 5 个新页面菜单入口与 51 项操作权限及对应字段查看与修改权限）。
- 原始目标、解析对象、纳入与排除范围：
  - 纳入：
    1. 套装部位档案（`/business/product/suit-part/list`）：名称必填前端拦截、自动生成 `SP` 编码、多语种详情编辑与变更记录、编码/名称精准筛选、重复编码后端拦截与空闲删除；
    2. 工艺说明（`/business/product/craft/list`）：分类与主档必填校验、多级分类树新建（自动 `CF` 编码）、工艺说明建档（自动 `CR` 编码与纯文本描述）、分类筛选隔离、详情改写与变更记录、含子分类/含工艺分类删除拦截与空闲删除；
    3. 尺寸部位档案（`/business/product/size-part/list`）：分类新建（自动 `ZC` 编码）并绑定既有尺码组、动态尺码矩阵表头渲染、基准尺码与跳码自动「生成尺寸」、矩阵批量保存（自动 `ZP` 编码）、行内启停、矩阵标记待删随保存提交及汇总分页筛选；
    4. 款工艺路线（`/business/product/item-route/list` + 款号详情「款工艺路线」页签）：多选外发工序批量加行、花型/备注/单价维护、整款保存、单级审核锁定与撤消审核、变更记录、勾选删除随保存提交、跨款追加复制及款号详情嵌入页签联动；
    5. 物料超数控制（`/business/material/overage-control/list`）：「供应商 × 按物料」全物料兜底行批量保存、同维度区间重叠拦截、审核锁定与撤消审核、变更记录、独立删除，以及控制主体（供应商/物料）、物料维度（按物料/按物料分类）、审核状态切换。
  - 排除：Excel 二进制导入导出文件解析、受保护私有文件二进制上传与无权账号直链探测（需独立多账号与文件夹具）、MySQL 8 双事务并发锁测试（由后端 `MaterialOverageControlConcurrencyIT` 覆盖）。
- 规则依据：
  - 需求与技术方案：`docs/requirements/261224-产品基础与款工艺路线/{business-rules,technical-design,plan}.md`；
  - 实页核验（2026-12-24 后台无头 Chromium 核验）：5 个目标页面菜单与 51 项操作权限齐全，全部初始化接口返回 `HTTP 200 / code: 0`，控制台与页面错误均为 `0`；既有前置基础数据可用（尺码组 2 组含 8 尺码、款号 3 款、启用外发工序 4 条、供应商 9 家）。
- 核验摘要：
  - 套装部位档案：`GET /admin/product/suit-part/page`、`POST/PUT/DELETE /admin/product/suit-part`、`GET /admin/product/suit-part/{id}/logs`；表单名称必填，留空编码自动发 `SP` 码；
  - 工艺说明：左侧 `.product-craft-sider` 维护多级分类树（`/admin/product/craft-category/*`），右侧 `.product-craft-main` 维护工艺说明（`/admin/product/craft/*`）；留空编码分别发 `CF` / `CR` 码；
  - 尺寸部位档案：左侧 `.product-size-part-sider` 维护分类并绑定尺码组（`/admin/product/size-part-category/*`，留空发 `ZC` 码），右侧未选分类展示汇总分页（`/admin/product/size-part/page`），选中具体分类切换 `.size-part-matrix` 动态尺码矩阵，支持「生成尺寸」及 `PUT /admin/product/size-part/batch`、`PUT /admin/product/size-part/status`；
  - 款工艺路线：左侧 `.item-route-left` 款号分页（`/admin/product/item-route/items/page`），右侧 `.item-route-right` 复用 `ItemRoutePanel`（`GET/PUT /admin/product/item-route`、`PUT /admin/product/item-route/{audit,unaudit}`、`POST /admin/product/item-route/copy`、`GET /admin/product/item-route/{id}/logs`）；款号详情 `/business/product/item/list` 内嵌「款工艺路线」页签；
  - 物料超数控制：顶部 `.overage-dimension-bar` 切换控制主体/物料维度/审核状态，左侧 `.overage-left` 供应商分页（`/admin/material/overage-control/suppliers/page`），右侧 `.overage-main` 行内维护（`GET /admin/material/overage-control/page`、`PUT /admin/material/overage-control/{batch,audit,unaudit}`、`DELETE /admin/material/overage-control`、`GET /admin/material/overage-control/{id}/logs`）。
- 脚本与命令：
  - 配置文件：`playwright.config.ts`
  - 认证前置：`../auth.setup.ts`
  - 测试脚本：`product-archive-route-control.spec.ts`
  - 运行命令：`npm run test:product-archive`（或单浏览器/定向用例 `npm run test:product-archive -- --grep "E2E-SP-01"`）

## 用例

### E2E-SP-01 套装部位名称必填前端拦截
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/suit-part/list`。
- 关键输入：新建面板不填名称直接点击「保存」。
- 操作步骤：点击「新建」→ 等待表单渲染 → 点击「保存」。
- 明确预期及规则依据：表单出现名称必填校验提示，`POST /admin/product/suit-part` 请求次数为 `0`，面板保持打开。
- 数据准备、隔离和依赖：无业务写入。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-SP-01 套装部位名称必填前端拦截`。

### E2E-SP-02 套装部位自动编码、详情改写与变更记录、筛选、重复编码拦截与空闲删除
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/suit-part/list`。
- 关键输入：自动编号样本（自然名称如「经典平驳领上衣」、英文名、备注）；两条带隔离编码前缀的手工编码样本 A（保留）与 B（用于筛选与空闲删除）；重复编码负向提交（复用 A 的编码）。
- 操作步骤：自动编号新建并断言 `^SP.+` → 打开详情改名改备注保存并切至「变更记录」查日志 → 新建 A 与 B → 按编码前缀查命中 2 条、按 A 名称查命中 1 条、按不存在名称查命中 0 条 → 提交 A 同编码断言后端返回非 `0` 拦截且列表数不变 → 选中 B 执行「删除」并按 B 编码回查 `total = 0`。
- 明确预期及规则依据：自动编码、编辑持久化、日志记录、查询阳/阴集合、重复编码拦截与空闲删除全部生效。
- 数据准备、隔离和依赖：每轮生成独立随机编码前缀，保留自动编码样本与 A，仅删除 B。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-SP-02 套装部位自动编码、详情编辑、筛选、重复编码拦截与空闲删除`。

### E2E-CR-01 工艺说明分类与主档必填校验
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/craft/list`。
- 关键输入：左侧分类新建不填名称点保存；右侧工艺说明新建不选分类且不填名称点保存。
- 操作步骤：点击左侧「新建」→ 点「保存」断言 `POST /admin/product/craft-category` 0 次并关闭 → 点击右侧「新建」→ 点「保存」断言 `POST /admin/product/craft` 0 次。
- 明确预期及规则依据：两端均由前端校验拦截，不发送创建请求。
- 数据准备、隔离和依赖：无业务写入。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-CR-01 工艺说明分类与主档必填校验`。

### E2E-CR-02 工艺说明多级分类树、建档改写、分类隔离、非空分类删拦与空闲删除
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/craft/list`。
- 关键输入：父分类「针织车缝工艺」（自动 `CF` 码）、子分类「领口包边工艺」、同级空白分类「待删临时分类」、子分类下工艺说明 1（自动 `CR` 码，保留）与临时工艺说明 2（空闲删除）。
- 操作步骤：新建父分类并选中 → 点「加下级」新建子分类 → 选中子分类右侧新建工艺说明 1（含纯文本描述与备注）并打开详情修改描述查看「变更记录」→ 新建同级空白分类验证分类过滤隔离（空白分类下 0 条、子分类下命中工艺说明 1）→ 尝试删除已有工艺的子分类与已有下级的父分类，断言后端均返回非 `0` 业务码拒绝 → 在子分类下新建临时工艺说明 2 并删除回查消失，再删除空白分类断言 `DELETE /admin/product/craft-category` 成功。
- 明确预期及规则依据：树形父子归属、自动编码、分类筛选隔离、非空保护拦截与空闲删除均符合业务规则。
- 数据准备、隔离和依赖：每轮独立随机后缀隔离，保留父/子分类及工艺说明 1，删除临时工艺说明 2 与空白分类。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-CR-02 工艺说明多级分类树、建档改写、分类隔离、非空分类删拦与空闲删除`。

### E2E-ZP-01 尺寸部位分类绑定尺码组、动态尺码矩阵生成尺寸保存、启停、矩阵删除与汇总筛选
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/size-part/list`，依赖既有启用尺码组（至少含 3 个尺码）。
- 关键输入：尺寸部位分类「上装基础尺寸」（自动 `ZC` 码，绑定尺码组 `成人通用码`）；基准尺码选第 2 尺码（如 `M`）；部位行 1「后中衣长」（基准值 `68`、跳码 `2`、生成其余尺码值，保留）与部位行 2「临时肩宽」（启停后矩阵标记待删随保存提交删除）。
- 操作步骤：左侧新建分类并绑定尺码组 → 选中该分类进入动态尺码矩阵，断言表头渲染出尺码列 → 选择基准尺码 → 新增行 1 填名称/跳码/基准尺码值，点「生成尺寸」验证两侧尺码框自动填值 → 新增行 2 填名称 → 点「保存」断言 `POST /admin/product/size-part/batch-save` 返回 `code: 0` 且两行均分配 `^ZP.+` 编码 → 选中行 2 依次点「停用」与「启用」断言状态持久化 → 选中行 2 点「删除」断言标记「待删」，再点「保存」断言矩阵原子提交删除行 2 → 点左侧「全部」回汇总列表，按行 1 编码筛选断言精确命中 1 条。
- 明确预期及规则依据：尺码组动态列渲染、跳码推算、整分类原子保存、启停切换、矩阵双删除语义及汇总分页一致。
- 数据准备、隔离和依赖：每轮独立新建分类，保留分类与行 1，删除行 2。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-ZP-01 尺寸部位分类绑定尺码组、动态尺码矩阵生成尺寸保存、启停、矩阵删除与汇总筛选`。

### E2E-RT-01 款工艺路线多选新增、整款保存、审核锁定与撤审、变更记录及独立删除
- 账号角色与前置：已登录测试账号，进入 `/#/business/product/item-route/list`，自动选取左侧第一款未审核款号（及既有启用外发工序）。
- 关键输入：路线行 1（唯一隔离花型编码、自然花型名如「双针拷边车花」、备注，保留）；路线行 2（临时花型编码，验证独立删除）。
- 操作步骤：选中未审核款号 → 点「新增」在多选弹窗勾选 1 条启用外发工序加入 → 填花型编码、花型名称与备注，点「保存」断言 `PUT /admin/product/item-route` 返回 `code: 0` → 点「审核」断言返回 `code: 0` 且展示「已审核」并禁用「新增/保存/删除/复制工艺」→ 点「撤消审核」恢复「未审核」→ 点「变更记录」断言 `GET /admin/product/item-route/{id}/logs` 返回日志 → 再新增临时行 2 保存，随后勾选临时行 2 点「删除」并「保存」断言独立删除生效且行 1 仍保留。
- 明确预期及规则依据：整款原子保存、单级审核锁定与撤审恢复、日志记录及删除随保存生效。
- 数据准备、隔离和依赖：使用唯一花型编码隔离不同轮次与浏览器，审核后必撤审恢复未审核态以便后续用例与重跑。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-RT-01 款工艺路线多选新增、整款保存、审核锁定与撤审、变更记录及独立删除`。

### E2E-RT-02 款工艺路线跨款追加复制与款号详情「款工艺路线」嵌入页签联动
- 账号角色与前置：已登录测试账号，系统存在至少 2 款未审核款号且源款号已有路线（由前置或自动准备保证）。
- 关键输入：源款号编码、目标款号（另一款未审核款号）、复制方式「追加」。
- 操作步骤：在 `/#/business/product/item-route/list` 选中目标款号 → 点「复制工艺」检索并勾选源款号，执行「追加」复制（`POST /admin/product/item-route/copy` 返回 `code: 0`；若同键冲突则先加一条带本轮唯一花型编码的源行再复制或按目标款最新状态核对）→ 跳转 `/#/business/product/item/list`，按目标款号编码查询并打开详情 → 切至「款工艺路线」页签，断言加载出目标款号的工艺路线并包含刚刚复制的花型编码。
- 明确预期及规则依据：跨款复制落库且款号详情嵌入页签与独立页数据完全一致。
- 数据准备、隔离和依赖：使用本轮独立花型编码，目标款号保持未审核态，路线保留。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-RT-02 款工艺路线跨款追加复制与款号详情「款工艺路线」嵌入页签联动`。

### E2E-MC-01 物料超数控制批量保存、区间重叠拦截、审核撤审、变更记录与独立删除
- 账号角色与前置：已登录测试账号，进入 `/#/business/material/overage-control/list`（默认「供应商 × 按物料」），左侧存在启用供应商。
- 关键输入：选中第一家供应商；随机高位隔离区间基数 `B`（如 `150000`–`899000` 内整千数）：规则 1 全物料兜底行 `(B, B+100]`、单据类别选第一项可用类别、按百分比 `5`（保留）；重叠反例 `(B+50, B+150]` 同类别（验证拦截）；临时规则 2 `(B+200, B+300]`（保存后独立删除）。
- 操作步骤：点「新增行」录入规则 1 并点「保存」断言 `POST /admin/material/overage-control/batch-save` 返回 `code: 0` → 再点「新增行」录入重叠反例点「保存」断言校验拦截且未发出成功写入，移除非法行 → 勾选规则 1 依次执行「审核」（断言变「已审核」且输入禁用）→「撤消审核」（断言恢复「待审核」）→ 点「变更记录」断言查到审计日志 → 新增并保存不重叠临时规则 2，再勾选规则 2 点「删除」确认断言 `DELETE /admin/material/overage-control` 返回 `code: 0` 且回查消失。
- 明确预期及规则依据：左开右闭区间重叠拦截生效、批量保存/审核/撤审/独立删除及变更记录闭环正常。
- 数据准备、隔离和依赖：采用高位随机区间段隔离历次运行与多浏览器，保留规则 1，删除临时规则 2。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-MC-01 物料超数控制批量保存、区间重叠拦截、审核撤审、变更记录与独立删除`。

### E2E-MC-02 物料超数控制控制主体、物料维度与审核状态切换
- 账号角色与前置：已登录测试账号，进入 `/#/business/material/overage-control/list`。
- 关键输入：依次切换控制主体「物料」→ 物料维度「按物料分类」→ 控制主体「供应商」+ 物料维度「按物料」→ 审核状态「待审核」「已审核」「全部」。
- 操作步骤：点击顶部各单选按钮并等待对应 `GET /admin/material/overage-control/page` 返回。
- 明确预期及规则依据：每次切换接口均返回 `HTTP 200 / code: 0`；「物料」模式隐藏左侧供应商面板，「按物料分类」模式隐藏「新增行」按钮并展示分类与超数类型列，页面无控制台错误。
- 数据准备、隔离和依赖：纯只读切换验证，无业务写入。
- 脚本映射：`product-archive-route-control.spec.ts` / `E2E-MC-02 物料超数控制控制主体、物料维度与审核状态切换`。

## 数据与实现要点

- 完整样本与生成规则：业务名称全部使用自然中文纺织服装行业词组（如「经典平驳领上衣」「针织车缝工艺」「后中衣长」「双针拷边车花」），编码、花型编码和超数区间采用运行期 `randomBytes` / `randomInt` 隔离，确保跨浏览器与多次重跑零碰撞。
- 账号安全来源与准备：统一从 `di-plus-tests/.env` 加载 `BASE_URL`、`E2E_USERNAME`、`E2E_PASSWORD`，通过 `auth.setup.ts` 登录校验 5 页面菜单与 51 项权限后保存本轮 `auth.json` 至 `TEST_RUN_DIR`；不把凭据写入任何代码、日志或结果文档。
- 默认数据保留：业务创建数据默认保留，删除用例仅删除本用例专用临时记录，所有创建与删除的资源编号实时通过 `[TEST_CONTEXT]` 输出并汇总至 `测试结果.md`。
- 静态检查与执行：编写完成后先跑 `npm run typecheck` 与 `npx playwright test --config ... --list` 确认零语法/类型错误且收集范围准确，再由 `run-playwright-tests` 驱动正式执行。
