# Generation Workspace Isolation Regression Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every draft and server generation task isolated when switching from the left task list, replace the single-image loading panel in place when its own result arrives, and persist a red unread dot for completed background tasks until they are successfully opened.

**Architecture:** The server task summary exposes a stable terminal-result timestamp. A focused IndexedDB store records the latest result timestamp seen by each user for each task. The task list compares those values and marks results read only after a successful task activation, while the workspace coordinator and single-image renderer reject stale task updates and render one mutually exclusive output state.

**Tech Stack:** Browser JavaScript (UMD modules), IndexedDB, Node.js 22 verification scripts, Express task summaries, HTML/CSS.

## Global Constraints

- A task is identified by `{ source, id }`; server data must remain bound to its own `taskId`.
- Switching away from a local draft must preserve its form values, selected assets, and attachments.
- A background task completing must not navigate away from the active workspace.
- A non-active task with a newer terminal result must show a red dot; the dot clears only after that task opens successfully.
- Unread result state must survive page refresh and re-login on the same browser.
- The active task consumes its own new result without showing an unread dot.
- Empty, loading, and generated single-image output panels must be mutually exclusive.
- Do not change provider scheduling, add WebSocket/SSE notifications, or refactor unrelated suite, SKU, history, or generation code.
- Preserve unrelated untracked files under `outputs/`, `server/storage/objects/`, `tmp/`, and `docs/superpowers/plans/`.

---

## File Structure

- Create `workspaceResultReadStore.js`: own the per-user IndexedDB read cursor and monotonic marker comparison.
- Create `singleOutputState.js`: derive and apply the mutually exclusive single-image output state without depending on the full app DOM.
- Modify `server/services/taskWorkspaceSummary.js`: add `resultUpdatedAt` only for terminal results.
- Modify `workspaceTaskList.js`: derive unread task IDs, mark active/completed tasks seen, and clear a clicked task only after successful activation.
- Modify `workspaceCoordinator.js`: keep the last successful active reference until the target workspace has loaded and rendered successfully.
- Modify `app.js`: inject the read store, make draft mutations name their originating draft, commit the external active reference after successful rendering, and route every single-image output transition through `singleOutputState.js`.
- Modify `promptOptimizationWorkspace.js`: carry the originating draft ID through suite handoff so a late suite action cannot hand off the newly active draft.
- Guard asynchronous draft restoration, prompt optimization, and plan creation with each workspace adapter's epoch so late responses cannot mutate a newer workspace.
- Modify `index.html`: load the two focused browser modules before `app.js`.
- Modify `styles.css`: render `.generation-task-unread` as a red task-card dot.
- Modify verification scripts under `server/scripts/`: cover summary markers, read cursor behavior, activation races, unread dots, and single-output exclusivity.

---

### Task 1: Expose a stable terminal-result marker in task summaries

**Files:**
- Modify: `server/services/taskWorkspaceSummary.js`
- Test: `server/scripts/verifyTaskWorkspaceSummaries.js`

**Interfaces:**
- Consumes: task and latest generation job records already passed to `projectTaskWorkspaceSummary({ task, jobs, owner })`.
- Produces: summary field `resultUpdatedAt: string | null`, using the newest terminal result across all jobs. A newer running revision must not hide an older unread terminal result.

- [ ] **Step 1: Write the failing summary tests**

Add terminal and active cases to `server/scripts/verifyTaskWorkspaceSummaries.js`:

```js
const completedSummary = projectTaskWorkspaceSummary({
  task: { id: "task_complete", status: "generated", updatedAt: "2026-08-12T01:00:00.000Z" },
  jobs: [{
    id: "job_complete",
    status: "succeeded",
    createdAt: "2026-08-12T01:01:00.000Z",
    updatedAt: "2026-08-12T01:02:00.000Z",
    completedAt: "2026-08-12T01:03:00.000Z"
  }]
});
assert.equal(completedSummary.resultUpdatedAt, "2026-08-12T01:03:00.000Z");

const runningSummary = projectTaskWorkspaceSummary({
  task: { id: "task_running", status: "generating", updatedAt: "2026-08-12T02:00:00.000Z" },
  jobs: [{ id: "job_running", status: "running", updatedAt: "2026-08-12T02:01:00.000Z" }]
});
assert.equal(runningSummary.resultUpdatedAt, null);

const revisionSummary = projectTaskWorkspaceSummary({
  task: { id: "task_revision", status: "generating", updatedAt: "2026-08-12T04:00:00.000Z" },
  jobs: [
    {
      id: "job_original",
      status: "succeeded",
      createdAt: "2026-08-12T03:00:00.000Z",
      completedAt: "2026-08-12T03:05:00.000Z"
    },
    {
      id: "job_revision",
      status: "running",
      createdAt: "2026-08-12T04:00:00.000Z",
      updatedAt: "2026-08-12T04:01:00.000Z"
    }
  ]
});
assert.equal(revisionSummary.state, "generating");
assert.equal(revisionSummary.resultUpdatedAt, "2026-08-12T03:05:00.000Z");
```

