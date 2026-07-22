# Unified Prompt Suite Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将产品事实、六个 Prompt、六张成片和逐图保真审核合并到一个三阶段工作台，并移除独立套图画布入口，同时保留旧任务和历史版本。

**Architecture:** 保留现有服务端任务投影、生成任务、版本、保真报告和选择接口，只调整前端信息架构。`promptOptimizationWorkspace.js` 负责阶段状态、Prompt 审核和左侧保真报告，`app.js` 继续负责共享的六格结果渲染、任务轮询、版本修改和保存，通过窄桥接接口与统一工作台协作。旧 `suiteView` DOM 被移除，旧套图任务由 `openTask` 重定向到 `promptOptimizationView` 的成片阶段。

**Tech Stack:** 原生 HTML/CSS/JavaScript、Express API、Node 静态契约验证脚本。

## Global Constraints

- 采用三个阶段：产品事实 → Prompt → 成片。
- 左侧随阶段切换，右侧最终套图在三个阶段始终可见。
- 点击“生成整套并进入成片”后立即进入第三阶段，图片按图位逐张更新。
- 主导航不再显示独立“AI 套图画布”。
- 待人工确认图片正常显示；确认通过后才能选择、修改和保存。
- 明确保真失败不能通过普通人工确认绕过。
- 旧任务、旧版本、生成资源、保真报告和保存历史不得删除。
- 不修改图片生成 Provider 或保真判定算法。
- 所有行为修改必须先有失败测试，再写生产代码。

---

## File Structure

- `index.html`：统一工作台的三阶段结构、右侧六格结果、成片审核与修改控件；移除旧套图独立页面和导航入口。
- `promptOptimizationWorkspace.js`：工作台阶段状态、Prompt 卡片、生成后自动切换、保真报告加载与人工确认。
- `app.js`：共享结果网格渲染、旧任务打开、任务轮询、图像选择、修改、保存历史；所有套图选择器指向统一工作台。
- `styles.css`：C 方案布局、阶段导航、固定结果区、非遮罩式待确认状态和响应式规则。
- `server/scripts/verifyPromptOptimizationUi.js`：统一工作台、阶段切换、Prompt 去重、保真审核契约。
- `server/scripts/verifyGenerationUi.js`：导航移除、旧任务重定向、结果渲染、选择修改和保存契约。

### Task 1: 建立统一工作台骨架并移除独立入口

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `index.html`
- Modify: `app.js`

**Interfaces:**
- Produces: `#temuWorkspaceStages`、`[data-temu-stage]`、`[data-temu-stage-panel]`、`#temuSuiteResults`、`#suiteArtboards`。
- Produces: `showView("suite")` 兼容重定向到 `promptOptimization`。
- Consumes: 现有 `.suite-artboard`、`#revisionPrompt`、`#applyRevision`、`#approveSuite` 控件约定。

- [ ] **Step 1: 写失败的结构契约测试**

在 `verifyPromptOptimizationUi.js` 增加：

```js
expect(html.includes('id="temuWorkspaceStages"'), "Unified workspace exposes three stages");
for (const stage of ["facts", "prompts", "results"]) {
  expect(html.includes(`data-temu-stage="${stage}"`), `Unified workspace exposes ${stage} stage`);
  expect(html.includes(`data-temu-stage-panel="${stage}"`), `Unified workspace exposes ${stage} panel`);
}
expect(html.includes('id="temuSuiteResults"'), "Unified workspace keeps a persistent suite result pane");
expect((html.match(/class="suite-artboard generation-slot/g) || []).length === 6, "Unified workspace contains six result slots");
```

在 `verifyGenerationUi.js` 增加并替换旧入口断言：

```js
expect(!html.includes('data-view="suite"'), "Standalone suite navigation is removed");
expect(!html.includes('id="suiteView"'), "Standalone suite view is removed");
expect(app.includes('name === "suite" ? "promptOptimization" : name'), "Legacy suite navigation redirects to the unified workspace");
```

- [ ] **Step 2: 运行测试并确认因统一结构不存在而失败**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL with `Unified workspace exposes three stages`.

Run: `npm run verify:generation-ui`

