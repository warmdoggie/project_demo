# Suite Revision Inputs and Timeout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every suite revision edit the selected generated image with the task's base references, then fail truthfully after one cumulative ten-minute budget instead of leaving the page generating indefinitely.

**Architecture:** Keep revision input ownership in `revisionBatchService`, where each selected version already becomes its own Generation Job. Add one narrow revision deadline module consumed by `generationRunner`, so submission, Provider polling, retries, and recovery share the same persisted start time. Move revision-result summarization into `generationLifecycle.js` so the suite UI renders success, partial failure, failure, and timeout consistently.

**Tech Stack:** Node.js CommonJS, Express service layer, persisted Generation Job/Slot state, browser JavaScript, repository verifier scripts.

## Global Constraints

- Suite revision input order is the current target version image first, followed by the task's non-generated base product and reference assets, with duplicates removed.
- Selected suite targets are independent; one target must never receive another target's generated image.
- A V2 or later revision uses the currently selected version image rather than returning to V1.
- The ten-minute budget starts on the Slot's first execution and is not reset by Provider polling, recovery, or retry.
- Timeout copy is `修改超时（已等待10分钟），请重试`.
- Precision `exact_edit`, first-generation inputs, Provider/model selection, and production deployment remain unchanged.
- Automated verification must not call a real or paid Provider.
- Preserve unrelated dirty-worktree changes in `index.html`, `styles.css`, `package.json`, existing untracked plans, `outputs/`, storage objects, and `tmp/`.

---

### Task 1: Revision input construction

**Files:**
- Modify: `server/scripts/verifyRevisionBatches.js`
- Modify: `server/services/revisionBatchService.js`

**Interfaces:**
- Consumes: `original.assetId` from each selected `generatedVersion` and task assets whose `type !== "generated_output"`.
- Produces: each non-precision revision Job's `inputAssetIds: string[]`, ordered as `[original.assetId, ...taskReferenceAssetIds]` with stable deduplication.

- [ ] **Step 1: Replace the old exclusion assertions with failing desired-behavior assertions**

In `server/scripts/verifyRevisionBatches.js`, change the suite revision assertions to:

```js
batch.jobs.forEach((job, index) => {
  expect(job.inputAssetIds[0] === originalAssetIds[index], "Each revision must send its selected generated image first");
  expect(job.inputAssetIds.includes(productAsset.id), "Each revision must retain the task product reference");
  expect(job.inputAssetIds.includes(referenceAsset.id), "Each revision must retain the task style reference");
  expect(job.inputAssetIds.length === 3, "Each revision must contain one target image and two base references");
  const otherTargets = originalAssetIds.filter((assetId) => assetId !== originalAssetIds[index]);
  expect(otherTargets.every((assetId) => !job.inputAssetIds.includes(assetId)), "A revision must not receive another selected target image");
});
```

After the first revision jobs complete, create a second batch using `newVersions[0].id` and assert:

```js
const followUp = await revisionBatchService.createRevisionBatch({
  versionIds: [newVersions[0].id],
  instruction: "Reduce the highlight again"
}, actor);
expect(followUp.jobs[0].inputAssetIds[0] === newVersions[0].assetId, "A later revision must edit the currently selected version");
```

- [ ] **Step 2: Run the verifier and confirm the expected failure**

Run: `npm.cmd run verify:revision-batches`

Expected: FAIL at `Each revision must send its selected generated image first` because the current service sends only base references when they exist.

- [ ] **Step 3: Implement the minimal stable input merge**

In `server/services/revisionBatchService.js`, keep precision behavior unchanged and replace only the non-precision branch:

```js
const inputAssetIds = isPrecision
  ? [original.assetId, ...selectedReferenceAssets.map((asset) => asset.id)]
  : uniqueStrings([original.assetId, ...taskReferenceAssetIds]);
```

- [ ] **Step 4: Re-run the focused verifier**

Run: `npm.cmd run verify:revision-batches`

Expected: PASS, including first revision, independent multi-target inputs, later-version input, persisted batch status, and unchanged precision input-role checks.