Update the existing deep equality for `summary` to include `resultUpdatedAt: null`.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm run verify:task-workspace-summaries`

Expected: FAIL because `resultUpdatedAt` is missing.

- [ ] **Step 3: Implement the terminal marker**

Add a terminal job set and timestamp helper in `server/services/taskWorkspaceSummary.js`:

```js
const TERMINAL_JOB_STATUSES = new Set(["succeeded", "manual_review_required", "partial_failed", "failed"]);

function resultTimestamp(jobs) {
  return jobs
    .filter((job) => TERMINAL_JOB_STATUSES.has(job?.status))
    .flatMap((job) => [job.completedAt, job.updatedAt, job.createdAt].filter(Boolean))
    .sort((a, b) => String(b).localeCompare(String(a)))[0] || null;
}
```

Compute `state` once inside `projectTaskWorkspaceSummary` and include the field:

```js
const state = workspaceState(task, latestJob);
const result = {
  id: task.id,
  title: task.title,
  workflowType: task.workflowType,
  updatedAt: latestTimestamp(task, latestJob),
  resultUpdatedAt: resultTimestamp(jobs),
  state,
  progress: Number(latestJob?.progress || 0),
  completedCount: Number(latestJob?.completedCount || 0),
  requestedCount: Number(latestJob?.requestedCount || 0),
  failedCount: Number(latestJob?.failedCount || 0),
  latestJobId: latestJob?.id
};
```

- [ ] **Step 4: Run the summary and HTTP verification**

Run: `npm run verify:task-workspace-summaries && npm run verify:multi-task-workspace-http`

Expected: PASS; summary payloads contain no prompt, slot, asset, object key, or signed URL data.

- [ ] **Step 5: Commit the server marker**

```powershell
git add -- server/services/taskWorkspaceSummary.js server/scripts/verifyTaskWorkspaceSummaries.js
git commit -m "feat: expose generation result markers"
```

---

### Task 2: Persist per-user result read cursors

**Files:**
- Create: `workspaceResultReadStore.js`
- Modify: `index.html`
- Create: `server/scripts/verifyWorkspaceResultReadStore.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `FrameWorkspaceResultReadStore.create({ indexedDB, databaseName? })`.
- Produces: store methods `list(userId): Promise<Array<{ userId, taskId, resultUpdatedAt }>>` and `markSeen(userId, taskId, resultUpdatedAt): Promise<object>`.
- Produces: pure `newerResultMarker(current, candidate): string | null`, which always returns the later ISO timestamp and prevents a stale refresh from overwriting a newer cursor.

- [ ] **Step 1: Write the failing module contract test**

Create `server/scripts/verifyWorkspaceResultReadStore.js`:

```js
const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const { newerResultMarker, resultReadStorageKey } = require("../../workspaceResultReadStore");

assert.equal(newerResultMarker(null, "2026-08-12T01:00:00.000Z"), "2026-08-12T01:00:00.000Z");
assert.equal(
  newerResultMarker("2026-08-12T02:00:00.000Z", "2026-08-12T01:00:00.000Z"),
  "2026-08-12T02:00:00.000Z"
);
assert.equal(resultReadStorageKey("user_a", "task_b"), "user_a:task_b");
assert.throws(() => resultReadStorageKey("", "task_b"), /userId/);
assert.throws(() => resultReadStorageKey("user_a", ""), /taskId/);

const source = fs.readFileSync(path.join(__dirname, "..", "..", "workspaceResultReadStore.js"), "utf8");
assert.match(source, /createObjectStore\(["']reads["'],\s*\{\s*keyPath:\s*["']storageKey["']/);
assert.match(source, /createIndex\(["']userId["'],\s*["']userId["']/);
assert.match(source, /index\(["']userId["']\)\.getAll/);
assert.match(source, /newerResultMarker\(current\?\.resultUpdatedAt, resultUpdatedAt\)/);

process.stdout.write(`${JSON.stringify({ ok: true, cases: 8 })}\n`);
```

Add the package script:

```json
"verify:workspace-result-reads": "node server/scripts/verifyWorkspaceResultReadStore.js"
```

Also insert `npm run verify:workspace-result-reads` into the existing `verify:workspace-isolation` chain so the new store contract runs in the normal isolation gate.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm run verify:workspace-result-reads`

Expected: FAIL with `Cannot find module '../../workspaceResultReadStore'`.

- [ ] **Step 3: Implement the focused IndexedDB store**

Create `workspaceResultReadStore.js` as a UMD module. Use database name `frame-workspace-result-reads`, version `1`, object store `reads`, key path `storageKey`, and a non-unique `userId` index. Validate non-empty `userId`, `taskId`, and `resultUpdatedAt` values.

The marker helpers must be exactly monotonic:

```js
function resultReadStorageKey(userId, taskId) {
  const normalizedUserId = String(userId || "").trim();
  const normalizedTaskId = String(taskId || "").trim();
  if (!normalizedUserId) throw new TypeError("userId is required");
  if (!normalizedTaskId) throw new TypeError("taskId is required");
  return `${normalizedUserId}:${normalizedTaskId}`;
}

