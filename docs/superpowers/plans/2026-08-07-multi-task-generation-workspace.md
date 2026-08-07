# Multi-Task Generation Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Codex-style task sidebar where local suite/single drafts remain isolated on one computer and submitted tasks continue fairly in the server background across page switches, browser closes, and devices.

**Architecture:** Keep unsubmitted form state and image Blobs in per-user IndexedDB records, then convert a draft into an idempotent PostgreSQL task before uploading assets and queueing generation. Replace per-job-only execution with a PostgreSQL-backed, task-fair scheduler that runs at most one Provider request per task and four globally, while the browser renders one active workspace and polls one lightweight task-summary endpoint.

**Tech Stack:** Node.js 22.19+, Express 5, PostgreSQL JSONB collection repository, vanilla JavaScript, IndexedDB, private Alibaba Cloud OSS, existing script-based Node verifiers.

## Global Constraints

- Different `taskId` values may run concurrently; one `taskId` may have at most one active Provider request.
- Initial global Provider concurrency is exactly `4`, configurable with `GENERATION_GLOBAL_CONCURRENCY`; production validation permits values `1` through `8`.
- Unsubmitted drafts stay only in the current browser and are partitioned by authenticated user ID.
- Saved product cards, submitted tasks, queued/running jobs, outputs, versions, and history remain server-backed and cross-device.
- Formal images remain under private OSS prefix `heci-002/frame/`; do not add an ECS image cache.
- Browser task summaries refresh every 3 seconds; active task detail refreshes every 1 second.
- Do not add Redis, BullMQ, WebSocket, SSE, CDN, multi-ECS workers, or cross-device draft sync.
- Preserve existing workspace ownership rules, read-only admin behavior, 300-second signed URLs, and 70%/85% disk alerts.
- Preserve unrelated dirty-worktree changes; every commit below stages only the files named in its task.

---

## File and Interface Map

### New backend files

- `server/services/taskWorkspaceSummary.js`: maps persisted task/job state to the narrow sidebar summary contract.
- `server/services/generationScheduler.js`: dependency-injected task-fair global scheduler; it owns no business persistence.
- `server/scripts/verifyTaskWorkspaceSummaries.js`: summary mapping and owner-filter verification.
- `server/scripts/verifyGenerationScheduler.js`: global cap, per-task cap, fairness, and recovery scheduling verification.
- `server/scripts/verifyTaskSubmissionIdempotency.js`: task reservation and job handoff idempotency verification.

### New frontend files

- `workspaceDraftModel.js`: pure draft normalization, status, and serializable metadata helpers.
- `workspaceDraftStore.js`: IndexedDB persistence for per-user draft records and Blob attachments.
- `workspaceCoordinator.js`: active-workspace switch/save/load/abort orchestration.
- `workspaceTaskList.js`: merges local drafts and server summaries and renders sidebar status.
- `server/scripts/verifyWorkspaceDrafts.js`: pure model plus source-contract verification for IndexedDB behavior.
- `server/scripts/verifyWorkspaceCoordinator.js`: stale-response, save-before-switch, and polling-abort verification.
- `server/scripts/verifyMultiTaskWorkspaceUi.js`: DOM/source contract for sidebar and suite/single integration.
- `server/scripts/verifyMultiTaskWorkspaceHttp.js`: authenticated summary/idempotency/background-task HTTP verification.

### Existing files with focused changes

- `server/services/taskService.js`: persist and reuse `clientSubmissionId`; expose workspace summaries.
- `server/services/generationService.js`: mark server handoff as queued and expose one runnable slot step.
- `server/services/generationRunner.js`: enqueue through the new fair scheduler and recover persisted work.
- `server/routes/tasks.js`: add `GET /summaries` before `GET /:id`.
- `server/routes/generationJobs.js`: keep the existing enqueue boundary but route it through the scheduler.
- `server/config/validateRuntimeConfig.js`, `.env.example`, `deploy/env/production.env.example`: define the global concurrency contract.
- `server/index.js`, `index.html`: serve/load the new browser modules.
- `app.js`: replace singleton suite/single task ownership with workspace adapters and idempotent single submission.
- `promptOptimizationWorkspace.js`: bind suite state and server planning/generation actions to a workspace ID.
- `generationLifecycle.js`: expose summary-terminal helpers without adding another poller.
- `styles.css`: sidebar, task status, unread badge, and responsive layout only.
- `package.json`: add narrow verification commands and include them in `verify`.

---

### Task 1: Define the Server Task-Summary Contract

**Files:**
- Create: `server/services/taskWorkspaceSummary.js`
- Create: `server/scripts/verifyTaskWorkspaceSummaries.js`
- Modify: `server/services/taskService.js:293-315`
- Modify: `server/routes/tasks.js:20-36`
- Modify: `package.json`

