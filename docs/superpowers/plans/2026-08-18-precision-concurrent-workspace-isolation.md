# Precision Concurrent Workspace Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent a precision edit started in task A from submitting against or repainting task B after the artist switches workspaces.

**Architecture:** Capture an immutable operation context containing `taskId`, `itemId`, `openToken`, and an `AbortController` before asynchronous edit work. Every preparation, submission, polling, refresh, error, and cleanup path verifies that context still owns the active projection.

**Tech Stack:** Browser JavaScript, Node.js VM behavior verifier, AbortController, GenerationLifecycle polling, FRAME HTTP APIs.

## Global Constraints

- Keep one visible precision canvas.
- Abort stale browser polling without cancelling accepted Provider jobs.
- Do not change PostgreSQL schema, concurrency limits, or Provider contracts.
- Preserve the public `PrecisionWorkspace` API.
- Touch only the precision workspace, its verifier, and the verified error catalog.

---

### Task 1: Add failing A/B overlap regressions

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js:16-230`
- Test: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: VM-loaded `window.PrecisionWorkspace` and the fake DOM harness.
- Produces: `verifyStalePrecisionEditCannotMutateNewWorkspace()` and `verifyStalePrecisionPreparationCannotSubmitToNewWorkspace()`.

- [ ] **Step 1: Make fake events await listener promises**

```js
click() { return element.dispatchEvent({ type: "click" }); }
dispatchEvent(event) {
  const results = (listeners.get(dispatched.type) || []).map((listener) => listener(dispatched));
  return Promise.all(results);
}
```

- [ ] **Step 2: Inject an optional polling callback into the harness**

```js
function createPrecisionBehaviorHarness(failedJob, { pollJob = null, ...options } = {}) {
  const poll = pollJob || (async () => ({ job: failedJob }));
  // GenerationLifecycle.pollJob delegates to poll.
}
```

- [ ] **Step 3: Test stale completion**

Open A, execute and hold A polling, open B, set B-only status/feedback/preview/checklist/button markers, then finish A. Assert A's polling signal is aborted, no A completion GET targets B, and every B marker remains unchanged.

- [ ] **Step 4: Test stale preparation**

Hold A's reference-library request, open B, release A, and assert A's click never posts to `/api/precision-items/item-b/exact-edits`.

- [ ] **Step 5: Verify RED**

Run: `npm.cmd run verify:precision-ui`

Expected: FAIL because the current edit path has no operation token or polling cancellation and reads B's mutable identity.

### Task 2: Bind the edit lifecycle to immutable identity

**Files:**
- Modify: `precisionWorkspace.js:3-25`
- Modify: `precisionWorkspace.js:244-286`
- Modify: `precisionWorkspace.js:491-553`
- Modify: `precisionWorkspace.js:607-700`
- Test: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: `state.taskId`, `state.itemId`, and `activeOpenToken` at click time.
- Produces: internal `captureEditOperation()`, `editOperationIsCurrent(operation)`, and `invalidateEditOperation()` helpers.

- [ ] **Step 1: Add operation lifecycle helpers**

```js
let activeEditOperation = null;
function captureEditOperation() {
  if (!state.taskId || !state.itemId) throw new Error("精修任务尚未准备好");
  invalidateEditOperation();
  const operation = Object.freeze({
    taskId: state.taskId,
    itemId: state.itemId,
    openToken: activeOpenToken,
    controller: new AbortController()
  });
  activeEditOperation = operation;
  return operation;
}
```

`editOperationIsCurrent` checks operation object identity, open token, task, item, and signal. `invalidateEditOperation` aborts and clears the active context.

- [ ] **Step 2: Thread context through preparation and submission**

Change `resolveLibrarySelections(operation)` and `createExactEdit(operation)` to use `operation.taskId/itemId` in URLs and metadata. After every await, stale operations return before changing shared assets or posting an exact edit.

- [ ] **Step 3: Thread context through polling and refresh**

```js
const completed = await GenerationLifecycle.pollJob({
  jobId: result.job.id,
  signal: operation.controller.signal,
  fetchJob: (jobId) => requestClient(`/api/generation-jobs/${jobId}`, {
    method: "GET", signal: operation.controller.signal
  }),
  onUpdate: (detail) => {
    if (editOperationIsCurrent(operation)) renderProgress(detail);
  }
});
```

Refresh `/api/tasks/${operation.taskId}/precision-workspace`, filter by `operation.itemId`, ignore stale `AbortError`, and update errors or shared button state only for the current operation.

- [ ] **Step 4: Invalidate stale work on open and reset**

Call `invalidateEditOperation()` before a new task open takes ownership and at the start of `reset()`.

- [ ] **Step 5: Verify GREEN**

Run: `npm.cmd run verify:precision-ui`

Expected: PASS with both new overlap regressions.

- [ ] **Step 6: Run risk-matched regressions**

Run: `npm.cmd run verify:precision-domain`, `npm.cmd run verify:precision-http`, `npm.cmd run verify:precision-region-selection`, `npm.cmd run verify:precision-region-selection-http`, `npm.cmd run verify:workspace-ui`, `npm.cmd run verify:multi-task-workspace-ui`, and `npm.cmd run encoding:check`.

Expected: every command exits `0`.

- [ ] **Step 7: Commit the repair**

Run: `git add -- server/scripts/verifyPrecisionUi.js precisionWorkspace.js` then `git commit -m "fix: isolate concurrent precision workspaces"`.

### Task 3: Add the verified FRAME catalog entry

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Test: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: demonstrated RED/GREEN evidence and named regression cases.
- Produces: one searchable catalog entry for precision A/B interference.

- [ ] **Step 1: Read maintenance instructions**

Run: `Get-Content -Raw '.agents/skills/diagnosing-frame-errors/references/maintenance-workflow.md'`.

- [ ] **Step 2: Add the catalog entry**

Record the symptom, mutable-state and uncancelled-poll cause, operation-context repair, regression names, verification commands, and confirmation date `2026-08-18`.

- [ ] **Step 3: Run final verification**

Run: `npm.cmd run verify:precision-ui`, `npm.cmd run verify:workspace-isolation`, `npm.cmd run verify:multi-task-workspace-ui`, and `git diff --check`.

Expected: all commands exit `0`; `git diff --check` emits no errors.

- [ ] **Step 4: Commit the catalog update**

Run: `git add -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md` then `git commit -m "docs: catalog precision workspace interference"`.