Expected: FAIL with `Standalone suite navigation is removed`.

- [ ] **Step 3: 最小实现统一 DOM 和兼容路由**

在 `index.html`：

```html
<nav class="temu-workspace-stages" id="temuWorkspaceStages" aria-label="套图制作阶段">
  <button type="button" data-temu-stage="facts" class="is-active">1 产品事实</button>
  <button type="button" data-temu-stage="prompts">2 Prompt</button>
  <button type="button" data-temu-stage="results">3 成片</button>
</nav>
<div class="temu-unified-workspace">
  <div class="temu-stage-column">
    <section data-temu-stage-panel="facts"></section>
    <section data-temu-stage-panel="prompts" hidden></section>
    <section data-temu-stage-panel="results" hidden></section>
  </div>
  <aside class="temu-suite-results" id="temuSuiteResults">
    <header><div><h3>最终套图</h3><p>生成后在这里审核、选择和保存</p></div><span id="canvasStatus">等待生成</span></header>
    <div class="suite-artboards" id="suiteArtboards"></div>
  </aside>
</div>
```

将旧画布中的六个 `.suite-artboard`、`#revisionPrompt`、`#applyRevision`、`#approveSuite`、`#suiteFeedback` 和选中计数控件搬入成片阶段或右侧结果区，删除完整 `#suiteView` 和侧栏 `data-view="suite"` 按钮。

在 `app.js` 的 `showView` 开头兼容旧调用：

```js
function showView(requestedName) {
  const name = requestedName === "suite" ? "promptOptimization" : requestedName;
  // 保留现有 view 激活、标题和滚动逻辑
}
```

从 `views` 删除 `suite` 项，并让 `canvas-mode` 不再把 Prompt 工作区当作旧画布全屏模式。

- [ ] **Step 4: 运行两项 UI 测试并确认通过**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui`

Expected: both PASS.

- [ ] **Step 5: 提交骨架改造**

```bash
git add index.html app.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js
git commit -m "feat: unify prompt and suite workspace shell"
```

### Task 2: 实现三阶段状态和 Prompt/成片联动

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `index.html`

**Interfaces:**
- Produces: `setWorkspaceStage(stage)`，其中 `stage` 为 `"facts" | "prompts" | "results"`。
- Produces: `focusPromptItem(slotInstanceId)`。
- Produces: `window.TemuPromptOptimization.openTask(taskDetail, options)`。
- Consumes: `window.FrameSuiteWorkspace.openTask(taskId)`。

- [ ] **Step 1: 写失败的阶段交互测试**

```js
expect(workspace.includes("function setWorkspaceStage"), "Workspace owns explicit stage state");
expect(workspace.includes('setWorkspaceStage("prompts")'), "Generated Prompt plan advances to Prompt stage");
expect(workspace.includes('setWorkspaceStage("results")'), "Suite generation advances immediately to result stage");
expect(workspace.includes("function focusPromptItem"), "Result selection can focus its Prompt card");
expect(!workspace.includes('class="temu-generation-result"'), "Prompt cards no longer embed generated images");
```

- [ ] **Step 2: 运行测试并确认阶段控制尚不存在**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL with `Workspace owns explicit stage state`.

- [ ] **Step 3: 实现阶段控制和精简 Prompt 卡片**

在 `promptOptimizationWorkspace.js` 增加：

```js
const WORKSPACE_STAGES = new Set(["facts", "prompts", "results"]);

function setWorkspaceStage(stage) {
  const next = WORKSPACE_STAGES.has(stage) ? stage : "facts";
  root.dataset.temuStage = next;
  root.querySelectorAll("[data-temu-stage]").forEach((button) => {
    const active = button.dataset.temuStage === next;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-current", active ? "step" : "false");
  });
  root.querySelectorAll("[data-temu-stage-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.temuStagePanel !== next;
  });
}