**Interfaces:**
- Consumes: persisted `task`, its jobs, and `owner` returned by existing workspace access helpers.
- Produces: `projectTaskWorkspaceSummary({ task, jobs, owner }) -> { id, title, workflowType, updatedAt, state, progress, completedCount, requestedCount, failedCount, latestJobId, owner? }`.
- Produces: `taskService.listTaskWorkspaceSummaries(actor) -> Summary[]` and `GET /api/tasks/summaries`.
- Produces package script `verify:task-workspace-summaries` running `node server/scripts/verifyTaskWorkspaceSummaries.js`.

- [ ] **Step 1: Write the failing summary verifier**

```js
const assert = require("assert/strict");
const { projectTaskWorkspaceSummary } = require("../services/taskWorkspaceSummary");

const summary = projectTaskWorkspaceSummary({
  task: { id: "task_a", title: "Lip set", workflowType: "suite", status: "generating", updatedAt: "2026-08-07T01:00:00.000Z" },
  jobs: [{ id: "job_a", status: "running", progress: 40, completedCount: 2, requestedCount: 5, failedCount: 0, createdAt: "2026-08-07T01:01:00.000Z" }]
});
assert.deepEqual(summary, {
  id: "task_a", title: "Lip set", workflowType: "suite", updatedAt: "2026-08-07T01:01:00.000Z",
  state: "generating", progress: 40, completedCount: 2, requestedCount: 5, failedCount: 0, latestJobId: "job_a"
});
assert.equal(projectTaskWorkspaceSummary({ task: { id: "t", status: "draft", submissionStatus: "preparing" }, jobs: [] }).state, "submitting");
assert.equal(projectTaskWorkspaceSummary({ task: { id: "t", status: "generated" }, jobs: [{ status: "succeeded" }] }).state, "completed");
```

- [ ] **Step 2: Run the verifier and confirm the missing module failure**

Run: `node server/scripts/verifyTaskWorkspaceSummaries.js`

Expected: FAIL with `Cannot find module '../services/taskWorkspaceSummary'`.

- [ ] **Step 3: Implement the narrow projection and endpoint**

Implement a fixed mapping for `draft/preparing -> submitting`, queued slots with no active slot -> `queued`, active slot states -> `generating`, terminal manual review -> `waiting_review`, `partial_failed`, `failed`, and `completed`. Sort jobs by `createdAt` descending inside the projector and set summary `updatedAt` to the latest of task/job `updatedAt`, job `completedAt`, and job `createdAt`; do not return prompts, slots, asset IDs, ObjectKeys, or signed URLs.

```js
function projectTaskWorkspaceSummary({ task, jobs = [], owner }) {
  const latestJob = [...jobs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const result = {
    id: task.id,
    title: task.title,
    workflowType: task.workflowType,
    updatedAt: latestTimestamp(task, latestJob),
    state: workspaceState(task, latestJob),
    progress: Number(latestJob?.progress || 0),
    completedCount: Number(latestJob?.completedCount || 0),
    requestedCount: Number(latestJob?.requestedCount || 0),
    failedCount: Number(latestJob?.failedCount || 0),
    latestJobId: latestJob?.id
  };
  return owner === undefined ? result : { ...result, owner };
}
```

Add before `router.get("/:id")`:

```js
router.get("/summaries", requireAuth, async (req, res, next) => {
  try {
    sendSuccess(res, { tasks: await taskService.listTaskWorkspaceSummaries(req.currentUser) });
  } catch (error) { next(error); }
});
```

- [ ] **Step 4: Verify mapping and existing ownership reads**

Run: `node server/scripts/verifyTaskWorkspaceSummaries.js`

Expected: PASS with `{ "ok": true }` and assertions that ordinary users receive only owned task IDs while admin owner metadata remains read-only.

Run: `npm.cmd run verify:workspace-reads`

Expected: PASS.

- [ ] **Step 5: Commit the summary contract**

```bash
git add package.json server/services/taskWorkspaceSummary.js server/services/taskService.js server/routes/tasks.js server/scripts/verifyTaskWorkspaceSummaries.js
git commit -m "feat: add task workspace summaries"
```

### Task 2: Make Task Reservation and Queue Handoff Idempotent

