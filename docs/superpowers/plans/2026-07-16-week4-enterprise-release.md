# 第四周：企业加固、容量验证与交付 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成人工终审、安全、Session、日志、监控、备份恢复和容量验证，形成可部署的企业单机 Release Candidate。

**Architecture:** 人工审核是交付终态唯一入口；安全和可观测能力通过 Express 中间件统一实现；备份工具以 SQLite 快照、上传目录和脱敏配置清单为单位；容量测试默认 mock，真实试产单独授权。

**Tech Stack:** Express、better-sqlite3、持久 Session Store、结构化 JSON 日志、PowerShell/Node 运维脚本。

## Global Constraints

- 自动质检通过不等于交付，必须人工确认。
- 生产环境必须 HTTPS、强密钥、鉴权、来源限制和持久 Session。
- 备份和负载测试使用隔离目录，不污染运行数据。
- 真实模型试产必须逐级且当轮授权。
- 未达到发布门槛时只能报告真实阻断，不得标记完成。

---

### Task 16（D16）：人工终审与局部返修

**Files:**
- Create: `server/services/suiteReviewService.js`
- Create: `server/routes/suiteReviews.js`
- Modify: `server/index.js`
- Modify: `suitePlanningWorkspace.js`
- Create: `server/scripts/verifySuiteReviews.js`
- Modify: `package.json`

**Interfaces:**
- `approveWorkItem(id, actorId)`、`rejectWorkItem(id, { reasonCode, note }, actorId)`、`requestQualityRevision(id, actorId)`。
- Reason codes: `product_shape`, `logo_text`, `sku_color`, `specification`, `composition`, `artifact`, `other`。

- [ ] **Step 1: 写失败测试**

```js
await expectReject(() => approveWorkItem(uncheckedId, reviewer), "Quality check is required");
const rejected = await rejectWorkItem(reviewableId, { reasonCode:"sku_color" }, reviewer);
expect(rejected.state === "retryable", "Rejected item can be revised");
expect(sibling.state === "approved", "Sibling result remains unchanged");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifySuiteReviews.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现审核服务和界面**

仅 admin/reviewer 可最终通过；designer 可提出返修但不能批准。退回原因写审计并生成新的 promptVersion correctionHints，只为当前 item 创建下一次 work item。

- [ ] **Step 4: 验证**

Run: `npm run verify:suite-reviews && npm run verify`
Expected: 质检前不能通过；退回只影响单图；通过后成为不可变交付版本。

- [ ] **Step 5: 提交**

```bash
git add package.json suitePlanningWorkspace.js server/index.js server/routes/suiteReviews.js server/services/suiteReviewService.js server/scripts/verifySuiteReviews.js
git commit -m "feat: add human suite review gate"
```

### Task 17（D17）：持久 Session 与 HTTP 安全

**Files:**
- Create: `server/services/sqliteSessionStore.js`
- Create: `server/middleware/security.js`
- Modify: `server/index.js`
- Modify: `app.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Session Store implements `get`, `set`, `destroy`, `touch` for express-session。
- Security middleware produces request rate limits by login/user/IP and validates same-origin CSRF token on state-changing cookie-auth requests；前端 `apiRequest` 自动读取并发送 Session CSRF token。

- [ ] **Step 1: 写安全失败测试**

```js
expect(restartedSession.status === 200, "Session survives restart");
expect(missingCsrf.status === 403, "Cookie writes require CSRF token");
expect(rateLimited.status === 429, "Repeated login attempts are limited");
expect(response.headers.get("x-content-type-options") === "nosniff", "Security headers exist");
```

- [ ] **Step 2: 验证失败**

Run: `npm run verify:http`
Expected: FAIL，内存 Session 或安全响应头不满足断言。

- [ ] **Step 3: 实现安全边界**

Session 写入独立 SQLite `sessions` 表；生产 Cookie 为 httpOnly/secure/sameSite=strict；登录、上传和生成分别限流；CSRF token 绑定 Session；生产配置缺项拒绝启动。

- [ ] **Step 4: 验证**

Run: `npm run verify:http && npm run verify:config && npm run verify`
Expected: 重启 Session、CSRF、限流、安全头和原有鉴权全部通过。

- [ ] **Step 5: 提交**

```bash
git add .env.example app.js server/index.js server/config/validateRuntimeConfig.js server/middleware/security.js server/services/sqliteSessionStore.js server/scripts/verifyHttpApi.js
git commit -m "feat: harden enterprise http sessions"
```

### Task 18（D18）：结构化日志、健康与管理指标

**Files:**
- Create: `server/middleware/requestContext.js`
- Create: `server/services/logger.js`
- Create: `server/services/metricsService.js`
- Create: `server/routes/adminMetrics.js`
- Modify: `server/routes/health.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyOperations.js`
- Modify: `package.json`

**Interfaces:**
- Log fields: `timestamp, level, requestId, actorId, taskId, suitePlanId, workItemId, provider, model, stage, category, elapsedMs`。
- Endpoints: `GET /api/health/live`, `GET /api/health/ready`, `GET /api/admin/metrics`。

- [ ] **Step 1: 写运维失败测试**

```js
expect(live.data.status === "ok", "Process is live");
expect(ready.data.checks.database === "ok", "Database readiness is explicit");
expect(metrics.data.queue.queued >= 0, "Queue depth is visible");
expect(!JSON.stringify(logs).includes("Bearer "), "Logs redact authorization");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyOperations.js`
Expected: FAIL with missing routes/modules。

