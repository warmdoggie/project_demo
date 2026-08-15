# 图片生成与采纳统计 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 可靠记录每张生成图片的采纳次数，并在受工作区权限约束的工作台中展示累计生成、当前采纳和累计采纳数量。

**Architecture:** `generatedVersions` 继续作为生成图片事实表，新增 `selectionCount` 保存每个版本的累计采纳转换次数；状态切换与审计在同一数据库更新中完成。新的只读统计服务从当前数据库快照派生三个指标，HTTP 路由只接受会话身份，前端不再从分页历史列表推算生成总数。

**Tech Stack:** Node.js 22、CommonJS、Express 5、现有 JSON/PostgreSQL repository、Node `assert/strict` 验证脚本、原生浏览器 JavaScript/CSS。

## Global Constraints

- 累计生成图片数包含后来删除的真实 `generated_output`，但排除外部导入、人工登记以及缺失对应生成资产的异常版本。
- 当前采纳仅包含 `isSelected=true`、状态不是 `deleted` 的真实生成图片。
- 每次未采纳到采纳的真实转换使 `selectionCount` 增加 1；重复提交同一选择必须幂等。
- 旧记录缺少 `selectionCount` 时，当前已采纳按 1 读取，其他按 0 读取；不推断已经改选掉的旧历史。
- 删除或取消只减少当前采纳数，历史累计采纳数不回退。
- 普通用户只统计自己的任务，管理员沿用 `filterTasksForRead` 的现有读取边界。
- 不增加日期、人员、模型或工作流维度，不增加趋势图。

---

### Task 1: 持久化采纳转换次数和审计

**Files:**
- Modify: `server/services/generationService.js`（生成版本对象初始化处）
- Modify: `server/services/versionService.js`（审核采纳与选择更新处）
- Create: `server/services/generationAdoptionMetricsDomain.js`（共享旧数据兼容口径）
- Modify: `server/scripts/verifyAsyncGeneration.js`（新生成版本初始计数）
- Create: `server/scripts/verifyGenerationAdoptionCounting.js`
- Modify: `package.json`（增加验证命令并接入总验证）

**Interfaces:**
- Consumes: `appendAuditLog(db, input)`、`updateDatabase(updater)`、现有 `selectVersion`、`selectVersions`、`createReview`。
- Produces: 共享的 `selectionCountOf(version): number`、`versionService.js` 内部的 `adoptVersion(version): generatedVersion`，以及所有新生成版本的 `selectionCount: 0`。

- [ ] **Step 1: 阅读测试规则并写失败验证**

完整阅读 `C:/Users/EDY/.codex/skills/test-driven-development/writing-good-tests.md`。创建 `server/scripts/verifyGenerationAdoptionCounting.js`，通过 `workspaceIsolationTestHarness.installStorageFixture` 使用真实 `versionService`，覆盖以下断言：

```js
const first = await versionService.selectVersion("version_new", userA);
assert.equal(first.version.selectionCount, 1);
assert.equal(database.current.auditLogs[0].action, "version.selection_changed");
assert.deepEqual(database.current.auditLogs[0].metadata.newlySelectedVersionIds, ["version_new"]);

const auditCount = database.current.auditLogs.length;
await versionService.selectVersion("version_new", userA);
assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_new").selectionCount, 1);
assert.equal(database.current.auditLogs.length, auditCount);

await versionService.selectVersion("version_replacement", userA);
assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_new").isSelected, false);
assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_replacement").selectionCount, 1);

await versionService.selectVersion("version_legacy_selected", userA);
assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_legacy_selected").selectionCount, 1);

await versionService.createReview("version_review", { decision: "approve" }, userA);
assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_review").selectionCount, 1);
```

测试夹具中所有可采纳版本使用同一个 `task_a`，为改选对提供相同 `slotId`，并设置满足现有保真策略的字段。在 `verifyAsyncGeneration.js` 已完成生成的真实结果断言中增加：

```js
expect(complete.versions.every((version) => version.selectionCount === 0), "New generated versions start with zero adoptions");
```

- [ ] **Step 2: 注册并运行失败验证**

在 `package.json` 增加：

```json
"verify:generation-adoption-counting": "node server/scripts/verifyGenerationAdoptionCounting.js"
```

Run: `npm run verify:generation-adoption-counting && npm run verify:async-generation`