**Files:**
- Create: `server/scripts/verifyTaskSubmissionIdempotency.js`
- Modify: `server/services/taskService.js:105-290`
- Modify: `server/services/generationService.js:184-235`
- Modify: `server/routes/tasks.js:7-24`
- Modify: `server/scripts/verifyWorkspaceIsolationHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: client-generated UUID at `body.clientSubmissionId` for ordinary tasks and `body.task.clientSubmissionId` for product-card tasks.
- Produces: tasks with `clientSubmissionId`, `submissionStatus: "preparing" | "queued"`, and `submissionFingerprint`.
- Produces: repeated task creation with the same owner, ID, and fingerprint returns the original task; changed content returns HTTP `409 SUBMISSION_IDEMPOTENCY_CONFLICT`.
- Produces: job creation changes the parent task to `submissionStatus: "queued"` in the same repository mutation that inserts the job.
- Produces package script `verify:task-submission-idempotency` running `node server/scripts/verifyTaskSubmissionIdempotency.js`.

- [ ] **Step 1: Write failing service tests for reservation reuse and conflict**

```js
const first = await taskService.createTask({
  title: "Lip set", workflowType: "suite", clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
}, actorA);
const duplicate = await taskService.createTask({
  title: "Lip set", workflowType: "suite", clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
}, actorA);
assert.equal(duplicate.id, first.id);
await assert.rejects(
  () => taskService.createTask({ title: "Changed", workflowType: "suite", clientSubmissionId: first.clientSubmissionId }, actorA),
  (error) => error.status === 409 && error.code === "SUBMISSION_IDEMPOTENCY_CONFLICT"
);
const job = await generationService.createGenerationJob(first.id, generationInput, actorA);
assert.equal((await taskService.getTaskById(first.id)).submissionStatus, "queued");
```

Also assert actor B may reuse the same UUID without observing actor A's task, and product-card retries return the original task/assets without duplicating asset records.

- [ ] **Step 2: Run the verifier and confirm the duplicate task assertion fails**

Run: `node server/scripts/verifyTaskSubmissionIdempotency.js`

Expected: FAIL because repeated `clientSubmissionId` values currently create different task IDs.

- [ ] **Step 3: Implement canonical fingerprints and owner-scoped reuse**

Reuse `stableValue` from `server/services/promptExecutionPackage.js`, hash the normalized task input with SHA-256, and exclude `createdAt`, server IDs, and actor-supplied identity fields. Validate `clientSubmissionId` as a UUID string; reject missing IDs only for the new workspace client path, while retaining legacy callers by allowing an absent value.

Inside task creation, search only tasks with both `ownerUserId === actor.id` and matching `clientSubmissionId`. Return the record on fingerprint match; throw the conflict error before any audit or database write on mismatch.

Inside `createGenerationJob`, change the existing insertion mutation to update the parent with both `status: "generating"` and `submissionStatus: "queued"`. The existing job `idempotencyKey` remains mandatory in new workspace submissions and uses `${clientSubmissionId}:generation:${slotIdentity}`.

```js
const fingerprint = crypto.createHash("sha256")
  .update(JSON.stringify(stableValue(fingerprintInput(normalizedInput))))
  .digest("hex");
const existing = db.tasks.find((task) => (
  task.ownerUserId === actor.id && task.clientSubmissionId === clientSubmissionId
));
if (existing && existing.submissionFingerprint !== fingerprint) {
  throw createHttpError(409, "SUBMISSION_IDEMPOTENCY_CONFLICT", "Submission ID was already used with different task content");
}
if (existing) return existing;
```

- [ ] **Step 4: Verify service and HTTP side-effect boundaries**

Run: `node server/scripts/verifyTaskSubmissionIdempotency.js`

Expected: PASS; one task, one asset set, and one job exist after repeated identical requests.

Run: `npm.cmd run verify:workspace-http`

Expected: PASS, including no cross-owner lookup by `clientSubmissionId` and no enqueue call on rejected conflicts.

- [ ] **Step 5: Commit idempotent handoff**

```bash
git add package.json server/services/taskService.js server/services/generationService.js server/routes/tasks.js server/scripts/verifyTaskSubmissionIdempotency.js server/scripts/verifyWorkspaceIsolationHttp.js
git commit -m "feat: make generation submission idempotent"
```

### Task 3: Add a Task-Fair Global Generation Scheduler

**Files:**
- Create: `server/services/generationScheduler.js`
- Create: `server/scripts/verifyGenerationScheduler.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/config/validateRuntimeConfig.js:120-135`
- Modify: `.env.example`
- Modify: `deploy/env/production.env.example`
- Modify: `package.json`

**Interfaces:**
- Produces: `createGenerationScheduler({ globalConcurrency, runStep, resolveTaskId, onError })`.
- Produces scheduler methods `enqueue(jobId)`, `recover(jobIds)`, `snapshot()`, and `whenIdle()`.
- Consumes from runner: `runStep(jobId) -> Promise<{ hasMore: boolean }>`; one call executes at most one runnable slot.
- `snapshot()` returns only `{ activeCount, queuedCount, activeTaskIds }` for tests/health diagnostics; no prompts or object data.
- Produces package script `verify:generation-scheduler` running `node server/scripts/verifyGenerationScheduler.js`.

- [ ] **Step 1: Write deterministic failing scheduler tests**

Use deferred Promises rather than timers. Enqueue jobs `a1`, `a2` for task A and `b1`, `c1`, `d1`, `e1` for B–E. Assert:

```js
assert.equal(maxObservedGlobal, 4);
assert.equal(maxObservedByTask.get("A"), 1);
assert.deepEqual(firstStartedTaskIds.sort(), ["A", "B", "C", "D"]);
release("a1");
await started("e1");
assert.equal(startOrder.indexOf("e1") < startOrder.lastIndexOf("a2"), true);
```

Also assert duplicate `enqueue(jobId)` calls do not execute a job twice and `hasMore: true` requeues the job at the tail.

- [ ] **Step 2: Run the verifier and confirm the missing module failure**

Run: `node server/scripts/verifyGenerationScheduler.js`

Expected: FAIL with `Cannot find module '../services/generationScheduler'`.

- [ ] **Step 3: Implement the scheduler and one-slot runner step**

The scheduler maintains a FIFO queue of job IDs, a queued-ID Set, active task counts, and total active count. It resolves `taskId` before dispatch, skips a queued job whose task is active, and continues scanning for a runnable task. After `runStep`, it releases counts and appends the same job to the tail only when `hasMore` is true.

Refactor `generationRunner.runJob` into an internal `runOneJobStep(jobId)` that selects exactly one runnable slot in index order, calls `runSlot`, reloads the job, and returns whether another slot is runnable. Preserve recovery timers; timers call scheduler `enqueue`, never `runSlot` directly.

```js
async function dispatch() {
  while (activeCount < globalConcurrency) {
    const index = queue.findIndex((jobId) => !activeTaskIds.has(taskIds.get(jobId)));
    if (index < 0) return;
    const [jobId] = queue.splice(index, 1);
    queuedIds.delete(jobId);
    start(jobId);
  }
}