function newerResultMarker(current, candidate) {
  const currentMarker = String(current || "").trim();
  const candidateMarker = String(candidate || "").trim();
  if (!candidateMarker) return currentMarker || null;
  if (!currentMarker) return candidateMarker;
  return candidateMarker.localeCompare(currentMarker) > 0 ? candidateMarker : currentMarker;
}
```

`markSeen` must perform `get` and conditional `put` in the same read/write transaction:

```js
async function markSeen(userId, taskId, resultUpdatedAt) {
  const storageKey = resultReadStorageKey(userId, taskId);
  const marker = String(resultUpdatedAt || "").trim();
  if (!marker) throw new TypeError("resultUpdatedAt is required");
  const database = await databasePromise;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("reads", "readwrite");
    const store = transaction.objectStore("reads");
    const request = store.get(storageKey);
    let saved;
    request.onsuccess = () => {
      const current = request.result;
      const nextMarker = newerResultMarker(current?.resultUpdatedAt, resultUpdatedAt);
      saved = { storageKey, userId: String(userId), taskId: String(taskId), resultUpdatedAt: nextMarker };
      if (!current || current.resultUpdatedAt !== nextMarker) store.put(saved);
    };
    request.onerror = () => reject(request.error || new Error("Result read cursor lookup failed"));
    transaction.oncomplete = () => resolve(saved);
    transaction.onerror = () => reject(transaction.error || new Error("Result read cursor save failed"));
    transaction.onabort = () => reject(transaction.error || new Error("Result read cursor save aborted"));
  });
}
```

`list(userId)` must read only the current user's records through the `userId` index. Return `{ create, newerResultMarker, resultReadStorageKey }` from the module.

- [ ] **Step 4: Load the module in the browser**

In `index.html`, add the script after `workspaceDraftStore.js` and before `workspaceTaskList.js`:

```html
<script src="workspaceResultReadStore.js"></script>
```

- [ ] **Step 5: Run the module contract test**

Run: `npm run verify:workspace-result-reads`

Expected: PASS with `{"ok":true,"cases":8}`.

- [ ] **Step 6: Commit the result read store**

```powershell
git add -- workspaceResultReadStore.js index.html server/scripts/verifyWorkspaceResultReadStore.js package.json
git commit -m "feat: persist generation result read cursors"
```

---

### Task 3: Drive red unread dots from result cursors

**Files:**
- Modify: `workspaceTaskList.js`
- Modify: `app.js:261-367`
- Modify: `styles.css:89-117`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: `resultReadStore.list(userId)` and `resultReadStore.markSeen(userId, taskId, resultUpdatedAt)` from Task 2.
- Consumes: server summaries with `resultUpdatedAt` from Task 1.
- Produces: pure `taskHasUnreadResult(task, seenMarker, activeRef): boolean`.
- Produces: task list behavior that clears a dot only after `coordinator.activate()` resolves successfully.

- [ ] **Step 1: Write failing unread decision tests**

Import `taskHasUnreadResult` in `verifyMultiTaskWorkspaceUi.js` and add:

```js
const completedTask = {
  id: "task_b",
  state: "completed",
  resultUpdatedAt: "2026-08-12T03:00:00.000Z"
};
assert.equal(taskHasUnreadResult(completedTask, null, { source: "server-task", id: "task_a" }), true);
assert.equal(
  taskHasUnreadResult(completedTask, "2026-08-12T03:00:00.000Z", { source: "server-task", id: "task_a" }),
  false
);
assert.equal(taskHasUnreadResult(completedTask, null, { source: "server-task", id: "task_b" }), false);
assert.equal(taskHasUnreadResult({ ...completedTask, state: "generating" }, null, null), true);
assert.equal(taskHasUnreadResult({ ...completedTask, resultUpdatedAt: null }, null, null), false);
```

Add async list-controller cases with an in-memory `resultReadStore` to prove:

1. a background completion renders an unread element;
2. a rejected `coordinator.activate()` leaves the cursor unchanged;
3. a resolved activation calls `markSeen` with `task_b` and its `resultUpdatedAt`;
4. an active task's new terminal result is marked seen during refresh and does not render a dot.

Use captured click handlers and the existing fake DOM approach; make the fake button preserve `dataset` and appended children so the assertions inspect the real controller behavior.

- [ ] **Step 2: Run the UI test and verify RED**

Run: `npm run verify:multi-task-workspace-ui`

Expected: FAIL because `taskHasUnreadResult` and the injected result read store do not exist.

- [ ] **Step 3: Implement cursor-based unread decisions**

Add and export this pure helper from `workspaceTaskList.js`:

```js
function taskHasUnreadResult(task, seenMarker, activeRef) {
  if (!task?.resultUpdatedAt) return false;
  if (activeRef?.source === "server-task" && activeRef.id === task.id) return false;
  return String(task.resultUpdatedAt).localeCompare(String(seenMarker || "")) > 0;
}
```

The helper intentionally does not require the task's current state to be terminal: a task may have an unread completed original result while a newer revision is already generating.

Replace the in-memory transition-only `previousStates` behavior with persisted markers:

- Add required `resultReadStore` to `mountWorkspaceTaskList` parameters.
- Cache the latest task summaries by ID for click handling.
- During `refresh()`, load drafts, summaries, and read records together.
- For an active task with a result marker, call `markSeen` before rendering and update the in-memory marker map.
- Build `unreadTaskIds` by calling `taskHasUnreadResult` for each summary.
- Add `data-result-updated-at` to task buttons when the marker exists.

Make click handling asynchronous and mark seen only after successful activation:

```js
async function onClick(event) {
  const entry = event.target.closest?.("[data-workspace-source][data-workspace-id]");
  if (!entry || !rootElement.contains(entry)) return;
  try {
    const workspace = await coordinator.activate({
      source: entry.dataset.workspaceSource,
      id: entry.dataset.workspaceId
    });
    if (!workspace || entry.dataset.workspaceSource !== "server-task") return;
    const task = latestTasksById.get(entry.dataset.workspaceId);
    if (task?.resultUpdatedAt) {
      await resultReadStore.markSeen(userId, task.id, task.resultUpdatedAt);
      await refresh();
    }
  } catch (error) {
    onActivationError(error);
  }
}
```

Add `onActivationError = () => {}` as an optional mount parameter. Do not delete a red dot before `activate()` resolves.

- [ ] **Step 4: Wire the store into the application**

Add `generationResultReadStore` beside the existing workspace globals in `app.js`. Create it in `initializeGenerationWorkspace`:

```js
generationResultReadStore = window.FrameWorkspaceResultReadStore.create({ indexedDB });
```

Pass it into the task list:

```js
resultReadStore: generationResultReadStore,
onActivationError: (error) => console.error("Generation workspace activation failed", error),
```

Set it back to `null` in `disposeGenerationWorkspace()`.

- [ ] **Step 5: Make the dot visibly red**

Update `.generation-task-unread` in `styles.css`:

```css
.generation-task-unread {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 8px;
  height: 8px;
  border: 2px solid var(--surface-soft);
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px rgba(235, 94, 40, .14);
}
```

Keep the existing accessible label “有新结果”.

- [ ] **Step 6: Run task-list tests**

Run: `npm run verify:workspace-result-reads && npm run verify:multi-task-workspace-ui`

Expected: PASS, including rejected activation and active-task completion cases.

- [ ] **Step 7: Commit unread behavior**

```powershell
git add -- workspaceTaskList.js app.js styles.css server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "fix: persist unread generation task dots"
```

---

### Task 4: Bind draft mutations and server handoff to the originating draft

**Files:**
- Modify: `workspaceCoordinator.js`
- Modify: `app.js:346-368, 4375-4488`
- Modify: `promptOptimizationWorkspace.js:120-176, 677-718`
- Test: `server/scripts/verifyWorkspaceCoordinator.js`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Produces: `FrameGenerationWorkspace.updateDraft(localDraftId, changes)`; it never infers a draft ID from the current view.
- Produces: `FrameGenerationWorkspace.markQueued(localDraftId, taskId)`; it removes/promotes only the named draft.
- Produces: `workspaceCoordinator.markQueued(localDraftId, taskId)` returning `{ task, promoted }`, where `promoted` is true only when the named local draft is still active.

- [ ] **Step 1: Write failing explicit-origin tests**

Extend `verifyWorkspaceCoordinator.js` with two handoff cases:

```js
async function verifyBackgroundHandoffDoesNotReplaceActiveDraft() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "single" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "single" }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {},
    renderWorkspace: async () => {}
  });
  await coordinator.activate({ source: "local-draft", id: "draft_b" });
  const handoff = await coordinator.markQueued("draft_a", "task_a");
  assert.equal(handoff.promoted, false);
  await coordinator.refreshActive();
  assert.equal(drafts.has("draft_a"), false);
  assert.equal(drafts.has("draft_b"), true);
}
```

Add the complementary case in which `draft_a` is active and `markQueued("draft_a", "task_a")` returns `promoted: true`; `refreshActive()` must then load `task_a` rather than the deleted draft.

In `verifyMultiTaskWorkspaceUi.js`, add source assertions:

```js
assert(app.includes("async updateDraft(localDraftId, changes)"));
assert(app.includes("async markQueued(localDraftId, taskId)"));
assert(!app.includes("updateActiveDraft(changes)"));
assert.match(app, /updateDraft\?\.\(localDraftId,/);
assert.match(app, /markQueued\?\.\(localDraftId, task\.id\)/);
```

In `verifyPromptOptimizationUi.js`, require both suite generation paths to call `markQueued(localDraftId, state.task.id)` rather than deriving the current draft at completion time.

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```powershell
npm run verify:workspace-coordinator
npm run verify:multi-task-workspace-ui
npm run verify:prompt-optimization-ui
```

Expected: FAIL because draft mutations and handoff still infer `generationActiveWorkspaceRef`.

- [ ] **Step 3: Make coordinator handoff promotion conditional**

Update `workspaceCoordinator.markQueued` after the server task has loaded and the named draft has been deleted:

```js
const promoted = activeRef?.source === "local-draft" && activeRef.id === localDraftId;
if (promoted) activeRef = { source: "server-task", id: taskId };
return { task, promoted };
```

Keep the existing failure behavior that retains and marks only `localDraftId` as `save_failed`.

- [ ] **Step 4: Replace current-view draft mutation APIs**

In `app.js`, replace `updateActiveDraft(changes)` with:

```js
async updateDraft(localDraftId, changes) {
  if (!generationDraftStore || !localDraftId) return null;
  const draft = await generationDraftStore.get(currentUser.id, localDraftId);
  if (!draft) return null;
  const updated = { ...draft, ...changes, updatedAt: new Date().toISOString() };
  await generationDraftStore.put(currentUser.id, updated);
  await generationWorkspaceTaskList?.refresh();
  return updated;
}
```

Replace `markQueued(taskId)` with:

```js
async markQueued(localDraftId, taskId) {
  if (!generationWorkspaceCoordinator || !localDraftId) return null;
  const handoff = await generationWorkspaceCoordinator.markQueued(localDraftId, taskId);
  if (
    handoff.promoted
    && generationActiveWorkspaceRef?.source === "local-draft"
    && generationActiveWorkspaceRef.id === localDraftId
  ) {
    generationActiveWorkspaceRef = { source: "server-task", id: taskId };
  }
  await generationWorkspaceTaskList?.refresh();
  return handoff;
}
```

- [ ] **Step 5: Carry the single draft ID through submission**

At the start of `generateSingle`, immediately after `captureSingleDraft()`, require its ID:

```js
const singleDraft = captureSingleDraft();
const localDraftId = singleDraft.id;
if (!localDraftId) throw new Error("当前单图草稿缺少工作区标识");
```

Pass `localDraftId` to both draft updates and handoff:

```js
await window.FrameGenerationWorkspace?.updateDraft?.(localDraftId, { ... });
await window.FrameGenerationWorkspace?.updateDraft?.(localDraftId, { status: "creating", serverTaskId: task.id });
await window.FrameGenerationWorkspace?.markQueued?.(localDraftId, task.id);
```

The existing `workspaceToken` checks continue to prevent this background submission from writing to a newly opened task's DOM.

- [ ] **Step 6: Carry the suite draft ID through handoff**

Add module state `activeLocalDraftId`. Set it from `snapshot.id` in `restoreDraft`, and clear it when `openServerTask` opens a server task. In both `generatePromptItem` and `generatePromptSuite`, capture it before the first `await`:

```js
const localDraftId = activeLocalDraftId;
```

Use explicit handoff only for a local draft:

```js
if (localDraftId) {
  await window.FrameGenerationWorkspace?.markQueued?.(localDraftId, state.task.id);
}
```

Never look up the currently displayed draft after the request returns.

- [ ] **Step 7: Run explicit-origin regression tests**

Run:

```powershell
npm run verify:workspace-coordinator
npm run verify:multi-task-workspace-ui
npm run verify:prompt-optimization-ui
```

Expected: PASS; a late A handoff can remove/promote A only and cannot mutate or replace B.

- [ ] **Step 8: Commit explicit task ownership**

```powershell
git add -- workspaceCoordinator.js app.js promptOptimizationWorkspace.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: bind generation handoff to its draft"
```

---

### Task 5: Keep the last successful workspace active across failed and raced switches

**Files:**
- Modify: `workspaceCoordinator.js`
- Modify: `app.js:288-330`
- Test: `server/scripts/verifyWorkspaceCoordinator.js`

**Interfaces:**
- Consumes: existing `saveActiveView`, `loadServerTask`, and `renderWorkspace` callbacks.
- Produces: `activate(ref)` that returns the successfully rendered workspace and leaves the prior active reference intact when save/load/render fails.

- [ ] **Step 1: Write failing coordinator isolation tests**

Add the following case to `verifyWorkspaceCoordinator.js`:

```js
async function verifySaveFailureKeepsPreviousWorkspaceActive() {
  const rendered = [];
  let rejectSave = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "single" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {
      if (rejectSave) throw new Error("draft save failed");
    },
    renderWorkspace: async (workspace) => rendered.push(workspace.id)
  });
  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  rejectSave = true;
  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_b" }),
    /draft save failed/
  );
  rejectSave = false;
  await coordinator.refreshActive();
  assert.deepEqual(rendered, ["draft_a", "draft_a"]);
}
```

- [ ] **Step 2: Run the coordinator test and verify RED**

Run: `npm run verify:workspace-coordinator`

Expected: FAIL because `activate()` clears or replaces `activeRef` before the target is successfully rendered.

- [ ] **Step 3: Commit active identity only after success**

In `workspaceCoordinator.js`:

- Do not assign `activeRef = null` before `saveActiveView(previousRef)`.
- Preserve `previousRef` while loading the target.
- Abort the old detail controller only after the current draft save succeeds.
- Await `renderWorkspace(workspace, context)`.
- Recheck `disposed`, token equality, and abort state after rendering.
- Assign `activeRef = nextRef` only after the successful recheck.
- Return the workspace only after `activeRef` is committed.

The end of `activate()` must be:

```js
await renderWorkspace(workspace, { workspaceRef: nextRef, token, signal: controller.signal });
if (disposed || token !== activeToken || controller.signal.aborted) return;
activeRef = nextRef;
return workspace;
```

- [ ] **Step 4: Commit the external app reference only after rendering**

Change the `renderWorkspace` callback in `app.js` so it assigns `generationActiveWorkspaceRef` after the selected handler succeeds:

```js
renderWorkspace: async (workspace, context) => {
  const rendered = await dispatchGenerationWorkspace(workspace, context, {
    suite: async () => {
      showView("promptOptimization");
      if (context.workspaceRef.source === "local-draft") await window.TemuPromptOptimization?.restoreDraft?.(workspace);
      else (window.TemuPromptOptimization?.openServerTask || window.TemuPromptOptimization?.openTask)?.(workspace, context);
    },
    single: async () => {
      showView("single");
      if (context.workspaceRef.source === "local-draft") await window.FrameSingleWorkspace?.restoreSingleDraft?.(workspace);
      else await window.FrameSingleWorkspace?.openSingleServerTask?.(workspace, context);
    },
    sku_image: async () => {
      showView("skuImage");
      await window.FrameSkuImageWorkspace?.openServerTask?.(workspace, context);
    }
  });
  if (!context.signal.aborted) generationActiveWorkspaceRef = context.workspaceRef;
  return rendered;
}
```

- [ ] **Step 5: Run coordinator and task-list tests**

Run: `npm run verify:workspace-coordinator && npm run verify:multi-task-workspace-ui`

Expected: PASS; failed saves and raced loads do not change the successful active task or clear its unread marker.

- [ ] **Step 6: Commit switch isolation**

```powershell
git add -- workspaceCoordinator.js app.js server/scripts/verifyWorkspaceCoordinator.js
git commit -m "fix: isolate generation workspace activation"
```

---

### Task 6: Reject late workspace-specific form and asset responses

**Files:**
- Modify: `app.js:3405-3515, 4241-4338`
- Modify: `promptOptimizationWorkspace.js:45-176, 561-603, 848-873`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`
- Test: `server/scripts/verifySinglePromptDraft.js`