- [ ] **Step 5: Commit the isolated input fix**

```powershell
git add -- server/services/revisionBatchService.js server/scripts/verifyRevisionBatches.js
git commit -m "fix: include selected images in suite revisions"
```

---

### Task 2: Persisted ten-minute revision deadline

**Files:**
- Create: `server/services/revisionDeadline.js`
- Create: `server/scripts/verifyRevisionDeadline.js`
- Modify: `server/services/revisionBatchService.js`
- Modify: `server/services/generationRunner.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `job.revisionDeadlineAt?: string`, `slot.startedAt?: string`, and `nowMs: number`.
- Produces: `revisionDeadlineAt(startedAt, budgetMs = 600000): string`, `revisionBudgetExpired(job, nowMs = Date.now()): boolean`, and `revisionTimeoutError(): Error` with `failureCategory === "timeout"` and safe copy.

- [ ] **Step 1: Write the deadline verifier before the module exists**

Create `server/scripts/verifyRevisionDeadline.js`:

```js
const assert = require("assert/strict");
const {
  revisionDeadlineAt,
  revisionBudgetExpired,
  revisionTimeoutError
} = require("../services/revisionDeadline");

const startedAt = "2026-08-13T00:00:00.000Z";
const deadline = revisionDeadlineAt(startedAt);
assert.equal(deadline, "2026-08-13T00:10:00.000Z");
assert.equal(revisionBudgetExpired({ revisionDeadlineAt: deadline }, Date.parse(deadline) - 1), false);
assert.equal(revisionBudgetExpired({ revisionDeadlineAt: deadline }, Date.parse(deadline)), true);
assert.equal(revisionBudgetExpired({}, Date.parse(deadline) + 1), false);
const error = revisionTimeoutError();
assert.equal(error.failureCategory, "timeout");
assert.equal(error.message, "修改超时（已等待10分钟），请重试");
console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
```

Add a package script without changing the aggregate `verify` command in this task:

```json
"verify:revision-deadline": "node server/scripts/verifyRevisionDeadline.js"
```

- [ ] **Step 2: Run the new verifier and confirm module-not-found RED**

Run: `npm.cmd run verify:revision-deadline`

Expected: FAIL with `Cannot find module '../services/revisionDeadline'`.

- [ ] **Step 3: Implement the pure deadline module**

Create `server/services/revisionDeadline.js`:

```js
const REVISION_BUDGET_MS = 10 * 60 * 1000;

function revisionDeadlineAt(startedAt, budgetMs = REVISION_BUDGET_MS) {
  return new Date(Date.parse(startedAt) + budgetMs).toISOString();
}

function revisionBudgetExpired(job = {}, nowMs = Date.now()) {
  const deadlineMs = Date.parse(job.revisionDeadlineAt || "");
  return Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
}

function revisionTimeoutError() {
  return Object.assign(new Error("修改超时（已等待10分钟），请重试"), {
    failureCategory: "timeout",
    providerStatus: "timeout"
  });
}