async function runOneJobStep(jobId) {
  const slot = (await jobContext(jobId)).job.slots.find(isRunnableNow);
  if (!slot) return { hasMore: false };
  await runSlot(jobId, slot.id);
  return { hasMore: (await jobContext(jobId)).job.slots.some(isRunnableNow) };
}
```

Configure:

```env
GENERATION_GLOBAL_CONCURRENCY=4
```

Production validation accepts integer values 1–8. Remove `GENERATION_CONCURRENCY` from new examples and stop using it in `generationRunner`; retain no ambiguous dual limit.

- [ ] **Step 4: Verify fairness, restart recovery, and existing generation behavior**

Run: `node server/scripts/verifyGenerationScheduler.js`

Expected: PASS with max global 4, max per-task 1, fair tail requeue, and duplicate enqueue suppression.

Run: `npm.cmd run verify:async-generation`

Expected: PASS, including recovery of polling/waiting slots without resubmission.

Run: `npm.cmd run verify:config`

Expected: PASS with production values 1 and 8 accepted and 0 or 9 rejected.

- [ ] **Step 5: Commit the fair scheduler**

```bash
git add package.json .env.example deploy/env/production.env.example server/services/generationScheduler.js server/services/generationRunner.js server/config/validateRuntimeConfig.js server/scripts/verifyGenerationScheduler.js
git commit -m "feat: schedule generation fairly across tasks"
```

### Task 4: Build the Local Draft Model and IndexedDB Store

**Files:**
- Create: `workspaceDraftModel.js`
- Create: `workspaceDraftStore.js`
- Create: `server/scripts/verifyWorkspaceDrafts.js`
- Modify: `server/index.js:107-110`
- Modify: `index.html:1216-1226`
- Modify: `package.json`

**Interfaces:**
- Produces: `FrameWorkspaceDraftModel.createDraft({ userId, workflowType, now, randomUUID })`.
- Produces: `normalizeDraft(draft)`, `draftStorageKey(userId, draftId)`, and immutable draft statuses `draft | uploading | creating | queued | save_failed`.
- Produces: `FrameWorkspaceDraftStore.create({ indexedDB, databaseName })` with `list(userId)`, `get(userId, draftId)`, `put(userId, draft)`, and `delete(userId, draftId)`.
- Draft record contains `id`, `userId`, `workflowType`, `title`, `formState`, `selectedAssets`, `attachments`, `status`, `clientSubmissionId`, `createdAt`, `updatedAt`, and `lastViewedAt`.
- Produces package script `verify:workspace-drafts` running `node server/scripts/verifyWorkspaceDrafts.js`.

- [ ] **Step 1: Write failing pure-model and storage source tests**

```js
const draft = model.createDraft({ userId: "user_a", workflowType: "suite", now: () => fixed, randomUUID: () => uuid });
assert.equal(draft.clientSubmissionId, uuid);
assert.equal(model.draftStorageKey("user_a", draft.id), `user_a:${draft.id}`);
assert.throws(() => model.normalizeDraft({ ...draft, userId: "" }), /userId/);
assert.throws(() => model.normalizeDraft({ ...draft, workflowType: "precision" }), /workflowType/);
```

The verifier also reads `workspaceDraftStore.js` and asserts it opens object store `drafts` with keyPath `storageKey`, creates index `userId`, uses structured-clone values without JSON-stringifying attachments, and converts quota errors to code `DRAFT_STORAGE_QUOTA_EXCEEDED`.

- [ ] **Step 2: Run and confirm the missing module failure**

Run: `node server/scripts/verifyWorkspaceDrafts.js`

Expected: FAIL with `Cannot find module '../../workspaceDraftModel'`.

- [ ] **Step 3: Implement UMD modules and browser loading**

Follow the UMD pattern used by `generationLifecycle.js` so Node verifiers can require the pure model. In the IndexedDB module, keep each transaction scoped to one operation and resolve only on transaction completion. Store Blob/File values directly through structured clone.

```js
function put(userId, draft) {
  const record = model.normalizeDraft({ ...draft, userId });
  record.storageKey = model.draftStorageKey(userId, record.id);
  return withStore("readwrite", (store) => store.put(record));
}

