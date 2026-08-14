# Suite Parallel Workspace Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every TEMU suite draft and server task an independently restorable workspace so background planning, uploads, generation, and rapid task switching cannot overwrite the active task.

**Architecture:** Add a small task-keyed suite state store that accepts updates for any workspace but renders only the active workspace. Extend the authenticated task detail response with the latest Prompt plan and its items, then hydrate the same state shape from IndexedDB drafts or server snapshots. Bind every asynchronous operation and draft-to-task promotion to its originating workspace identity instead of consulting whichever task happens to be active when the request completes.

**Tech Stack:** Vanilla JavaScript UMD modules, browser DOM and IndexedDB APIs, Express services/routes, CommonJS verification scripts, Node.js `assert/strict`.

## Global Constraints

- Workspace identity is exactly `local-draft:<draftId>` or `server-task:<taskId>`; titles and product names are never identities.
- Unsubmitted drafts persist in IndexedDB; submitted tasks restore from the server.
- Background completion may update its owning task and sidebar unread state, but must never navigate, focus, or write another task's DOM.
- A server task snapshot must restore basic facts, selected assets, Prompt plan/items, actual stage, jobs, versions, and generated images.
- Do not add dependencies or introduce a second server-side persistence system.
- Do not refactor single-image, SKU-image, or precision workspaces beyond a backward-compatible coordinator interface change.
- Every production behavior change follows RED → GREEN with the focused verification command shown below.

---

## File Structure

- Create `suiteWorkspaceState.js`: pure workspace-key, hydration, stage-derivation, and task-keyed store logic. It has no DOM or network dependencies.
- Modify `index.html`: load `suiteWorkspaceState.js` before `promptOptimizationWorkspace.js`.
- Modify `server/services/taskService.js`: project the latest Prompt plan and its matching items into task detail.
- Modify `workspaceCoordinator.js`: promote an explicitly named local draft without relying on the active workspace.
- Modify `workspaceTaskList.js`: carry workflow identity into activation and surface rejected switches without an unhandled promise.
- Modify `app.js`: expose identity-safe promotion and pass workspace context into suite hydration.
- Modify `promptOptimizationWorkspace.js`: render from the active task partition and bind asynchronous mutations to their origin.
- Create `server/scripts/verifySuiteWorkspaceState.js`: pure state isolation and hydration verification.
- Modify `server/scripts/verifyMultiTaskWorkspaceHttp.js`: authenticated full-snapshot contract verification.
- Modify `server/scripts/verifyWorkspaceCoordinator.js`: non-active draft promotion verification.
- Modify `server/scripts/verifyPromptOptimizationUi.js`: DOM reset, restore, delayed response, and rapid-switch verification.
- Modify `package.json`: register the new focused state verification and include it in `verify`.

---

### Task 1: Build the task-keyed suite state model

**Files:**
- Create: `suiteWorkspaceState.js`
- Create: `server/scripts/verifySuiteWorkspaceState.js`
- Modify: `index.html`
- Modify: `package.json`

**Interfaces:**
- Produces: `suiteWorkspaceKey(ref): string`.
- Produces: `createEmptySuiteSnapshot(ref): SuiteSnapshot`.
- Produces: `snapshotFromDraft(draft): SuiteSnapshot`.
- Produces: `snapshotFromTaskDetail(detail): SuiteSnapshot`.
- Produces: `deriveSuiteStage(snapshot): "facts" | "prompts" | "results"`.
- Produces: `createSuiteWorkspaceStore({ onActiveChange }): { activate, replace, update, rekey, get, getActiveKey, remove }`; `rekey` returns the new key string.

- [ ] **Step 1: Write the failing pure state verification**

Create `server/scripts/verifySuiteWorkspaceState.js` with literal fixtures that prove the break:

