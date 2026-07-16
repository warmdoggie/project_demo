# 第三周：持久任务、降级与质量检查 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将每张图片变成可恢复、可审计、可受控降级的持久任务，并建立自动质量检查与人工终审入口。

**Architecture:** `imageWorkItems` 保存执行状态，`generationAttempts` 保存每次 Provider 尝试。Worker 使用 SQLite 租约领取任务；重试策略只消费结构化错误，质量检查以独立记录输出分项结果。

**Tech Stack:** Node.js、better-sqlite3、现有 Provider adapters、Express、mock quality evaluator。

## Global Constraints

- 不允许仅以内存 Map 作为任务事实来源。
- 技术重试、质量返修和 Provider 切换分别计数。
- 配置、鉴权、余额和参数错误不得自动重试。
- 达到尝试或费用上限必须转人工处理。
- 产品保真失败不得进入 delivered 状态。

---

### Task 11（D11）：持久图片任务和尝试记录

**Files:**
- Create: `server/services/imageWorkItemState.js`
- Create: `server/services/imageWorkItemService.js`
- Create: `server/scripts/verifyImageWorkItems.js`
- Modify: `server/services/suiteExecutionService.js`
- Modify: `package.json`

**Interfaces:**
- Work item: `{ id, suitePlanId, suitePlanItemId, generationJobId, state, leaseOwner, leaseExpiresAt, attemptCount, qualityRevisionCount, activeAttemptId, nextRunAt, createdAt, updatedAt }`。
- State API: `createWorkItem`, `transitionWorkItem`, `listRunnableWorkItems`, `getWorkItemDetail`。

- [ ] **Step 1: 写状态失败测试**

```js
expect(canTransition("queued", "claimed"), "Queued can be claimed");
expect(!canTransition("approved", "running"), "Approved is terminal");
await expectReject(() => transitionWorkItem(id, "approved"), "Invalid transition");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyImageWorkItems.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现状态机**

合法路径固定为 queued→claimed→submitting→polling→downloading→quality_checking→awaiting_review→approved；任一执行态可进入 retryable 或 manual_action；cancelled/approved 为终态。

- [ ] **Step 4: 验证**

Run: `npm run verify:image-work-items && npm run verify`
Expected: 状态、非法跳转、审计和聚合进度通过。

- [ ] **Step 5: 提交**

```bash
git add package.json server/services/imageWorkItemState.js server/services/imageWorkItemService.js server/services/suiteExecutionService.js server/scripts/verifyImageWorkItems.js
git commit -m "feat: persist per-image work items"
```

### Task 12（D12）：Worker 租约、重启恢复和幂等

**Files:**
- Create: `server/workers/generationWorker.js`
- Modify: `server/index.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/scripts/verifyImageWorkItems.js`

**Interfaces:**
- Produces: `startGenerationWorker({ workerId, concurrency, pollIntervalMs, leaseMs })` → `{ stop(), drain() }`。
- Produces: `claimNextWorkItem(workerId, now, leaseMs)`、`renewLease(id, workerId)`、`recoverExpiredLeases(now)`。

- [ ] **Step 1: 写中断恢复测试**

```js
const claimed = await claimNextWorkItem("worker_a", now, 1000);
await recoverExpiredLeases(new Date(now.getTime() + 1001));
expect((await getWorkItemDetail(claimed.id)).state === "queued", "Expired lease returns to queue");
expect((await claimNextWorkItem("worker_b", later, 1000)).id === claimed.id, "Another worker can reclaim");
```

- [ ] **Step 2: 验证失败**

Run: `npm run verify:image-work-items`
Expected: FAIL，缺少租约函数。

- [ ] **Step 3: 实现 Worker**

Web 请求只创建 work item；Worker 从数据库领取。已有 `upstreamTaskId` 时恢复轮询，不重新提交；已保存 assetId 时执行登记补偿。保留旧 runner 仅兼容非套图任务，并将事实状态写回数据库。

- [ ] **Step 4: 验证重启场景**

Run: `npm run verify:image-work-items && npm run verify:async-generation && npm run verify`
Expected: 提交、轮询、下载三个中断点均不丢任务且不重复输出。

- [ ] **Step 5: 提交**

```bash
git add server/index.js server/workers/generationWorker.js server/services/generationRunner.js server/services/imageWorkItemService.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyImageWorkItems.js
git commit -m "feat: recover generation work from leases"
```

### Task 13（D13）：错误分类、重试与费用策略

**Files:**
- Create: `server/services/retryPolicy.js`
- Create: `server/services/providerPolicyService.js`
- Create: `server/scripts/verifyRetryPolicies.js`
- Modify: `server/workers/generationWorker.js`
- Modify: `server/services/generationFailureDiagnostics.js`
- Modify: `package.json`

**Interfaces:**
- `decideRetry({ diagnostic, attempt, policy, estimatedCost })` → `{ action:"retry"|"fallback"|"manual", delayMs, reason }`。
- Provider policy: `{ primary, fallbacks, maxTechnicalRetries, maxQualityRevisions, maxImageCost, maxSuiteCost, concurrency }`。

- [ ] **Step 1: 写故障矩阵测试**

```js
expect(decideRetry(case429).action === "retry", "429 waits and retries");
expect(decideRetry(auth401).action === "manual", "Auth never retries");
expect(decideRetry(networkAtLimit).action === "fallback", "Network limit moves to fallback");
expect(decideRetry(overBudget).action === "manual", "Budget stops automation");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyRetryPolicies.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现纯函数策略和管理员服务**