function list(userId) {
  return withStore("readonly", (store, resolve, reject) => {
    const request = store.index("userId").getAll(IDBKeyRange.only(userId));
    request.onsuccess = () => resolve(request.result.map(model.normalizeDraft));
    request.onerror = () => reject(mapStorageError(request.error));
  });
}
```

Add both files to the explicit static allowlist in `server/index.js` and load them before `app.js`:

```html
<script src="workspaceDraftModel.js"></script>
<script src="workspaceDraftStore.js"></script>
```

- [ ] **Step 4: Verify draft contracts and production artifacts**

Run: `node server/scripts/verifyWorkspaceDrafts.js`

Expected: PASS with `{ "ok": true, "cases": 8 }`.

Run: `npm.cmd run verify:production-artifacts`

Expected: PASS; the static allowlist remains explicit.

- [ ] **Step 5: Commit local draft persistence**

```bash
git add package.json workspaceDraftModel.js workspaceDraftStore.js server/index.js index.html server/scripts/verifyWorkspaceDrafts.js
git commit -m "feat: persist local generation drafts"
```

### Task 5: Add the Workspace Coordinator

**Files:**
- Create: `workspaceCoordinator.js`
- Create: `server/scripts/verifyWorkspaceCoordinator.js`
- Modify: `server/index.js`
- Modify: `index.html`
- Modify: `package.json`

**Interfaces:**
- Produces: `createWorkspaceCoordinator({ draftStore, loadServerTask, saveActiveView, renderWorkspace, currentUserId })`.
- Produces methods `createDraft(workflowType)`, `activate(workspaceRef)`, `refreshActive()`, `markQueued(localDraftId, taskId)`, and `dispose()`.
- `workspaceRef` is `{ source: "local-draft", id }` or `{ source: "server-task", id }`.
- Every activation has a monotonically increasing token and AbortController; stale loads may update their own cache but cannot call `renderWorkspace`.
- Produces package script `verify:workspace-coordinator` running `node server/scripts/verifyWorkspaceCoordinator.js`.

- [ ] **Step 1: Write failing coordinator tests with injected fakes**

```js
await coordinator.activate({ source: "local-draft", id: "draft_a" });
const slow = coordinator.activate({ source: "server-task", id: "task_a" });
await coordinator.activate({ source: "local-draft", id: "draft_b" });
resolveTaskA(taskA);
await slow;
assert.deepEqual(renderedIds, ["draft_a", "draft_b"]);
assert.deepEqual(savedIds, ["draft_a"]);
assert.equal(abortedTaskIds.includes("task_a"), true);
```

Assert `markQueued` deletes the local draft only after the server task is loadable, and a rejected server load leaves the draft intact with `save_failed`/submission error metadata.

- [ ] **Step 2: Run and confirm the missing module failure**

Run: `node server/scripts/verifyWorkspaceCoordinator.js`

Expected: FAIL with `Cannot find module '../../workspaceCoordinator'`.

- [ ] **Step 3: Implement the coordinator without DOM knowledge**

The coordinator calls `saveActiveView(activeRef)` before changing refs, aborts the old detail load, increments its token, and renders only when the returned token is still current. It does not own form selectors, suite/single semantics, polling intervals, or API URLs.

```js
async function activate(nextRef) {
  if (activeRef) await saveActiveView(activeRef);
  activeAbort?.abort();
  const token = ++activeToken;
  const controller = new AbortController();
  activeAbort = controller;
  const workspace = nextRef.source === "local-draft"
    ? await draftStore.get(currentUserId, nextRef.id)
    : await loadServerTask(nextRef.id, { signal: controller.signal });
  if (token !== activeToken || controller.signal.aborted) return;
  activeRef = nextRef;
  await renderWorkspace(workspace, { token, signal: controller.signal });
}
```

Load `workspaceCoordinator.js` after the draft modules and before `app.js`; add it to the static allowlist.

- [ ] **Step 4: Verify stale response and save-before-switch behavior**

Run: `node server/scripts/verifyWorkspaceCoordinator.js`

Expected: PASS with no stale task render and exactly one save before each switch.

- [ ] **Step 5: Commit the coordinator**

```bash
git add package.json workspaceCoordinator.js server/index.js index.html server/scripts/verifyWorkspaceCoordinator.js
git commit -m "feat: coordinate isolated generation workspaces"
```

### Task 6: Render the Codex-Style Task Sidebar

**Files:**
- Create: `workspaceTaskList.js`
- Create: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Modify: `index.html:1-90,1216-1228`
- Modify: `styles.css`
- Modify: `server/index.js`
- Modify: `generationLifecycle.js`
- Modify: `app.js:2190-2270`
- Modify: `package.json`

**Interfaces:**
- Produces: `mergeWorkspaceEntries({ drafts, tasks, unreadTaskIds }) -> Entry[]`, sorted by `updatedAt` descending.
- Produces: `mountWorkspaceTaskList({ root, fetchSummaries, draftStore, coordinator, userId, intervalMs: 3000 })` with `start()`, `refresh()`, and `dispose()`.
- Consumes the Task 1 summary contract and Task 4 draft contract.
- Produces package script `verify:multi-task-workspace-ui` running `node server/scripts/verifyMultiTaskWorkspaceUi.js`.

- [ ] **Step 1: Extend the UI verifier with failing structure and merge assertions**

Require `workspaceTaskList.js` and assert a local `draft_a` plus server `task_b` produce two entries, never deduplicate by title, and sort by timestamp. Source assertions require:

```js
assert(html.includes('id="generationTaskSidebar"'));
assert(html.includes('id="newSuiteTask"'));
assert(html.includes('id="newSingleTask"'));
assert(styles.includes('.generation-task-entry[data-state="generating"]'));
assert(styles.includes('.generation-task-unread'));
```

- [ ] **Step 2: Run and confirm failure on missing sidebar module/markup**

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: FAIL because `workspaceTaskList.js` and `#generationTaskSidebar` do not exist.