```js
const assert = require("assert/strict");
const {
  createEmptySuiteSnapshot,
  createSuiteWorkspaceStore,
  deriveSuiteStage,
  snapshotFromDraft,
  snapshotFromTaskDetail,
  suiteWorkspaceKey
} = require("../../suiteWorkspaceState");

assert.equal(suiteWorkspaceKey({ source: "local-draft", id: "draft_a" }), "local-draft:draft_a");
assert.equal(suiteWorkspaceKey({ source: "server-task", id: "task_a" }), "server-task:task_a");
assert.throws(() => suiteWorkspaceKey({ source: "server-task", id: "" }), /workspace/i);

const blank = createEmptySuiteSnapshot({ source: "local-draft", id: "draft_b" });
assert.equal(blank.formValues.temuProductName, "");
assert.equal(blank.plan, null);
assert.deepEqual(blank.items, []);
assert.deepEqual(blank.versions, []);
assert.equal(blank.stage, "facts");
assert.equal(blank.activity.planning, false);

const draft = snapshotFromDraft({
  id: "draft_a", workflowType: "suite", clientSubmissionId: "submission_a",
  formState: {
    formValues: { temuProductName: "Product A", temuClaims: "Claim A" },
    suiteSlotDrafts: [{ slotType: "hero", userDirection: "Front view" }],
    stage: "prompts"
  },
  selectedAssets: [], attachments: []
});
assert.equal(draft.formValues.temuProductName, "Product A");
assert.equal(draft.formValues.temuBrand, "");
assert.equal(draft.stage, "prompts");

const detail = {
  task: { id: "task_a", workflowType: "suite", productName: "Product A", brief: { productFacts: { brand: "Brand A", claims: ["Claim A"] } } },
  assets: [{ id: "standard_a", type: "product_standard" }, { id: "style_a", type: "reference_layout" }],
  promptOptimization: {
    plan: { id: "plan_a", status: "confirmed", suiteSlots: [{ slotType: "hero", userDirection: "Front view" }] },
    items: [{ id: "item_a", slotIndex: 1, chinesePrompt: "Prompt A" }]
  },
  jobs: [{ id: "job_a", status: "succeeded" }],
  versions: [{ id: "version_a", jobId: "job_a", assetId: "result_a" }]
};
const restored = snapshotFromTaskDetail(detail);
assert.equal(restored.formValues.temuProductName, "Product A");
assert.equal(restored.formValues.temuBrand, "Brand A");
assert.deepEqual(restored.standardAssets.map((asset) => asset.id), ["standard_a"]);
assert.deepEqual(restored.styleAssets.map((asset) => asset.id), ["style_a"]);
assert.equal(deriveSuiteStage(restored), "results");

const renders = [];
const store = createSuiteWorkspaceStore({ onActiveChange: (snapshot) => renders.push(snapshot.formValues.temuProductName) });
store.activate({ source: "local-draft", id: "draft_a" }, draft);
store.activate({ source: "local-draft", id: "draft_b" }, blank);
store.update("local-draft:draft_a", (value) => ({ ...value, formValues: { ...value.formValues, temuProductName: "A finished" } }));
assert.equal(store.get("local-draft:draft_a").formValues.temuProductName, "A finished");
assert.equal(store.get("local-draft:draft_b").formValues.temuProductName, "");
assert.deepEqual(renders, ["Product A", ""]);

store.rekey("local-draft:draft_a", { source: "server-task", id: "task_a" });
assert.equal(store.get("local-draft:draft_a"), null);
assert.equal(store.get("server-task:task_a").formValues.temuProductName, "A finished");

console.log(JSON.stringify({ ok: true, cases: 20 }, null, 2));
```