**Interfaces:**
- Consumes: `singleWorkspaceRuntime.openToken` for single-workspace epochs.
- Produces: suite-local `workspaceEpoch`, incremented by `restoreDraft`, `openServerTask`, and `disposeActiveTask`.
- Guarantees: an async response may persist server-side data for its originating task but may update DOM/module state only if its captured epoch is still current.

- [ ] **Step 1: Write failing late-response guard assertions**

In `verifyMultiTaskWorkspaceUi.js`, assert that `restoreSingleDraft` captures the token immediately after `disposeSingleTask()` and checks it after reference-library loading:

```js
const restoreSingleSection = app.slice(
  app.indexOf("async function restoreSingleDraft"),
  app.indexOf("function openSingleServerTask")
);
assert.match(restoreSingleSection, /const workspaceToken = singleWorkspaceRuntime\.openToken/);
assert.match(restoreSingleSection, /if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return/);
```

In `verifySinglePromptDraft.js`, assert the AI prompt request captures the single token before `apiRequest` and checks it before assigning `#singlePrompt.value`.

In `verifyPromptOptimizationUi.js`, assert:

```js
expect(workspace.includes("let workspaceEpoch = 0"), "Suite workspace owns an async epoch");
expect(workspace.includes("const epoch = workspaceEpoch"), "Suite async actions capture their workspace epoch");
expect(workspace.includes("if (epoch !== workspaceEpoch) return"), "Suite late responses are ignored");
expect(/restoreDraft[\s\S]*workspaceEpoch \+= 1/.test(workspace), "Draft restore invalidates prior suite responses");
expect(/openServerTask[\s\S]*workspaceEpoch \+= 1/.test(workspace), "Server task open invalidates prior suite responses");
expect(/disposeActiveTask[\s\S]*workspaceEpoch \+= 1/.test(workspace), "Suite disposal invalidates prior responses");
```

