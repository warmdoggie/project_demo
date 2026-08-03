# 暂停自动保真校验实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 增加默认关闭的自动保真总开关，使生图保存后直接成功并可立即使用，同时保留完整校验能力，并安全修复当前指定的 6 张图片。

**Architecture:** 用一个无状态配置策略模块统一解释 `FIDELITY_VERIFICATION_ENABLED`，生成服务和版本服务共同调用，避免两处对开关语义产生分歧。生成完成与重启恢复在开关关闭时写入 `not_required` 并走现有成功状态汇总；开关开启时原有 Provider、报告、人工确认和重试路径保持不变。当前 6 张图片由一次性、目标 ID 固定且先校验后更新的脚本修复，套图 UI 状态继续由现有投影函数实时得出。

**Tech Stack:** Node.js CommonJS、Express、PostgreSQL `records` JSONB 存储、项目现有 `verify*.js` 契约测试。

## 全局约束

- 只有 `FIDELITY_VERIFICATION_ENABLED` 去除首尾空白并忽略大小写后明确等于 `true` 才开启；缺失、空值、`false` 和其他值都关闭。
- 关闭时不调用商品保真或精确编辑保真 Provider、不创建新报告、不进入 `verifying`。
- 关闭时需要保真的新 Version 写入 `verificationStatus: "not_required"`，Slot/Job 走现有 `succeeded` 汇总和 `generation.succeeded` 审计。
- 开启时保留现有 `passed`、`manual_review_required`、`failed`、人工确认和重新校验行为。
- 不删除保真 Provider、服务、报告、人工确认、重试接口或历史报告。
- 只修改与本需求直接相关的代码；不调整无关格式、注释或既有未跟踪文件。
- 自动化验证不得调用真实生图或真实保真模型；最终使用本地 PostgreSQL 运行完整 `npm run verify`。

---

### Task 1: 统一开关语义与启动配置

**Files:**
- Create: `server/config/fidelityVerificationPolicy.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `.env.example`

**Interfaces:**
- Produces: `isFidelityVerificationEnabled(env = process.env): boolean`；后续生成服务和版本服务只通过此函数判断开关。
- Behavior: 开关关闭时，启动校验不要求保真 Provider/模型/密钥；开关开启时继续执行现有保真配置约束和阈值校验。

- [ ] **Step 1: 写配置策略与启动校验的失败测试**

在 `server/scripts/verifyRuntimeConfig.js` 引入策略函数，并增加下列断言：

```js
const { isFidelityVerificationEnabled } = require("../config/fidelityVerificationPolicy");

expect(isFidelityVerificationEnabled({}) === false, "Missing fidelity switch must disable automatic verification");
expect(isFidelityVerificationEnabled({ FIDELITY_VERIFICATION_ENABLED: "false" }) === false, "False fidelity switch must disable automatic verification");
expect(isFidelityVerificationEnabled({ FIDELITY_VERIFICATION_ENABLED: " yes " }) === false, "Only true may enable automatic verification");
expect(isFidelityVerificationEnabled({ FIDELITY_VERIFICATION_ENABLED: " TRUE " }) === true, "True fidelity switch must enable automatic verification");

const pausedPaidGeneration = validateRuntimeConfig({
  AI_PROVIDER: "apimart",
  APIMART_API_KEY: "test-key",
  APIMART_BASE_URL: "https://example.com/v1",
  APIMART_IMAGE_MODEL: "test-model",
  FIDELITY_VERIFICATION_ENABLED: "false"
});
expect(!pausedPaidGeneration.errors.some((item) => item.includes("FIDELITY_")), "Paused fidelity must not require a fidelity provider");