Add `"verify:suite-workspace-state": "node server/scripts/verifySuiteWorkspaceState.js"` to `package.json` and include it in the main `verify` chain.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm.cmd run verify:suite-workspace-state`

Expected: FAIL with `Cannot find module '../../suiteWorkspaceState'`.

- [ ] **Step 3: Implement the minimal pure state module**

Create `suiteWorkspaceState.js` as a UMD module. Define the complete blank `formValues` shape for all IDs in `workspaceFieldIds`, clone arrays on ingress/egress, split assets by their persisted `type`, and derive stage using these exact rules:

```js
function deriveSuiteStage(snapshot) {
  if ((snapshot.versions || []).length || (snapshot.jobs || []).length) return "results";
  if (snapshot.plan || (snapshot.items || []).length) return "prompts";
  return snapshot.stage === "prompts" ? "prompts" : "facts";
}
```

The store must call `onActiveChange` only when `activate`, `replace`, or `update` affects the active key. `rekey(oldKey, nextRef)` moves the same snapshot to the new key, updates the active key only when `oldKey` was active, and returns the new key string.

Load it in `index.html` immediately before `promptOptimizationWorkspace.js`:

```html
<script src="suiteWorkspaceState.js"></script>
<script src="promptOptimizationWorkspace.js"></script>
```

- [ ] **Step 4: Run focused verification and confirm GREEN**

Run: `npm.cmd run verify:suite-workspace-state`

Expected: PASS with `{ "ok": true, "cases": 20 }`.

- [ ] **Step 5: Commit the state model**

```powershell
git add suiteWorkspaceState.js server/scripts/verifySuiteWorkspaceState.js index.html package.json
git commit -m "feat: add task-keyed suite workspace state"
```

---

### Task 2: Return a complete Prompt snapshot from task detail

**Files:**
- Modify: `server/services/taskService.js:397-427`
- Modify: `server/scripts/verifyMultiTaskWorkspaceHttp.js`

**Interfaces:**
- Consumes: existing `db.promptOptimizationPlans` and `db.promptOptimizationItems` records scoped by authenticated task access.
- Produces: `GET /api/tasks/:id` field `promptOptimization: { plan, items } | null`.
- Preserves: existing `promptSuite`, `jobs`, `versions`, `assets`, and ownership filtering.

- [ ] **Step 1: Add a failing authenticated snapshot assertion**

In `verifyMultiTaskWorkspaceHttp.js`, extend the existing suite task setup with one plan and one item for the owned task, then assert literal response values:

```js
assert.equal(detail.response.status, 200);
assert.equal(detail.payload.data.promptOptimization.plan.id, "plan_owned_suite");
assert.equal(detail.payload.data.promptOptimization.plan.factsSnapshot.productName, "Owned Product");
assert.deepEqual(
  detail.payload.data.promptOptimization.items.map((item) => item.id),
  ["item_owned_hero"]
);
```

Also request the other user's task and retain the existing `404 NOT_FOUND` assertion so the richer snapshot cannot bypass workspace ownership.

- [ ] **Step 2: Run the HTTP verification and confirm RED**

Run: `npm.cmd run verify:multi-task-workspace-http`

Expected: FAIL because `promptOptimization` is absent from task detail.

- [ ] **Step 3: Implement the snapshot projection**

In `getTaskDetail`, select the latest plan for `taskId` by `updatedAt`, select only items whose `planId` matches that plan, order them by `slotIndex`, and return:

```js
const promptPlans = db.promptOptimizationPlans
  .filter((plan) => plan.taskId === id)
  .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
const promptPlan = promptPlans[0] || null;
const promptOptimization = promptPlan ? {
  plan: promptPlan,
  items: db.promptOptimizationItems
    .filter((item) => item.planId === promptPlan.id)
    .sort((left, right) => Number(left.slotIndex || 0) - Number(right.slotIndex || 0))
} : null;
```

Return `promptOptimization` alongside the existing task detail fields. Do not add a new route or database record.

- [ ] **Step 4: Run focused and ownership verification and confirm GREEN**

Run: `npm.cmd run verify:multi-task-workspace-http`

Expected: PASS, including the existing cross-user denial cases.

Run: `npm.cmd run verify:workspace-reads`

Expected: PASS.

- [ ] **Step 5: Commit the server snapshot**

```powershell
git add server/services/taskService.js server/scripts/verifyMultiTaskWorkspaceHttp.js
git commit -m "feat: restore prompt state in task detail"
```

---

### Task 3: Promote the originating draft instead of the active draft

**Files:**
- Modify: `workspaceCoordinator.js:91-129`
- Modify: `workspaceTaskList.js:260-283`
- Modify: `app.js:328-440`
- Modify: `server/scripts/verifyWorkspaceCoordinator.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Produces: `coordinator.promoteDraft(localDraftId, taskId): Promise<TaskDetail>`.
- Produces: `FrameGenerationWorkspace.promoteDraft(workspaceRef, taskId): Promise<{ workspaceRef, detail } | null>`.
- Preserves: `workflowType` on activation refs so the loading target can be prepared before its server snapshot arrives.
- Preserves: `markQueued(taskId)` temporarily as a compatibility wrapper for single-image code.

- [ ] **Step 1: Write the failing non-active promotion tests**

Extend `verifyWorkspaceCoordinator.js` so draft A is promoted while draft B is active:

```js
await coordinator.activate({ source: "local-draft", id: "draft_b" });
const promoted = await coordinator.promoteDraft("draft_a", "task_a");
assert.equal(promoted.task.id, "task_a");
assert.equal(await draftStore.get("user_a", "draft_a"), null);
assert.equal((await draftStore.get("user_a", "draft_b")).id, "draft_b");
assert.deepEqual(coordinator.getActiveRef(), { source: "local-draft", id: "draft_b" });
```