- [ ] **Step 2: Run the focused UI tests and verify RED**

Run:

```powershell
npm run verify:multi-task-workspace-ui
npm run verify:single-prompt-draft
npm run verify:prompt-optimization-ui
```

Expected: FAIL because restore, prompt, and plan responses do not consistently check a workspace epoch.

- [ ] **Step 3: Guard asynchronous single-draft restoration**

In `restoreSingleDraft`, capture the token immediately after `disposeSingleTask()`:

```js
disposeSingleTask();
const workspaceToken = singleWorkspaceRuntime.openToken;
```

After the optional `/api/reference-assets` request and before any `FrameAssetLibrary.replace` or final output-state mutation, add:

```js
if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
```

This prevents A's slower library response from replacing B's selected assets.

- [ ] **Step 4: Guard the AI single-prompt response**

Capture `const workspaceToken = singleWorkspaceRuntime.openToken` before the `apiRequest("/api/single-prompt-drafts", ...)`. Immediately after it resolves, before writing prompt text or feedback, add:

```js
if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
```

In `catch` and `finally`, update feedback/button state only when the same token remains current. A late A request must not overwrite B's prompt or re-enable B's button.

- [ ] **Step 5: Add a suite workspace epoch**

Near `activeWorkspaceState`, add:

```js
let workspaceEpoch = 0;
```