Expected: FAIL，因为首次采纳结果没有 `selectionCount: 1`、没有 `version.selection_changed` 审计，或新生成版本没有初始计数。

- [ ] **Step 3: 实现最小采纳计数辅助函数**

在 `generationAdoptionMetricsDomain.js` 增加并导出共享函数：

```js
function selectionCountOf(version) {
  const stored = Number(version?.selectionCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return version?.isSelected === true ? 1 : 0;
}
```

`versionService.js` 导入 `selectionCountOf`，并增加内部函数：

```js
function adoptVersion(version) {
  const wasSelected = version.isSelected === true;
  return {
    ...version,
    isSelected: true,
    selectionCount: selectionCountOf(version) + (wasSelected ? 0 : 1)
  };
}
```

新生成版本对象显式写入 `selectionCount: 0`。在 `selectVersions` 中先计算 `newlySelectedVersionIds`，目标版本使用 `adoptVersion`，同槽位非目标只设 `isSelected: false`，不改变其 `selectionCount`。仅当列表非空时用 `appendAuditLog` 追加一条：

```js
{
  actorId: actor.id,
  action: "version.selection_changed",
  entityType: "generatedVersionSelection",
  entityId: normalizedIds.join(","),
  metadata: {
    taskIds: [...new Set(targets.map(({ taskId }) => taskId))],
    selectedVersionIds: normalizedIds,
    newlySelectedVersionIds,
    incrementCount: newlySelectedVersionIds.length
  },
  createdAt: savedAt
}
```

`createReview(..., { decision: "approve" })` 对目标版本同样使用 `adoptVersion`；只有从未采纳转为采纳时，除既有 `review.created` 外再追加同结构的 `version.selection_changed` 审计。返回的版本必须与已持久化版本一致。

- [ ] **Step 4: 运行计数与既有选择验证**

把 `npm run verify:generation-adoption-counting` 加入 `package.json` 的总 `verify` 命令，然后运行：

Run: `npm run verify:generation-adoption-counting && npm run verify:async-generation && npm run verify:workspace-writes && npm run verify:revision-batches && npm run verify:http`

Expected: 四条命令全部 PASS；重复选择的审计数量不变，既有采纳、权限和 HTTP 行为无回归。

- [ ] **Step 5: 提交采纳记录变更**

```powershell
git add -- server/services/generationService.js server/services/versionService.js server/services/generationAdoptionMetricsDomain.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyGenerationAdoptionCounting.js package.json
git commit -m "feat: record image adoption counts"
```

---

### Task 2: 提供权限隔离的生成与采纳统计接口

**Files:**
- Create: `server/services/generationAdoptionMetricsService.js`
- Create: `server/routes/metrics.js`
- Modify: `server/index.js`（挂载 `/api/metrics`）
- Create: `server/scripts/verifyGenerationAdoptionMetrics.js`
- Modify: `package.json`（增加验证命令并接入总验证）

**Interfaces:**
- Consumes: `readDatabase()`、`normalizeActor(actor)`、`filterTasksForRead(tasks, actor)`、Task 1 的 `selectionCountOf(version)`。
- Produces: `getGenerationAdoptionMetrics(actor): Promise<{ generatedImageCount: number, currentAdoptedCount: number, cumulativeAdoptionCount: number }>`；`GET /api/metrics/generation-adoption` 返回 `{ metrics }`。

- [ ] **Step 1: 写统计服务和 HTTP 路由的失败验证**

创建 `server/scripts/verifyGenerationAdoptionMetrics.js`，夹具至少包含：用户 A 的正常、已删除、当前采纳、旧版当前采纳、外部版本、缺失资产版本；用户 B 的正常版本；管理员角色。断言：

```js
assert.deepEqual(await metricsService.getGenerationAdoptionMetrics(userA), {
  generatedImageCount: 4,
  currentAdoptedCount: 2,
  cumulativeAdoptionCount: 5
});
assert.deepEqual(await metricsService.getGenerationAdoptionMetrics(admin), {
  generatedImageCount: 5,
  currentAdoptedCount: 3,
  cumulativeAdoptionCount: 6
});
```

通过临时 Express 应用直接挂载 `metrics` 路由，设置 `AUTH_REQUIRED=true` 后验证无 `currentUser` 返回 401；注入 `userA` 后验证 200 且 `payload.data.metrics` 等于服务结果。测试结束在 `finally` 中恢复原环境变量并关闭服务器。

