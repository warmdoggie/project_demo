# Generation Lifecycle and Re-editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace simulated generation state with persisted per-image jobs, make tasks reopenable, and support single or batch AI re-editing with independent new versions.

**Architecture:** The server creates an asynchronous generation job with one persisted slot per requested image and returns immediately. A bounded in-process runner executes each slot independently, while the browser polls job state and renders truthful stage/completion information. Re-editing uses the same job machinery through a revision batch that creates one independent new version per selected original version.

**Tech Stack:** Node.js, Express 5, browser JavaScript, SQLite/JSON repository abstraction, existing generation providers, Node verification scripts.

## Global Constraints

- User-facing version terminology must use `原版` and `新版本`; user-facing copy must never use `父版本`.
- `parentVersionId` remains an internal persistence field only.
- Never show a simulated continuously increasing percentage.
- When a provider has no native progress, show truthful slot stages and exact completed count only.
- A suite request creates six independently executable slots; a single-image request creates one slot.
- Batch re-editing applies the same instruction independently and creates one new version for every selected image.
- Successful versions are persisted automatically; the former save action becomes `标记采用`.
- Preserve unrelated changes in the existing dirty worktree.
- Keep root UI files and `ui-redesign-liquid-glass/` promoted copies byte-identical.

---

## File Structure

### New files

- `server/services/generationState.js` — pure slot creation, transition, aggregation, and progress rules.
- `server/services/generationRunner.js` — bounded asynchronous slot runner, recovery, and retry scheduling.
- `server/services/revisionBatchService.js` — one-or-many independent revision orchestration.
- `server/routes/revisionBatches.js` — revision batch HTTP endpoint.
- `generationLifecycle.js` — browser-safe polling, progress-copy, and latest-version helpers; CommonJS export for tests.
- `ui-redesign-liquid-glass/generationLifecycle.js` — promoted UI mirror of the same helper.
- `server/scripts/verifyGenerationState.js` — pure state contract verification.
- `server/scripts/verifyAsyncGeneration.js` — asynchronous creation, incremental completion, retry, and restart verification.
- `server/scripts/verifyRevisionBatches.js` — independent new-version and partial-failure verification.
- `server/scripts/verifyGenerationUi.js` — static UI contract and terminology verification.

### Modified files

- `server/services/generationService.js` — persist queued jobs/slots and expose slot completion helpers.
- `server/services/taskService.js` — return jobs and versions in deterministic task-recovery order.
- `server/services/versionService.js` — preserve review behavior; delegate re-edit creation to revision batches.
- `server/routes/generationJobs.js` — return 202, enqueue work, and add slot retry route.
- `server/routes/versions.js` — add `标记采用` persistence endpoint.
- `server/index.js` — mount revision routes, serve lifecycle helper, and recover interrupted work.
- `server/providers/mockProvider.js` — deterministic delay/failure controls used by verification.
- `server/repositories/storageRepository.js` — serialize whole-database mutations to prevent lost concurrent slot updates.
- `server/scripts/verifyHttpApi.js` — cover 202 job creation, polling, retry, task opening, and revisions.
- `server/scripts/verifyPhase3.js` / `server/scripts/verifyPhase4.js` — wait for asynchronous terminal state.
- `server/scripts/verifyUiV2.js` — assert parity for HTML, CSS, app JS, and lifecycle helper.
- `package.json` — register new verification scripts in `npm run verify`.
- `index.html` / `ui-redesign-liquid-glass/index.html` — slot markup, multi-select controls, version panel, and lifecycle helper script.
- `styles.css` / `ui-redesign-liquid-glass/styles.css` — compact slot states, fixed thumbnail ratio, selection, version strip, and comparison dialog.
- `app.js` / `ui-redesign-liquid-glass/app.js` — generate/poll/render/open/re-edit/adopt flows and removal of simulated timers.
- `README.md` — document truthful progress semantics and restart behavior.

---

### Task 1: Pure generation state and safe concurrent persistence

**Files:**
- Create: `server/services/generationState.js`
- Create: `server/scripts/verifyGenerationState.js`
- Modify: `server/repositories/storageRepository.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createSlots(jobId, count)`, `summarizeSlots(slots)`, `patchSlot(slots, slotId, patch)`, `deriveJobStatus(slots)`.
- Produces: serialized `updateDatabase(updater)` calls so concurrent slot completions cannot overwrite each other.
- Consumes: existing `createId()` and repository drivers.

- [ ] **Step 1: Write the failing state contract**

Create `server/scripts/verifyGenerationState.js` with assertions that six slots are stable and ordered, `3 succeeded + 3 running` reports 50%, `5 succeeded + 1 failed` reports `partial_failed` and 100%, and illegal status transitions throw.

