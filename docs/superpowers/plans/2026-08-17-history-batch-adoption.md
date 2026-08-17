# 保存历史批量采纳与采纳率 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保存历史中按制作方式和曾采纳状态筛选、复用现有勾选批量采纳，并按不同生成图片计算永不超过 100% 的采纳率。

**Architecture:** PostgreSQL/JSON 中继续以 `generatedVersions.selectionCount` 保存采纳历史；共享领域函数定义真实生成资格和旧数据回退。后端历史读模型暴露曾采纳状态与资格，统计服务改为唯一图片计数；浏览器端扩展 `HistorySelection` 为纯筛选与批量采纳协调单元，`app.js` 只负责编排 API 和 DOM。

**Tech Stack:** Node.js 22+、CommonJS、Express 5、现有 JSON/PostgreSQL repository、原生浏览器 JavaScript/CSS、Node `assert/strict` 验证脚本。

## Global Constraints

- 采纳率固定为 `曾被采纳过的真实生成图片数 / 成功生成的真实图片总数`。
- 每张图片最多为分子贡献 1；只判断 `selectionCountOf(version) > 0`，不对次数求和。
- 同一图位的多个不同版本是不同生成图片，可以一起采纳并分别计入。
- 制作方式筛选只包含全部、AI 套图、单张制作、AI SKU 图；不提供修改版本筛选。
- 采纳状态筛选为全部状态、未采纳、已采纳；修改版本只在“全部”中出现。
- 人工、外部、缺失 `generated_output` 资产的版本不进入分子或分母，也不可从历史页采纳。
- 下载和采纳复用现有选择集合，跨筛选保留选择；批量成功只移除本次采纳项，失败保留全部选择。
- 批量写入复用 `PATCH /api/versions/selection`，权限、保真和原子性继续由服务端最终校验。
- 普通用户只能采纳自己的记录；管理员读取其他工作区时保持只读。
- 工作台和保存历史显示生成图片、已采纳图片、采纳率；百分比保留 1 位小数。
- 不新增表、采纳备注、审批流程或逐卡片采纳按钮。

---

### Task 1: 唯一图片采纳指标与历史资格读模型