- [ ] **Step 3: Implement merge/render/poll lifecycle**

Render buttons with `data-workspace-source` and `data-workspace-id`; never embed Prompt text, ObjectKeys, or signed URLs. After `loadCurrentUser` succeeds, construct one draft store, coordinator, and task-list controller for `currentUser.id`; start one 3-second timer for summaries, stop and dispose all three on logout, and pause duplicate refreshes while one request is active. New-task buttons call `coordinator.createDraft("suite")` or `coordinator.createDraft("single")`.

```js
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const [drafts, response] = await Promise.all([
      draftStore.list(userId),
      fetchSummaries()
    ]);
    render(mergeWorkspaceEntries({ drafts, tasks: response.tasks, unreadTaskIds }));
  } finally { refreshing = false; }
}
```

Add `GenerationLifecycle.isTaskSummaryTerminal(state)` for `waiting_review`, `partial_failed`, `failed`, and `completed`; use it to set a local unread task ID only when a non-active server task changes from non-terminal to terminal.

- [ ] **Step 4: Verify responsive sidebar and existing navigation**

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: PASS for merge order, status labels, unread behavior, and required markup.

Run: `npm.cmd run verify:ui-v2`

Expected: PASS; existing primary navigation remains reachable.

- [ ] **Step 5: Commit the sidebar**

```bash
git add package.json workspaceTaskList.js index.html styles.css server/index.js generationLifecycle.js app.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: add generation task sidebar"
```

### Task 7: Isolate and Restore Suite Workspace State

**Files:**
- Modify: `promptOptimizationWorkspace.js`
- Modify: `app.js:85-115,2530-2740,3197-3285`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes coordinator workspace context `{ workspaceRef, token, signal }`.
- Produces suite adapter methods `captureDraft()`, `restoreDraft(draft)`, `openServerTask(detail, context)`, and `disposeActiveTask()` on `window.TemuPromptOptimization`.
- `captureDraft()` returns form values, suite slot drafts, selected library asset IDs, local File/Blob attachments, current stage, and plan display metadata; it does not return DOM nodes or Object URLs.

- [ ] **Step 1: Add failing isolation assertions**

Add a pure exported helper `createPromptOptimizationWorkspaceState()` and test two instances:

```js
const a = createPromptOptimizationWorkspaceState();
const b = createPromptOptimizationWorkspaceState();
a.restore({ productName: "A", suiteSlotDrafts: [{ slotType: "hero" }] });
b.restore({ productName: "B", suiteSlotDrafts: [{ slotType: "comparison" }] });
assert.equal(a.capture().productName, "A");
assert.equal(b.capture().productName, "B");
```

Source assertions reject writes to suite singleton task state when the workspace token is stale and require `suiteTaskPollController.abort()` from `disposeActiveTask` only.

- [ ] **Step 2: Run focused UI verifiers and confirm failure**

Run: `npm.cmd run verify:prompt-optimization-ui`

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: FAIL because the suite module lacks capture/restore/dispose interfaces.

- [ ] **Step 3: Move suite-owned mutable state behind the adapter**

Keep one rendered DOM, but create a state object per active workspace load. `restoreDraft` replaces form values, selected assets, slot drafts, stage, and plan view together. `openServerTask` uses the supplied AbortSignal and token, passes `intervalMs: 1000` to active task polling, and lets old polling callbacks update no DOM. Treat the first server planning action as submission reservation: include the draft's stable `clientSubmissionId` when creating the task and retain the local draft until generation jobs are queued.

Remove direct suite ownership from `currentSuiteGeneration`, `suiteOpenToken`, and the global poll controller after all callers use the adapter. Do not refactor unrelated product-card or fidelity logic.

```js
window.TemuPromptOptimization = {
  ...existingPublicApi,
  captureDraft: () => activeWorkspaceState.capture(),
  restoreDraft: (draft) => activeWorkspaceState.restore(draft),
  openServerTask: (detail, context) => openTaskInContext(detail, context),
  disposeActiveTask: () => {
    activePollController?.abort();
    activePollController = null;
  }
};
```