```js
const {
  createSlots,
  patchSlot,
  summarizeSlots
} = require("../services/generationState");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const slots = createSlots("job_demo", 6);
expect(slots.length === 6, "Suite job should create six slots");
expect(slots.map((slot) => slot.index).join(",") === "1,2,3,4,5,6", "Slots should remain ordered");
let invalidTransitionRejected = false;
try {
  patchSlot(slots, slots[0].id, { status: "succeeded" });
} catch {
  invalidTransitionRejected = true;
}
expect(invalidTransitionRejected, "Queued slots must not jump directly to succeeded");

let current = slots;
for (const slot of current.slice(0, 3)) {
  current = patchSlot(current, slot.id, { status: "running", startedAt: new Date().toISOString() });
  current = patchSlot(current, slot.id, { status: "saving" });
  current = patchSlot(current, slot.id, { status: "succeeded", completedAt: new Date().toISOString() });
}
let summary = summarizeSlots(current);
expect(summary.completedCount === 3 && summary.progress === 50, "Three of six terminal slots should be 50 percent");

current = current.map((slot, index) => ({
  ...slot,
  status: index === 5 ? "failed" : "succeeded",
  completedAt: new Date().toISOString()
}));
summary = summarizeSlots(current);
expect(summary.status === "partial_failed", "Mixed terminal results should be partial_failed");
expect(summary.progress === 100, "All terminal slots should report 100 percent processed");

console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
```

- [ ] **Step 2: Run the contract and verify it fails**

Run: `node server/scripts/verifyGenerationState.js`

Expected: FAIL with `Cannot find module '../services/generationState'`.

- [ ] **Step 3: Implement the pure state module**

Create `server/services/generationState.js`. Slot IDs must be created once, `progress` must be terminal-count based, and only these transitions are allowed:

```js
const { createId } = require("../utils/ids");

const TERMINAL = new Set(["succeeded", "failed"]);
const TRANSITIONS = {
  queued: new Set(["running", "failed"]),
  running: new Set(["saving", "failed"]),
  saving: new Set(["succeeded", "failed"]),
  succeeded: new Set([]),
  failed: new Set(["queued"])
};

function createSlots(jobId, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: createId("slot"),
    jobId,
    index: index + 1,
    status: "queued",
    createdAt: new Date().toISOString()
  }));
}

function patchSlot(slots, slotId, patch) {
  return slots.map((slot) => {
    if (slot.id !== slotId) return slot;
    if (patch.status && patch.status !== slot.status && !TRANSITIONS[slot.status]?.has(patch.status)) {
      throw new Error(`Invalid slot transition ${slot.status} -> ${patch.status}`);
    }
    return { ...slot, ...patch };
  });
}

function summarizeSlots(slots) {
  const requestedCount = slots.length;
  const succeededCount = slots.filter((slot) => slot.status === "succeeded").length;
  const failedCount = slots.filter((slot) => slot.status === "failed").length;
  const completedCount = succeededCount;
  const terminalCount = succeededCount + failedCount;
  const progress = requestedCount ? Math.round((terminalCount / requestedCount) * 100) : 0;
  let status = slots.some((slot) => ["running", "saving"].includes(slot.status)) ? "running" : "queued";
  if (terminalCount === requestedCount) {
    status = failedCount === 0 ? "succeeded" : succeededCount === 0 ? "failed" : "partial_failed";
  }
  return { requestedCount, completedCount, succeededCount, failedCount, terminalCount, progress, status };
}

module.exports = { createSlots, patchSlot, summarizeSlots };
```

- [ ] **Step 4: Serialize repository mutations**

In `server/repositories/storageRepository.js`, wrap driver mutations in a promise tail while leaving reads direct:

```js
let mutationTail = Promise.resolve();

function updateDatabase(updater) {
  const mutation = mutationTail.then(() => getRepository().updateDatabase(updater));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}
```

- [ ] **Step 5: Run the state and existing storage verifications**

Run: `node server/scripts/verifyGenerationState.js`

Expected: PASS with `{ "ok": true, "cases": 5 }`.

Run: `npm run verify:phase4`

Expected: existing storage verification still passes before asynchronous generation is introduced.

- [ ] **Step 6: Register and commit the task**

Add `"verify:generation-state": "node server/scripts/verifyGenerationState.js"` to `package.json`, then run it once through npm.

```powershell
git add server/services/generationState.js server/scripts/verifyGenerationState.js server/repositories/storageRepository.js package.json
git commit -m "feat: add truthful generation slot state"
```

---

### Task 2: Asynchronous generation runner and per-slot persistence

**Files:**
- Create: `server/services/generationRunner.js`
- Create: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/services/generationService.js`
- Modify: `server/providers/mockProvider.js`
- Modify: `server/services/taskService.js`

**Interfaces:**
- Consumes: Task 1 `createSlots()`, `patchSlot()`, `summarizeSlots()` and serialized repository updates.
- Produces: `createGenerationJob(taskId, input) -> { job }` without waiting for Provider output.
- Produces: `enqueueGenerationJob(jobId)`, `retryGenerationSlot(jobId, slotId)`, `recoverInterruptedJobs()`.
- Produces: versions containing internal `parentVersionId`, plus `slotId`, `candidateIndex`, and stable job-level `versionNumber`.

- [ ] **Step 1: Write the failing asynchronous verification**

Create `server/scripts/verifyAsyncGeneration.js` using a temporary JSON store and `MOCK_GENERATION_DELAY_MS=80`. Assert creation returns in under 60 ms with six queued slots, poll until at least one but fewer than six succeed, then poll to terminal success. Add a second job with `MOCK_FAIL_SLOT_INDEX=2`, assert `partial_failed`, retry slot 2, clear the failure flag, and assert success without replacing other version IDs. The script must use this complete flow after assigning environment variables and requiring the three services:

```js
async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for asynchronous generation state");
}