Increment it synchronously at the start of `restoreDraft`, `openServerTask`, and `disposeActiveTask`. Any action that awaits a request and later changes suite DOM/module state captures:

```js
const epoch = workspaceEpoch;
```

After each awaited boundary and inside creation callbacks, return without UI/state mutation when `epoch !== workspaceEpoch`.

For `createPromptOptimizationPlan`, guard all three callbacks and the final render block:

```js
onTaskCreated(task) {
  if (epoch === workspaceEpoch) state.task = task;
},
onAssetsReady({ standardAssets, styleAssets }) {
  if (epoch !== workspaceEpoch) return;
  state.standardAssets = standardAssets;
  state.styleAssets = styleAssets;
},
onPlanCreated(plan) {
  if (epoch === workspaceEpoch) state.plan = plan;
}
```

After `runPromptOptimizationPlanCreation` resolves, add `if (epoch !== workspaceEpoch) return;` before assigning `state` or rendering. Apply the same check before catch/finally DOM writes.

- [ ] **Step 6: Run late-response guard tests**

Run:

```powershell
npm run verify:multi-task-workspace-ui
npm run verify:single-prompt-draft
npm run verify:prompt-optimization-ui
```

Expected: PASS; late task A form/asset responses cannot write into B.

- [ ] **Step 7: Commit async UI isolation**

