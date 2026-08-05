# Precision Failure Error Display Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the persisted precision-generation failure reason in both the feedback area and canvas status instead of only showing “精修未完成”.

**Architecture:** Keep the change inside `precisionWorkspace.js`. A small helper derives the durable failure diagnostic from the failed slot, then the existing friendly-error mapper produces one final display message consumed by both UI surfaces.

**Tech Stack:** Browser JavaScript, Node.js `vm` behavior verification, existing npm verification scripts.

## Global Constraints

- Do not change backend task schemas or other generation pages.
- Prefer failed-slot `lastErrorMessage`, then failed-slot `errorMessage`, then task `lastErrorMessage`, then “精修生成失败”.
- Never expose stacks, credentials, request bodies, or other sensitive diagnostic fields.
- Preserve the existing friendly handling for capability, authentication, credit, validation, recovery, and timeout errors.

---

### Task 1: Display the failed slot diagnostic

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `precisionWorkspace.js:102-118, 415-454`

**Interfaces:**
- Consumes: generation job objects shaped as `{ status, lastErrorMessage?, failureCategory?, recoveryPending?, slots?: Array<GenerationSlot> }`.
- Produces: `precisionJobFailure(job)` returning `{ message, failureCategory, recoveryPending }` for the precision UI failure branch.

- [ ] **Step 1: Write the failing behavior verification**

Extend the existing precision behavior harness with a `GenerationLifecycle.pollJob` fixture returning a failed job whose task-level error is absent and whose failed slot contains the persisted provider error:

```js
GenerationLifecycle: {
  jobProgressCopy: () => "生成失败",
  pollJob: async () => ({
    job: {
      status: "failed",
      slots: [{
        status: "failed",
        failureCategory: "unknown",
        errorMessage: "APIMart guided edit requires source and replacement reference images"
      }]
    }
  })
}
```

After opening the harness, click `precisionRunEdit`, wait for the async listener, and assert:

```js
expect(
  harness.byId("precisionFeedback").textContent.includes("APIMart guided edit requires source and replacement reference images"),
  "Precision feedback shows the failed slot error"
);
expect(
  harness.byId("precisionCanvasStatus").textContent ===
    "精修失败：APIMart guided edit requires source and replacement reference images",
  "Precision canvas status shows the failed slot error"
);
```

Add a second fixture with no task- or slot-level message and assert the canvas status is `精修失败：精修生成失败`.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `node server/scripts/verifyPrecisionUi.js`

Expected: FAIL because the current failure branch reads only `completed.job.lastErrorMessage` and then overwrites the canvas status with `精修未完成`.

- [ ] **Step 3: Implement the minimal diagnostic extraction and shared display message**

Add this helper beside `precisionErrorMessage`:

```js
function precisionJobFailure(job = {}) {
  const failedSlot = Array.isArray(job.slots)
    ? job.slots.find((slot) => slot.status === "failed")
    : null;
  return {
    message: failedSlot?.lastErrorMessage
      || failedSlot?.errorMessage
      || job.lastErrorMessage
      || "精修生成失败",
    failureCategory: failedSlot?.failureCategory || job.failureCategory,
    recoveryPending: failedSlot?.recoveryPending || job.recoveryPending
  };
}
```

Use it when the polled job fails, and reuse the friendly message in the catch branch:

```js
const failure = precisionJobFailure(completed.job);
throw Object.assign(new Error(failure.message), failure);
```

```js
const message = precisionErrorMessage(error);
feedback(message, "error");
byId("precisionCanvasStatus").textContent = `精修失败：${message}`;
```

- [ ] **Step 4: Run focused and related verification and confirm GREEN**

Run:

```powershell
node server/scripts/verifyPrecisionUi.js
npm run verify:precision-http
npm run verify:precision-domain
```

Expected: all commands exit with code 0, the new slot-error and fallback assertions pass, and existing precision behavior remains unchanged.

- [ ] **Step 5: Review the surgical diff and commit**

Run:

```powershell
git diff --check
git diff -- precisionWorkspace.js server/scripts/verifyPrecisionUi.js
```

Confirm every changed line implements the approved error-display behavior, then commit only these two files:

```powershell
git add -- precisionWorkspace.js server/scripts/verifyPrecisionUi.js
git commit -m "fix: show precision generation failure reason"
```
