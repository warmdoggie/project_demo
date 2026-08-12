# APIMart Parallel Generation Stability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run up to six image slots from one task and twelve image slots globally while letting designers hand queued work to the server and immediately continue in another workspace.

**Architecture:** Keep every route's existing `enqueueGenerationJob(jobId)` boundary, but expand each persisted job into independently scheduled `{ jobId, slotId }` work items inside the generation runner. The scheduler accounts for each image slot, enforces global and per-task limits, and fairly scans queued work; the existing slot lifecycle remains the source of truth for idempotency, recovery, partial failure, persistence, and UI progress.

**Tech Stack:** Node.js 22, CommonJS, Express, existing JSON/PostgreSQL repositories, browser JavaScript, repository verification scripts.

## Global Constraints

- Default and production deployment values are exactly `GENERATION_GLOBAL_CONCURRENCY=12` and `GENERATION_TASK_CONCURRENCY=6`.
- Production validation accepts global concurrency `1..12`, task concurrency `1..6`, and rejects task concurrency greater than global concurrency.
- One scheduled work item represents exactly one persisted generation slot and one APIMart image request.
- Do not introduce Redis, BullMQ, an independent worker, another ECS, WebSocket, or SSE.
- Do not expose, print, copy, or commit APIMart keys, prompts, generated URLs, object keys, proxy secrets, or the ECS public IP.
- Automated verification must use the Mock Provider or injected fakes and must not call a paid provider.
- A real APIMart stability run remains separately gated by the exact model, resolution, image count, retry permission, cost ceiling, and cost owner.
- Preserve all unrelated working-tree changes and untracked runtime data.

---

## File Structure

- `server/services/generationScheduler.js`: generic slot-work scheduler; owns global/per-task accounting, queue fairness, duplicate suppression, snapshots, and idle completion.
- `server/services/generationRunner.js`: maps jobs and persisted slots to scheduler work items; owns slot execution, retry timers, restart recovery, and runner diagnostics.
- `server/services/generationService.js`: persists retry timing on a queued slot.
- `server/providers/providerTransport.js`: exposes an operation-specific retry predicate so APIMart submission can distinguish explicit throttling from an unknown network outcome.
- `server/providers/openaiCompatibleProvider.js`: applies safe submission retry policy and preserves `Retry-After`.
- `server/config/validateRuntimeConfig.js`, `.env.example`, `deploy/env/production.env.example`: define and validate the 12/6 concurrency boundary.
- `server/services/taskWorkspaceSummary.js`, `workspaceTaskList.js`: project queued, generating, partially completed, and terminal task states.
- `app.js`: stop single-task detail polling when the user leaves while server work continues.
- `server/scripts/verifyGenerationScheduler.js`: deterministic scheduler concurrency and fairness tests.
- `server/scripts/verifyAsyncGeneration.js`: runner-level 6/12/18-slot, retry, duplicate, and recovery tests with no paid calls.
- `server/scripts/verifyProviderContracts.js`: safe 429 and unknown-outcome submission retry tests.
- `server/scripts/verifyRuntimeConfig.js`: production configuration boundary tests.
- `server/scripts/verifyTaskWorkspaceSummaries.js`, `server/scripts/verifyMultiTaskWorkspaceUi.js`, `server/scripts/verifyGenerationUi.js`: background-handoff and user-visible state tests.
- `README.md`, `ARCHITECTURE.md`, `docs/operations/frame-acceptance-checklist.md`, `server/scripts/verifyProductionArtifacts.js`: document and verify the new operating baseline.

---

### Task 1: Validate and Document the 12/6 Configuration Boundary

**Files:**
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `deploy/env/production.env.example`

**Interfaces:**
- Consumes: existing `positiveInteger(env, key, fallback, minimum)` and `boundedProductionInteger(env, key, fallback, maximum)` helpers.
- Produces: validated `GENERATION_GLOBAL_CONCURRENCY` and `GENERATION_TASK_CONCURRENCY` values consumed by `generationRunner.js`.

- [ ] **Step 1: Write failing production-boundary checks**