function focusPromptItem(slotInstanceId) {
  setWorkspaceStage("prompts");
  const card = root.querySelector(`[data-slot-instance-id="${CSS.escape(slotInstanceId)}"]`);
  card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  card?.classList.add("is-focused");
}
```

`itemCardMarkup` 删除 `<div class="temu-generation-result" data-temu-result></div>`，保留完整中文 Prompt、英文文案、技术详情和单图重新生成按钮。计划生成成功后调用 `setWorkspaceStage("prompts")`。

`generatePromptSuite` 在 `/generate-suite` 返回后立即：

```js
setWorkspaceStage("results");
document.querySelector("#temuSuiteProgress").textContent = `已启动 ${started.jobs.length} 个图位，图片完成后会逐张显示。`;
await window.FrameSuiteWorkspace.openTask(state.task.id);
```

删除该函数内逐卡 `Promise.allSettled` 轮询；统一结果区的任务级轮询成为唯一成片更新来源。

- [ ] **Step 4: 运行 Prompt UI 测试**

Run: `npm run verify:prompt-optimization-ui`

Expected: PASS.

- [ ] **Step 5: 提交阶段交互**

```bash
git add index.html promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: add staged prompt suite workflow"
```

### Task 3: 将任务结果和旧任务打开能力接入统一工作台

**Files:**
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`

**Interfaces:**
- Produces: `window.FrameSuiteWorkspace.openTask(taskId)`，始终打开统一工作台。
- Produces: `window.TemuPromptOptimization.setStage(stage)` 和 `focusSlot(slotInstanceId)`。
- Consumes: `promptSuiteDetail(detail)` 和 `GenerationLifecycle.pollPromptSuiteTask`。

- [ ] **Step 1: 写失败的旧任务与持续结果测试**

```js
expect(app.includes('showView("promptOptimization")'), "Suite tasks open in the unified workspace");
expect(app.includes('window.TemuPromptOptimization?.setStage("results")'), "Reopened suite tasks enter the result stage");
expect(app.includes("data-slot-instance-id"), "Rendered suite slots retain Prompt slot identity");
expect(app.includes("GenerationLifecycle.pollPromptSuiteTask"), "Unified result pane keeps task-level polling");
expect(!app.includes('showView("suite")'), "No task opens the removed standalone suite view");
```

- [ ] **Step 2: 运行测试并确认旧 `openTask` 仍打开 suite view**

Run: `npm run verify:generation-ui`

Expected: FAIL with `Suite tasks open in the unified workspace`.

- [ ] **Step 3: 改造 `openTask` 和结果卡片身份**

在 `renderSuiteJob` 中写入：

```js
artboard.dataset.slotInstanceId = slot.slotInstanceId || "";
artboard.dataset.versionId = version?.id || "";
artboard.dataset.verificationStatus = slot.verificationStatus || "";
```

在 `promptSuiteDetail` 的 slot 返回值中加入：

```js
slotInstanceId: entry.slotInstanceId,
slotType: entry.slotType,
```

在 `openTask` 的 suite 分支中用：

```js
showView("promptOptimization");
window.TemuPromptOptimization?.setStage("results");
window.TemuPromptOptimization?.openTask?.(detail);
renderSuiteJob(suiteDetail);
```

保留现有 `suiteOpenToken` 和 `AbortController`，防止不同任务轮询结果串台。任务未结束时继续用 `pollPromptSuiteTask` 逐次调用 `renderSuiteJob`。

结果卡片非选择区域点击时：第二阶段调用 `focusPromptItem(slotInstanceId)`，第三阶段调用 `openFidelityReview(versionId)`；没有图片时不打开大图。

- [ ] **Step 4: 运行 Generation UI 和异步生成回归**

Run: `npm run verify:generation-ui && npm run verify:async-generation`

Expected: both PASS.

- [ ] **Step 5: 提交任务桥接**

```bash
git add app.js promptOptimizationWorkspace.js server/scripts/verifyGenerationUi.js
git commit -m "feat: render suite tasks in unified workspace"
```

### Task 4: 打通可见的人工保真审核

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `app.js`
- Modify: `styles.css`

**Interfaces:**
- Produces: `openFidelityReview({ versionId, slotInstanceId })`。
- Produces: `renderVerificationReport(container, report, context)` 的 `context.onApproved` 回调。
- Consumes: `GET /api/versions/:id/verification-report`。
- Consumes: `POST /api/versions/:id/verification-report/manual-approve`，body `{ reason }`。

