# SKU Sidebar Parallel Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `sku_image` as a fourth sidebar task group with independent parallel task switching, while ensuring suite and single “new task” actions preserve the previously open draft or server task.

**Architecture:** Keep the existing server task and SKU generation flow unchanged. Extend the shared sidebar grouping and application coordinator wiring for `sku_image`, add one explicit blank-reset operation to the existing SKU controller, and move suite/single draft capture ahead of workspace disposal so switching never persists cleared state.

**Tech Stack:** Browser JavaScript, Node.js verification scripts using `node:assert/strict`, IndexedDB draft storage, existing FRAME task summary APIs and generation lifecycle polling.

## Global Constraints

- The internal SKU page DOM, fields, generation steps, API calls, and result layout must not change.
- Suite and single create a local draft immediately; SKU creates no local draft and enters the sidebar only after its existing upload/submission flow creates a server task.
- Switching away from a task may abort page-local polling, but must not cancel or mutate the server task.
- Preserve existing sidebar permissions, unread state, polling interval, folding behavior, and safe sidebar-removal semantics.
- Do not add a SKU IndexedDB draft type or change server concurrency policy.
- Make surgical changes only; do not refactor unrelated workspace, history, product library, or precision code.

## File Structure

- `app.js`: expose a testable save-before-dispose helper; wire the fourth workflow into active-view detection, new-task handling, task deletion cleanup, and workspace rendering.
- `workspaceTaskList.js`: define and render `sku_image` as a grouped workflow using the existing generic group controller.
- `index.html`: add the fourth sidebar group between single and precision using existing sidebar markup/classes.
- `skuImageWorkspace.js`: add an explicit blank reset that invalidates old async runs and clears the already existing controller state without changing markup.
- `server/scripts/verifyWorkspaceCoordinator.js`: verify the save-before-dispose ordering and failure boundary with real helper behavior.
- `server/scripts/verifyMultiTaskWorkspaceUi.js`: verify fourth-group data behavior, markup, active workflow routing, and new-task dispatch.
- `server/scripts/verifySkuImageUi.js`: verify controller reset, stale result isolation, and unchanged SKU UI contract.
- `server/scripts/verifySidebarTaskVisual.js`: extend the existing browser-capable sidebar check to include the fourth group at the current narrow sidebar width.

---

### Task 1: Preserve Suite and Single State Before Detaching the Old Workspace

**Files:**
- Modify: `app.js:1-7, 283-306`
- Modify: `server/scripts/verifyWorkspaceCoordinator.js`

**Interfaces:**
- Consumes: a stored local draft, a synchronous `capture()` callback, an optional `dispose()` callback, `draftStore.put(userId, draft)`, and a `now()` timestamp source.
- Produces: `saveLocalDraftBeforeDispose({ userId, draft, capture, dispose, put, now }) -> Promise<object|null>` exported from `app.js` for browser use and Node verification.

- [ ] **Step 1: Write failing tests for ordering and save failure**

Add this import to `server/scripts/verifyWorkspaceCoordinator.js`:

```js
const { saveLocalDraftBeforeDispose } = require("../../app");
```

Add a verification function that proves capture happens before disposal and that the literal captured values are persisted:

```js
async function verifyLocalDraftSavedBeforeDispose() {
  const events = [];
  let persisted = null;
  const draft = {
    id: "draft_suite", userId: "user_a", workflowType: "suite", title: "Old title",
    selectedAssets: ["asset_old"], attachments: [], formState: {}, updatedAt: "old"
  };

  const saved = await saveLocalDraftBeforeDispose({
    userId: "user_a",
    draft,
    capture: () => {
      events.push("capture");
      return { title: "Rose suite", formState: { productName: "Rose" }, selectedAssets: ["asset_new"] };
    },
    dispose: () => events.push("dispose"),
    put: async (_userId, value) => { events.push("put"); persisted = value; },
    now: () => "2026-08-13T10:00:00.000Z"
  });

  assert.deepEqual(events, ["capture", "put", "dispose"]);
  assert.equal(persisted.formState.productName, "Rose");
  assert.deepEqual(persisted.selectedAssets, ["asset_new"]);
  assert.equal(persisted.updatedAt, "2026-08-13T10:00:00.000Z");
  assert.deepEqual(saved, persisted);
}
```