Add cases to `server/scripts/verifyRuntimeConfig.js` equivalent to:

```js
expect(validateRuntimeConfig({
  ...productionBase,
  GENERATION_GLOBAL_CONCURRENCY: "12",
  GENERATION_TASK_CONCURRENCY: "6"
}).errors.length === 0, "Production accepts the 12/6 generation baseline");

expect(validateRuntimeConfig({
  ...productionBase,
  GENERATION_GLOBAL_CONCURRENCY: "1",
  GENERATION_TASK_CONCURRENCY: "1"
}).errors.length === 0, "Production retains a valid 1/1 low-concurrency setting");

for (const [globalValue, taskValue, rejectedKey] of [
  ["13", "6", "GENERATION_GLOBAL_CONCURRENCY"],
  ["12", "7", "GENERATION_TASK_CONCURRENCY"],
  ["4", "6", "GENERATION_TASK_CONCURRENCY"]
]) {
  const errors = validateRuntimeConfig({
    ...productionBase,
    GENERATION_GLOBAL_CONCURRENCY: globalValue,
    GENERATION_TASK_CONCURRENCY: taskValue
  }).errors;
  expect(errors.some((item) => item.includes(rejectedKey)), `${globalValue}/${taskValue} must be rejected`);
}
```

- [ ] **Step 2: Run the configuration check and observe failure**

Run: `npm run verify:config`

Expected: FAIL because task concurrency is not validated and global 12 is currently rejected.

- [ ] **Step 3: Implement the minimal configuration rules**

In `validateRuntimeConfig`, validate positive integers in every environment and apply these production bounds:

```js
const generationTaskConcurrencyError = positiveInteger(env, "GENERATION_TASK_CONCURRENCY", 6, 1);
if (generationTaskConcurrencyError) errors.push(generationTaskConcurrencyError);

// Inside the production bounded settings:
["GENERATION_GLOBAL_CONCURRENCY", 12, 12],
["GENERATION_TASK_CONCURRENCY", 6, 6],

if (Number(env.GENERATION_TASK_CONCURRENCY ?? 6) > Number(env.GENERATION_GLOBAL_CONCURRENCY ?? 12)) {
  errors.push("GENERATION_TASK_CONCURRENCY must not exceed GENERATION_GLOBAL_CONCURRENCY");
}
```

Replace the existing production acceptance loop that tests global concurrency by itself. Every test case must now supply both values, because a low global value is valid only with an equal or lower task value.

Change both environment examples to:

```dotenv
GENERATION_GLOBAL_CONCURRENCY=12
GENERATION_TASK_CONCURRENCY=6
```

- [ ] **Step 4: Run the configuration check**

Run: `npm run verify:config`

Expected: PASS, including 12/6 acceptance and invalid-bound rejection.

- [ ] **Step 5: Commit the configuration boundary**

```powershell
git add -- server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js .env.example deploy/env/production.env.example
git commit -m "config: set generation concurrency to twelve by six"
```

---

### Task 2: Schedule Persisted Slots with Global and Per-Task Limits

**Files:**
- Modify: `server/services/generationScheduler.js`
- Modify: `server/scripts/verifyGenerationScheduler.js`

**Interfaces:**
- Consumes: work IDs formatted as `${jobId}:${slotId}`, `resolveTaskId(workId): Promise<string>`, and `runWork(workId): Promise<void>`.
- Produces: `createGenerationScheduler({ globalConcurrency, taskConcurrency, resolveTaskId, runWork, onError })` returning `{ enqueue, recover, snapshot, whenIdle }`.
- Produces snapshot shape `{ activeCount, queuedCount, activeTaskCounts }`, where `activeTaskCounts` is a plain object keyed by task ID.

- [ ] **Step 1: Replace serial-task tests with exact 6/12/18-slot checks**

Rewrite the main scheduler scenario in `verifyGenerationScheduler.js` to enqueue six work items for each of tasks A, B, and C. Hold every started item with deferred promises and assert:

```js
const scheduler = createGenerationScheduler({
  globalConcurrency: 12,
  taskConcurrency: 6,
  resolveTaskId: async (workId) => workId.split(":")[0],
  runWork: async (workId) => {
    const taskId = workId.split(":")[0];
    activeGlobal += 1;
    activeByTask.set(taskId, (activeByTask.get(taskId) || 0) + 1);
    maxGlobal = Math.max(maxGlobal, activeGlobal);
    maxByTask.set(taskId, Math.max(maxByTask.get(taskId) || 0, activeByTask.get(taskId)));
    started.get(workId).resolve();
    await released.get(workId).promise;
    activeGlobal -= 1;
    activeByTask.set(taskId, activeByTask.get(taskId) - 1);
  }
});

assert.equal(maxGlobal, 12);
assert.equal(maxByTask.get("A"), 6);
assert.equal(maxByTask.get("B"), 6);
assert.equal(startedForTask("C"), 0);
```

Release one A item and one B item and assert two C items start before either task can exceed six. Keep duplicate enqueue, failed task-resolution retry, and immediate-work idle tests.

- [ ] **Step 2: Run the scheduler check and observe failure**

Run: `npm run verify:generation-scheduler`

Expected: FAIL because the scheduler currently accepts `runStep`, suppresses concurrent work for the same task, and has no task concurrency setting.

- [ ] **Step 3: Implement work-item accounting**

Change the scheduler internals to use `activeWorkIds`, an `activeTaskCounts` map, and this admission rule:

```js
function taskHasCapacity(taskId) {
  return (activeTaskCounts.get(taskId) || 0) < perTaskConcurrency;
}

function start(workId, taskId) {
  activeCount += 1;
  activeWorkIds.add(workId);
  activeTaskCounts.set(taskId, (activeTaskCounts.get(taskId) || 0) + 1);
  Promise.resolve()
    .then(() => runWork(workId))
    .catch((error) => onError(error, workId))
    .finally(() => {
      activeCount -= 1;
      activeWorkIds.delete(workId);
      const remaining = (activeTaskCounts.get(taskId) || 1) - 1;
      if (remaining) activeTaskCounts.set(taskId, remaining);
      else activeTaskCounts.delete(taskId);
      requestDispatch();
    });
}
```

During dispatch, rotate a work item to the queue tail when its task has reached six and continue scanning for another task. Keep `queuedIds` and `activeWorkIds` duplicate suppression.

- [ ] **Step 4: Run the focused scheduler check**

Run: `npm run verify:generation-scheduler`

Expected: PASS with observed maxima of global 12 and per-task 6, fair C progress, duplicate suppression, and settled idle state.

- [ ] **Step 5: Commit slot-work scheduling**

```powershell
git add -- server/services/generationScheduler.js server/scripts/verifyGenerationScheduler.js
git commit -m "feat: schedule generation slots concurrently"
```

---

### Task 3: Expand Jobs into Slot Work and Preserve Recovery Safety

**Files:**
- Modify: `server/services/generationRunner.js`
- Modify: `server/services/generationService.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`

**Interfaces:**
- Consumes: scheduler work IDs `${jobId}:${slotId}` and Task 2 scheduler API.
- Produces: unchanged external `enqueueGenerationJob(jobId)` and `retryGenerationSlot(jobId, slotId, actor)` functions.
- Produces: `queueSlotAttempt(jobId, slotId, error, nextRetryAt)` persisting the retry time.

- [ ] **Step 1: Add runner-level 6/12/18-slot stability cases**

In `verifyAsyncGeneration.js`, inject a controlled `generationProvider.generate` that records task/slot activity and waits on deferred releases. Create three suite tasks with six slots each, enqueue all jobs, and assert:

```js
expect(maxActiveGlobal === 12, "Runner must expose exactly twelve global slot workers");
expect(maxActiveByTask.get(firstTask.id) === 6, "One suite may run all six slots together");
expect(maxActiveByTask.get(secondTask.id) === 6, "A second suite may fill the remaining six slots");
expect(activeByTask.get(thirdTask.id) === 0, "Excess slots remain queued until capacity is released");
```

Release two slots and verify the third task starts. Enqueue the same job twice and assert each `jobId + slotId` reaches the provider once.