- [ ] **Step 1: 写失败的待确认图片与审核入口测试**

```js
expect(!styles.includes('[data-slot-status="manual_review_required"]::before'), "Manual review never covers the generated image");
expect(styles.includes(".suite-fidelity-badge"), "Manual review uses a compact badge");
expect(app.includes("fidelity-review-action"), "Manual review cards expose a review action");
expect(workspace.includes("function openFidelityReview"), "Unified workspace loads a selected fidelity report");
expect(workspace.includes("onApproved"), "Manual approval refreshes the task projection");
```

- [ ] **Step 2: 运行测试并确认遮罩与入口问题被复现**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui`

Expected: FAIL because manual review remains in the full overlay selector and no review action exists.

- [ ] **Step 3: 最小实现可见图片、审核按钮和刷新**

从全图遮罩选择器移除：

```css
.suite-artboard.generation-slot[data-slot-status="manual_review_required"]::before
```

改为：

```css
.suite-fidelity-badge {
  position: absolute;
  z-index: 7;
  top: 10px;
  left: 10px;
  padding: 5px 8px;
  border-radius: 999px;
  color: #94661a;
  background: rgba(255, 247, 222, .94);
}
```

`renderSuiteJob` 在 `manual_review_required` 时追加 `.suite-fidelity-badge` 和 `.fidelity-review-action`，但保持 `.generated-preview-image` 可见；选择按钮仍为 disabled。

在 `promptOptimizationWorkspace.js` 增加：

```js
async function openFidelityReview({ versionId, slotInstanceId }) {
  setWorkspaceStage("results");
  const container = root.querySelector("#temuSelectedFidelityReview");
  container.innerHTML = '<p class="temu-generating">正在加载保真报告…</p>';
  try {
    const data = await apiRequest(`/api/versions/${versionId}/verification-report`);
    renderVerificationReport(container, data.report, {
      version: { id: versionId },
      onApproved: () => window.FrameSuiteWorkspace?.openTask(state.task.id)
    });
  } catch (error) {
    container.innerHTML = `<p class="temu-error">${escape(error.message)}</p>`;
  }
}
```

在 `renderVerificationReport` 人工确认成功后执行：

```js
renderVerificationReport(container, data.report, context);
await context.onApproved?.(data.report);
```

- [ ] **Step 4: 运行 UI 和保真服务回归**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui && npm run verify:fidelity-provider`

Expected: all PASS.

- [ ] **Step 5: 提交保真审核链路**

```bash
git add app.js promptOptimizationWorkspace.js styles.css server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js
git commit -m "feat: review suite fidelity without hiding images"
```

### Task 5: 恢复统一工作台内的选择、修改、保存和历史

**Files:**
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `app.js`
- Modify: `index.html`

**Interfaces:**
- Consumes: `POST /api/revision-batches`。
- Consumes: `PATCH /api/versions/selection`，body `{ versionIds }`。
- Produces: 保真通过图片可选择、可修改、可保存；其他状态不可选择。

- [ ] **Step 1: 写失败的统一控件测试**

```js
expect(html.includes('id="temuSuiteRevisionPrompt"'), "Unified result stage exposes revision input");
expect(html.includes('id="temuSaveSelectedSuite"'), "Unified result stage exposes explicit save action");
expect(app.includes('slot.status === "succeeded"'), "Only fidelity-passed result slots are selectable");
expect(app.includes('apiRequest("/api/revision-batches"'), "Unified workspace preserves per-image revisions");
expect(app.includes('apiRequest("/api/versions/selection"'), "Unified workspace preserves saved history selection");
```

- [ ] **Step 2: 运行测试并确认新控件 ID 尚未接入**

Run: `npm run verify:generation-ui`

Expected: FAIL with `Unified result stage exposes revision input`.

- [ ] **Step 3: 迁移控件并更新选择器**

将旧控件更名并放入成片阶段：

```html
<textarea id="temuSuiteRevisionPrompt" disabled placeholder="描述需要修改的内容"></textarea>
<button type="button" id="temuApplySuiteRevision" disabled>修改选中的图片</button>
<button type="button" id="temuSaveSelectedSuite" disabled>保存选中图片</button>
<div id="temuSuiteFeedback" role="status" aria-live="polite"></div>
```