Extend `verifyMultiTaskWorkspaceUi.js` around `FrameGenerationWorkspace` behavior to assert that promoting A while B is active does not change `generationActiveWorkspaceRef`, while promoting the active draft replaces its ref with `server-task:<taskId>`.

Also assert a sidebar entry activates with all three literal fields:

```js
assert.deepEqual(activatedRef, {
  source: "server-task",
  id: "task_a",
  workflowType: "suite"
});
```

- [ ] **Step 2: Run focused verifications and confirm RED**

Run: `npm.cmd run verify:workspace-coordinator`

Expected: FAIL because `promoteDraft` is not defined.

Run: `npm.cmd run verify:multi-task-workspace-ui`

Expected: FAIL because the app facade still reads only the active ref.

- [ ] **Step 3: Implement identity-safe promotion**

Rename the coordinator's internal operation to `promoteDraft(localDraftId, taskId)` and retain `markQueued` as an alias:

```js
return {
  createDraft, activate, deactivate, refreshActive, getActiveRef: () => activeRef,
  promoteDraft, markQueued: promoteDraft, dispose
};
```

Expose an app facade that requires the originating ref:

```js
async promoteDraft(workspaceRef, taskId) {
  if (workspaceRef?.source !== "local-draft") return null;
  const detail = await generationWorkspaceCoordinator.promoteDraft(workspaceRef.id, taskId);
  const nextRef = { source: "server-task", id: taskId };
  if (generationActiveWorkspaceRef?.source === workspaceRef.source
      && generationActiveWorkspaceRef?.id === workspaceRef.id) {
    generationActiveWorkspaceRef = nextRef;
  }
  await generationWorkspaceTaskList?.refresh();
  return { workspaceRef: nextRef, detail };
}
```

Keep the old `markQueued(taskId)` facade for the single workspace by delegating with a captured copy of the active local ref. Suite code will stop using that compatibility path in Task 5.

In `workspaceTaskList.js`, pass `entry.dataset.workflowType` into `coordinator.activate`. Extend `normalizeRef` to preserve a valid optional `workflowType` while continuing to derive identity from only `source` and `id`.

- [ ] **Step 4: Run focused and adjacent verification and confirm GREEN**

Run: `npm.cmd run verify:workspace-coordinator`

Expected: PASS.

Run: `npm.cmd run verify:multi-task-workspace-ui`

Expected: PASS.

Run: `npm.cmd run verify:generation-ui`

Expected: PASS, proving the single-image compatibility wrapper remains intact.

- [ ] **Step 5: Commit identity-safe promotion**

```powershell
git add workspaceCoordinator.js workspaceTaskList.js app.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "fix: promote the originating generation draft"
```

---

### Task 4: Render blank drafts and complete server tasks from their own partition