- [ ] **Step 3: 实现可观测能力**

每个请求生成/透传 requestId；错误响应返回 requestId；ready 检查数据库、上传目录和 Worker 心跳，不调用付费 Provider；指标按状态、失败类别和 Provider 聚合。

- [ ] **Step 4: 验证**

Run: `npm run verify:operations && npm run verify:http && npm run verify`
Expected: 管理员可看积压和失败，非管理员 403，日志脱敏。

- [ ] **Step 5: 提交**

```bash
git add package.json server/index.js server/middleware/requestContext.js server/routes/adminMetrics.js server/routes/health.js server/services/logger.js server/services/metricsService.js server/scripts/verifyOperations.js
git commit -m "feat: expose safe operational diagnostics"
```

### Task 19（D19）：备份恢复与 500 槽位负载

**Files:**
- Create: `server/scripts/backupLocalDeployment.js`
- Create: `server/scripts/restoreLocalDeployment.js`
- Create: `server/scripts/verifyBackupRestore.js`
- Create: `server/scripts/loadSuiteCapacity.js`
- Modify: `package.json`
- Create: `docs/operations/BACKUP_AND_RESTORE.md`

**Interfaces:**
- `npm run ops:backup -- --output <dir>` 生成 SQLite 在线备份、uploads 清单、文件校验和与脱敏配置键清单。
- `npm run ops:restore -- --backup <dir> --target <isolated-dir>` 只允许恢复到显式目标目录。
- `npm run load:suite -- --sets 50 --slots 10 --provider mock --rounds 3`。

- [ ] **Step 1: 写备份恢复失败测试**

```js
expect(restored.tasks.length === source.tasks.length, "Tasks restore exactly");
expect(restored.imageWorkItems.length === source.imageWorkItems.length, "Work items restore exactly");
expect(restoredChecksums.every((x) => x.matches), "Upload checksums match");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyBackupRestore.js`
Expected: FAIL with missing backup script。

- [ ] **Step 3: 实现安全脚本和负载器**

备份使用 SQLite backup API，不复制打开中的 WAL 文件组合；恢复拒绝当前运行目录和非空目标。负载器只允许 `provider=mock`，记录入库率、终态数、重复数、p50/p95 耗时和峰值积压。

- [ ] **Step 4: 验证和压测**

Run: `npm run verify:backup && npm run load:suite -- --sets 50 --slots 10 --provider mock --rounds 3`
Expected: 隔离恢复数据一致；三轮各 500 槽位、零丢失、零重复、零静默卡死。

- [ ] **Step 5: 提交**

```bash
git add package.json docs/operations/BACKUP_AND_RESTORE.md server/scripts/backupLocalDeployment.js server/scripts/restoreLocalDeployment.js server/scripts/verifyBackupRestore.js server/scripts/loadSuiteCapacity.js
git commit -m "feat: verify backup and suite capacity"
```

### Task 20（D20–08/14）：并发模拟、部署和候选发布

**Files:**
- Create: `server/scripts/verifyConcurrentUsers.js`
- Create: `docs/operations/DEPLOYMENT.md`
- Create: `docs/operations/UPGRADE_ROLLBACK.md`
- Create: `docs/operations/INCIDENT_RUNBOOK.md`
- Create: `docs/operations/RELEASE_CHECKLIST.md`
- Create: `docs/operations/RELEASE_REPORT.md`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- `npm run verify:concurrency -- --users 20 --provider mock`。
- Release report records commit, config readiness, test gates, capacity, real-call authorization, provider/model, elapsed time, success rate, quality rate, cost and blockers。

- [ ] **Step 1: 写并发与发布检查**

```js
expect(result.users === 20, "Twenty simulated users ran");
expect(result.lostTasks === 0, "No task is lost");
expect(result.duplicateResults === 0, "No result is duplicated");
expect(result.stuckTasks === 0, "No task remains stuck");
```

- [ ] **Step 2: 运行并定位瓶颈**

Run: `npm run verify:concurrency -- --users 20 --provider mock`
Expected: 首次结果用于确定 SQLite、Worker 或 HTTP 瓶颈；任何失败写入每日进度并修复后重跑。

- [ ] **Step 3: 完成运维文档和发布门禁**

文档必须给出生产环境变量、HTTPS 反代、启动/停止、备份、恢复、升级、回滚、磁盘满、任务积压、Provider 失败和管理员重置步骤；Release Checklist 逐项引用测试证据。

- [ ] **Step 4: 最终验证与受控真实试产**

Run offline: `npm run verify && npm run verify:concurrency -- --users 20 --provider mock`
Expected: 全部门禁通过。真实试产只有在当轮明确授权后依次执行 5→10→25→50 套；任一级未达门槛即停止升级并记录报告。

- [ ] **Step 5: 提交候选版本**

```bash
git add README.md package.json docs/operations server/scripts/verifyConcurrentUsers.js
git commit -m "docs: prepare enterprise single-server release"
```

最终状态只能是以下之一：

- `release_candidate`：离线、并发、备份和安全门禁通过，真实试产仍待授权。
- `internal_release`：逐级真实试产达到设计指标。
- `blocked`：存在任务丢失、重复计费、产品保真绕过或无法恢复等发布阻断项。