module.exports = {
  REVISION_BUDGET_MS,
  revisionDeadlineAt,
  revisionBudgetExpired,
  revisionTimeoutError
};
```

- [ ] **Step 4: Persist one deadline per revision Job**

In `revisionBatchService.js`, import `revisionDeadlineAt` and pass this field when creating every revision Job:

```js
revisionDeadlineAt: revisionDeadlineAt(now),
```

In `generationService.normalizeInput` and the stored Job construction, preserve `revisionDeadlineAt` as an optional ISO timestamp. Reject no existing first-generation Job; absent means no revision deadline.

Extend `verifyRevisionBatches.js` with:

```js
expect(batch.jobs.every((job) => Date.parse(job.revisionDeadlineAt) - Date.parse(batch.batch.createdAt) === 600000), "Every revision Job gets one persisted ten-minute deadline");
```

- [ ] **Step 5: Enforce expiry before Provider work and before rescheduling**

In `generationRunner.js`, import `revisionBudgetExpired` and `revisionTimeoutError`. Add one local helper:

```js
async function failExpiredRevision(job, slot, now = Date.now()) {
  if (!revisionBudgetExpired(job, now)) return false;
  await generationService.failSlot(job.id, slot.id, revisionTimeoutError(), {
    elapsedMs: Math.max(0, now - (Date.parse(slot.startedAt || job.createdAt || "") || now))
  });
  return true;
}
```

Call it immediately after resolving `job` and `slot` in `runSlot`, before `markSlotSubmitting` or Provider invocation:

```js
if (await failExpiredRevision(job, slot)) return;
```

In the `error.recoveryPending` branch and before `mayStartNewAttempt`, call the same expiry check with a fresh `Date.now()`. If expired, fail and return instead of scheduling recovery or retry.

When scheduling a revision recovery, cap its `nextRetryAt` at `job.revisionDeadlineAt`. The scheduled run then takes the expiry branch and persists the timeout terminal state.

- [ ] **Step 6: Run focused deadline, batch, and async-generation verifiers**

Run:

```powershell
npm.cmd run verify:revision-deadline
npm.cmd run verify:revision-batches
npm.cmd run verify:async-generation
```

Expected: all PASS; fixture Providers only, no external request.

- [ ] **Step 7: Commit the isolated deadline behavior**

```powershell
git add -- package.json server/services/revisionDeadline.js server/services/revisionBatchService.js server/services/generationRunner.js server/scripts/verifyRevisionDeadline.js server/scripts/verifyRevisionBatches.js
git commit -m "fix: cap suite revisions at ten minutes"
```

---

### Task 3: Truthful revision outcome aggregation

**Files:**
- Modify: `generationLifecycle.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `app.js`

**Interfaces:**
- Consumes: `PromiseSettledResult<{ detail, artboard }>[]` where each fulfilled detail contains a terminal Generation Job.
- Produces: `summarizeRevisionResults(results)` returning `{ succeeded, failed, timedOut, message }` with deterministic Chinese user copy.

- [ ] **Step 1: Add failing lifecycle behavior assertions**

In `server/scripts/verifyGenerationUi.js`, add:

```js
const success = (status = "succeeded", failureCategory) => ({ status: "fulfilled", value: { detail: { job: { status, failureCategory } } } });
const rejected = (message) => ({ status: "rejected", reason: new Error(message) });

assert.deepEqual(lifecycle.summarizeRevisionResults([success(), success()]), {
  succeeded: 2, failed: 0, timedOut: 0,
  message: "修改完成：2 张图片已分别生成独立新版本。"
});
assert.deepEqual(lifecycle.summarizeRevisionResults([success(), success("failed", "upstream")]), {
  succeeded: 1, failed: 1, timedOut: 0,
  message: "部分修改完成：成功 1 张，失败 1 张。"
});
assert.equal(lifecycle.summarizeRevisionResults([success("failed", "timeout")]).message, "修改超时（已等待10分钟），请重试");
assert.equal(lifecycle.summarizeRevisionResults([rejected("network unavailable")]).message, "修改失败：network unavailable");
```

The production mutation caught is the current unconditional success message after `Promise.allSettled`.

- [ ] **Step 2: Run the UI verifier and confirm missing-function RED**

Run: `npm.cmd run verify:generation-ui`

Expected: FAIL because `lifecycle.summarizeRevisionResults` is undefined.

- [ ] **Step 3: Implement the minimal lifecycle summarizer**

In `generationLifecycle.js`, add and export:

```js
function summarizeRevisionResults(results = []) {
  const succeeded = results.filter((result) => result.status === "fulfilled" && result.value?.detail?.job?.status === "succeeded").length;
  const failures = results.filter((result) => !(result.status === "fulfilled" && result.value?.detail?.job?.status === "succeeded"));
  const timedOut = failures.filter((result) => result.status === "fulfilled" && result.value?.detail?.job?.failureCategory === "timeout").length;
  const failed = failures.length;
  let message;
  if (!failed) message = `修改完成：${succeeded} 张图片已分别生成独立新版本。`;
  else if (succeeded) message = `部分修改完成：成功 ${succeeded} 张，失败 ${failed} 张。`;
  else if (timedOut === failed) message = "修改超时（已等待10分钟），请重试";
  else message = `修改失败：${failures[0]?.reason?.message || failures[0]?.value?.detail?.job?.errorMessage || "生成失败"}`;
  return { succeeded, failed, timedOut, message };
}
```