```powershell
git add -- app.js promptOptimizationWorkspace.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifySinglePromptDraft.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: ignore stale workspace form responses"
```

---

### Task 7: Make single-image output states mutually exclusive

**Files:**
- Create: `singleOutputState.js`
- Modify: `index.html`
- Modify: `app.js:3405-3513, 4241-4526`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Produces: `FrameSingleOutputState.stateForJob({ job, versions }): "empty" | "loading" | "result"`.
- Produces: `FrameSingleOutputState.apply(elements, state): string`, where `elements` has `empty`, `loading`, and `result` DOM nodes.
- Consumes: generation job status and non-deleted versions already available in initial task details and polling responses.

- [ ] **Step 1: Write failing pure output-state tests**

In `verifyGenerationUi.js`, require the new module and add:

```js
const singleOutput = require("../../singleOutputState");

assert.equal(singleOutput.stateForJob({}), "empty");
assert.equal(singleOutput.stateForJob({ job: { status: "running" }, versions: [] }), "loading");
assert.equal(singleOutput.stateForJob({ job: { status: "failed" }, versions: [] }), "empty");
assert.equal(
  singleOutput.stateForJob({ job: { status: "succeeded" }, versions: [{ id: "version_a", status: "generated" }] }),
  "result"
);

const elements = { empty: {}, loading: {}, result: {} };
singleOutput.apply(elements, "result");
assert.equal(elements.empty.hidden, true);
assert.equal(elements.loading.hidden, true);
assert.equal(elements.result.hidden, false);
```

Add source assertions that `app.js` calls `setSingleOutputState` in draft restore, initial server-task open, polling updates, generation start, generation completion, and generation failure. Assert that these paths no longer assign `#singleOutputLoading.hidden` directly.

- [ ] **Step 2: Run the generation UI test and verify RED**

Run: `npm run verify:generation-ui`

Expected: FAIL with `Cannot find module '../../singleOutputState'`.

- [ ] **Step 3: Implement the pure output-state module**

Create `singleOutputState.js` as a UMD module:

```js
(function exposeSingleOutputState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleOutputState = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const TERMINAL = new Set(["succeeded", "manual_review_required", "partial_failed", "failed"]);
  const STATES = new Set(["empty", "loading", "result"]);

  function stateForJob({ job, versions = [] } = {}) {
    if (versions.some((version) => version?.status !== "deleted")) return "result";
    if (job && !TERMINAL.has(job.status)) return "loading";
    return "empty";
  }

  function apply(elements, state) {
    if (!STATES.has(state)) throw new TypeError(`Unsupported single output state: ${state}`);
    if (!elements?.empty || !elements?.loading || !elements?.result) {
      throw new TypeError("Single output elements are required");
    }
    elements.empty.hidden = state !== "empty";
    elements.loading.hidden = state !== "loading";
    elements.result.hidden = state !== "result";
    return state;
  }

  return { apply, stateForJob };
}));
```

- [ ] **Step 4: Load and wrap the module in `app.js`**

Load `singleOutputState.js` after `generationLifecycle.js` in `index.html`.

Add one DOM wrapper near `renderSingleGeneratedImage`:

```js
function setSingleOutputState(state) {
  return window.FrameSingleOutputState.apply({
    empty: document.querySelector("#singleOutputEmpty"),
    loading: document.querySelector("#singleOutputLoading"),
    result: document.querySelector("#singleGeneratedArt")
  }, state);
}
```

- [ ] **Step 5: Route every output transition through the wrapper**

Replace the three direct `hidden` assignments in `restoreSingleDraft` with:

```js
setSingleOutputState("empty");
```

At initial server-task open, compute and apply state before branching:

```js
const outputState = window.FrameSingleOutputState.stateForJob({ job: latestJob, versions });
setSingleOutputState(outputState);
```