429 优先使用脱敏 `retryAfterMs`；network/timeout/5xx 使用 2s、10s、30s 上限退避；401/403/400/insufficient_credit 直接 manual；每次决策写 `generation.retry_scheduled` 或 `generation.manual_action_required`。

- [ ] **Step 4: 验证**

Run: `npm run verify:retry-policies && npm run verify:providers && npm run verify`
Expected: 全部故障类别有唯一动作且费用上限不可绕过。

- [ ] **Step 5: 提交**

```bash
git add package.json server/services/retryPolicy.js server/services/providerPolicyService.js server/services/generationFailureDiagnostics.js server/workers/generationWorker.js server/scripts/verifyRetryPolicies.js
git commit -m "feat: enforce retry and budget policies"
```

### Task 14（D14）：管理员 Provider 降级与受控切换

**Files:**
- Create: `server/routes/providerPolicies.js`
- Create: `providerPolicyAdmin.js`
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `server/index.js`
- Modify: `server/providers/generationProvider.js`
- Modify: `server/workers/generationWorker.js`
- Modify: `server/scripts/verifyProviderContracts.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Endpoint: `GET/PATCH /api/provider-policies/:scopeKey`，仅 admin 可写。
- Produces: `resolveProviderAttempt({ scopeKey, attemptIndex, policy })` → `{ provider, model }`。
- Produces: admin policy table for primary/fallback order, retries, concurrency and image/suite cost caps。

- [ ] **Step 1: 写降级失败测试**

```js
const first = resolveProviderAttempt({ scopeKey:"default", attemptIndex:0, policy });
const second = resolveProviderAttempt({ scopeKey:"default", attemptIndex:1, policy });
expect(first.provider === "apimart", "Primary is first");
expect(second.provider === "gemini", "Configured fallback is second");
expect(adminUi.includes("maxSuiteCost"), "Admin UI exposes suite budget cap");
```

- [ ] **Step 2: 验证失败**

Run: `npm run verify:providers && npm run verify:http`
Expected: FAIL，缺少策略路由/解析函数。

- [ ] **Step 3: 实现策略路由和动态选择**

移除 `generationProvider` 对全局环境变量的绝对优先；work item 明确传入本次 provider/model。每次切换创建新 attempt，旧 attempt 保持不可变。管理员界面保存前校验至少一个主模型、备用项不重复、费用和并发为正数。

- [ ] **Step 4: 验证离线切换**

Run: `npm run verify:providers && npm run verify:retry-policies && npm run verify:http && npm run verify:generation-ui && npm run verify`
Expected: 主通道模拟失败后只切一次配置的备用模型；普通用户修改策略返回 403。

- [ ] **Step 5: 提交**

```bash
git add index.html styles.css providerPolicyAdmin.js server/index.js server/routes/providerPolicies.js server/providers/generationProvider.js server/workers/generationWorker.js server/scripts/verifyProviderContracts.js server/scripts/verifyHttpApi.js server/scripts/verifyGenerationUi.js
git commit -m "feat: route generation through admin policies"
```

### Task 15（D15）：自动质量检查契约

**Files:**
- Create: `server/quality/qualityEvaluator.js`
- Create: `server/quality/technicalImageChecks.js`
- Create: `server/quality/mockQualityEvaluator.js`
- Create: `server/quality/apimartQualityEvaluator.js`
- Create: `server/quality/qualityProvider.js`
- Create: `server/services/qualityCheckService.js`
- Create: `server/scripts/verifyQualityGates.js`
- Modify: `server/workers/generationWorker.js`
- Modify: `.env.example`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `package.json`

**Interfaces:**
- Evaluator: `evaluate({ generatedAsset, referenceAssets, productFacts, planItem, promptVersion })` → `{ decision:"pass"|"revise"|"manual", scores:{ technical, template, fidelity }, findings:[{ code, severity, message, field }], correctionHints }`。
- Config: `QUALITY_PROVIDER`, `QUALITY_MODEL`, `APIMART_QUALITY_PATH`, `QUALITY_TIMEOUT_MS`；生产环境禁止未配置时静默使用 mock。

- [ ] **Step 1: 写质量门失败测试**

```js
expect((await evaluate(validCase)).decision === "pass", "Valid image passes");
expect((await evaluate(wrongSkuColor)).decision === "revise", "Wrong SKU color is rejected");
expect((await evaluate(unreadableFile)).scores.technical === 0, "Unreadable files fail technical gate");
expect(qualityRequest.includes("referenceAssets"), "Vision request compares output with references");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyQualityGates.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现技术检查和 mock 质量器**

技术检查验证文件存在、MIME、非零大小和可解析尺寸；mock 质量器按 fixture 返回稳定结果。APIMart 视觉适配器提交生成图、必要参考图、锁定事实和图片规格，并要求结构化评分；服务端拒绝缺字段或未知 finding code。质量失败生成独立 qualityCheck，不覆盖原图，不直接触发无限返修。

- [ ] **Step 4: 验证第三周里程碑**

Run: `npm run verify:quality-gates && npm run verify:image-work-items && npm run verify:config && npm run verify`
Expected: 质量通过进入 awaiting_review；失败进入 retryable/manual，原始结果可追溯。

- [ ] **Step 5: 提交**

```bash
git add .env.example package.json server/config/validateRuntimeConfig.js server/quality server/services/qualityCheckService.js server/workers/generationWorker.js server/scripts/verifyQualityGates.js
git commit -m "feat: gate images through quality checks"
```