- [ ] **Step 4: Verify two suite contexts and persisted reopen behavior**

Run: `npm.cmd run verify:prompt-optimization-ui`

Run: `npm.cmd run verify:generation-ui`

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: PASS; switching A→B→A restores A without B's product name, slots, selected assets, or generation result.

- [ ] **Step 5: Commit suite isolation**

```bash
git add promptOptimizationWorkspace.js app.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: isolate suite generation workspaces"
```

### Task 8: Isolate Single-Image State and Wire Idempotent Submission

**Files:**
- Modify: `app.js:100-120,2389-2525,3197-3285,4008-4215`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifySinglePromptDraft.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Produces single adapter methods `captureSingleDraft()`, `restoreSingleDraft(draft)`, `openSingleServerTask(detail, context)`, and `disposeSingleTask()`.
- Consumes stable `clientSubmissionId` from the local draft.
- Calls existing task and job APIs with `clientSubmissionId` and job `idempotencyKey: ${clientSubmissionId}:generation:single`.

- [ ] **Step 1: Write failing single-workspace tests**

Add assertions that two captured drafts retain independent product facts, Prompt source, selected targets, file attachments, and revision text. Inspect the `generateSingle` section and require:

```js
assert(singleGenerationSection.includes("clientSubmissionId"));
assert(singleGenerationSection.includes('`${clientSubmissionId}:generation:single`'));
assert(singleGenerationSection.includes("markQueued"));
```

Assert a failed task upload leaves `draftStore.delete` uncalled, while a queued job calls `coordinator.markQueued(localDraftId, task.id)` once.

- [ ] **Step 2: Run focused verifiers and confirm failure**

Run: `npm.cmd run verify:generation-ui`

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: FAIL because single generation still reads/writes singleton globals and lacks the stable submission ID.

- [ ] **Step 3: Implement the single adapter and handoff states**

Capture/restore all fields in `collectSingleProductFacts`, product/reference attachments, prompt source, revision targets, current stage, and visible feedback. On generate: set draft `uploading`, idempotently create/reuse task, upload missing assets, set `creating`, idempotently create/reuse job, then call `markQueued`. Poll the active server task with `intervalMs: 1000`. Switching workspaces during upload keeps the Promise alive in a submission registry keyed by `clientSubmissionId`; its completion updates the sidebar cache, not the newly active DOM.

On timeout, query server task summaries/detail by the returned task ID or retry the same idempotent request; never generate a new UUID. Remove `currentSingleGeneration` and `singleGenerated` only after all current callers use the adapter.

```js
await draftStore.put(userId, { ...draft, status: "uploading" });
const task = await createBackendTask("single", { ...taskInput, clientSubmissionId });
const assets = await createBackendAssets(task.id, draft.selectedAssets);
await draftStore.put(userId, { ...draft, status: "creating", serverTaskId: task.id });
const generation = await createBackendGeneration(task, assets, {
  ...generationInput,
  idempotencyKey: `${clientSubmissionId}:generation:single`
});
await coordinator.markQueued(draft.id, task.id);
submissionRegistry.set(clientSubmissionId, generation.job.id);
```

- [ ] **Step 4: Verify single isolation, retries, and legacy flows**

Run: `npm.cmd run verify:single-prompt-draft`

Run: `npm.cmd run verify:generation-ui`

Run: `node server/scripts/verifyMultiTaskWorkspaceUi.js`

Expected: PASS; draft A survives switching, queued A continues while B is active, and identical retries create one task/job.

- [ ] **Step 5: Commit single-image isolation**

```bash
git add app.js server/scripts/verifyGenerationUi.js server/scripts/verifySinglePromptDraft.js server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "feat: isolate single generation workspaces"
```

### Task 9: Verify Authenticated Multi-Task HTTP and Background Recovery