- [ ] **Step 2: 注册并运行失败验证**

在 `package.json` 增加：

```json
"verify:generation-adoption-metrics": "node server/scripts/verifyGenerationAdoptionMetrics.js"
```

Run: `npm run verify:generation-adoption-metrics`

Expected: FAIL with `Cannot find module '../services/generationAdoptionMetricsService'`。

- [ ] **Step 3: 实现统计服务**

创建 `generationAdoptionMetricsService.js`：

```js
const { readDatabase } = require("../repositories/storageRepository");
const { filterTasksForRead, normalizeActor } = require("./workspaceAccessService");
const { selectionCountOf } = require("./generationAdoptionMetricsDomain");

async function getGenerationAdoptionMetrics(actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const taskIds = new Set(filterTasksForRead(db.tasks, actor).map(({ id }) => id));
  const generatedAssetIds = new Set(db.assets
    .filter(({ taskId, type }) => taskIds.has(taskId) && type === "generated_output")
    .map(({ id }) => id));
  const versions = db.generatedVersions.filter(({ taskId, assetId, sourceType }) => (
    taskIds.has(taskId) && generatedAssetIds.has(assetId) && sourceType !== "external" && sourceType !== "manual"
  ));
  return {
    generatedImageCount: versions.length,
    currentAdoptedCount: versions.filter(({ isSelected, status }) => isSelected === true && status !== "deleted").length,
    cumulativeAdoptionCount: versions.reduce((sum, version) => sum + selectionCountOf(version), 0)
  };
}

module.exports = { getGenerationAdoptionMetrics };
```

- [ ] **Step 4: 实现并挂载认证路由**

创建 `server/routes/metrics.js`，在 `GET /generation-adoption` 上使用 `requireAuth`，调用服务并 `sendSuccess(res, { metrics })`。在 `server/index.js` 引入路由并在全局 `/api` 身份覆盖防护之后挂载：

```js
app.use("/api/metrics", metricsRoutes);
```

- [ ] **Step 5: 运行接口与权限验证**

把 `npm run verify:generation-adoption-metrics` 加入 `package.json` 的总 `verify` 命令，然后运行：

Run: `npm run verify:generation-adoption-metrics && npm run verify:workspace-reads && npm run verify:workspace-http`

Expected: 三条命令全部 PASS，匿名请求为 401，用户和管理员的统计范围符合夹具。

- [ ] **Step 6: 提交统计接口**

```powershell
git add -- server/services/generationAdoptionMetricsService.js server/routes/metrics.js server/index.js server/scripts/verifyGenerationAdoptionMetrics.js package.json
git commit -m "feat: expose generation adoption metrics"
```

---

### Task 3: 在工作台展示准确统计

**Files:**
- Modify: `index.html`（顶部统计卡片）
- Modify: `app.js`（加载和渲染统计）
- Modify: `styles.css`（四列统计布局）
- Create: `server/scripts/verifyGenerationAdoptionMetricsUi.js`
- Modify: `package.json`（增加验证命令并接入总验证）

**Interfaces:**
- Consumes: `GET /api/metrics/generation-adoption` 的 `{ metrics }`。
- Produces: `loadGenerationAdoptionMetrics()`；DOM 节点 `workspaceGeneratedImageCount`、`workspaceCurrentAdoptedCount`、`workspaceCumulativeAdoptionCount`。

- [ ] **Step 1: 写前端契约失败验证**

创建 `server/scripts/verifyGenerationAdoptionMetricsUi.js`，读取 `index.html`、`app.js` 和 `styles.css`，使用 `assert.match` / `assert.doesNotMatch` 验证：

```js
assert.match(html, /id="workspaceGeneratedImageCount"/);
assert.match(html, /id="workspaceCurrentAdoptedCount"/);
assert.match(html, /id="workspaceCumulativeAdoptionCount"/);
assert.match(app, /apiRequest\("\/api\/metrics\/generation-adoption"/);
assert.match(app, /metrics\.generatedImageCount/);
assert.match(app, /metrics\.currentAdoptedCount/);
assert.match(app, /metrics\.cumulativeAdoptionCount/);
assert.doesNotMatch(app, /const generatedCount = history\.length/);
assert.match(css, /\.stats-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
```

- [ ] **Step 2: 注册并运行失败验证**

在 `package.json` 增加：

```json
"verify:generation-adoption-metrics-ui": "node server/scripts/verifyGenerationAdoptionMetricsUi.js"
```