- [ ] **Step 2: Add restart and retry-timer cases**

Extend the existing recovery fixtures so multiple slots have `polling`, `waiting_recovery`, `verifying`, and future-dated queued retry states. Assert recovery enqueues every eligible slot once, schedules future retries without starting early, and resumes accepted `upstreamTaskId` values without submitting again.

- [ ] **Step 3: Run the async generation check and observe failure**

Run: `npm run verify:async-generation`

Expected: FAIL because one job currently executes one slot at a time and recovery timers are keyed only by job ID.

- [ ] **Step 4: Implement job-to-slot expansion**

In `generationRunner.js`, add stable helpers:

```js
const workId = (jobId, slotId) => `${jobId}:${slotId}`;

function parseWorkId(value) {
  const separator = value.indexOf(":");
  return { jobId: value.slice(0, separator), slotId: value.slice(separator + 1) };
}

function slotIsRunnable(slot, now = Date.now()) {
  if (["polling", "verifying"].includes(slot.status)) return true;
  if (["queued", "waiting_recovery"].includes(slot.status)) {
    return !slot.nextRetryAt || Date.parse(slot.nextRetryAt) <= now;
  }
  return false;
}
```

`enqueueGenerationJob(jobId)` reads the job once, enqueues every runnable slot work ID, and creates one timer per future-dated slot. Replace `runOneJobStep` with `runWork(value)` that parses the ID and calls `runSlot(jobId, slotId)` exactly once.

Instantiate the scheduler with the Task 1 defaults:

```js
const scheduler = createGenerationScheduler({
  globalConcurrency: Math.max(1, Number(process.env.GENERATION_GLOBAL_CONCURRENCY || 12)),
  taskConcurrency: Math.max(1, Number(process.env.GENERATION_TASK_CONCURRENCY || 6)),
  resolveTaskId: async (value) => (await jobContext(parseWorkId(value).jobId)).task.id,
  runWork,
  onError: (error, value) => console.error(`[generation-runner] ${value}`, error)
});
```

- [ ] **Step 5: Make timers slot-specific and durable**

Key `recoveryTimers` by work ID. `scheduleSlot(jobId, slotId, nextRetryAt)` must clear only the matching slot timer and enqueue only that work ID when due.

When a new attempt is allowed, calculate a bounded delay and persist it:

```js
function retryDelayMs(error, currentAttempt) {
  const exponential = Math.min(30000, 1000 * (2 ** Math.max(0, currentAttempt - 1)));
  return Math.min(30000, Math.max(1000, Number(error.retryAfterMs) || exponential));
}
```

Pass the resulting ISO time into `generationService.queueSlotAttempt`. On process recovery, future queued slots retain the delay instead of starting immediately.

- [ ] **Step 6: Run scheduler and runner verification together**

Run: `npm run verify:generation-scheduler && npm run verify:async-generation`

Expected: PASS; no real provider request is made.

- [ ] **Step 7: Commit runner concurrency and recovery**

```powershell
git add -- server/services/generationRunner.js server/services/generationService.js server/scripts/verifyAsyncGeneration.js
git commit -m "feat: run six generation slots per task"
```

---

### Task 4: Honor 429 Backoff without Retrying Unknown Submissions

**Files:**
- Modify: `server/providers/providerTransport.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: Provider errors containing `failureCategory` and optional `retryAfterMs`.
- Produces: `withTransientRetry(operation, { shouldRetry, ...options })`, where `shouldRetry(error, diagnostic)` can narrow the generic retryable categories.

- [ ] **Step 1: Add deterministic submission retry tests**

In `verifyProviderContracts.js`, add one case where the first response is 429 with `Retry-After: 7` and the next succeeds. Inject `retrySleep` and assert one recorded delay of 7000 ms and two submissions.

Add another case where `fetch` throws a network error after receiving the request body. Assert only one submission attempt and a propagated `network` failure, because the billing outcome is unknown.

- [ ] **Step 2: Run Provider verification and observe the unsafe retry**

Run: `npm run verify:providers`

Expected: FAIL because the current generic transient retry repeats network-failed APIMart submission POSTs.

- [ ] **Step 3: Add an operation-specific retry predicate**

In `withTransientRetry`, insert:

```js
const shouldRetry = typeof options.shouldRetry === "function"
  ? options.shouldRetry(error, diagnostic)
  : diagnostic.retryable;