- [ ] **Step 4: Consume each terminal result instead of swallowing failures**

In the suite revision click handler in `app.js`:

1. Make each mapped operation return `{ detail, artboard }` after rendering a success.
2. For any non-succeeded terminal Job, set the target artboard to `failed`, set `slotLabel` using `GenerationLifecycle.slotStatusCopy(detail.job.slots?.[0] || detail.job)`, and return `{ detail, artboard }` without throwing.
3. Store the settled array:

```js
const settled = await Promise.allSettled(result.items.map(async (item) => {
  // existing polling and success rendering
  return { detail, artboard };
}));
const summary = GenerationLifecycle.summarizeRevisionResults(settled);
setSuiteFeedback(summary.message);
```

4. Remove the unconditional `setSuiteFeedback` success call.
5. Keep the existing `finally` block so the revision button is always restored.

- [ ] **Step 5: Add structural integration guards for the real handler boundary**

In `verifyGenerationUi.js`, extract the revision-handler source section and assert it contains both:

```js
"const settled = await Promise.allSettled"
"GenerationLifecycle.summarizeRevisionResults(settled)"
```

and no longer contains an unconditional success call after the settled wait. These checks complement the real lifecycle behavior assertions and protect the large non-modular browser handler boundary.

- [ ] **Step 6: Run UI and lifecycle regression checks**

Run:

```powershell
npm.cmd run verify:generation-ui
npm.cmd run verify:generation-state
```

Expected: PASS; success, partial failure, full failure, and timeout produce distinct outcomes.

- [ ] **Step 7: Commit truthful UI feedback**

```powershell
git add -- generationLifecycle.js app.js server/scripts/verifyGenerationUi.js
git commit -m "fix: report suite revision failures truthfully"
```

---

### Task 4: Regression chain and handoff

**Files:**
- Modify only if required by failures directly caused by Tasks 1–3.
- Do not stage unrelated dirty files.

**Interfaces:**
- Consumes: all focused verifiers from Tasks 1–3.
- Produces: a verified local candidate commit range; no push, production mutation, paid Provider call, or deployment.

- [ ] **Step 1: Run the focused regression chain**

```powershell
npm.cmd run verify:revision-deadline
npm.cmd run verify:revision-batches
npm.cmd run verify:async-generation
npm.cmd run verify:generation-state
npm.cmd run verify:generation-ui
```

Expected: every command exits zero.

- [ ] **Step 2: Run the full repository verifier with native exit-code handling**

Because expected negative-test stderr can be promoted by PowerShell, run:

```powershell
$oldPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
npm.cmd run verify
$verifyExit = $LASTEXITCODE
$ErrorActionPreference = $oldPreference
if ($verifyExit -ne 0) { exit $verifyExit }
```

Expected: native exit code `0`. If an unrelated pre-existing dirty-worktree verifier fails, record it separately and do not alter unrelated files.

- [ ] **Step 3: Inspect the final diff and repository state**

Run:

```powershell
git diff --check
git status --short
git log -5 --oneline
```

Expected: no whitespace errors; task commits contain only the files named above; pre-existing unrelated modifications remain unstaged and preserved.

- [ ] **Step 4: Record evidence without claiming production is fixed**

Report:

- The exact local commit range.
- Focused and full verifier results.
- The production diagnosis: current public SHA `649f87ede3199c8d09c4c6760f9d29a297dbe4b2`, no persisted revision history for the observed attempt, current Provider polling/recovery behavior can remain active far beyond ten minutes, and the target image is absent from existing suite revision inputs.
- Deployment remains pending an exact-SHA release approval; do not push or release under this plan.