**Files:**
- Modify: `server/services/generationAdoptionMetricsService.js`
- Modify: `server/services/historyService.js`
- Modify: `server/scripts/verifyGenerationAdoptionMetrics.js`
- Create: `server/scripts/verifyHistoryAdoptionReadModel.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `generatedAssetIdsOf(assets) -> Set<string>`、`isCountableGeneratedVersion(version, generatedAssetIds) -> boolean`、`selectionCountOf(version) -> number`。
- Produces: `getGenerationAdoptionMetrics(actor) -> { generatedImageCount, adoptedImageCount, adoptionRate }`。
- Produces: history item fields `hasEverBeenAdopted: boolean`、`adoptionEligible: boolean`、`adoptionBlockedReason: string`。

- [ ] **Step 1: 阅读测试规则并写指标 RED**

完整阅读 `C:/Users/EDY/.codex/skills/test-driven-development/writing-good-tests.md`。修改 `verifyGenerationAdoptionMetrics.js` 的夹具，使同一用户拥有：未采纳图片、`selectionCount: 1`、`selectionCount: 2`、旧版 `isSelected: true` 且缺少计数、已删除且计数为 1、人工/外部/缺资产记录。将期望改为：

```js
assert.deepEqual(userMetrics, {
  generatedImageCount: 5,
  adoptedImageCount: 4,
  adoptionRate: 0.8
});
assert.deepEqual(await metricsService.getGenerationAdoptionMetrics(admin), {
  generatedImageCount: 6,
  adoptedImageCount: 5,
  adoptionRate: 5 / 6
});
assert.equal(userMetrics.adoptedImageCount <= userMetrics.generatedImageCount, true);
```

另用一个只有未采纳图片的用户和一个没有生成图片的用户断言 `adoptionRate === 0`。删除旧字段 `currentAdoptedCount`、`cumulativeAdoptionCount` 的期望。

- [ ] **Step 2: 运行指标 RED**

Run: `npm.cmd run verify:generation-adoption-metrics`

Expected: FAIL，因为服务仍返回 `currentAdoptedCount` 和累加次数，没有 `adoptedImageCount`、`adoptionRate`。

- [ ] **Step 3: 最小实现唯一图片指标**

把服务返回值改为：

```js
const adoptedImageCount = versions.filter((version) => selectionCountOf(version) > 0).length;
return {
  generatedImageCount: versions.length,
  adoptedImageCount,
  adoptionRate: versions.length ? adoptedImageCount / versions.length : 0
};
```

不得按 `selectionCount` 求和；删除状态不影响分子或分母资格。

- [ ] **Step 4: 写历史读模型 RED**

创建 `verifyHistoryAdoptionReadModel.js`，通过 `installStorageFixture` 使用真实 `historyService.listHistory`。夹具包含：

```js
assets: [
  { id: "generated_new", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/generated_new" },
  { id: "generated_adopted", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/generated_adopted" },
  { id: "manual_asset", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/manual_asset" },
  { id: "source_asset", taskId: "task_a", type: "product_standard", url: "/api/stored-objects/assets/source_asset" }
]
```

以及对应的未采纳、`selectionCount: 2`、旧版 `isSelected: true`、`sourceType: "manual"`、非生成资产、缺资产版本。断言：

```js
assert.deepEqual(pick(items, "version_new"), {
  hasEverBeenAdopted: false,
  adoptionEligible: true,
  adoptionBlockedReason: ""
});
assert.deepEqual(pick(items, "version_adopted"), {
  hasEverBeenAdopted: true,
  adoptionEligible: true,
  adoptionBlockedReason: ""
});
assert.equal(pick(items, "version_manual").adoptionEligible, false);
assert.equal(pick(items, "version_missing").adoptionBlockedReason, "仅真实生成图片可采纳");
```

管理员读取他人记录时资格仍描述图片本身，不把权限混入 `adoptionEligible`；权限由前端现有 `canMutate` 叠加。

- [ ] **Step 5: 运行历史读模型 RED**

先在 `package.json` 注册：

```json
"verify:history-adoption-read-model": "node server/scripts/verifyHistoryAdoptionReadModel.js"
```

Run: `npm.cmd run verify:history-adoption-read-model`

Expected: FAIL，因为历史条目尚未返回三个新字段。

- [ ] **Step 6: 最小实现历史资格字段**

在 `historyService.js` 导入共享领域函数，`listHistory` 为一次数据库快照预先构造 `generatedAssetIds`，并传入 `buildHistoryItem`。字段规则：

```js
const adoptionEligible = isCountableGeneratedVersion(version, generatedAssetIds);
const hasEverBeenAdopted = selectionCountOf(version) > 0;
const adoptionBlockedReason = adoptionEligible ? "" : "仅真实生成图片可采纳";
```

`getSavedHistoryItem` 使用相同构造路径。不要在循环中重复扫描资产数组，不要复制 `manual`/`external` 判断。

- [ ] **Step 7: GREEN 与关联回归**

把 `npm run verify:history-adoption-read-model` 加入总 `verify`，然后运行：

```powershell
npm.cmd run verify:generation-adoption-metrics
npm.cmd run verify:history-adoption-read-model
npm.cmd run verify:workspace-reads
npm.cmd run verify:history-download
npm.cmd run verify:http
```

Expected: 全部 exit 0；指标唯一计数，历史下载契约不变。

- [ ] **Step 8: 提交后端读模型**

```powershell
git add -- server/services/generationAdoptionMetricsService.js server/services/historyService.js server/scripts/verifyGenerationAdoptionMetrics.js server/scripts/verifyHistoryAdoptionReadModel.js package.json
git commit -m "feat: expose unique image adoption rate"
```

---

### Task 2: 历史筛选与批量采纳协调单元

**Files:**
- Modify: `historySelection.js`
- Modify: `server/scripts/verifyHistorySelection.js`

**Interfaces:**
- Consumes: history records with `mode`、`hasEverBeenAdopted`、`adoptionEligible`、`ownerUserId`。
- Produces: `filterRecords(records, { workflow, adoption }) -> record[]`。
- Produces: `adoptableSelectedRecords(records, selectedIds, canMutate) -> record[]`。
- Produces: `createBatchAdoptionController(options) -> { adopt, invalidate, isBusy, candidates }`。

- [ ] **Step 1: 写筛选和候选计算 RED**

扩展 `verifyHistorySelection.js`：

```js
const filtered = filterRecords(records, { workflow: "sku_image", adoption: "unadopted" });
expect(filtered.map(({ id }) => id).join(",") === "sku-new", "SKU and unadopted filters combine");
expect(filterRecords(records, { workflow: "all", adoption: "all" }).some(({ id }) => id === "revision-new"),
  "Revision records remain visible only through the all-results view");

const candidates = adoptableSelectedRecords(records, new Set([
  "suite-new", "single-adopted", "manual", "foreign"
]), (record) => record.ownerUserId === "user_a");
expect(candidates.map(({ id }) => id).join(",") === "suite-new",
  "Only writable, eligible, never-adopted records become candidates");
```

测试数据同时包含修改版本；它只在 `workflow: "all"` 出现。

- [ ] **Step 2: 运行纯函数 RED**

Run: `npm.cmd run verify:history-selection`

Expected: FAIL，因为新导出尚不存在。

- [ ] **Step 3: 实现纯筛选和候选函数**

在 UMD factory 内增加并导出：

```js
function filterRecords(records, { workflow = "all", adoption = "all" } = {}) {
  return (records || []).filter((record) => {
    const workflowMatch = workflow === "all" || record.mode === workflow;
    const adoptionMatch = adoption === "all"
      || (adoption === "adopted" ? record.hasEverBeenAdopted : !record.hasEverBeenAdopted);
    return workflowMatch && adoptionMatch;
  });
}

function adoptableSelectedRecords(records, selectedIds, canMutate) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  return (records || []).filter((record) => selected.has(record.id)
    && record.adoptionEligible === true
    && record.hasEverBeenAdopted !== true
    && canMutate(record));
}
```

- [ ] **Step 4: 写批量协调器 RED**

使用 deferred Promise 覆盖成功、失败、身份变化和重复调用：

```js
const controller = createBatchAdoptionController({
  getIdentityKey: () => identity,
  getContextKey: () => context,
  getRecords: () => records,
  getSelectedIds: () => state.selectedIds,
  canMutate: (record) => record.ownerUserId === identity,
  submitVersionIds: async (ids) => submitted.push(ids),
  removeSelected: (id) => state.remove(id)
});

const success = await controller.adopt();
expect(success.status === "succeeded" && success.count === 2, "Batch adoption succeeds atomically");
expect(state.selectedIds.has("already-adopted"), "Non-candidate download selection remains selected");
```

失败时 `status === "failed"` 且所有选择保留。请求期间身份或 context 改变并调用 `invalidate()` 后，晚返回结果为 `stale`，不移除选择、不报告成功。并发第二次 `adopt()` 返回 `busy`，不重复提交。

- [ ] **Step 5: 运行协调器 RED**

Run: `npm.cmd run verify:history-selection`

Expected: FAIL，因为 `createBatchAdoptionController` 不存在。

- [ ] **Step 6: 实现最小批量协调器**

协调器使用递增 generation、身份快照和 context 快照。`adopt()`：

1. 计算当前 candidates；空集合返回 `empty`。
2. 捕获 generation、identity、context 并设 busy。
3. 一次调用 `submitVersionIds(candidates.map(record => record.versionId))`。
4. 仅当请求仍 current 时移除 candidates 的选择并返回 `succeeded`。
5. 失败且仍 current 时返回 `{ status: "failed", error }`，不移除选择。
6. stale 请求不改变选择；finally 只能清除属于自己的 busy generation。

- [ ] **Step 7: GREEN 与下载回归**

Run:

```powershell
npm.cmd run verify:history-selection
npm.cmd run verify:history-download
```

Expected: 全部 exit 0；原顺序下载、部分失败和 401 行为不变。

- [ ] **Step 8: 提交浏览器领域单元**

```powershell
git add -- historySelection.js server/scripts/verifyHistorySelection.js
git commit -m "feat: coordinate history batch adoption"
```

---

### Task 3: 保存历史批量采纳 UI 与采纳率展示

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `workspaceRefreshCoordinator.js`
- Modify: `styles.css`
- Modify: `server/scripts/verifyHistoryUi.js`
- Create: `server/scripts/verifyHistoryBatchAdoptionUi.js`
- Modify: `server/scripts/verifyGenerationAdoptionMetricsUi.js`
- Modify: `server/scripts/verifyWorkspaceIsolationUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1 metrics `{ generatedImageCount, adoptedImageCount, adoptionRate }`。
- Consumes: Task 1 history fields and Task 2 `HistorySelection` functions/controller。
- Produces: DOM ids `workspaceAdoptedImageCount`、`workspaceAdoptionRate`、`historyGeneratedImageCount`、`historyAdoptedImageCount`、`historyAdoptionRate`、`historyAdoptableCount`、`historyAdoptSelected`。

- [ ] **Step 1: 写工作台指标契约 RED**

修改 `verifyGenerationAdoptionMetricsUi.js`，断言新 DOM id、三个新字段和旧字段消失：

```js
assert.match(html, /id="workspaceAdoptedImageCount"/);
assert.match(html, /id="workspaceAdoptionRate"/);
assert.match(app, /metrics\.adoptedImageCount/);
assert.match(app, /formatAdoptionRate\(metrics\.adoptionRate\)/);
assert.doesNotMatch(app, /metrics\.currentAdoptedCount|metrics\.cumulativeAdoptionCount/);
```

`workspaceRefreshCoordinator` 的 reset 测试期望三个节点归零，其中采纳率显示 `0.0%`。

- [ ] **Step 2: 写历史 UI 契约 RED**

创建 `verifyHistoryBatchAdoptionUi.js`，读取 HTML/app/styles 并断言：

```js
assert.match(html, /data-history-filter="sku_image"/);
assert.doesNotMatch(html, /data-history-filter="revision"/);
assert.match(html, /data-history-adoption-filter="all"/);
assert.match(html, /data-history-adoption-filter="unadopted"/);
assert.match(html, /data-history-adoption-filter="adopted"/);
assert.match(html, /id="historyAdoptSelected"/);
assert.match(html, /id="historyAdoptionRate"/);
assert.match(app, /HistorySelection\.createBatchAdoptionController/);
assert.match(app, /apiRequest\("\/api\/versions\/selection"/);
```

同时限定 `renderHistoryRecords` 函数片段包含已采纳、未采纳、不可采纳三种卡片文案和 `adoptionBlockedReason`，并检查 CSS 的筛选/状态/按钮规则都限制在各自 rule body。

- [ ] **Step 3: 运行 UI RED**

先注册：

```json
"verify:history-batch-adoption-ui": "node server/scripts/verifyHistoryBatchAdoptionUi.js"
```

Run:

```powershell
npm.cmd run verify:generation-adoption-metrics-ui
npm.cmd run verify:history-batch-adoption-ui
```

Expected: FAIL，因为新指标、状态筛选和批量按钮尚不存在。

- [ ] **Step 4: 更新工作台和历史页面结构**

工作台四卡保持“后端任务”加三项指标：生成图片、已采纳图片、采纳率。历史 hero 下增加相同三项紧凑指标。

制作方式筛选替换为：全部、AI 套图、单张制作、AI SKU 图。增加第二组 `data-history-adoption-filter`。下载工具栏增加：

```html
<span id="historyAdoptableCount">其中 0 张可采纳</span>
<button type="button" class="primary-button" id="historyAdoptSelected" disabled>采纳选中图片</button>
```

复用现有复选框，不增加第二套卡片选择控件。

- [ ] **Step 5: 接入指标与历史读模型**

增加：

```js
function formatAdoptionRate(value) {
  const rate = Number(value);
  return `${(Number.isFinite(rate) ? Math.min(Math.max(rate, 0), 1) * 100 : 0).toFixed(1)}%`;
}
```

更新工作台 reset/success 映射。`renderHistory()` 并行加载历史和 metrics，使用递增 `historyRenderGeneration` 与身份快照丢弃旧响应；历史失败才回退本地记录，metrics 失败显示 0，不让一个请求失败吞掉另一个成功结果。

`backendHistoryItemToRecord` 保留 Task 1 三个字段。`renderHistoryRecords` 使用：

```js
HistorySelection.filterRecords(allRecords, {
  workflow: currentHistoryFilter,
  adoption: currentHistoryAdoptionFilter
});
```

本地缓存记录统一设 `adoptionEligible: false`、`adoptionBlockedReason: "仅后端历史支持采纳"`，避免向真实 API 提交本地 ID。

- [ ] **Step 6: 接入批量采纳控制器**

创建控制器时注入当前用户、history context、`currentHistoryRecords`、现有 selection state 和：

```js
submitVersionIds: (versionIds) => apiRequest("/api/versions/selection", {
  method: "PATCH",
  body: { versionIds }
})
```

按钮点击行为：

- 开始：显示 `正在采纳 M 张…`，禁用下载、筛选、复选框和重复采纳。
- `succeeded`：显示 `成功采纳 M 张，采纳率已更新。`，调用 `renderHistory()`。
- `failed`：显示安全错误，选择保持不变。
- `stale`：不更新当前页面文案。
- `empty`/`busy`：不发请求。

`updateHistorySelectionControls` 使用 controller candidates 计算 M。已采纳和不可采纳记录仍可勾选下载，但不进入 M。

- [ ] **Step 7: 增加可观察 VM 测试**

扩展 `verifyWorkspaceIsolationUi.js` 的 VM DOM/请求夹具：

1. 注入混合历史记录并勾选 4 张，点击批量采纳只发一个请求且 `versionIds` 只含可写、真实、从未采纳记录。
2. 成功后只移除成功项并触发历史/metrics reload。
3. 409/403 失败保留选择并显示错误。
4. 身份切换或新的 render generation 使旧响应 stale，不显示成功。
5. 同图位两个不同 versionId 同时出现在请求中。

不要只用源码正则代替上述行为测试。

- [ ] **Step 8: GREEN 与关联回归**

把新验证加入总 `verify`，运行：

```powershell
npm.cmd run verify:history-selection
npm.cmd run verify:history-adoption-read-model
npm.cmd run verify:history-batch-adoption-ui
npm.cmd run verify:history-ui
npm.cmd run verify:history-download
npm.cmd run verify:generation-adoption-metrics-ui
npm.cmd run verify:workspace-ui
npm.cmd run verify:generation-ui
npm.cmd run verify:http
```

Expected: 全部 exit 0；历史下载、身份隔离和生成工作区无回归。

- [ ] **Step 9: 提交 UI**

```powershell
git add -- index.html app.js workspaceRefreshCoordinator.js styles.css server/scripts/verifyHistoryUi.js server/scripts/verifyHistoryBatchAdoptionUi.js server/scripts/verifyGenerationAdoptionMetricsUi.js server/scripts/verifyWorkspaceIsolationUi.js package.json
git commit -m "feat: adopt generated images from history"
```

---

### Task 4: 完整验证与交付审查

**Files:**
- Modify only when a failure directly traces to this feature.

**Interfaces:**
- Consumes: Tasks 1–3 的读模型、纯协调单元和 UI。
- Produces: 当前 HEAD 的完整验证证据和聚焦差异。

- [ ] **Step 1: 运行功能验证集合**

```powershell
npm.cmd run verify:generation-adoption-counting
npm.cmd run verify:generation-adoption-metrics
npm.cmd run verify:generation-adoption-metrics-ui
npm.cmd run verify:history-adoption-read-model
npm.cmd run verify:history-selection
npm.cmd run verify:history-batch-adoption-ui
npm.cmd run verify:history-ui
npm.cmd run verify:history-download
npm.cmd run verify:workspace-ui
npm.cmd run verify:http
```

Expected: 每条命令 exit 0，无未处理异常；采纳率始终在 `0..1`。

- [ ] **Step 2: 运行完整回归**

Run: `npm.cmd run verify`

Expected: exit 0。若发生已有长时验证的偶发超时，记录完整命令和错误，单独复跑失败检查；不得修改与本功能无关的超时或部署逻辑。

- [ ] **Step 3: 检查差异边界**

```powershell
git diff --check
git status --short
git log -5 --oneline
```

确认只包含计划列出的功能文件。主工作区现有视觉标注改动和未跟踪产物不得进入功能提交。

- [ ] **Step 4: 仅在验证产生本功能修复时提交**

若 Step 1/2 发现并修复本功能回归，逐个显式暂存实际修复文件后运行：

```powershell
git commit -m "fix: stabilize history batch adoption"
```

若没有新增修复，跳过提交。