const enabledPaidWithoutFidelity = validateRuntimeConfig({
  AI_PROVIDER: "apimart",
  APIMART_API_KEY: "test-key",
  APIMART_BASE_URL: "https://example.com/v1",
  APIMART_IMAGE_MODEL: "test-model",
  FIDELITY_VERIFICATION_ENABLED: "true"
});
expect(enabledPaidWithoutFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Enabled fidelity must retain provider validation");
```

把既有“付费 APIMart 必须配置真实保真”的用例显式加上 `FIDELITY_VERIFICATION_ENABLED: "true"`，使它们测试开启路径而非默认路径。

- [ ] **Step 2: 运行测试并确认先失败**

Run: `npm.cmd run verify:config`

Expected: FAIL，原因是 `fidelityVerificationPolicy` 尚不存在，或关闭状态仍触发现有保真配置错误。

- [ ] **Step 3: 实现最小配置策略**

创建 `server/config/fidelityVerificationPolicy.js`：

```js
function isFidelityVerificationEnabled(env = process.env) {
  return String(env.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
}

module.exports = { isFidelityVerificationEnabled };
```

在 `validateRuntimeConfig()` 中计算：

```js
const fidelityVerificationEnabled = isFidelityVerificationEnabled(env);
```

仅当该值为 `true` 时执行以下既有检查：保真 Provider 枚举、APIMart 禁止 Mock、精确编辑保真 Provider 枚举、真实 Provider 必填项、`FIDELITY_SCORE_THRESHOLD` 范围。其他运行时配置校验保持不变。

- [ ] **Step 4: 增加中文示例配置**

在 `.env.example` 的保真配置段最前加入：

```env
# 自动保真总开关。只有明确设置为 true 才会在图片保存后调用保真模型；当前暂停时保持 false。
FIDELITY_VERIFICATION_ENABLED=false
```

- [ ] **Step 5: 运行配置测试并确认通过**

Run: `npm.cmd run verify:config`

Expected: PASS，输出 `{ "ok": true, ... }`。

- [ ] **Step 6: 提交本任务**

```powershell
git add server/config/fidelityVerificationPolicy.js server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js .env.example
git commit -m "feat: add automatic fidelity switch"
```

---

### Task 2: 生图完成与重启恢复绕过自动校验

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`

**Interfaces:**
- Consumes: `isFidelityVerificationEnabled(process.env): boolean`。
- Produces: 开关关闭时 `completeSlot()` 返回 `job.status === "succeeded"`、`slot.status === "succeeded"`、`version.verificationStatus === "not_required"`；`resumeSlotVerification()` 对已保存的 `verifying` Slot 产生相同结果。
- Preserves: 开关开启时 `finishPromptVerification()`、`finishPrecisionVerification()` 和 `retryPromptVerification()` 的现有行为。

- [ ] **Step 1: 为 Prompt 完成路径写失败测试**

在 `server/scripts/verifyAsyncGeneration.js` 中保存并恢复原环境变量。先显式设置 `FIDELITY_VERIFICATION_ENABLED = "false"`，创建带 `promptOptimizationItemId` 的 Job，调用 `completeSlot()`，对比调用前后的 `verificationReports.length`，断言：

```js
expect(completed.job.status === "succeeded", "Paused prompt fidelity must finish the job immediately");
expect(completed.job.slots[0].status === "succeeded", "Paused prompt fidelity must finish the slot immediately");
expect(completed.version.verificationStatus === "not_required", "Paused prompt fidelity must mark the version not required");
expect(after.verificationReports.length === before.verificationReports.length, "Paused prompt fidelity must not create a report");
```

再删除该环境变量并重复一个最小完成用例，断言缺失开关也得到 `succeeded/not_required`。

- [ ] **Step 2: 为开启路径与恢复路径写失败测试**

把现有“恢复 `verifying` 后得到 `manual_review_required`”用例包在 `FIDELITY_VERIFICATION_ENABLED = "true"` 下，保留原断言。另建一个相同的 `verifying` Fixture，在 `FIDELITY_VERIFICATION_ENABLED = "false"` 下调用 `recoverInterruptedJobs()`，等待并断言：

```js
expect(resumed.job.status === "succeeded", "Paused recovery must finish the job");
expect(resumed.job.slots[0].status === "succeeded", "Paused recovery must finish the slot");
expect(resumed.versions[0].verificationStatus === "not_required", "Paused recovery must mark verification not required");
expect(resumed.job.slots[0].assetId === "asset_recovery_generated", "Paused recovery must retain the asset");
expect(resumed.job.slots[0].versionId === "version_recovery", "Paused recovery must retain the version");
```

- [ ] **Step 3: 为精确编辑完成路径写失败测试**

在 `server/scripts/verifyPrecisionDomain.js` 中把既有自动校验通过用例显式放在 `FIDELITY_VERIFICATION_ENABLED = "true"` 下。再创建一个精确编辑 Job，在开关为 `false` 时完成，断言 Version 为 `not_required`、Job/Slot 为 `succeeded`，且 `verificationReports` 数量不增加。每个用例用 `try/finally` 恢复原环境变量，防止污染后续断言。

- [ ] **Step 4: 运行专项测试并确认先失败**

Run: `npm.cmd run verify:async-generation`

Expected: FAIL，关闭路径仍进入 `verifying` 或创建报告。

Run: `npm.cmd run verify:precision-domain`

Expected: FAIL，关闭路径仍调用精确编辑保真服务。

- [ ] **Step 5: 最小修改生成完成逻辑**

在 `generationService.js` 引入策略函数，并增加局部判断：

```js
const requiresVerification = Boolean(job.promptOptimizationItemId || job.precisionOperationId);
const shouldVerify = requiresVerification && isFidelityVerificationEnabled();
```

创建 Version 时使用：

```js
verificationStatus: requiresVerification
  ? shouldVerify ? "pending" : "not_required"
  : undefined
```

Slot 完成状态使用：

```js
const completionStatus = shouldVerify ? "verifying" : "succeeded";
```

完成数据库写入后，仅在 `shouldVerify` 为真时调用既有 `finishPromptVerification()` 或 `finishPrecisionVerification()`；成功审计继续由现有 `updatedJob.status === "succeeded"` 分支写入一次。

- [ ] **Step 6: 最小修改重启恢复逻辑**

在 `resumeSlotVerification()` 完整校验 Slot、Version、Asset 上下文后：若开关开启，继续调用 `finishPromptVerification()`；若关闭，则在一次 `updateDatabase()` 中把目标 Version 的 `verificationStatus` 改为 `not_required`，用 `updateSlot()` 等价的现有状态汇总规则把 Slot 改为 `succeeded`，保留 `assetId`、`versionId`、`upstreamTaskId` 和已有 `verificationReportId`，清除 `failureCategory`、`errorMessage`、`lastErrorMessage`，设置 `completedAt`，并追加一次 `generation.succeeded` 审计。

不要从 `generationRunner.js` 删除 `verifying` 恢复入口；它仍负责把恢复任务交给上述策略分支。

- [ ] **Step 7: 运行专项测试并确认通过**

Run: `npm.cmd run verify:async-generation`

Expected: PASS，开启与关闭恢复路径均通过。

Run: `npm.cmd run verify:precision-domain`

Expected: PASS，开启路径仍为 `passed`，关闭路径为 `not_required` 且无新报告。

- [ ] **Step 8: 提交本任务**

```powershell
git add server/services/generationService.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyPrecisionDomain.js
git commit -m "feat: bypass paused fidelity verification"
```

---

### Task 3: 允许使用 `not_required` 版本并更新 UI 契约

**Files:**
- Modify: `server/services/versionService.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `app.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: `isFidelityVerificationEnabled(process.env): boolean`。
- Produces: `assertFidelityPassed()` 在 `passed` 时始终放行；在开关关闭且状态为 `not_required` 时放行；其他需校验版本继续抛出 `FIDELITY_NOT_PASSED`。
- UI contract: `verificationStatus === "not_required"` 被视为当前结果可用，不显示“等待人工复核”或“保真未通过”的阻断文案；报告按钮只在存在 `verificationReportId` 时显示。

- [ ] **Step 1: 写版本选择的失败测试**

在 `verifyAsyncGeneration.js` 复用 Task 2 生成的 `not_required` Version，在开关关闭时调用 `versionService.selectVersion()` 并断言 `isSelected === true`。随后临时设为 `true`，创建另一个 `not_required` Fixture，断言选择失败且错误码为 `FIDELITY_NOT_PASSED`。保留既有 `pending`、`manual_review_required`、`failed` 阻断测试，并让它们在开启路径运行。

- [ ] **Step 2: 写 UI 字符串契约的失败测试**

在 `verifyGenerationUi.js` 中把单张保存断言改为检查统一可用状态表达式，例如：

```js
expect(app.includes('["passed", "not_required"].includes(version?.verificationStatus)'), "Single save accepts passed and not-required versions");
expect(app.includes("version?.verificationReportId"), "Single fidelity report is shown only when a report exists");
```

在 `verifyPromptOptimizationUi.js` 增加断言：套图 `succeeded/not_required` 分支不会渲染“查看并确认”按钮，且 `succeeded` 图位仍保留现有选择按钮。断言应截取 `renderSuiteJob()` 的函数文本，避免误匹配页面其他区域。

- [ ] **Step 3: 运行测试并确认先失败**

Run: `npm.cmd run verify:async-generation`

Expected: FAIL，`not_required` 仍被后端拒绝。

Run: `npm.cmd run verify:generation-ui`

Expected: FAIL，单张 UI 仍只认 `passed`。

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: FAIL，尚无 `not_required` UI 契约。

- [ ] **Step 4: 最小修改后端采用规则**

在 `versionService.js` 引入配置策略，并将判断收敛为：

```js
const fidelityAccepted = version.verificationStatus === "passed"
  || (version.verificationStatus === "not_required" && !isFidelityVerificationEnabled());
if ((version.promptOptimizationItemId || version.precisionItemId || version.precisionOperationId)
  && !fidelityAccepted) {
  throw createHttpError(/* 保留现有参数 */);
}
```

人工审核和删除逻辑保持不变。

- [ ] **Step 5: 最小修改前端状态与文案**

在单张保存和生成完成展示的两处判断中使用：

```js
const fidelityAccepted = ["passed", "not_required"].includes(version?.verificationStatus);
const fidelitySkipped = version?.verificationStatus === "not_required";
```

`not_required` 时显示“V1 已生成 · 自动保真已暂停”，保存按钮可用；只有存在 `version.verificationReportId` 时才显示保真报告按钮。套图不增加新状态分支：Task 2 已让 Slot 成为 `succeeded`，继续走现有立即显示与选择逻辑；只补充契约测试证明不会出现人工确认控件。

- [ ] **Step 6: 运行专项测试并确认通过**

Run: `npm.cmd run verify:async-generation`

Expected: PASS，开关关闭可选择，重新开启后后端仍阻断历史 `not_required`。

Run: `npm.cmd run verify:generation-ui`

Expected: PASS，单张图可保存且不错误展示报告入口。

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: PASS，套图成功图位立即可选且无人工复核控件。

- [ ] **Step 7: 提交本任务**

```powershell
git add server/services/versionService.js server/scripts/verifyAsyncGeneration.js app.js server/scripts/verifyGenerationUi.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: allow paused-fidelity versions"
```

---

### Task 4: 当前 6 张图片的定向、安全修复

**Files:**
- Create: `server/scripts/repairPausedFidelityBatch.js`
- Create: `server/scripts/verifyPausedFidelityRepair.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `inspectTargets(db, targetJobIds)` 返回精确的 Task、Job、Slot、Version、Asset 关联；任一条件不满足时抛错且不生成修改结果。
- Produces: `repairTargets(db, inspection, now)` 返回仅更新目标 Jobs、Versions 和共同 Task 的数据库对象；不删除或改写 Assets、verificationReports、auditLogs、上游任务 ID。
- CLI: `node server/scripts/repairPausedFidelityBatch.js` 只检查并打印脱敏摘要；加 `--apply` 才写入。

- [ ] **Step 1: 写纯数据修复的失败测试**

在 `verifyPausedFidelityRepair.js` 构造 6 个目标 Job 的最小内存数据库，ID 使用实际固定列表：

```js
const TARGET_JOB_IDS = [
  "job_1785570149044_bcb9a10c3968",
  "job_1785570148245_337d29033275",
  "job_1785570147373_8c80a9832f75",
  "job_1785570146471_006e963c7fac",
  "job_1785570145576_8d1ed1ec268f",
  "job_1785570144638_8aed20c802fd"
];
```

每个 Job 必须为同一 `taskId`、`manual_review_required`、恰好一个 Slot，Slot 同样为 `manual_review_required` 且具有 `assetId`、`versionId`；对应 Version/Asset 存在且相互匹配。断言修复后：

```js
assert.equal(repaired.generationJobs.filter((job) => TARGET_JOB_IDS.includes(job.id)).every((job) => job.status === "succeeded"), true);
assert.equal(repaired.generatedVersions.filter((version) => TARGET_JOB_IDS.includes(version.jobId)).every((version) => version.verificationStatus === "not_required"), true);
assert.deepEqual(repaired.assets, original.assets);
assert.deepEqual(repaired.verificationReports, original.verificationReports);
assert.deepEqual(repaired.auditLogs, original.auditLogs);
```

再分别构造“缺少一个 Job”“Job 不同 Task”“Slot 不为人工复核”“多 Slot”“缺 Asset”“缺 Version”“Version 不属于 Job”用例，逐一断言 `inspectTargets()` 抛错且原对象未变化。

- [ ] **Step 2: 运行修复测试并确认先失败**

Run: `node server/scripts/verifyPausedFidelityRepair.js`

Expected: FAIL，修复模块尚不存在。

- [ ] **Step 3: 实现固定目标与严格前置检查**

`repairPausedFidelityBatch.js` 导出 `TARGET_JOB_IDS`、`inspectTargets`、`repairTargets`。检查以下精确条件：目标 ID 不重复且 6 个全部存在；Job `modelConfig.provider === "apimart"`；6 个 Job 的 `taskId` 唯一；每个 Job/Slot 均为 `manual_review_required`；每个 Job 恰好一个 Slot；Slot 的 Asset、Version 存在；Version 的 `jobId`、`assetId` 与 Slot 匹配。任何失败均抛出包含目标 Job ID 的错误，在调用 `updateDatabase()` 前终止。

- [ ] **Step 4: 实现最小数据补丁和 dry-run CLI**

每个目标 Slot 仅应用：

```js
{
  ...slot,
  status: "succeeded",
  verificationStatus: "not_required",
  failureCategory: undefined,
  errorMessage: undefined,
  lastErrorMessage: undefined,
  completedAt: slot.completedAt || now
}
```

用 `summarizeSlots(slots)` 重算每个 Job；目标 Version 仅把 `verificationStatus` 改为 `not_required`，保留 `verificationReportId`、`verificationScore`、`assetId` 和所有 Provider/上游诊断；共同 Task 改为 `status: "generated"` 并更新 `updatedAt`。CLI 默认只调用 `readDatabase()` 和 `inspectTargets()`，输出 Job ID、Task ID、Version ID、Asset ID、旧状态，不输出密钥或完整记录；只有 `process.argv.includes("--apply")` 时才在一次 `updateDatabase()` 中重新检查当前数据并应用补丁。

套图条目不单独写库；脚本在修复结果上调用 `buildPromptSuiteTaskView()`，确认这 6 个 Job 对应条目均为 `status === "succeeded"` 且 `verificationStatus === "not_required"`。

- [ ] **Step 5: 增加脚本入口并运行纯数据测试**

在 `package.json` 增加：

```json
"verify:fidelity-repair": "node server/scripts/verifyPausedFidelityRepair.js",
"repair:fidelity-paused-batch": "node server/scripts/repairPausedFidelityBatch.js"
```

并把 `npm run verify:fidelity-repair` 加入总 `verify` 链。

Run: `npm.cmd run verify:fidelity-repair`

Expected: PASS，输出 `{ "ok": true, "cases": 8 }`。

- [ ] **Step 6: 提交脚本（尚不修改真实数据库）**

```powershell
git add server/scripts/repairPausedFidelityBatch.js server/scripts/verifyPausedFidelityRepair.js package.json
git commit -m "chore: add targeted fidelity repair"
```

- [ ] **Step 7: 完成代码总验证**

确认本地 PostgreSQL 容器可用，并在当前进程显式设置测试连接：

```powershell
$env:STORAGE_DRIVER='postgres'
$env:DATABASE_URL='postgresql://frame:frame_dev_password@127.0.0.1:5432/frame'
npm.cmd run verify
```

Expected: PASS；不得运行 `smoke:provider-live`、`smoke:precision-provider-live` 或 `verify:prompt-agent-live`。

- [ ] **Step 8: 对真实数据执行只读预检**

先停止本地后端进程，避免现有 `updateDatabase()` 的整库事务与正在处理的请求并发；PostgreSQL 容器保持运行。确保当前 shell 使用项目真实 `.env` 后运行：

Run: `npm.cmd run repair:fidelity-paused-batch`

Expected: 输出恰好 6 个目标，全部属于同一 Task，每个具有一对 Version/Asset，状态均为 `manual_review_required`，并明确提示尚未写入。若任一条件不满足，停止并向用户报告，不执行下一步。

- [ ] **Step 9: 定向应用并立即复查**

仅在 Step 8 全部满足后运行：

Run: `npm.cmd run repair:fidelity-paused-batch -- --apply`

Expected: 事务式更新恰好 6 个 Job/Slot 和 6 个 Version、共同 Task；脚本随后重新读取并确认 `succeeded/not_required`，Asset、Version、上游任务 ID、`verificationReportId`、`verificationReports` 和 `auditLogs` 均保留。

- [ ] **Step 10: 最终人工可见性检查**

启动本地服务并刷新当前任务页面，不发起新生图请求。确认 6 张图片立即显示、每个图位可选择和保存、无“查看并确认”按钮、无“正在保真校验”状态。记录 Task ID 和 6 个 Version ID 作为交付证据。

---

## 最终自审清单

- [ ] 规格覆盖：默认关闭、显式开启、Prompt、精确编辑、重启恢复、版本采用、UI、当前 6 张定向修复均有对应任务和测试。
- [ ] 步骤完整：每个代码改动都给出确定的文件、接口、测试命令与预期结果。
- [ ] 类型一致：全计划统一使用 `isFidelityVerificationEnabled(env)`、`verificationStatus: "not_required"`、`inspectTargets()`、`repairTargets()`。
- [ ] 数据边界：目标 Job ID 固定为 6 个；前置条件失败即零写入；不扩大到历史记录。
- [ ] 非目标代码：Provider、报告、人工确认、重试接口和无关未跟踪文件保持不动。
