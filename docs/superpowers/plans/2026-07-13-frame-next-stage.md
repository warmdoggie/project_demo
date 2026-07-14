# FRAME 后期实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将当前 Alpha 版本推进到可审计、可恢复、可小范围试用的单机内部系统。

**Architecture:** 保持 Express + service + repository 的现有边界。优先补 Provider 可靠性、持久化会话、备份与操作治理；Postgres、对象存储和队列只有在明确瓶颈出现后才评估。

**Tech Stack:** Node.js、Express、better-sqlite3、express-session、Multer、现有 Provider 适配层。

## 全局约束

- 不修改 `.env`、不提交密钥、SQLite 文件、上传文件或 session 数据。
- 每项业务改动必须保持 `npm run verify` 通过。
- 真实 Provider 测试每次只请求 1 张，使用非敏感素材并记录是否计费。
- 继续使用 `storageRepository`，业务 service 不直接访问具体数据库驱动。
- 不处理 `ui-redesign-industrial/`，除非用户明确恢复该方向。

---

### Task 1: Provider 结果与失败可追溯性

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/providers/openaiProvider.js`
- Modify: `server/providers/geminiProvider.js`
- Modify: `server/providers/apimartProvider.js`
- Modify: `server/scripts/verifyProviderContracts.js`
- Create: `server/scripts/verifyProviderPersistence.js`

**Interfaces:**
- Produces: 每个 generation job 的 `providerMetadata`，至少含 `provider`、`model`、`elapsedMs`、`outputCount`、`failureCategory`。
- Consumes: Provider 返回的 `{ outputs }` 内部契约。

- [ ] 写一个失败测试：Provider 抛出超时错误后，job 状态为 `failed`、任务状态为 `generation_failed`、审计记录含脱敏失败分类。
- [ ] 运行 `node server/scripts/verifyProviderPersistence.js`，预期初次失败。
- [ ] 在生成 service 中新增错误分类函数，仅映射 `configuration`、`authentication`、`validation`、`rate_limit`、`timeout`、`upstream`、`download`、`unknown`。
- [ ] 写入 `providerMetadata`，不保存 Authorization、API Key、完整请求体或 base64 图片。
- [ ] 再次运行脚本，预期输出 `{ "ok": true }`。
- [ ] 运行 `npm run verify`。
- [ ] 提交：`git commit -m "feat: persist generation provider outcomes"`。

### Task 2: 重复提交与并发保护

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/routes/generationJobs.js`
- Modify: `server/scripts/verifyPhase4.js`

**Interfaces:**
- Produces: 同一用户/任务/输入在短窗口内的重复请求返回已有运行 job 或 `409 DUPLICATE_GENERATION`。
- Consumes: `taskId`、当前用户 ID、规范化后的 prompt、资产 ID 与 modelConfig。

- [ ] 写测试：相同输入连续发起两次生成，只创建一个运行 job。
- [ ] 运行 `npm run verify:phase4`，预期初次失败。
- [ ] 生成规范化请求指纹；仅在 job 为 `pending` 或 `running` 时阻止重复。
- [ ] 为重复请求返回稳定错误码或现有 job，不影响已完成的再次生成。
- [ ] 运行 `npm run verify:phase4` 和 `npm run verify`，预期通过。
- [ ] 提交：`git commit -m "feat: prevent duplicate generation jobs"`。

### Task 3: 持久化会话与入口限流

**Files:**
- Create: `server/repositories/sessionRepository.js`
- Modify: `server/index.js`
- Modify: `server/routes/auth.js`
- Modify: `server/routes/generationJobs.js`
- Create: `server/middleware/rateLimit.js`
- Create: `server/scripts/verifySecurityBaseline.js`
- Modify: `package.json`

**Interfaces:**
- Produces: 可存储在 SQLite 的 Session Store 和 `429 RATE_LIMITED` 错误响应。
- Consumes: `SESSION_SECRET`、用户 ID 和 IP（在可信代理配置完成后）。

- [ ] 写 HTTP 测试：登录成功后重启隔离服务，Session 行为符合定义；连续超额登录/生成请求收到 429。
- [ ] 选择一个兼容 `express-session` 的 SQLite store，固定版本并更新 lockfile。
- [ ] 实现会话表初始化和 TTL 清理，不把 session 写入 JSON driver。
- [ ] 对登录与生成路由使用独立阈值，不对健康检查和静态资源限流。
- [ ] 运行新脚本、`npm run verify:http` 和 `npm run verify`。
- [ ] 提交：`git commit -m "feat: persist sessions and rate limit sensitive routes"`。

### Task 4: 备份恢复与运维手册

**Files:**
- Create: `server/scripts/backupLocalState.js`
- Create: `server/scripts/restoreLocalState.js`
- Create: `OPERATIONS_RUNBOOK.md`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- Produces: 包含 SQLite、uploads 清单和元数据的时间戳备份目录；恢复前校验 manifest。
- Consumes: `STORAGE_DIR` 和显式 `BACKUP_DIR`，不读取 `.env` 中的密钥值。

- [ ] 写隔离目录测试：创建任务、素材、版本和审核后备份，清空隔离目录，再恢复并读取同一数据。
- [ ] 备份脚本拒绝覆盖非空目标目录；恢复脚本拒绝缺少 manifest 的目录。
- [ ] 在运维手册记录备份频率、保留期、恢复演练、升级和回滚步骤。
- [ ] 运行备份恢复测试与 `npm run verify`。
- [ ] 提交：`git commit -m "feat: add local state backup and recovery"`。

### Task 5: 内部试用验收

**Files:**
- Create: `PILOT_ACCEPTANCE.md`
- Modify: `PROJECT_ROADMAP.md`
- Modify: `PROVIDER_INTEGRATION_RUNBOOK.md`

**Interfaces:**
- Produces: 可勾选的角色、上传、生成、失败、恢复和审计验收记录。

- [ ] 编写四角色权限矩阵和未登录写入拒绝检查。
- [ ] 编写一次无参考图、一次参考图和一次可控失败的 Provider 验收记录模板。
- [ ] 记录备份恢复演练结果和已知部署阻断项。
- [ ] 仅在所有离线门禁通过后运行 `npm run smoke:provider-live`；记录是否产生费用与脱敏结果。
- [ ] 更新路线图的阶段状态并提交：`git commit -m "docs: add internal pilot acceptance checklist"`。

## 自检

- 范围覆盖：Provider、并发、Session、安全、备份、试用验收均有独立任务。
- 占位符扫描：计划不使用 TODO/TBD；每项含明确文件、接口与验证命令。
- 依赖顺序：Task 1–2 先保证生成闭环，Task 3–4 解决试用可靠性，Task 5 执行验收。

## 执行交接

先执行 Task 1。完成后按任务顺序继续，每个 Task 通过验证和独立提交后再进入下一项。