Keep the existing generated-result metadata block under `if (versions.length)`, but remove its direct empty/result visibility writes.

In the server-task polling `onUpdate`, bind the image to the current version and apply the state:

```js
singleWorkspaceRuntime.generation = { task, ...jobDetail };
singleWorkspaceRuntime.generated = jobDetail.versions.length > 0;
const state = window.FrameSingleOutputState.stateForJob(jobDetail);
if (state === "result") {
  const version = currentSingleVersion();
  renderSingleGeneratedImage((jobDetail.assets || []).filter((asset) => asset.id === version?.assetId));
}
setSingleOutputState(state);
document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.jobProgressCopy(jobDetail.job);
```

Replace generation start with `setSingleOutputState("loading")`, successful completion with `setSingleOutputState("result")`, and failure with `setSingleOutputState("empty")`. Preserve the existing workspace token checks before every DOM update.

- [ ] **Step 6: Run focused single-image tests**

Run: `npm run verify:generation-ui && npm run verify:multi-upload && npm run verify:single-prompt-draft`

Expected: PASS; result state hides both loading and empty panels.

- [ ] **Step 7: Commit output exclusivity**

```powershell
git add -- singleOutputState.js index.html app.js server/scripts/verifyGenerationUi.js
git commit -m "fix: isolate single image output states"
```

---

### Task 8: Run the complete isolation regression gate

**Files:**
- Modify only if a focused regression exposes a defect in files already listed in Tasks 1-7.
- Test: `server/scripts/verifyTaskWorkspaceSummaries.js`
- Test: `server/scripts/verifyWorkspaceResultReadStore.js`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Test: `server/scripts/verifyWorkspaceCoordinator.js`
- Test: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: all interfaces produced by Tasks 1-7.
- Produces: verified end-to-end workspace isolation behavior without new product scope.

- [ ] **Step 1: Run all focused regression scripts together**

Run:

```powershell
npm run verify:task-workspace-summaries
npm run verify:workspace-result-reads
npm run verify:workspace-drafts
npm run verify:workspace-coordinator
npm run verify:multi-task-workspace-ui
npm run verify:generation-ui
npm run verify:prompt-optimization-ui
npm run verify:multi-task-workspace-http
npm run verify:workspace-ui
npm run verify:sku-image-ui
```

Expected: every command exits `0`; no task switch, unread, single-output, suite, or SKU regression fails.

- [ ] **Step 2: Run encoding and diff hygiene checks**

Run:

```powershell
npm run encoding:check
git diff --check
git status --short
```

Expected: encoding and whitespace checks pass. `git status --short` lists only intended tracked changes plus the user's pre-existing untracked paths.

- [ ] **Step 3: Perform a browser smoke check without starting paid generation**

Start the local app with `npm run dev` and use existing completed tasks or test fixtures:

1. Open completed task A, then completed task B; verify the center canvas changes to the clicked task's own image and metadata.
2. Switch back to A; verify B's image does not remain above or below A.
3. Create local drafts C and D; enter different product names and select different existing library assets, then switch C → D → C and verify C's own values and selection return.
4. Inspect the single-image output DOM; exactly one of `#singleOutputEmpty`, `#singleOutputLoading`, and `#singleGeneratedArt` is visible.
5. Verify a task card carrying `.generation-task-unread` shows a red dot on its right edge.
6. Click that task and wait for successful detail rendering; verify the dot clears.
7. Refresh; verify the same read result remains clear.

Expected: task switching never appends another task's result below the active state and never navigates automatically.

- [ ] **Step 4: Run the broader related regression suite**

Run:

```powershell
npm run verify:workspace-isolation
npm run verify:async-generation
npm run verify:revision-batches
```

Expected: PASS with no cross-user, background generation, or revision regression.

- [ ] **Step 5: Commit only if verification required a corrective edit**

If Step 1-4 required a correction, stage only the corrected files and commit:

```powershell
git add -- workspaceResultReadStore.js singleOutputState.js workspaceTaskList.js workspaceCoordinator.js promptOptimizationWorkspace.js app.js index.html styles.css server/services/taskWorkspaceSummary.js server/scripts/verifyTaskWorkspaceSummaries.js server/scripts/verifyWorkspaceResultReadStore.js server/scripts/verifyMultiTaskWorkspaceUi.js server/scripts/verifyWorkspaceCoordinator.js server/scripts/verifyGenerationUi.js server/scripts/verifyPromptOptimizationUi.js package.json
git commit -m "test: complete generation workspace isolation coverage"
```

If no correction was needed, do not create an empty commit.

---

## Final Success Criteria

- Draft A and B restore their own form values, selected assets, and attachments after repeated switching.
- Late A responses cannot update B after A → B or A → B → A races.
- A completed single-image result replaces its own loading square instead of appearing beneath it.
- B completing in the background leaves A visible and adds a red dot only to B.
- B's dot clears only after B opens successfully; failed loads preserve it.
- Read dots survive refresh and do not reappear for an unchanged result.
- A later B result or revision produces a new dot.
- Existing suite, SKU, authorization, workspace isolation, asynchronous generation, and revision verification remain green.
