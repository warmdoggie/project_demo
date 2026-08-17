# Suite Revision Idempotency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow workspace-created suite tasks to create multi-image and follow-up revision jobs without weakening the mandatory generation-job idempotency contract.

**Architecture:** Keep revision fan-out and idempotency ownership in `revisionBatchService.createRevisionBatch`. Derive one child-job key from the server-created batch ID and the selected original version ID, then pass it through the existing generation service so persistence and duplicate protection remain unchanged.

**Tech Stack:** Node.js CommonJS services, repository-backed JSON verification scripts, existing npm verification commands.

## Global Constraints

- Keep `idempotencyKey` mandatory for workspace task generation jobs.
- Use the exact key shape `revision-batch:<batchId>:version:<originalVersionId>`.
- Do not change the public revision-batch API or browser request body.
- Do not add retries, Provider submissions, or paid generation checks.
- Do not change revision timeout, polling, Provider selection, or batch completion behavior.

---

### Task 1: Make workspace suite revisions idempotent

**Files:**
- Modify: `server/scripts/verifyRevisionBatches.js:34-80`
- Modify: `server/services/revisionBatchService.js:72-91`

**Interfaces:**
- Consumes: `generationService.createGenerationJob(taskId, input, actor)` and the existing `batchId` plus `original.id` values inside `createRevisionBatch`.
- Produces: persisted generation jobs whose `idempotencyKey` is `revision-batch:${batchId}:version:${original.id}`.

- [ ] **Step 1: Turn the suite fixture into a real workspace task**

Change the fixture setup and original generation call in `server/scripts/verifyRevisionBatches.js` to:

```js
const workspaceSubmissionId = "revision-suite-workspace-submission";
const task = await taskService.createTask({
  clientSubmissionId: workspaceSubmissionId,
  title: "Revision suite",
  workflowType: "suite",
  imageTypes: ["main"]
}, actor);
// Existing asset creation remains unchanged.
const originalJob = await generationService.createGenerationJob(task.id, {
  requestedCount: 3,
  imageType: "main",
  prompt: { userPrompt: "Create three originals" },
  modelConfig: { provider: "mock" },
  idempotencyKey: `${workspaceSubmissionId}:generation:suite`
}, actor);
```

After creating `batch`, add assertions for the required key and per-image uniqueness:

```js
expect(batch.jobs.every((job, index) => (
  job.idempotencyKey === `revision-batch:${batch.batch.id}:version:${originalIds[index]}`
)), "Every workspace suite revision should persist its batch/version idempotency key");
expect(new Set(batch.jobs.map((job) => job.idempotencyKey)).size === batch.jobs.length,
  "Every selected suite image should receive a unique revision idempotency key");
```

Extend the existing `followUp` section to prove a second modification creates and completes V3 with a different key:

```js
expect(
  followUp.jobs[0].idempotencyKey === `revision-batch:${followUp.batch.id}:version:${newVersions[0].id}`,
  "A follow-up suite revision should bind its key to the new batch and selected V2"
);
expect(followUp.jobs[0].idempotencyKey !== batch.jobs[0].idempotencyKey,
  "A follow-up suite revision should not reuse the V1 revision key");
generationRunner.enqueueGenerationJob(followUp.jobs[0].id);
const [followUpDetail] = await waitForJobs(generationService, [followUp.jobs[0].id], actor);
expect(followUpDetail.versions[0].versionNumber === 3,
  "A second workspace suite modification should complete as V3");
```

Update the final reported case count from `15` to `20`.

- [ ] **Step 2: Run the regression and verify RED**

Run:

```powershell
npm.cmd run verify:revision-batches
```

Expected: FAIL with `idempotencyKey is required for a workspace task submission` while `createRevisionBatch` tries to create the first revision job. This proves the fixture reaches the reported workspace failure before Provider execution.

- [ ] **Step 3: Add the smallest producer-side repair**