`app.js` 使用集中选择器常量，避免再次依赖被移除页面：

```js
const suiteUi = {
  revisionPrompt: "#temuSuiteRevisionPrompt",
  applyRevision: "#temuApplySuiteRevision",
  saveSelection: "#temuSaveSelectedSuite",
  feedback: "#temuSuiteFeedback"
};
```

保存历史标题从 `currentSuiteGeneration.task.productName || task.title` 获取，Prompt 从当前 job 或对应 Prompt item 获取，不再读取被删除的 `#suiteProduct` 和 `#suitePrompt`。

- [ ] **Step 4: 运行生成、修改和历史回归**

Run: `npm run verify:generation-ui && npm run verify:revision-batches && npm run verify:http`

Expected: all PASS.

- [ ] **Step 5: 提交操作迁移**

```bash
git add index.html app.js server/scripts/verifyGenerationUi.js
git commit -m "feat: manage suite results inside prompt workspace"
```

### Task 6: 完成 C 方案样式、响应式布局和完整验证

**Files:**
- Modify: `styles.css`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Produces: 宽屏左 41% / 右 59% 布局；窄屏单列但结果区仍可访问。
- Consumes: Tasks 1–5 的统一 DOM 类名和状态属性。

- [ ] **Step 1: 写失败的样式契约测试**

```js
expect(styles.includes(".temu-unified-workspace"), "Unified workspace has an explicit layout system");
expect(styles.includes("grid-template-columns: minmax(360px, 41%) minmax(500px, 59%)"), "Desktop follows the approved C layout ratio");
expect(styles.includes(".temu-workspace-stages"), "Stage navigation has explicit styling");
expect(styles.includes("@media") && styles.includes(".temu-unified-workspace"), "Unified workspace has a responsive fallback");
```

- [ ] **Step 2: 运行 UI 测试并确认布局样式尚未完成**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui`

Expected: FAIL with `Unified workspace has an explicit layout system`.

- [ ] **Step 3: 实现定稿样式**

```css
.temu-unified-workspace {
  display: grid;
  grid-template-columns: minmax(360px, 41%) minmax(500px, 59%);
  min-height: calc(100vh - 190px);
  border: 1px solid var(--line);
  border-radius: var(--panel-radius);
  overflow: hidden;
  background: var(--surface-raised);
}

.temu-suite-results .suite-artboards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 1100px) {
  .temu-unified-workspace { grid-template-columns: 1fr; }
  .temu-suite-results { border-left: 0; border-top: 1px solid var(--line); }
}

@media (max-width: 720px) {
  .temu-suite-results .suite-artboards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
```

复用现有日间主题变量，不添加强渐变背景，不使用全屏审核遮罩。

- [ ] **Step 4: 运行完整自动验证**

Run: `npm run verify`

Expected: PASS with exit code 0.

- [ ] **Step 5: 在本地浏览器验证主流程**

Run: `npm run dev`

Verify:

1. 套图入口直接打开统一工作台。
2. 产品事实 → Prompt → 成片切换正常。
3. 右侧六格在三个阶段均可见。
4. 生成后自动进入成片并逐张更新。
5. 待确认图片可见并能打开报告。
6. 人工确认后选择按钮解锁。
7. 修改单图后旧版本保留。
8. 保存后“保存历史”出现版本。
9. 旧套图任务从任务列表打开时进入成片阶段。

- [ ] **Step 6: 提交样式与最终回归**

```bash
git add styles.css server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js
git commit -m "style: finalize unified suite workspace"
```

## Self-Review

- Spec coverage: 三阶段、固定结果区、旧入口移除、自动进入成片、逐图进度、Prompt 去重、人工保真、选择修改保存、历史、旧任务兼容和响应式布局均有对应任务。
- Placeholder scan: 所有步骤均包含明确文件、接口、代码、命令和预期结果。
- Type consistency: 阶段名统一使用 `facts | prompts | results`；图位身份统一使用 `slotInstanceId`；人工确认刷新统一通过 `context.onApproved`；旧任务入口统一使用 `FrameSuiteWorkspace.openTask(taskId)`。