async function main() {
  const task = await taskService.createTask({ title: "Async suite", workflowType: "suite", imageTypes: ["main"] });
  const started = Date.now();
  const created = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "mock" },
    idempotencyKey: "async-suite-contract"
  });
  expect(Date.now() - started < 60, "Creation should return before provider completion");
  expect(created.job.slots.every((slot) => slot.status === "queued"), "Every slot should initially be queued");
  generationRunner.enqueueGenerationJob(created.job.id);

  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    const succeeded = detail.job.slots.filter((slot) => slot.status === "succeeded").length;
    return succeeded > 0 && succeeded < 6 ? detail : null;
  });
  const complete = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(complete.versions.length === 6, "Every successful slot should persist one version");

  process.env.MOCK_FAIL_SLOT_INDEX = "2";
  const retryTask = await taskService.createTask({ title: "Retry suite", workflowType: "suite", imageTypes: ["main"] });
  const retryJob = await generationService.createGenerationJob(retryTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise partial failure" },
    modelConfig: { provider: "mock" }
  });
  generationRunner.enqueueGenerationJob(retryJob.job.id);
  const partial = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(retryJob.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  const preservedIds = partial.versions.map((version) => version.id);
  delete process.env.MOCK_FAIL_SLOT_INDEX;
  const failedSlot = partial.job.slots.find((slot) => slot.status === "failed");
  await generationRunner.retryGenerationSlot(partial.job.id, failedSlot.id);
  const retried = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(partial.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(preservedIds.every((id) => retried.versions.some((version) => version.id === id)), "Retry must preserve successful sibling versions");
  console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
```

The file prefix imports `fs/promises`, `os`, and `path`, defines `expect()`, sets `STORAGE_DRIVER=json`, a temporary `STORAGE_DIR`, `AI_PROVIDER=mock`, `MOCK_GENERATION_DELAY_MS=80`, and `GENERATION_CONCURRENCY=2`, then requires `taskService`, `generationService`, and `generationRunner`.

- [ ] **Step 2: Run it and verify synchronous behavior fails the contract**

Run: `node server/scripts/verifyAsyncGeneration.js`

Expected: FAIL because the current service returns final `versions/assets` and has no queued slots or runner.

- [ ] **Step 3: Change job creation to persist and return queued slots**

In `server/services/generationService.js`:

- Calculate `versionNumber` once when the job is created.
- Store normalized prompt, model config, input assets, image type, `parentVersionId`, and `slots` on the job.
- Store an optional `idempotencyKey`; if the same task and key are submitted again, return the existing job rather than creating duplicate slots.
- Set task status to `generating`.
- Return `{ job }` immediately.
- Move output-to-asset/version persistence into exported helpers `markSlotRunning()`, `markSlotSaving()`, `completeSlot()`, and `failSlot()`.
- Every helper must recalculate job summary with `summarizeSlots()` and update task status to `generated`, `generation_partial_failed`, or `generation_failed` only when all slots are terminal.

The successful version shape must be:

```js
{
  id: createId("version"),
  taskId: job.taskId,
  jobId: job.id,
  slotId: slot.id,
  parentVersionId: job.parentVersionId || undefined,
  versionNumber: job.versionNumber,
  candidateIndex: slot.index,
  sortOrder: slot.index - 1,
  imageType: job.imageType,
  assetId: asset.id,
  status: "generated",
  isSelected: false,
  title: `${task.title} V${job.versionNumber}-${slot.index}`,
  promptSnapshot: job.prompt,
  createdAt: completedAt
}
```

- [ ] **Step 4: Implement the bounded runner**

Create `server/services/generationRunner.js` with an in-memory set preventing duplicate runners. Read concurrency from `GENERATION_CONCURRENCY`, default `2`. Each slot calls `generationProvider.generate()` with `requestedCount: 1` and a non-public `slotIndex` used by the mock provider. Always attach a rejection handler to background work.

```js
const activeJobs = new Set();

function enqueueGenerationJob(jobId) {
  if (activeJobs.has(jobId)) return;
  activeJobs.add(jobId);
  queueMicrotask(() => runJob(jobId)
    .catch((error) => console.error(`[generation-runner] ${jobId}`, error))
    .finally(() => activeJobs.delete(jobId)));
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  async function consume() {
    while (cursor < items.length) {
      const item = items[cursor++];
      await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, consume));
}
```

`recoverInterruptedJobs()` must convert persisted `running`/`saving` slots to `failed` with `errorCode: "RUNNER_INTERRUPTED"` and a retryable Chinese-safe internal message, then return affected job IDs. It must never mark an interrupted slot successful.

- [ ] **Step 5: Add deterministic mock controls**

In `server/providers/mockProvider.js`, wait for `MOCK_GENERATION_DELAY_MS` and throw only when `input.slotIndex` matches `MOCK_FAIL_SLOT_INDEX`. Keep production defaults immediate and successful.

```js
const delay = Number(process.env.MOCK_GENERATION_DELAY_MS || 0);
if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
if (Number(process.env.MOCK_FAIL_SLOT_INDEX) === Number(input.slotIndex)) {
  throw new Error(`Mock slot ${input.slotIndex} failed`);
}
```

- [ ] **Step 6: Return deterministic task detail order**

In `server/services/taskService.js`, sort jobs newest-first, slots by index, and versions by `slotId`, then `versionNumber`. Do not rename or remove `parentVersionId`; it remains internal data.

- [ ] **Step 7: Run asynchronous and existing provider contracts**

Run: `node server/scripts/verifyAsyncGeneration.js`

Expected: PASS covering queued return, incremental success, partial failure, and slot retry.

Run: `npm run verify:providers`

Expected: PASS; all Provider calls still honor `requestedCount: 1` from the runner.

- [ ] **Step 8: Commit**

```powershell
git add server/services/generationRunner.js server/services/generationService.js server/services/taskService.js server/providers/mockProvider.js server/scripts/verifyAsyncGeneration.js
git commit -m "feat: run image generation per persisted slot"
```

---

### Task 3: Async generation HTTP API, retry, and startup recovery

**Files:**
- Modify: `server/routes/generationJobs.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyPhase4.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 2 generation service and runner.
- Produces: `POST /api/tasks/:taskId/generation-jobs -> 202 { job }`.
- Produces: `POST /api/generation-jobs/:jobId/slots/:slotId/retry -> 202 { job }`.
- Preserves: `GET /api/generation-jobs/:id -> { job, versions, assets }`.

- [ ] **Step 1: Extend the failing HTTP contract**

In `server/scripts/verifyHttpApi.js`, after login create a suite task, submit a generation job, and assert:

```js
expect(created.response.status === 202, "Generation creation should return 202");
expect(created.payload?.data?.job?.slots?.length === 6, "Suite creation should return six slots immediately");
expect(created.payload.data.job.progress === 0, "New job should start at truthful zero progress");
```

Poll the returned job ID until terminal; assert six versions. Add a failure/retry case and assert opening `/api/tasks/:id` includes the same slots and versions.

- [ ] **Step 2: Run the HTTP test and verify it fails**

Run: `npm run verify:http`

Expected: FAIL because POST still responds 201 after waiting for final output and retry route is missing.

- [ ] **Step 3: Return 202 and enqueue after persistence**

Update the POST route:

```js
const result = await generationService.createGenerationJob(req.params.taskId, input);
generationRunner.enqueueGenerationJob(result.job.id);
sendSuccess(res, result, 202);
```

Add retry route which validates task permissions through the job, transitions only a failed slot back to queued, enqueues its job, and returns 202.

- [ ] **Step 4: Recover interrupted state during startup**

In `server/index.js`, after `ensureDatabase()` and before listening, call `generationRunner.recoverInterruptedJobs()`. Recovery leaves affected slots failed and retryable; it does not automatically spend Provider credits after a restart.

- [ ] **Step 5: Update the phase 4 generation verification**

In `verifyPhase4.js`, replace direct `generation.versions[0]` access with a local polling helper that calls `getGenerationJob(generation.job.id)` until terminal. `verifyPhase3.js` is updated atomically with revision batches in Task 4 because its second half depends on revision completion.

- [ ] **Step 6: Run HTTP and backend regression checks**

Run: `npm run verify:http`

Expected: PASS with 202, polling, retry, and task detail cases.

Run: `npm run verify:config`

Expected: PASS with `GENERATION_CONCURRENCY` absent and defaulting to 2.

- [ ] **Step 7: Commit**

```powershell
git add server/routes/generationJobs.js server/index.js server/scripts/verifyHttpApi.js server/scripts/verifyPhase4.js package.json
git commit -m "feat: expose asynchronous generation lifecycle API"
```

---

### Task 4: Independent revision batches and adopted-version persistence

**Files:**
- Create: `server/services/revisionBatchService.js`
- Create: `server/routes/revisionBatches.js`
- Create: `server/scripts/verifyRevisionBatches.js`
- Modify: `server/services/versionService.js`
- Modify: `server/routes/versions.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/repositories/jsonRepository.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyPhase3.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createRevisionBatch({ versionIds, instruction, targetScopes, createdBy })`.
- Produces: `POST /api/revision-batches -> 202 { batch, revisions, jobs }`.
- Produces: `PATCH /api/versions/:id/selection -> { version }`.
- Consumes: Task 2 `createGenerationJob()` and `enqueueGenerationJob()` once per selected original version.

- [ ] **Step 1: Write the failing independent-version contract**

Create `server/scripts/verifyRevisionBatches.js`. Generate three original suite versions, submit one instruction for their three version IDs, wait for all jobs, and assert:

```js
expect(result.jobs.length === 3, "Three selected images should create three jobs");
expect(new Set(result.jobs.map((job) => job.parentVersionId)).size === 3, "Each job should retain its own original version");
expect(newVersions.every((version) => version.versionNumber === 2), "Each original V1 should receive its own V2");
expect(originalIds.every((id) => storedVersions.some((version) => version.id === id)), "Original versions must remain stored");
```

Force one mock slot to fail and assert the other two new versions remain successful. Assert all public response copy uses `originalVersionId`, not a user-facing parent label.

- [ ] **Step 2: Run it and verify the missing service failure**

Run: `node server/scripts/verifyRevisionBatches.js`

Expected: FAIL with missing `revisionBatchService`.

- [ ] **Step 3: Add revision batch storage and service**

Add `revisionBatches: []` to `emptyDatabase` and normalization in `jsonRepository.js`; SQLite picks up the collection automatically.

`createRevisionBatch()` must validate 1–6 unique version IDs from one task, persist one batch, create one revision request and one one-slot generation job per version, and return immediately. Store `parentVersionId` only on internal job/version records. Public batch items use `originalVersionId`.

```js
const batch = {
  id: createId("revision_batch"),
  taskId,
  instruction,
  targetScopes,
  status: "running",
  requestedCount: versions.length,
  createdBy,
  createdAt: now
};
```

- [ ] **Step 4: Synchronize revision completion from the runner**

When a slot succeeds or fails, `generationRunner` updates the `revisionRequests` entry matching `jobId`, fills `resultVersionId` on success, and recomputes batch status as `running`, `done`, `partial_failed`, or `failed`. Successful siblings must never be rolled back.

- [ ] **Step 5: Add the HTTP route and compatibility wrapper**

Mount `revisionBatches` at `/api/revision-batches`. Keep `POST /api/versions/:id/revisions` as a compatibility wrapper that calls the batch service with one ID and returns 202; remove the current synchronous generation path from `versionService.createRevision()`.

- [ ] **Step 6: Implement `标记采用` storage behavior**

Add `versionService.selectVersion(versionId)`. Set the target `isSelected: true` and set other versions with the same `taskId` and `slotId` to false. Expose it through `PATCH /api/versions/:id/selection` with body `{ "isSelected": true }`.

- [ ] **Step 7: Run revision and phase regression checks**

Run: `node server/scripts/verifyRevisionBatches.js`

Expected: PASS for three independent V2 results and partial failure isolation.

Run: `npm run verify:phase3`

Expected: PASS after `verifyPhase3.js` polls the compatibility wrapper's returned job and reads the resulting version.

- [ ] **Step 8: Commit**

```powershell
git add server/services/revisionBatchService.js server/routes/revisionBatches.js server/scripts/verifyRevisionBatches.js server/services/versionService.js server/routes/versions.js server/services/generationRunner.js server/repositories/jsonRepository.js server/index.js server/scripts/verifyPhase3.js package.json
git commit -m "feat: create independent revision batches"
```

---

### Task 5: Browser lifecycle helper and truthful UI contracts

**Files:**
- Create: `generationLifecycle.js`
- Create: `ui-redesign-liquid-glass/generationLifecycle.js`
- Create: `server/scripts/verifyGenerationUi.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyUiV2.js`
- Modify: `package.json`

**Interfaces:**
- Produces browser/CommonJS `GenerationLifecycle` with `jobProgressCopy(job)`, `latestVersionsBySlot(versions)`, `pollJob(options)`, and `revisionSelectionCopy(count)`.
- Consumes: Task 3 job response shape and Task 4 versions.

- [ ] **Step 1: Write the failing helper contract**

Create `server/scripts/verifyGenerationUi.js`:

```js
const lifecycle = require("../../generationLifecycle");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

expect(lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 3, failedCount: 0, progress: 50 }) === "已完成 3/6 · 50%", "Progress copy should use exact completed count");
expect(lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 5, failedCount: 1, progress: 100 }) === "成功 5/6 · 1 张失败", "Partial failure copy should not imply full success");
expect(lifecycle.revisionSelectionCopy(3).includes("分别生成独立新版本"), "Batch copy should explain independent versions");
expect(!lifecycle.revisionSelectionCopy(1).includes("父版本"), "Public copy must not use forbidden terminology");

console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
```

- [ ] **Step 2: Run and verify the helper is missing**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: FAIL with missing `generationLifecycle`.

- [ ] **Step 3: Implement browser/CommonJS helpers**

Use a UMD-style wrapper so the browser receives `window.GenerationLifecycle` and Node tests receive `module.exports`. `pollJob` must accept `{ jobId, fetchJob, onUpdate, signal, intervalMs = 1000 }`, stop on `succeeded|partial_failed|failed`, and propagate abort without rendering an error.

```js
function jobProgressCopy(job) {
  const requested = Number(job?.requestedCount || job?.slots?.length || 0);
  const completed = Number(job?.completedCount || 0);
  const failed = Number(job?.failedCount || 0);
  if (failed && completed + failed >= requested) return `成功 ${completed}/${requested} · ${failed} 张失败`;
  return `已完成 ${completed}/${requested} · ${Number(job?.progress || 0)}%`;
}
```

- [ ] **Step 4: Serve and mirror the helper**

Add `/generationLifecycle.js` to the explicit root static file route. Copy the exact same source to `ui-redesign-liquid-glass/generationLifecycle.js`. Extend `verifyUiV2.js` to compare root/mirror HTML, CSS, app JS, and lifecycle helper byte-for-byte.

- [ ] **Step 5: Run helper and UI parity checks**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: PASS.

Run: `npm run verify:ui-v2`

Expected: PASS with four promoted-file parity checks.

- [ ] **Step 6: Commit**

```powershell
git add generationLifecycle.js ui-redesign-liquid-glass/generationLifecycle.js server/scripts/verifyGenerationUi.js server/index.js server/scripts/verifyUiV2.js package.json
git commit -m "feat: add browser generation lifecycle helpers"
```

---

### Task 6: Compact pending-image slots and multi-selection UI

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `ui-redesign-liquid-glass/index.html`
- Modify: `ui-redesign-liquid-glass/styles.css`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: Task 5 `generationLifecycle.js` loaded before `app.js`.
- Produces: six `.generation-slot` elements with status overlay and separate `.slot-select` controls.
- Produces: `#selectedCount`, `#revisionPrompt`, and `#applyRevision` capable of one or many selections.

- [ ] **Step 1: Add failing static UI assertions**

Extend `verifyGenerationUi.js` to assert:

```js
expect(!html.includes("<span>72%</span>"), "The hard-coded 72 percent must be removed");
expect((html.match(/class="generation-slot/g) || []).length === 6, "Suite canvas should contain six pending slots");
expect(html.includes("data-slot-status"), "Slots should expose a status overlay");
expect(html.includes("class=\"slot-select\""), "Each slot should support independent selection");
expect(html.includes("标记采用"), "Save semantics should be renamed to adopted version");
expect(!html.includes(">父版本<"), "Visible HTML must not use forbidden terminology");
```

- [ ] **Step 2: Run and verify current markup fails**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: FAIL on the fixed 72% and missing generation slots.

- [ ] **Step 3: Replace suite artboard markup**

In both HTML copies:

- Remove the `72%` span.
- Keep the six positions visible after submission rather than hiding the entire grid.
- Replace interactive-button nesting with `.generation-slot` articles containing a preview button, selection checkbox/button, order/version labels, and status overlay.
- Change `保存` to `标记采用`.
- Load `generationLifecycle.js` immediately before `app.js`.

Each slot must follow this structure so JavaScript can update it without rebuilding the grid:

```html
<article class="generation-slot artboard-a" data-slot-index="1" data-slot-status="idle">
  <button type="button" class="slot-preview" aria-label="预览第 1 张图片"></button>
  <button type="button" class="slot-select" aria-pressed="false" aria-label="选择第 1 张图片">✓</button>
  <span class="artboard-order">主图</span>
  <span class="artboard-version">等待生成</span>
  <div class="slot-state" aria-live="polite"><span class="slot-spinner"></span><strong>等待生成</strong></div>
</article>
```

- [ ] **Step 4: Add compact responsive styling**

In both CSS copies:

- Keep slot aspect ratio using `aspect-ratio: 1 / 1` and `object-fit: cover`.
- Cap desktop slot width through the existing three-column grid.
- Use overlays rather than adding vertical content below images.
- Style `queued`, `running`, `saving`, `succeeded`, and `failed` states.
- Ensure the canvas scrolls inside its own region when needed instead of stretching the whole page.
- Add selected-count and multi-select visuals.
- Preserve mobile two-column/one-column rules.

```css
.generation-slot { position: relative; aspect-ratio: 1 / 1; min-height: 0; overflow: hidden; }
.generation-slot img { width: 100%; height: 100%; object-fit: cover; }
.slot-state { position: absolute; inset: 0; display: grid; place-content: center; background: rgba(244,247,255,.82); }
.generation-slot[data-slot-status="succeeded"] .slot-state { display: none; }
.suite-artboards { align-content: start; overflow: auto; }
```

- [ ] **Step 5: Run UI and encoding checks**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: PASS for markup, terminology, and six slots.

Run: `npm run encoding:check`

Expected: PASS; no new mojibake is introduced.

- [ ] **Step 6: Commit**

```powershell
git add index.html styles.css ui-redesign-liquid-glass/index.html ui-redesign-liquid-glass/styles.css server/scripts/verifyGenerationUi.js
git commit -m "feat: show compact pending generation slots"
```

---

### Task 7: Generate, poll, workspace progress, and open-task recovery

**Files:**
- Modify: `app.js`
- Modify: `ui-redesign-liquid-glass/app.js`
- Modify: `server/services/taskService.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: Task 3 APIs and Task 5 lifecycle helper.
- Produces: `submitGeneration(workflowType)`, `watchGenerationJob(jobId)`, `renderGenerationSlots(jobDetail)`, `openTask(taskId)`, and `renderTaskProgress(task)`.
- Produces: task-list event delegation using `data-task-id`.

- [ ] **Step 1: Add failing behavior-source assertions**

Extend `verifyGenerationUi.js` to reject the two simulated revision timers and fixed task mapping, and require task-aware opening:

```js
expect(!/generated:\s*85/.test(app), "Generated tasks must not be fixed at 85 percent");
expect(app.includes("data-task-id"), "Workspace actions should carry a task ID");
expect(app.includes("openTask(taskId)"), "Workspace should open a specific task");
expect(app.includes("GenerationLifecycle.pollJob"), "Generation should poll persisted job state");
```

- [ ] **Step 2: Run and verify it fails**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: FAIL on fixed 85%, missing task ID, and missing poller.

- [ ] **Step 3: Refactor suite and single submission**

Both flows must:

1. Create task and assets.
2. Generate one `crypto.randomUUID()` idempotency key, POST generation, and receive the queued job; retries of the same user action reuse that key.
3. Immediately render returned slots.
4. Start `GenerationLifecycle.pollJob`.
5. On every update, render newly available assets/versions by `slotId`.
6. Stop on terminal state without hiding successful images when siblings fail.

Delete the centralized suite loading gate that hides all artboards. For the single page, show its one slot immediately and reuse the same polling helper.

- [ ] **Step 4: Replace workspace progress mapping**

Remove `taskProgress(status)`. Load each task’s latest job either by including summary fields in `listTasks()` or by task detail aggregation, then render:

```js
function renderTaskProgress(task) {
  const job = task.latestJob;
  if (!job) return { label: "尚未生成", value: 0, business: taskStatusLabel(task.status) };
  if (job.status === "succeeded") return { label: "生成完成", value: 100, business: "待确认" };
  if (job.status === "partial_failed") return { label: `已完成 ${job.completedCount}/${job.requestedCount}`, value: job.progress, business: "部分失败" };
  if (job.status === "failed") return { label: "生成失败", value: 100, business: "可重试" };
  return { label: `生成中 ${job.completedCount}/${job.requestedCount}`, value: job.progress, business: taskStatusLabel(task.status) };
}
```

The service-side `listTasks()` response must attach `latestJob` summaries without exposing user-facing parent terminology.

- [ ] **Step 5: Fix dynamic task actions with event delegation**

Render `<button class="row-action" data-task-id="...">打开任务</button>`. Bind one click handler to `#taskList`, extract the closest `data-task-id`, and await `openTask(taskId)`.

- [ ] **Step 6: Implement task hydration and polling resume**

`openTask(taskId)` must GET `/api/tasks/:id`, populate task form fields from task/latest job, choose suite or single view, render all slots and latest versions, and resume polling if latest job is non-terminal. Store `currentTaskId` and selected version IDs from persisted detail, not local history.

- [ ] **Step 7: Run UI and HTTP recovery checks**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: PASS for no fixed progress, task-aware opening, and poller use.

Run: `npm run verify:http`

Expected: PASS; task detail contains sufficient job/slot/version data to reopen.

- [ ] **Step 8: Commit**

```powershell
git add app.js ui-redesign-liquid-glass/app.js server/scripts/verifyGenerationUi.js server/scripts/verifyHttpApi.js server/services/taskService.js
git commit -m "feat: restore and monitor generation tasks"
```

---

### Task 8: Real AI repair, independent batch progress, versions, and adoption

**Files:**
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `index.html`
- Modify: `ui-redesign-liquid-glass/app.js`
- Modify: `ui-redesign-liquid-glass/styles.css`
- Modify: `ui-redesign-liquid-glass/index.html`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: Task 4 revision batch and selection APIs.
- Produces: `selectedVersionIds`, `submitRevisionBatch()`, `renderRevisionProgress()`, `selectAdoptedVersion()`, and `renderVersionStrip()`.
- Replaces: both suite and single `setTimeout` revision simulations.

- [ ] **Step 1: Add failing repair and terminology assertions**

Extend `verifyGenerationUi.js`:

```js
expect(app.includes("/api/revision-batches"), "AI repair should use persisted revision batches");
expect(!/setTimeout\(\(\) => \{[\s\S]{0,1500}revision/.test(app), "Revision must not be simulated by a timer");
expect(app.includes("/selection"), "Adopted versions should be persisted");
expect(html.includes("原版"), "Version UI should label the original version");
expect(!/父版本/.test(visibleCopy), "Visible copy must not use forbidden terminology");
```

Extend `verifyHttpApi.js` to submit three version IDs to `/api/revision-batches`, poll each returned job, assert three independent new versions, then mark one adopted and reopen the task to verify `isSelected` persists.

- [ ] **Step 2: Run and verify the current simulation fails**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: FAIL because revisions still use timers and do not call the API.

- [ ] **Step 3: Implement one-or-many selection**

Track selected version IDs in a `Set`. Clicking a slot preview makes it active for preview; clicking `.slot-select` toggles batch selection without clearing other selected slots. Update the assistant with:

- One selection: `正在编辑 1 张图片`.
- Multiple selections: `已选择 N 张，将分别生成独立新版本`.

Single-image mode always submits its one current version ID.

- [ ] **Step 4: Replace simulated revision handlers**

`submitRevisionBatch()` POSTs `{ versionIds, instruction, targetScopes }`, maps each returned job back to its original slot, and polls independently. A successful job renders the new version in its slot; a failed job leaves the original visible and offers retry. Use `Promise.allSettled` only to manage pollers, never to roll back siblings.

- [ ] **Step 5: Render original/new version history**

For the active slot, render a compact version strip ordered by version number:

```text
原版 V1 | 新版本 V2 | 新版本 V3
```

Selecting an item changes the preview without deleting newer versions. Add a comparison action that displays original and selected new version side-by-side in the existing lightbox/dialog system. User-visible labels use only `原版` and `新版本`.

- [ ] **Step 6: Persist `标记采用`**

Change suite and single approval handlers to PATCH `/api/versions/:id/selection`. Update the slot badge only after the server confirms. Reopening the task must restore the `isSelected` badge and keep the AI repair assistant enabled.

- [ ] **Step 7: Run revision, UI, and HTTP checks**

Run: `node server/scripts/verifyRevisionBatches.js`

Expected: PASS for independent revision results and partial failure.

Run: `node server/scripts/verifyGenerationUi.js`

Expected: PASS for real API use, selection, adoption, and terminology.

Run: `npm run verify:http`

Expected: PASS for revision batch, adoption persistence, and task reopen.

- [ ] **Step 8: Commit**

```powershell
git add app.js styles.css index.html ui-redesign-liquid-glass/app.js ui-redesign-liquid-glass/styles.css ui-redesign-liquid-glass/index.html server/scripts/verifyGenerationUi.js server/scripts/verifyHttpApi.js
git commit -m "feat: re-edit saved images as independent versions"
```

---

### Task 9: Full regression, visual acceptance, and documentation

**Files:**
- Modify: `README.md`
- Modify: `package.json`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: all previous tasks.
- Produces: one complete `npm run verify` gate and a documented manual acceptance flow.

- [ ] **Step 1: Register every new verification in the aggregate script**

Update `package.json` so `npm run verify` includes, before phase scripts:

```json
"verify:generation-state": "node server/scripts/verifyGenerationState.js",
"verify:async-generation": "node server/scripts/verifyAsyncGeneration.js",
"verify:revision-batches": "node server/scripts/verifyRevisionBatches.js",
"verify:generation-ui": "node server/scripts/verifyGenerationUi.js"
```

- [ ] **Step 2: Add a global forbidden-copy scan**

In `verifyGenerationUi.js`, extract visible strings from both HTML copies and known UI-copy sections in both app files. Fail on user-visible `父版本`, fixed `72%`, or fixed `generated: 85`. Do not fail on documented/internal `parentVersionId`.

- [ ] **Step 3: Document runtime behavior**

In `README.md`, document:

- `GENERATION_CONCURRENCY` default 2.
- Suite progress increments from terminal slot count.
- Provider-native progress is optional and never simulated.
- Interrupted slots become retryable failures after restart.
- Generated and revised versions auto-persist; `标记采用` selects the active version.
- Batch instructions create independent new versions.

- [ ] **Step 4: Run the complete automated suite**

Run: `npm run verify`

Expected: every encoding, configuration, provider, reference-library, UI, upload, HTTP, state, async generation, revision batch, phase 3, and phase 4 check passes with exit code 0.

- [ ] **Step 5: Perform browser acceptance at localhost**

Run: `npm run dev`

Open `http://localhost:3000` and verify:

1. Submit a suite request and see six compact pending slots immediately.
2. Observe exact `0/6`, incremental completion, and final `6/6 · 100%` without a fixed 72%.
3. Open the workspace and confirm the completed task says 100%, with `待确认` separate.
4. Click `打开任务`, refresh the page, and confirm images and status recover.
5. Select three suite images, submit one repair instruction, and observe three independent new-version jobs.
6. Mark one new version adopted, reopen the task, and confirm the badge and AI repair assistant remain available.
7. Search the visible UI and confirm it says `原版/新版本`, never `父版本`.
8. Confirm thumbnails remain square/contained and the page is not stretched vertically.

- [ ] **Step 6: Commit documentation and final gate**

```powershell
git add README.md package.json server/scripts/verifyGenerationUi.js
git commit -m "docs: document truthful generation lifecycle"
```

---

## Self-Review Results

- **Spec coverage:** Every accepted requirement maps to at least one task: truthful slots (Tasks 1–3, 6–7), 100% workspace progress (Task 7), working task opening (Task 7), persisted AI repair (Tasks 4 and 8), independent batch versions (Tasks 4 and 8), and `原版/新版本` terminology (Tasks 4, 6, 8, 9).
- **Placeholder scan:** The plan contains no deferred product decisions. Optional Provider-native percentages explicitly fall back to truthful stages, as required by the design.
- **Type consistency:** `job.slots`, `slotId`, `versionNumber`, `originalVersionId`, `completedCount`, `failedCount`, `progress`, and revision batch statuses use the same names across backend, frontend, and verification tasks.
- **Risk check:** The current repository writes whole collections, so Task 1 serializes mutations before Task 2 introduces concurrent slot completion. UI root/mirror parity is verified before functional UI work.