In the object passed to `generationService.createGenerationJob` inside `server/services/revisionBatchService.js`, add exactly:

```js
idempotencyKey: `revision-batch:${batchId}:version:${original.id}`,
```

Do not add a helper, new endpoint field, retry, or fallback because the values already exist at the correct producer boundary.

- [ ] **Step 4: Run focused verification and verify GREEN**

Run:

```powershell
npm.cmd run verify:revision-batches
npm.cmd run verify:task-submission-idempotency
```

Expected: `verify:revision-batches` reports `{ "ok": true, "cases": 20 }`; task-submission idempotency reports `ok: true` with no validation failure.

- [ ] **Step 5: Commit the regression and repair**

```powershell
git add -- server/scripts/verifyRevisionBatches.js server/services/revisionBatchService.js
git commit -m "fix: identify workspace suite revision jobs"
```

---

### Task 2: Verify the repair and catalog the diagnosis

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: the verified revision-job key contract and committed production diff from Task 1.
- Produces: a searchable FRAME diagnosis for the displayed revision failure and a fully verified branch.

- [ ] **Step 1: Run risk-matched regression checks**

Run each command and stop on the first failure:

```powershell
npm.cmd run verify:revision-batches
npm.cmd run verify:http
npm.cmd run verify:generation-ui
npm.cmd run verify:async-generation
npm.cmd run verify:task-submission-idempotency
npm.cmd run encoding:check
npm.cmd run verify
git diff --check
```

Expected: every command exits `0`; offline verification performs no paid Provider call; `git diff --check` prints nothing.

- [ ] **Step 2: Add the verified error-catalog entry**

Append this entry to `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`:

```markdown
## `修改失败：idempotencyKey is required for a workspace task submission`

- Module: `server/services/revisionBatchService.js`, `server/services/generationService.js`, `server/scripts/verifyRevisionBatches.js`
- Trigger: Generate a suite from a workspace-created task, select one or more generated versions, and submit a later suite modification through `/api/revision-batches`.
- Error signature: HTTP 400 `VALIDATION_ERROR` with `idempotencyKey is required for a workspace task submission`
- Misleading wrapper: The UI prefixes the backend validation message with `修改失败：`; APIMart is never reached.
- Root cause: `createRevisionBatch` fanned one user revision action into child generation jobs without assigning their mandatory workspace `idempotencyKey`, while the legacy test fixture omitted `clientSubmissionId` and bypassed that invariant.
- Fix: Derive each child job key as `revision-batch:<batchId>:version:<originalVersionId>` at the revision-batch producer boundary and verify multi-image uniqueness plus a distinct follow-up V3 key.
- Regression test: `server/scripts/verifyRevisionBatches.js` creates a workspace suite, observes the pre-fix validation failure, then proves V2 and V3 revision jobs persist distinct batch/version keys.
- Verification: `npm run verify:revision-batches`; `npm run verify:http`; `npm run verify:generation-ui`; `npm run verify:async-generation`; `npm run verify:task-submission-idempotency`; `npm run encoding:check`; `npm run verify`; `git diff --check`
- Evidence: Committed Task 1 production diff in `server/services/revisionBatchService.js` plus observed failing/passing `server/scripts/verifyRevisionBatches.js` evidence.
- Confirmed: `2026-08-17`
- Supersedes: None
```

- [ ] **Step 3: Verify documentation integrity**

Run:

```powershell
npm.cmd run encoding:check
git diff --check
git status --short
```

Expected: encoding and diff checks exit `0`; status lists only the intended error-catalog modification.

- [ ] **Step 4: Commit the catalog update**

```powershell
git add -f -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "docs: catalog workspace suite revision failure"
```

- [ ] **Step 5: Confirm final branch state**

```powershell
git status --short
git log -3 --oneline
```

Expected: status prints nothing; log shows the catalog commit, the production repair commit, and the design/plan history immediately below them.