Add a second case that names the data-loss break: a failed write must not dispose the current workspace.

```js
async function verifyFailedDraftSaveKeepsWorkspaceAttached() {
  let disposed = false;
  await assert.rejects(() => saveLocalDraftBeforeDispose({
    userId: "user_a",
    draft: { id: "draft_single", selectedAssets: [], attachments: [] },
    capture: () => ({ formState: { prompt: "keep me" } }),
    dispose: () => { disposed = true; },
    put: async () => { throw new Error("quota full"); },
    now: () => "2026-08-13T10:00:00.000Z"
  }), /quota full/);
  assert.equal(disposed, false);
}
```

Call both functions from `main()` before `verifyQueuedHandoff()`.

- [ ] **Step 2: Run the coordinator verification and confirm RED**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
```

Expected: FAIL because `saveLocalDraftBeforeDispose` is not exported by `app.js`.

- [ ] **Step 3: Implement the minimal save-before-dispose helper**

Add near the other top-level testable helpers in `app.js`:

```js
async function saveLocalDraftBeforeDispose({ userId, draft, capture, dispose = () => {}, put, now = () => new Date().toISOString() }) {
  const captured = capture?.();
  if (!captured) {
    dispose();
    return null;
  }
  const timestamp = now();
  const updated = {
    ...draft,
    title: captured.title ?? draft.title,
    formState: captured.formState || captured,
    selectedAssets: captured.selectedAssets || draft.selectedAssets,
    attachments: captured.attachments || draft.attachments,
    updatedAt: timestamp,
    lastViewedAt: timestamp
  };
  await put(userId, updated);
  dispose();
  return updated;
}
```

Export it alongside the existing Node-testable functions:

```js
module.exports = {
  createProductStandardizationAvailability,
  createSingleWorkspaceState,
  dispatchGenerationWorkspace,
  saveLocalDraftBeforeDispose
};
```

Replace the local-draft branch of `saveActiveView` with workflow-specific callbacks passed into the helper:

```js
const capture = draft.workflowType === "suite"
  ? () => window.TemuPromptOptimization?.captureDraft?.()
  : () => window.FrameSingleWorkspace?.captureSingleDraft?.();
const dispose = draft.workflowType === "suite"
  ? () => window.TemuPromptOptimization?.disposeActiveTask?.()
  : () => window.FrameSingleWorkspace?.disposeSingleTask?.();
await saveLocalDraftBeforeDispose({
  userId,
  draft,
  capture,
  dispose,
  put: (ownerId, updated) => generationDraftStore.put(ownerId, updated)
});
```

Do not dispose either workspace before calling `capture()`.

- [ ] **Step 4: Run focused and neighboring tests and confirm GREEN**

Run:

```powershell
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:workspace-drafts
npm.cmd run verify:multi-task-workspace-ui
```

Expected: all PASS. The ordering test must observe `capture`, then `put`, then `dispose`.

- [ ] **Step 5: Commit the safe-switch slice**

```powershell
git add -- app.js server/scripts/verifyWorkspaceCoordinator.js
git commit -m "fix: preserve drafts before workspace switching"
```

---

### Task 2: Add SKU as the Fourth Sidebar Task Group

**Files:**
- Modify: `workspaceTaskList.js:10-12, 94-101, 278-296`
- Modify: `index.html:32-45`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js:40-78`
- Modify: `server/scripts/verifySidebarTaskVisual.js`