**Files:**
- Modify: `promptOptimizationWorkspace.js:1-180,240-275,883-917`
- Modify: `workspaceCoordinator.js:16-91`
- Modify: `workspaceTaskList.js:90-285`
- Modify: `app.js:328-375,3466-3527`
- Modify: `server/scripts/verifyWorkspaceCoordinator.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: `FrameSuiteWorkspaceState` from Task 1.
- Consumes: server `detail.promptOptimization` from Task 2.
- Produces: `restoreDraft(draft, context)` and `openServerTask(detail, context)` that activate and render exactly one workspace snapshot.
- Produces: one `renderActiveSnapshot(snapshot)` path for facts, Prompt, and results.
- Produces: `prepareWorkspace(ref)` and `setWorkspaceLoadError(ref, error)` so a target never displays the previously active task while loading or after failure.

- [ ] **Step 1: Add failing blank-reset and full-restore UI tests**

In the existing VM DOM harness in `verifyPromptOptimizationUi.js`, prefill every form field plus Prompt/result containers with task A data, then restore an empty task B draft and assert:

```js
await workspaceApi.restoreDraft(emptyDraftB, {
  workspaceRef: { source: "local-draft", id: "draft_b" }
});
assert.equal(byId("temuProductName").value, "");
assert.equal(byId("temuClaims").value, "");
assert.equal(byId("temuPlanItems").innerHTML, "");
assert.equal(byId("temuAnalysisReview").hidden, true);
assert.equal(byId("temuEmptyState").hidden, false);
assert.equal(byId("temuPlanState").textContent, "等待创建");
assert.equal(rootElement.dataset.temuStage, "facts");
```

Open a literal server detail containing facts, assets, plan/items, jobs, versions, and generated assets. Assert the product name, claims, Prompt item text, active `results` stage, and generated version identity all come from that same task.

Extend `verifyWorkspaceCoordinator.js` with a deferred/failing server load. Assert `prepareWorkspace(nextRef)` runs after the previous draft is saved but before `loadServerTask`, and that a rejected load invokes `onActivationError(error, nextRef)` without rendering the previous workspace as the target. Add a local-draft save rejection case that leaves the original workspace active and reports the save failure.

- [ ] **Step 2: Run focused UI verification and confirm RED**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: FAIL because empty restore leaves prior DOM values/panels and server open does not hydrate Prompt facts/items.

- [ ] **Step 3: Mount the task-keyed store and central renderer**

Inside `mount`, create one store:

```js
const suiteStore = global.FrameSuiteWorkspaceState.createSuiteWorkspaceStore({
  onActiveChange: (snapshot) => renderActiveSnapshot(snapshot)
});
```

`renderActiveSnapshot` must explicitly assign every workspace field value, replace both asset selections, reset local file inputs/previews, render suite positions, set `state.plan/items/task`, reset every analysis/confirm/generate panel, then reveal only panels justified by the snapshot. When the derived stage is `results`, `openServerTask` delegates the snapshot's full task detail to the existing `FrameSuiteWorkspace.openTask` result renderer; local drafts have no result payload.

Replace draft restoration with:

```js
async function restoreDraft(draft, context = {}) {
  const ref = context.workspaceRef || { source: "local-draft", id: draft.id };
  suiteStore.activate(ref, global.FrameSuiteWorkspaceState.snapshotFromDraft(draft));
}
```

Replace server opening with activation of `snapshotFromTaskDetail(detail)`. In `app.js`, stop forcing every suite server task directly to `results`; let the snapshot-derived stage decide. Preserve existing generation polling and its existing `openToken` guard; switching away aborts the visible poll, while returning to the task loads a fresh complete snapshot from the server.

Add optional `prepareWorkspace` and `onActivationError` callbacks to `createWorkspaceCoordinator`. After saving the previous workspace, prepare the target using its `workflowType` before awaiting the server. For suites, `prepareWorkspace` activates an existing cached partition or an empty loading snapshot for that target. `onActivationError` writes the failure into that target partition; `workspaceTaskList` catches the activation promise and calls the callback so no rejected switch becomes an unhandled promise. A failed local-draft save keeps the original workspace active and reports `草稿未保存：<message>`.

- [ ] **Step 4: Run focused and adjacent UI verification and confirm GREEN**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: PASS.

Run: `npm.cmd run verify:multi-task-workspace-ui`

Expected: PASS.

Run: `npm.cmd run verify:generation-ui`

Expected: PASS.

Run: `npm.cmd run verify:workspace-coordinator`

Expected: PASS, including target preparation, server load failure, and local save failure.

- [ ] **Step 5: Commit deterministic workspace rendering**

```powershell
git add promptOptimizationWorkspace.js workspaceCoordinator.js workspaceTaskList.js app.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: restore isolated suite workspace snapshots"
```

---

### Task 5: Bind planning, uploads, review, and generation to their origin

**Files:**
- Modify: `promptOptimizationWorkspace.js:300-760`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: Task 1 store methods and Task 3 `FrameGenerationWorkspace.promoteDraft(originRef, taskId)`.
- Produces: `beginSuiteOperation(): { key, workspaceRef }` captured before any await.
- Guarantees: callbacks update the captured key; DOM changes occur only through active-store rendering.

- [ ] **Step 1: Write the failing delayed-planning isolation test**

Use deferred promises in `verifyPromptOptimizationUi.js`:

```js
const planning = deferred();
activateDraft("draft_a", { temuProductName: "Product A" });
const planA = workspaceApi.createPromptOptimizationPlan();
await waitUntilTaskCreated("task_a");
activateDraft("draft_b", { temuProductName: "Product B" });
planning.resolve(planResultFor("task_a", "Prompt A"));
await planA;