if (!shouldRetry || attempt === maxAttempts) throw error;
```

For `fetchImageGeneration`, pass:

```js
shouldRetry: (_error, diagnostic) => diagnostic.failureCategory === "rate_limit"
```

Keep status polling on the existing generic retry policy because it already has a durable upstream task ID and cannot create a second billed generation.

- [ ] **Step 4: Run Provider and runner checks**

Run: `npm run verify:providers && npm run verify:async-generation`

Expected: PASS; explicit 429 honors `Retry-After`, while an unknown network submission outcome is not automatically resubmitted.

- [ ] **Step 5: Commit safe APIMart backoff**

```powershell
git add -- server/providers/providerTransport.js server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: back off APIMart submissions safely"
```

---

### Task 5: Complete Background Handoff and User-Visible Task States

**Files:**
- Modify: `server/services/taskWorkspaceSummary.js`
- Modify: `server/scripts/verifyTaskWorkspaceSummaries.js`
- Modify: `workspaceTaskList.js`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Modify: `app.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: persisted job fields `completedCount`, `requestedCount`, `progress`, and slot states.
- Produces workspace state `partial_completed` when at least one slot has completed and at least one remains active or queued.
- Preserves `FrameGenerationWorkspace.markQueued(taskId)` as the handoff boundary.

- [ ] **Step 1: Add projection and task-list tests**

Add summary cases equivalent to:

```js
assert.equal(projectTaskWorkspaceSummary({
  task: { id: "suite" },
  jobs: [{
    completedCount: 2,
    requestedCount: 6,
    slots: [{ status: "succeeded" }, { status: "polling" }, { status: "queued" }]
  }]
}).state, "partial_completed");
```

Update UI verification to require a `partial_completed: "部分完成"` label and generation progress copy for this state.

- [ ] **Step 2: Add a cancellable single-workspace polling check**

In `verifyGenerationUi.js`, require the single generation section to pass `singleWorkspaceRuntime.pollController.signal` to `GenerationLifecycle.pollJob`, and require `disposeSingleTask()` to abort it. Require the queued handoff to occur before the polling promise is created.

- [ ] **Step 3: Run focused UI checks and observe failure**

Run: `npm run verify:task-workspace-summaries && npm run verify:multi-task-workspace-ui && npm run verify:generation-ui`

Expected: FAIL because partial completion is currently reported as generic generating and single-generation polling has no abort signal.

- [ ] **Step 4: Project partial completion without changing terminal semantics**

In `workspaceState`, after detecting an active or queued slot and before returning `generating`/`queued`, return `partial_completed` when `Number(job.completedCount) > 0`. Add the matching task-list label. Keep `partial_failed`, `failed`, `waiting_review`, and `completed` terminal behavior unchanged.

- [ ] **Step 5: Make single-task detail polling disposable**

Immediately after `markQueued`, create a new `AbortController`, pass its signal to `pollJob`, and keep the promise in `singleSubmissionRegistry`. `disposeSingleTask()` aborts the controller; an `AbortError` is ignored, because only browser detail polling stops and the server runner continues.

Use an explicit catch boundary so leaving the workspace is not rendered as a generation failure:

```js
const polling = GenerationLifecycle.pollJob({
  jobId: generation.job.id,
  fetchJob: loadBackendGeneration,
  intervalMs: 1000,
  signal: singleWorkspaceRuntime.pollController.signal,
  onUpdate: (detail) => {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    singleWorkspaceRuntime.generation = { task, ...detail };
    document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.jobProgressCopy(detail.job);
  }
});

const completed = await polling.catch((error) => {
  if (error.name === "AbortError") return undefined;
  throw error;
}).finally(() => singleSubmissionRegistry.delete(clientSubmissionId));
if (!completed || workspaceToken !== singleWorkspaceRuntime.openToken) return;
```