**Interfaces:**
- Consumes: task summaries with `workflowType: "sku_image"` returned by the existing `/api/tasks/summaries` endpoint.
- Produces: `groupWorkspaceEntries(entries).sku_image`, sidebar markup with `data-generation-task-group="sku_image"`, and `id="newSkuImageTask"` using the existing generic group behavior.

- [ ] **Step 1: Change the grouping test from exclusion to fourth-group behavior**

Update the fixture in `server/scripts/verifyMultiTaskWorkspaceUi.js` to contain two SKU tasks with literal timestamps:

```js
{ id: "sku_old", workflowType: "sku_image", updatedAt: "2026-08-01T03:30:00Z" },
{ id: "sku_new", workflowType: "sku_image", updatedAt: "2026-08-01T04:00:00Z" }
```

Replace the old exclusion assertion with:

```js
assert.equal(grouped.sku_image.count, 2);
assert.equal(grouped.sku_image.latest.id, "sku_new");
assert.deepEqual(grouped.sku_image.entries.map((entry) => entry.id), ["sku_new", "sku_old"]);
assert.deepEqual(visibleGroupEntries(grouped.sku_image, false).map((entry) => entry.id), ["sku_new"]);
```

Update the markup assertions:

```js
assert(html.includes('id="newSkuImageTask"'));
for (const workflow of ["suite", "single", "sku_image", "precision"]) {
  assert(html.includes(`data-generation-task-group="${workflow}"`));
  assert(html.includes(`data-task-workflow="${workflow}"`));
}
assert(
  html.indexOf('data-generation-task-group="single"')
    < html.indexOf('data-generation-task-group="sku_image"')
);
assert(
  html.indexOf('data-generation-task-group="sku_image"')
    < html.indexOf('data-generation-task-group="precision"')
);
```

- [ ] **Step 2: Extend the visual verification for the fourth group**

In `server/scripts/verifySidebarTaskVisual.js`, add a `sku_image` group fixture with one generating task and assert at the existing expanded-sidebar viewport that:

```js
assert.equal(result.skuGroupVisible, true);
assert.equal(result.skuTaskVisible, true);
assert.equal(result.horizontalOverflow, false);
assert.equal(result.skuTaskOverlapsDelete, false);
```

Derive `skuGroupVisible` and `skuTaskVisible` from real computed bounding boxes and visibility, and derive `skuTaskOverlapsDelete` by comparing the title/status region rectangle with the delete-button rectangle. Do not assert source text or CSS constants.

- [ ] **Step 3: Run both sidebar tests and confirm RED**

Run:

```powershell
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:sidebar-task-visual
```

Expected: FAIL because `sku_image` is still filtered from `GROUPED_WORKFLOWS` and no SKU group exists in `index.html`.

- [ ] **Step 4: Add the fourth workflow to the generic grouping controller**

Change only the workflow list and default title in `workspaceTaskList.js`:

```js
const GROUPED_WORKFLOWS = Object.freeze(["suite", "single", "sku_image", "precision"]);
const DEFAULT_TITLES = {
  suite: "未命名套图",
  single: "未命名单图",
  sku_image: "未命名 SKU 图",
  precision: "未命名精修"
};
```

The existing render, fold, count, latest, unread, open, delete, and “view all” paths must remain generic; do not add SKU-only branches to them.

- [ ] **Step 5: Add the SKU group markup between single and precision**

In `index.html`, insert a fourth `.generation-nav-group` matching the existing group structure:

```html
<div class="generation-nav-group" data-generation-task-group="sku_image">
  <button class="nav-item" data-view="skuImage" data-task-workflow="sku_image" aria-label="AI SKU 图">
    <span class="nav-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3"></path><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1"></circle></svg>
    </span>
    <span class="nav-label">AI SKU 图</span>
    <b class="generation-task-count" data-task-group-count hidden>0</b>
    <span class="generation-task-chevron" data-task-group-toggle aria-hidden="true">›</span>
  </button>
  <section class="generation-task-group-panel" hidden>
    <button type="button" class="generation-task-new" id="newSkuImageTask" data-task-group-new>＋ 新建 SKU 图</button>
    <div class="generation-task-list" data-task-group-list></div>
    <button type="button" class="generation-task-all" data-task-group-all hidden>查看全部 0 个任务</button>
  </section>
</div>
```

