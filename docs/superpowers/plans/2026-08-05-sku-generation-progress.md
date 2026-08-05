# SKU Generation Progress Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show truthful, continuously updated APIMart submission, generation, return, auto-save, and failure details while each two-image SKU job runs.

**Architecture:** Keep the existing one-second `GenerationLifecycle.pollJob` flow and persisted Job/Slot model. Extend the SKU controller to retain every polled detail, derive safe SKU-specific summary text in `skuImageWorkspace.js`, and render a compact overall status plus two Slot rows using the shared lifecycle copy. Normalize APIMart connection timeout errors at the transport boundary so the UI receives an actionable category.

**Tech Stack:** Node.js, Express, browser JavaScript, PostgreSQL-backed generation jobs, `undici`, existing Node assertion verification scripts, HTML/CSS.

## Global Constraints

- Keep exactly two texture SKU outputs per generation.
- Successful outputs remain automatically saved to history through `generationService.completeSlot`; do not add a manual save action.
- Continue polling once per second; do not add SSE, WebSocket, or database fields.
- Show current stage, completed count, sanitized error copy, and APIMart `task_id`; never show API keys, headers, stacks, or raw JSON.
- Preserve successful partial results and show both successful and failed counts.
- Reuse the existing reference upload and regeneration lifecycle.
- Preserve unrelated dirty-worktree changes in `app.js`, `index.html`, `server/scripts/verifyMultiImageUpload.js`, `styles.css`, and `tmp/`; stage only task-owned hunks/files.

---

### Task 1: Normalize APIMart connect timeouts

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:18-35`
- Modify: `server/providers/providerTransport.js:11-32`

**Interfaces:**
- Consumes: `classifyTransportError(error, context)` from `server/providers/providerTransport.js`.
- Produces: timeout diagnostics shaped as `{ failureCategory: "timeout", retryable: true, userMessage: string }` for both `Connect Timeout Error` and ordinary timeout wording.

- [ ] **Step 1: Write the failing timeout classification assertions**

Add this immediately after the existing TLS diagnostic assertions in `server/scripts/verifyProviderContracts.js`:

```js
const connectTimeoutDiagnostic = classifyTransportError(
  new Error("Connect Timeout Error (attempted address: api.apimart.ai:443, timeout: 10000ms)"),
  { proxyUrl: "http://127.0.0.1:7897" }
);
expect(connectTimeoutDiagnostic.failureCategory === "timeout", "Undici connect timeouts should be categorized as timeout");
expect(connectTimeoutDiagnostic.retryable === true, "Connect timeouts should remain retryable before task acceptance");
expect(connectTimeoutDiagnostic.userMessage.includes("超时"), "Connect timeout diagnostics should use actionable Chinese copy");
```

- [ ] **Step 2: Run the provider contract test and verify RED**

Run: `npm.cmd run verify:providers`

Expected: FAIL with `Undici connect timeouts should be categorized as timeout` because the current `timed? out` expression does not match `Connect Timeout Error`.

- [ ] **Step 3: Implement the minimal transport classification**

In `classifyTransportError`, replace the timeout check and make timeout copy safe and explicit:

```js
if (!failureCategory && /timed? out|timeout/i.test(message)) failureCategory = "timeout";
// keep the existing network/proxy classification checks

const userMessage = failureCategory === "proxy_unavailable"
  ? "本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。"
  : failureCategory === "timeout"
    ? "连接 APIMart 超时，请检查代理或网络后重试。"
    : proxyConfigured && failureCategory === "network"
      ? "代理链路或 APIMart 上游网络连接异常。"
      : message;
```

- [ ] **Step 4: Run the provider contract test and verify GREEN**

Run: `npm.cmd run verify:providers`

Expected: PASS with exit code 0 and no failed assertion.

- [ ] **Step 5: Commit the timeout normalization**

```powershell
git add -- server/providers/providerTransport.js server/scripts/verifyProviderContracts.js
git commit -m "fix: classify APIMart connection timeouts"
```

---

### Task 2: Preserve live SKU Job, Slot, and partial-result detail

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js:1-190`
- Modify: `skuImageWorkspace.js:103-173`

**Interfaces:**
- Consumes: polled detail `{ job, versions, assets }` from `GET /api/generation-jobs/:jobId`.
- Produces: `state.groups.texture` containing the latest `job`, partial `versions`, partial `assets`, `phase`, and the most specific sanitized `error`.