Do not re-enable the old task's generate button from a late success or failure. Preserve the existing `openToken` guard before every DOM update.

- [ ] **Step 6: Run focused UI and coordinator checks**

Run: `npm run verify:workspace-coordinator && npm run verify:task-workspace-summaries && npm run verify:multi-task-workspace-ui && npm run verify:generation-ui && npm run verify:prompt-optimization-ui`

Expected: PASS; queued handoff deletes the local draft only after server ownership, switching aborts detail polling, and task list state remains isolated.

- [ ] **Step 7: Commit background task handoff**

```powershell
git add -- server/services/taskWorkspaceSummary.js server/scripts/verifyTaskWorkspaceSummaries.js workspaceTaskList.js server/scripts/verifyMultiTaskWorkspaceUi.js app.js server/scripts/verifyGenerationUi.js
git commit -m "feat: keep generation running across task switches"
```

---

### Task 6: Update Operating Evidence and Run the No-Cost Stability Gate

**Files:**
- Modify: `README.md`
- Modify: `ARCHITECTURE.md`
- Modify: `docs/operations/frame-acceptance-checklist.md`
- Modify: `server/scripts/verifyProductionArtifacts.js`

**Interfaces:**
- Consumes: verified behavior from Tasks 1–5.
- Produces: repository documentation and acceptance evidence describing global 12, per-task 6, queued overflow, and background workspace continuation.

- [ ] **Step 1: Update documentation assertions first**

Change the production-artifact MW-03 expectation to match wording equivalent to:

```text
Eighteen queued slots observe global concurrency 12, per-task concurrency 6, queued overflow, and fair progress.
```

Run: `npm run verify:production-artifacts`

Expected: FAIL until the checklist is updated.

- [ ] **Step 2: Update current architecture and operator-facing docs**

Document these exact facts in `README.md` and `ARCHITECTURE.md`:

- every Provider slot requests one image;
- one task may occupy at most six slots;
- one Node.js process may occupy at most twelve slots globally;
- overflow remains queued and does not prevent task creation;
- closing or switching a browser workspace stops detail polling only;
- the current APIMart account reports 500 RPM, but the repository does not claim that RPM is a fixed image-generation concurrency limit.

Update MW-03 in the acceptance checklist, but leave live-provider evidence as `NOT RUN` until the separately approved paid test occurs.

- [ ] **Step 3: Run the focused no-cost stability suite**

Run:

```powershell
npm run verify:config
npm run verify:generation-scheduler
npm run verify:providers
npm run verify:async-generation
npm run verify:workspace-coordinator
npm run verify:task-workspace-summaries
npm run verify:multi-task-workspace-ui
npm run verify:generation-ui
npm run verify:prompt-optimization-ui
npm run verify:production-artifacts
```

Expected: every command exits 0; Provider verification uses fakes and no APIMart balance is consumed.

- [ ] **Step 4: Run the repository regression suite**

Run: `npm run verify`

Expected: PASS. If an unrelated pre-existing failure occurs, record the exact command and failure without modifying unrelated code.

- [ ] **Step 5: Inspect the final diff and runtime-data boundary**

Run:

```powershell
git diff --check
git status --short
git diff --stat HEAD~5..HEAD
```

Expected: no whitespace errors; `outputs/`, `server/storage/objects/`, `tmp/`, credentials, generated images, and local runtime data are not staged.

- [ ] **Step 6: Commit documentation and evidence**

```powershell
git add -- README.md ARCHITECTURE.md docs/operations/frame-acceptance-checklist.md server/scripts/verifyProductionArtifacts.js
git commit -m "docs: record twelve-slot generation baseline"
```

- [ ] **Step 7: Stop before any paid APIMart request**

Report the no-cost test results and request a separate approval naming all of:

```text
Provider: APIMart
Model: gpt-image-2-ext
Resolution: 1K
Wave 1: 6 images
Wave 2: 12 images
Automatic retry permission: yes/no and maximum attempts
Maximum approved cost: Credits
Cost owner: named person or organization
```

Do not run `smoke:provider-live`, the Playground run button, or any other real generation until that approval is explicit.