assert.equal(byId("temuProductName").value, "Product B");
assert.equal(byId("temuPlanItems").textContent.includes("Prompt A"), false);
assert.equal(workspaceApi.getWorkspaceSnapshot("server-task:task_a").plan.id, "plan_a");
assert.equal(workspaceApi.getWorkspaceSnapshot("local-draft:draft_b").plan, null);
```

Add sibling cases for an upload completing after switching, a rejected A request while B is active, and rapid A → B → A → B activation. Each assertion targets real visible state and the owning partition, not mock call counts.

- [ ] **Step 2: Run focused UI verification and confirm RED**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: FAIL because the delayed A callbacks mutate shared `state` and B's DOM.

- [ ] **Step 3: Implement origin-bound operations**

At the top of every async user operation—plan creation, analysis approval, Prompt save, single-item generation, suite generation, verification refresh—capture the active key and ref before the first `await`:

```js
function beginSuiteOperation() {
  const key = suiteStore.getActiveKey();
  const snapshot = suiteStore.get(key);
  if (!key || !snapshot) throw new Error("No active suite workspace");
  return { key, workspaceRef: snapshot.workspaceRef };
}
```

Replace direct post-await mutations of shared `state` and DOM with `suiteStore.update(operation.key, updater)`. When task creation succeeds:

```js
const promoted = await global.FrameGenerationWorkspace.promoteDraft(operation.workspaceRef, task.id);
const nextRef = promoted.workspaceRef;
const nextKey = suiteStore.rekey(operation.key, nextRef);
operation.key = nextKey;
operation.workspaceRef = nextRef;
```

Update loading/error state in the owning partition. The store renderer will update controls only if that partition is active. Remove suite calls to the active-ref-based `markQueued(taskId)` compatibility API.

- [ ] **Step 4: Run all focused concurrency verification and confirm GREEN**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: PASS, including delayed success, delayed failure, upload, and rapid-switch cases.

Run: `npm.cmd run verify:multi-task-workspace-ui`

Expected: PASS, including non-active draft promotion.

Run: `npm.cmd run verify:suite-workspace-state`

Expected: PASS.

- [ ] **Step 5: Commit origin-bound async updates**

```powershell
git add promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "fix: isolate suite background operations by task"
```

---

### Task 6: Verify the complete regression surface and browser workflow

**Files:**
- Modify only if a failing verification exposes a defect directly caused by Tasks 1–5.

**Interfaces:**
- Consumes: all completed tasks.
- Produces: verification evidence for task isolation, restoration, and existing generation behavior.

- [ ] **Step 1: Run the focused automated suite**

Run:

```powershell
npm.cmd run verify:suite-workspace-state
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:multi-task-workspace-http
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:generation-ui
npm.cmd run verify:workspace-drafts
```

Expected: every command exits `0` with no uncaught errors.

- [ ] **Step 2: Run encoding and full project verification**

Run: `npm.cmd run encoding:check`

Expected: PASS; no new mojibake or invalid encodings.

Run: `npm.cmd run verify`

Expected: exit `0`. If an unrelated environment-dependent check fails, record the exact command and output, then rerun every directly affected verification above to keep the feature result unambiguous.

- [ ] **Step 3: Perform the authenticated browser acceptance path**

Start the existing app with `npm.cmd start`, sign in with the configured local account, and execute exactly:

1. Create suite A, enter Product A facts and assets, and start Prompt planning.
2. While A says planning, click `新建套图`.
3. Confirm suite B opens on step 1 with empty facts, no assets, no Prompt cards, no images, and no planning indicator.
4. Enter Product B facts without submitting.
5. Wait for A to finish; confirm only A's sidebar state/unread indicator changes and B remains visible and unchanged.
6. Open A; confirm Product A facts, selected assets, generated Prompt, correct step, and any completed images are restored.
7. Open B; confirm Product B's unsaved facts and prior step are restored.
8. Rapidly click A → B → A → B; confirm the final visible workspace is B and does not change when older requests complete.
9. Refresh the page, reopen A, and confirm the same server-backed facts, Prompt, and images restore.

- [ ] **Step 4: Inspect the final surgical diff**

Run:

```powershell
git diff --check HEAD~5
git status --short
git diff HEAD~5 -- suiteWorkspaceState.js workspaceCoordinator.js promptOptimizationWorkspace.js app.js server/services/taskService.js index.html package.json server/scripts/verifySuiteWorkspaceState.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifyMultiTaskWorkspaceHttp.js server/scripts/verifyPromptOptimizationUi.js
```

Expected: no whitespace errors; every changed production line traces to workspace partitioning, restoration, explicit promotion, or tests for those behaviors. Existing unrelated untracked files remain untouched.

- [ ] **Step 5: Commit any acceptance-only correction**

If Step 1–3 required a code correction, stage only the directly affected files and commit:

```powershell
git commit -m "fix: complete suite workspace isolation"
```

If no correction was required, do not create an empty commit.