Run: `npm run verify:generation-adoption-metrics-ui`

Expected: FAIL，因为三个新 DOM id 和指标接口调用尚不存在。

- [ ] **Step 3: 修改工作台卡片和布局**

将顶部卡片改为“后端任务、生成图片、当前采纳、累计采纳”。保留 `workspaceTaskCount`，用三个新 id 替换旧的版本/素材卡片 id；素材数量仍由 `workspaceTaskSubtitle` 展示。桌面布局改为：

```css
.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
```

保留现有窄屏 `grid-template-columns: 1fr` 规则。

- [ ] **Step 4: 使用新接口渲染统计**

在 `app.js` 增加：

```js
async function loadGenerationAdoptionMetrics() {
  const data = await apiRequest("/api/metrics/generation-adoption", { method: "GET" });
  return data.metrics;
}
```

`renderWorkspace` 的 `Promise.all` 只请求健康状态、任务列表和指标；历史页在自身打开时继续调用既有历史接口，工作台不再加载分页历史。三个统计值只读取 `metrics`：

```js
setText("#workspaceGeneratedImageCount", String(metrics.generatedImageCount));
setText("#workspaceCurrentAdoptedCount", String(metrics.currentAdoptedCount));
setText("#workspaceCumulativeAdoptionCount", String(metrics.cumulativeAdoptionCount));
```

删除工作台中的 `loadBackendHistoryRecords()` 调用、`const generatedCount = history.length`，以及用 `storage.generatedVersions`/历史长度设置生成卡片的逻辑。

- [ ] **Step 5: 运行 UI 与既有工作台验证**

把 `npm run verify:generation-adoption-metrics-ui` 加入 `package.json` 的总 `verify` 命令，然后运行：

Run: `npm run verify:generation-adoption-metrics-ui && npm run verify:generation-ui && npm run verify:ui-v2 && npm run verify:multi-task-workspace-ui`

Expected: 四条命令全部 PASS；桌面为四列，窄屏为单列，生成数量不再依赖历史分页。

- [ ] **Step 6: 提交工作台统计展示**

```powershell
git add -- index.html app.js server/scripts/verifyGenerationAdoptionMetricsUi.js package.json
git add -p -- styles.css
git commit -m "feat: show generation adoption metrics"
```

在 `git add -p` 中只暂存 `.stats-grid` 四列布局的独立 hunk，不暂存现有视觉标注样式改动。

---

### Task 4: 全量验证和交付检查

**Files:**
- Modify only if a verification failure directly traces to this feature.

**Interfaces:**
- Consumes: Tasks 1–3 的持久化、统计接口和 UI。
- Produces: 可复现的验证证据和干净、聚焦的功能差异。

- [ ] **Step 1: 运行功能验证集合**

Run:

```powershell
npm run verify:generation-adoption-counting
npm run verify:generation-adoption-metrics
npm run verify:generation-adoption-metrics-ui
npm run verify:workspace-writes
npm run verify:workspace-reads
npm run verify:generation-ui
npm run verify:http
```

Expected: 每条命令退出码为 0，无警告或未处理异常。

- [ ] **Step 2: 运行完整回归**

Run: `npm run verify`

Expected: PASS。若失败，只修复能由本功能变更复现的回归；对预先存在或用户其他未提交改动导致的失败，记录命令和错误，不修改无关文件。

- [ ] **Step 3: 审查差异和工作区边界**

Run:

```powershell
git diff --check HEAD~3..HEAD
git status --short
git log -4 --oneline
```

Expected: 功能提交只包含计划列出的文件；用户原有的 `server/scripts/verifyVisualAnnotationInteraction.js`、`styles.css`、`visualAnnotationWorkspace.js` 及其他未跟踪产物不得被清理或覆盖。因为 `styles.css` 可能与用户改动重叠，提交前必须确认暂存差异只包含 `.stats-grid` 的必要行。

- [ ] **Step 4: 如验证修复产生额外改动则提交**

仅当 Step 1 或 Step 2 产生本功能所需修复时，先用 `git diff --name-only` 确认文件属于本计划，再逐个显式暂存；若修复涉及已有用户改动的 `styles.css`，继续使用 `git add -p -- styles.css`。随后运行：

```powershell
git commit -m "fix: stabilize generation adoption metrics"
```

若没有额外改动，跳过此提交。