- [ ] **Step 1: Write the failing live-detail controller test**

Add a test that pauses polling after an intermediate update:

```js
async function verifyLiveJobAndPartialResultUpdates() {
  const updateObserved = createDeferred();
  const finishPolling = createDeferred();
  const { controller } = createScenario({
    pollJob: async ({ onUpdate }) => {
      onUpdate({
        job: {
          id: "job_live",
          status: "running",
          requestedCount: 2,
          completedCount: 1,
          failedCount: 0,
          slots: [
            { index: 1, status: "succeeded", upstreamTaskId: "task_live_1" },
            { index: 2, status: "polling", upstreamTaskId: "task_live_2" }
          ]
        },
        versions: [{ id: "version_live_1", assetId: "asset_live_1" }],
        assets: [{ id: "asset_live_1", url: "/live-1.png" }]
      });
      updateObserved.resolve();
      return finishPolling.promise;
    }
  });
  controller.setFiles([{ name: "live.png" }]);
  controller.setPrompt("Show live progress.");
  const pending = controller.generate();
  await updateObserved.promise;
  const group = controller.getState().groups.texture;
  assert.equal(group.job.completedCount, 1);
  assert.deepEqual(group.versions.map((item) => item.id), ["version_live_1"]);
  assert.deepEqual(group.assets.map((item) => item.id), ["asset_live_1"]);
  finishPolling.resolve(completedDetail("job_live"));
  await pending;
}
```

Adjust `createScenario(overrides = {})` so `overrides.pollJob || pollJob` can be injected, and call the new test from `main()`.

- [ ] **Step 2: Run the SKU UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because `onUpdate` currently retains only `next.job`, not partial `versions` or `assets`.

- [ ] **Step 3: Implement minimal live-detail retention**

Add a controller-local helper and use it for every poll update:

```js
function applyJobDetail(kind, detail = {}) {
  const group = state.groups[kind];
  updateGroup(kind, {
    job: detail.job || group.job,
    versions: Array.isArray(detail.versions) ? detail.versions : group.versions,
    assets: Array.isArray(detail.assets) ? detail.assets : group.assets
  });
}
```

Change the poll callback to:

```js
onUpdate: (next) => {
  if (isCurrent()) applyJobDetail("texture", next);
}
```

At terminal completion, call `applyJobDetail("texture", detail)` before setting `phase` and `error`, so the final render cannot lose partial successes.

- [ ] **Step 4: Add the failing specific-failure preservation assertion**

Create a terminal failed detail with one Slot error:

```js
const failedDetail = {
  job: {
    id: "job_timeout",
    status: "failed",
    requestedCount: 2,
    completedCount: 0,
    failedCount: 2,
    slots: [{
      index: 1,
      status: "failed",
      failureCategory: "timeout",
      errorMessage: "连接 APIMart 超时，请检查代理或网络后重试。"
    }]
  },
  versions: [],
  assets: []
};
```

Assert after generation finishes:

```js
assert.equal(
  controller.getState().groups.texture.error,
  "连接 APIMart 超时，请检查代理或网络后重试。"
);
```

- [ ] **Step 5: Run the SKU UI test and verify the new assertion is RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because the current terminal code replaces the Slot error with `已生成 0/2，请重新生成`.

- [ ] **Step 6: Preserve the most specific terminal error**

Add and use this controller-local helper:

```js
function jobFailureCopy(job, completedCount) {
  const failedSlot = job?.slots?.find((slot) => slot.status === "failed");
  return failedSlot?.lastErrorMessage
    || failedSlot?.errorMessage
    || `已返回并保存 ${completedCount}/2，请重新生成`;
}
```

Use `jobFailureCopy(detail.job, versions.length)` whenever a terminal detail is not a complete two-result success.

- [ ] **Step 7: Run the SKU UI test and verify GREEN**

Run: `npm.cmd run verify:sku-image-ui`

Expected: PASS with exit code 0.

- [ ] **Step 8: Commit controller progress data**

```powershell
git add -- skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "feat: retain live SKU generation detail"
```

---

### Task 3: Render APIMart progress and Slot diagnostics

**Files:**
- Modify: `index.html:959-966`
- Modify: `styles.css:9190-9260`
- Modify: `skuImageWorkspace.js:199-291`
- Modify: `server/scripts/verifySkuImageUi.js:500-610`