**Files:**
- Create: `server/scripts/verifyMultiTaskWorkspaceHttp.js`
- Modify: `server/scripts/verifyWorkspaceIsolationHttp.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `package.json`

**Interfaces:**
- Consumes completed Task 1–8 HTTP and scheduler contracts.
- Produces `verify:multi-task-workspace-http` and includes it in `verify` before full HTTP smoke verification.

- [ ] **Step 1: Write the failing end-to-end verifier**

Use the existing authenticated in-process HTTP pattern. Log in user A and B, stub Provider steps with deferred Promises, then assert:

```js
// A submits two tasks; B submits one with the same client UUID as A.
assert.equal(new Set([aTask1.id, aTask1Retry.id]).size, 1);
assert.notEqual(aTask1.id, bTask.id);
assert.deepEqual((await userA.get("/api/tasks/summaries")).ids.sort(), [aTask1.id, aTask2.id].sort());
assert.equal(observedGlobalMax <= 4, true);
assert.equal(observedPerTaskMax, 1);
```

Simulate runner recovery with one polling slot containing `upstreamTaskId` and one queued slot. Assert recovery polls the existing ID, enqueues the queued work, and never calls Provider submit for the polling slot. Verify foreign summary/detail/job reads return 404 and admin mutations return 403.

- [ ] **Step 2: Run the integration verifier against Tasks 1–8**

Run: `node server/scripts/verifyMultiTaskWorkspaceHttp.js`

Expected: PASS after Tasks 1–8. If it fails, stop at the first assertion and correct only the contract named by that assertion before rerunning.

- [ ] **Step 3: Register the integration verifier in the package scripts**

Add the exact command and place it in `verify` before `verify:http`:

```json
"verify:multi-task-workspace-http": "node server/scripts/verifyMultiTaskWorkspaceHttp.js"
```

- [ ] **Step 4: Run workspace and generation regression suites**

Run: `node server/scripts/verifyMultiTaskWorkspaceHttp.js`

Run: `npm.cmd run verify:workspace-isolation`

Run: `npm.cmd run verify:async-generation`

Expected: all PASS; no cross-user records or duplicate Provider submissions.

- [ ] **Step 5: Commit HTTP/recovery verification**

```bash
git add package.json server/scripts/verifyMultiTaskWorkspaceHttp.js server/scripts/verifyWorkspaceIsolationHttp.js server/scripts/verifyAsyncGeneration.js
git commit -m "test: verify multi-task generation recovery"
```

### Task 10: Complete Acceptance, Resource Checks, and Documentation

**Files:**
- Modify: `README.md`
- Modify: `ARCHITECTURE.md`
- Modify: `docs/operations/frame-acceptance-checklist.md`
- Modify: `package.json` only if the final verification chain is missing a new verifier

**Interfaces:**
- Documents the exact local/server ownership boundary, task states, concurrency variables, and operator evidence.
- Does not change live ECS, OSS lifecycle rules, Provider billing settings, or production environment values.

- [ ] **Step 1: Add acceptance rows before changing explanatory docs**

Add checklist rows with exact evidence requirements:

```text
MW-01 Two local drafts survive A→B→A switching without field or Blob crossover.
MW-02 A queued task continues after browser close and is visible on another device.
MW-03 Twenty queued tasks observe global concurrency 4, per-task concurrency 1, and fair progress.
MW-04 Repeated clientSubmissionId produces one task and one billed generation job.
MW-05 Generated bytes persist in OSS and no ECS image-cache directory is introduced.
```

Mark live ECS/Provider evidence `NOT RUN` unless separately authorized; repository verification is not live acceptance.

- [ ] **Step 2: Document the implemented architecture and operator settings**

Update README and ARCHITECTURE with `GENERATION_GLOBAL_CONCURRENCY=4`, IndexedDB draft locality, PostgreSQL task persistence, direct signed OSS reads, and the distinction between stopping browser polling and cancelling server work. Do not describe Redis, WebSocket, or cross-device draft sync as implemented.

- [ ] **Step 3: Run all focused verification**

Run:

```powershell
npm.cmd run verify:task-workspace-summaries
npm.cmd run verify:task-submission-idempotency
npm.cmd run verify:generation-scheduler
npm.cmd run verify:workspace-drafts
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:multi-task-workspace-http
npm.cmd run verify:workspace-isolation
npm.cmd run verify:async-generation
npm.cmd run verify:production-artifacts
```

Expected: every command exits 0.

- [ ] **Step 4: Run the complete repository verification**

Run: `npm.cmd run verify`

Expected: exit 0. Record elapsed time and the final JSON/console success line; do not claim live Provider throughput from mock verification.

- [ ] **Step 5: Perform authorized browser acceptance on two drafts and two queued tasks**

On a development instance using mock Provider delay, create suite draft A and single draft B with different fields and images, switch A→B→A, submit A, switch to and submit B, close/reopen the browser, and confirm both server tasks finish while local fields never cross. In DevTools, confirm one `/api/tasks/summaries` poll roughly every 3 seconds and one active-detail poll roughly every 1 second.

Expected: local drafts restore only in the original browser profile; queued tasks restore after login; no duplicate task/job records appear.

- [ ] **Step 6: Inspect resource and storage evidence**

For repository/mock acceptance, record scheduler `snapshot()` maximums and verify no new persistent upload/cache directory. Live ECS `free`, `df`, Provider 429 rate, and OSS growth remain gated by separate production authorization.

- [ ] **Step 7: Commit documentation and acceptance evidence**

```bash
git add README.md ARCHITECTURE.md docs/operations/frame-acceptance-checklist.md package.json
git commit -m "docs: document multi-task generation operations"
```

---

## Final Review Gate

Before declaring implementation complete:

- Confirm `git diff --check` is clean.
- Confirm no task reads another task's form state, Blob, poll response, or DOM.
- Confirm one task cannot occupy two Provider slots.
- Confirm global concurrency never exceeds `GENERATION_GLOBAL_CONCURRENCY`.
- Confirm repeated task/job requests use the original `clientSubmissionId` and idempotency key.
- Confirm a local draft is deleted only after the server job reaches `queued`.
- Confirm browser navigation/abort stops only UI polling, never server generation.
- Confirm formal images are OSS-backed and no ECS image cache was added.
- Confirm unrelated dirty-worktree files remain untouched.