Reuse existing CSS classes; do not add SKU-specific styling.

- [ ] **Step 6: Run sidebar tests and confirm GREEN**

Run:

```powershell
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:sidebar-task-visual
```

Expected: both PASS; the real rendered fourth group fits without horizontal overflow or title/delete overlap.

- [ ] **Step 7: Commit the fourth-group slice**

```powershell
git add -- workspaceTaskList.js index.html server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifySidebarTaskVisual.js
git commit -m "feat: add sku tasks to sidebar"
```

---

### Task 3: Reset SKU to a Blank Workspace Without Touching Existing Tasks

**Files:**
- Modify: `skuImageWorkspace.js:62-130, 477-522`
- Modify: `app.js:257-365`
- Modify: `server/scripts/verifySkuImageUi.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: the mounted SKU controller and the generic `createWorkflow("sku_image")` callback.
- Produces: `controller.reset() -> object`, `FrameSkuImageWorkspace.newTask() -> object|null`, and application wiring that clears `generationActiveWorkspaceRef` before showing the existing SKU view.

- [ ] **Step 1: Write a failing controller reset test using real controller state**

In `server/scripts/verifySkuImageUi.js`, create a controller with the script’s existing real request/poll fixtures. Restore a complete `sku_image` task detail, call `reset()`, and assert observable state from the subscription:

```js
const snapshots = [];
const unsubscribe = controller.subscribe((state) => snapshots.push(state));
await controller.restoreServerTask({
  task: {
    id: "task_sku_old", workflowType: "sku_image",
    brief: {
      skuImagePrompt: "Glossy rose texture",
      skuImageFacts: { skuName: "03 Rose", colorDescription: "dusty rose" }
    }
  },
  jobs: [],
  versions: [],
  assets: [{ id: "asset_product", type: "product_white_bg", url: "/old.png" }]
});

const blank = controller.reset();
assert.equal(blank.taskId, null);
assert.equal(blank.userPrompt, "");
assert.deepEqual(blank.assets, []);
assert.deepEqual(blank.facts, {
  productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: ""
});
assert.equal(blank.phase, "idle");
assert.equal(blank.groups.texture.job, null);
assert.deepEqual(blank.groups.texture.versions, []);
unsubscribe();
```

The production mutation this catches is a reset that leaves any old task ID, prompt, fact, asset, job, or result attached.

- [ ] **Step 2: Write a failing stale-poll isolation test**

Use a deferred `pollJob` for a non-terminal restored task, call `controller.reset()` before resolving the deferred poll, then resolve it with an old version. Assert the latest subscribed state remains blank:

```js
const restoring = controller.restoreServerTask(nonTerminalOldTaskDetail);
await pollStarted.promise;
controller.reset();
oldPoll.resolve(oldCompletedJobDetail);
await restoring;
const latest = snapshots.at(-1);
assert.equal(latest.taskId, null);
assert.deepEqual(latest.groups.texture.versions, []);
```

Expected behavior: late results from `task_sku_old` cannot refill the new blank workspace.

- [ ] **Step 3: Add failing application-routing assertions**

In `server/scripts/verifyMultiTaskWorkspaceUi.js`, add a dispatch assertion for `sku_image` using the real `dispatchGenerationWorkspace()` helper:

```js
let dispatchedSku = null;
const skuWorkspace = { task: { id: "sku_task", workflowType: "sku_image" } };
dispatchGenerationWorkspace(skuWorkspace, precisionContext, {
  sku_image: (workspace) => { dispatchedSku = workspace; }
});
assert.equal(dispatchedSku, skuWorkspace);
```

Also add behavioral wiring assertions to the existing DOM harness so clicking `#newSkuImageTask` results in:

```js
assert.equal(activeWorkspaceRef, null);
assert.equal(shownView, "skuImage");
assert.equal(skuNewTaskCalls, 1);
assert.equal(createdLocalDrafts.includes("sku_image"), false);
```

Use the real mounted task-list click handler with fakes only at the application boundaries (`showView`, draft creation, and SKU controller). Do not assert that a source string contains a method call.

- [ ] **Step 4: Run focused tests and confirm RED**

Run:

```powershell
npm.cmd run verify:sku-image-ui
npm.cmd run verify:multi-task-workspace-ui
```

Expected: FAIL because the controller has no `reset()`/`newTask()` operation and `app.js` does not map the active SKU view or create workflow.

- [ ] **Step 5: Implement controller reset and mounted new-task entry**

Inside `createController()` in `skuImageWorkspace.js`, add one reset function that invalidates every existing async run before publishing the literal blank state:

```js
function reset() {
  inputRevision += 1;
  uploadRun += 1;
  groupRun += 1;
  files = [];
  state = {
    phase: "idle",
    taskId: null,
    assets: [],
    userPrompt: "",
    facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
    groups: { texture: { phase: "idle", job: null, versions: [], assets: [], error: "" } },
    message: ""
  };
  listeners.forEach((listener) => listener(snapshot()));
  return snapshot();
}
```

Return `reset` from the controller API. In `mount()`, retain a mounted blank-reset closure that also revokes preview URLs, resets `selectedFileCount`, clears the native file input value, and calls `controller.reset()`:

```js
const resetMountedWorkspace = () => {
  revokePreviews();
  selectedFileCount = 0;
  const fileInput = byId("skuImageFiles");
  if (fileInput) fileInput.value = "";
  return controller.reset();
};
```

Expose it as `newTask()` from the module. Clear the mounted closure in `destroy()`. Do not change existing SKU HTML or render functions.

- [ ] **Step 6: Wire SKU new/open/delete behavior in the application**

In `app.js`:

1. Include `#newSkuImageTask` in `disposeGenerationWorkspace()` cleanup if direct handlers exist; the generic task-list listener remains the primary click handler.
2. Add `skuImage: "sku_image"` to `getActiveWorkflowType()`.
3. Add the `sku_image` branch before local-draft creation:

```js
if (workflowType === "sku_image") {
  generationActiveWorkspaceRef = null;
  window.FrameSkuImageWorkspace?.newTask?.();
  showView("skuImage");
  return;
}
```

4. In `onDeleted`, when the deleted active workflow is `sku_image`, call `FrameSkuImageWorkspace.newTask()` and clear the active reference.
5. Keep the existing `renderWorkspace` `sku_image` branch unchanged except for any token/reset handoff needed by the new controller API.

Do not call `generationWorkspaceCoordinator.createDraft("sku_image")` and do not send a task mutation request when starting a blank SKU workspace.

- [ ] **Step 7: Run focused tests and confirm GREEN**

Run:

```powershell
npm.cmd run verify:sku-image-ui
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:workspace-coordinator
```

Expected: all PASS. The stale old SKU poll must leave the latest state blank, and SKU new-task handling must create no local draft.

- [ ] **Step 8: Commit the SKU switching slice**

```powershell
git add -- skuImageWorkspace.js app.js server/scripts/verifySkuImageUi.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: support parallel sku workspace switching"
```

---

### Task 4: Verify Parallel Task Summaries and Full Regression Boundaries

**Files:**
- Modify only if a missing behavior is exposed: `server/scripts/verifyTaskWorkspaceSummaries.js`
- Modify only if a missing UI behavior is exposed: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: existing `/api/tasks/summaries` data, four sidebar task groups, existing SKU API/UI behavior, and safe sidebar-removal behavior.
- Produces: evidence that two simultaneous SKU tasks remain independent and that all scoped regressions pass.