**Interfaces:**
- Consumes: `state.phase`, `state.message`, and `state.groups.texture.{phase,job,versions,error}` from Task 2; `GenerationLifecycle.slotStatusCopy(slot)` from `generationLifecycle.js`.
- Produces: `skuProgressCopy(state)` and `skuSlotProgress(slot)` pure view-model helpers plus DOM targets `#skuImageProgressSummary` and `#skuImageSlotProgress`.

- [ ] **Step 1: Write failing pure-copy tests**

Export `skuProgressCopy` and `skuSlotProgress` from the wished-for module API, then add assertions before implementation:

```js
const {
  createController,
  mount,
  skuProgressCopy,
  skuSlotProgress
} = require("../../skuImageWorkspace.js");

assert.equal(
  skuProgressCopy({
    phase: "generating",
    groups: { texture: { job: { requestedCount: 2, completedCount: 1, failedCount: 0 } } }
  }),
  "已返回并保存 1/2 · APIMart 仍在生成"
);
assert.equal(
  skuProgressCopy({
    phase: "ready",
    groups: { texture: { job: { status: "succeeded", requestedCount: 2, completedCount: 2, failedCount: 0 } } }
  }),
  "2 张均已返回并保存到历史"
);
assert.deepEqual(
  skuSlotProgress({ index: 2, status: "polling", upstreamTaskId: "task_apimart_2" }),
  { label: "结果 2", status: "任务已提交，正在等待 APIMart 生成结果", taskId: "task_apimart_2", tone: "active" }
);
```

- [ ] **Step 2: Run the SKU UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because `skuProgressCopy` and `skuSlotProgress` are not exported.

- [ ] **Step 3: Implement the pure progress helpers**

Resolve the already-loaded shared lifecycle in the UMD wrapper:

```js
(function expose(root, factory) {
  const lifecycle = root?.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle.js") : null);
  const api = factory(lifecycle);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSkuImageWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (lifecycle) => {
  // existing module body
}));
```

Then implement only SKU-specific aggregation:

```js
const requestedCount = (job) => Number(job?.requestedCount || job?.slots?.length || 2);

function skuProgressCopy(state = {}) {
  if (state.phase === "uploading") return "正在上传商品参考图";
  if (state.phase === "submitting") return "正在创建生成任务并提交 APIMart";
  const job = state.groups?.texture?.job;
  if (!job) return "准备生成 2 张 SKU 图";
  const requested = requestedCount(job);
  const completed = Number(job.completedCount || 0);
  const failed = Number(job.failedCount || 0);
  if (job.status === "succeeded" && completed === requested) return `${requested} 张均已返回并保存到历史`;
  if (job.status === "failed" || job.status === "partial_failed") {
    return `已返回并保存 ${completed}/${requested}${failed ? ` · ${failed} 张失败` : ""}`;
  }
  return `已返回并保存 ${completed}/${requested} · APIMart 仍在生成`;
}

function skuSlotProgress(slot = {}) {
  const status = lifecycle?.slotStatusCopy(slot) || "等待生成";
  const tone = slot.status === "failed" ? "failed"
    : slot.status === "succeeded" ? "success"
      : ["submitting", "polling", "waiting_recovery", "saving"].includes(slot.status) ? "active" : "idle";
  return { label: `结果 ${slot.index || 1}`, status, taskId: slot.upstreamTaskId || "", tone };
}
```

Return both helpers from the module API.

- [ ] **Step 4: Add failing static and mounted DOM assertions**

Extend the required HTML contract list with:

```js
'id="skuImageProgressSummary"',
'id="skuImageSlotProgress"'
```

In the mounted test, feed a live Job with one succeeded Slot and one polling Slot, then assert:

```js
assert.equal(byId("skuImageProgressSummary").textContent, "已返回并保存 1/2 · APIMart 仍在生成");
const rows = byId("skuImageSlotProgress").children;
assert.equal(rows.length, 2);
assert.ok(rows[1].textContent.includes("任务已提交，正在等待 APIMart 生成结果"));
assert.ok(rows[1].textContent.includes("task_live_2"));
assert.ok(!rows[1].textContent.includes("apiKey"));
```

- [ ] **Step 5: Run the SKU UI test and verify DOM assertions are RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because the new DOM targets and rendering do not exist.

- [ ] **Step 6: Add the compact progress markup**

Inside the SKU result group, after its header and before `#skuImageTextureResults`, add:

```html
<div class="sku-image-progress" aria-live="polite">
  <strong id="skuImageProgressSummary">准备生成 2 张 SKU 图</strong>
  <div id="skuImageSlotProgress" class="sku-image-slot-progress"></div>
</div>
```

- [ ] **Step 7: Render both Slot rows from the persisted Job**

Add a `renderProgress(state)` helper in `mount()`:

```js
const renderProgress = (state) => {
  setStatus("skuImageProgressSummary", skuProgressCopy(state));
  const target = byId("skuImageSlotProgress");
  if (!target) return;
  target.replaceChildren();
  const job = state.groups.texture.job;
  const slots = job?.slots?.length
    ? job.slots
    : Array.from({ length: 2 }, (_, index) => ({ index: index + 1, status: "queued" }));
  slots.forEach((slot) => {
    const progress = skuSlotProgress(slot);
    const row = documentRef.createElement("div");
    row.className = `sku-image-slot-status is-${progress.tone}`;
    row.textContent = `${progress.label} · ${progress.status}${progress.taskId ? ` · APIMart 任务：${progress.taskId}` : ""}`;
    target.append(row);
  });
};
```

Call `renderProgress(state)` from `defaultRender`. Keep `#skuImageTextureStatus` as a short final/error headline, but ensure a Slot error takes precedence over generic count copy.

- [ ] **Step 8: Style the compact progress panel**

Add focused styles adjacent to existing SKU result styles:

```css
.sku-image-progress {
  display: grid;
  gap: 8px;
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-soft);
}

.sku-image-progress > strong {
  font-size: 13px;
}

.sku-image-slot-progress {
  display: grid;
  gap: 6px;
}

.sku-image-slot-status {
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 12px;
}

.sku-image-slot-status.is-active { color: var(--accent); }
.sku-image-slot-status.is-success { color: var(--mint); }
.sku-image-slot-status.is-failed { color: var(--danger); }
```

- [ ] **Step 9: Run the focused UI and provider verification**

Run:

```powershell
npm.cmd run verify:sku-image-ui
npm.cmd run verify:generation-ui
npm.cmd run verify:providers
```

Expected: all three commands PASS with exit code 0.

- [ ] **Step 10: Commit the visible progress UI**

Because `index.html` and `styles.css` already contain unrelated user edits, stage only reviewed task hunks with `git add -p`, then stage the task-owned files:

```powershell
git add -p -- index.html styles.css
git add -- skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git diff --cached --check
git commit -m "feat: show SKU APIMart generation progress"
```

---

### Task 4: Regression verification and operational handoff

**Files:**
- Verify only; do not modify files unless a failing test identifies a task-owned regression.

**Interfaces:**
- Consumes: completed Tasks 1-3.
- Produces: fresh verification evidence and a restarted backend serving the new frontend script.

- [ ] **Step 1: Run the full project verification**

Run: `npm.cmd run verify`

Expected: every verification script passes and the command exits 0.

- [ ] **Step 2: Review the final diff for scope**

Run:

```powershell
git status --short
git log -4 --oneline
git diff HEAD~2 -- server/providers/providerTransport.js server/scripts/verifyProviderContracts.js skuImageWorkspace.js server/scripts/verifySkuImageUi.js index.html styles.css
```

Expected: only timeout classification, SKU live state, progress markup/styles, and their tests are part of the feature commits; unrelated dirty files remain untouched.

- [ ] **Step 3: Restart the backend without submitting a paid generation**

Stop only the verified Node process listening on port 3000, then start `node server/index.js` using the established persistent Windows launch method. Poll `/api/health` until it returns HTTP 200 and fetch `/skuImageWorkspace.js` to confirm the new progress helper is served.

Do not call the SKU generation POST endpoint during operational verification.

- [ ] **Step 4: Provide manual acceptance steps**

Ask the user to hard-refresh, choose one or two reference images, enter a Prompt, and click generation. Expected visible sequence:

```text
正在创建生成任务并提交 APIMart
结果 1 · 正在向 APIMart 提交图片
结果 1 · 任务已提交，正在等待 APIMart 生成结果 · APIMart 任务：task_...
已返回并保存 1/2 · APIMart 仍在生成
2 张均已返回并保存到历史
```

If the network timeout recurs, expected final copy is `连接 APIMart 超时，请检查代理或网络后重试。`, with no generic `已生成 0/2` replacing it.