- [ ] **Step 1: Add a server-summary case for two simultaneous SKU tasks if not already covered by the UI fixture**

In `server/scripts/verifyTaskWorkspaceSummaries.js`, add two owned tasks:

```js
{
  id: "sku_a", title: "03 Rose", ownerUserId: "user_a", workflowType: "sku_image",
  status: "generating", updatedAt: "2026-08-13T08:00:00.000Z"
},
{
  id: "sku_b", title: "04 Coral", ownerUserId: "user_a", workflowType: "sku_image",
  status: "generating", updatedAt: "2026-08-13T08:01:00.000Z"
}
```

Give each task its own generation job/slot fixture with literal progress values `25` and `75`. Assert the returned summaries contain both IDs and preserve their independent progress values:

```js
assert.deepEqual(
  response.tasks.filter((task) => task.workflowType === "sku_image").map(({ id, progress }) => ({ id, progress })),
  [{ id: "sku_b", progress: 75 }, { id: "sku_a", progress: 25 }]
);
```

The production mutation this catches is coalescing SKU progress by workflow instead of task ID.

- [ ] **Step 2: Run the summary test and confirm its current state**

Run:

```powershell
npm.cmd run verify:task-workspace-summaries
```

Expected: PASS without production changes because server summaries already preserve `workflowType` and task ID. If it fails, change only the summary mapping defect demonstrated by the literal fixture; do not change scheduling or concurrency limits.

- [ ] **Step 3: Run all scoped regression checks**

Run:

```powershell
npm.cmd run verify:workspace-drafts
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:sidebar-task-visual
npm.cmd run verify:task-workspace-summaries
npm.cmd run verify:task-sidebar-removal
npm.cmd run verify:sku-image-ui
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
npm.cmd run verify:history-ui
```

Expected: every command exits `0` with no assertion failure. Existing SKU UI assertions must continue to prove the internal page structure and generation controls are unchanged.

- [ ] **Step 4: Run static and diff checks**

Run:

```powershell
npm.cmd run encoding:check
git diff --check
git status --short
```

Expected: encoding and diff checks pass. `git status --short` may still list the user’s pre-existing untracked `outputs/`, storage, temporary files, and unrelated plans; do not stage or alter them.

- [ ] **Step 5: Manually verify the confirmed sidebar interaction**

At the existing application sidebar width:

1. Confirm “AI SKU 图” appears between single and precision.
2. Expand SKU and confirm the latest task, count, “查看全部,” and safe-remove icon match the other groups.
3. Open SKU task A, click “新建 SKU 图,” and confirm the existing SKU page is blank without a new sidebar entry.
4. Reopen task A and confirm its input, reference images, progress, and results restore.
5. Start task B, switch to task A while both are generating, and confirm each task’s progress updates independently.
6. Open a suite or single draft, enter distinctive content, click new, reopen the old draft, and confirm the distinctive content remains.
7. Open a suite or single server task, click new, and confirm the old task remains unchanged and continues generating.

- [ ] **Step 6: Commit final verification fixtures if Task 4 changed files**

If `server/scripts/verifyTaskWorkspaceSummaries.js` or another verification file changed in this task:

```powershell
git add -- server/scripts/verifyTaskWorkspaceSummaries.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "test: verify parallel sku task summaries"
```

If no files changed, do not create an empty commit.

---

## Completion Criteria

- The fourth `sku_image` sidebar group behaves exactly like the existing grouped workflows.
- Suite and single local drafts are captured and persisted before their active runtime is disposed.
- New SKU opens the unchanged existing SKU interface in a blank state without creating a local or server task.
- Old suite, single, and SKU server tasks are never modified merely because the user starts another task.
- Late task loads and page polling cannot overwrite a newly selected or blank workspace.
- Two or more SKU tasks can generate and report progress independently.
- All focused regression commands and the manual sidebar switching scenario pass.
