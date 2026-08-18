# APIMart Terminal Response Reconciliation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Correctly classify APIMart terminal messages, reconcile temporarily empty completed responses without resubmission, and show safe content-policy guidance in the precision workspace.

**Architecture:** Keep the repair inside the existing OpenAI-compatible Provider polling boundary and the precision UI error mapper. The Provider adapter extracts terminal-only plain messages, continues polling the same accepted task when completion is temporarily empty, and relies on existing deadlines; the UI consumes only the persisted failure category.

**Tech Stack:** Node.js CommonJS, native `fetch`, existing APIMart Provider adapter, script-based verification harnesses, browser-side JavaScript.

## Global Constraints

- Do not bypass or weaken APIMart content policy.
- Do not rewrite user instructions or images automatically.
- Do not submit a replacement billable task for policy failures or empty completion reconciliation.
- Do not change workspace ownership, concurrency limits, or precision request bodies.
- Do not mutate historical failed jobs or upstream tasks.
- Raw Provider policy wording must not enter persisted diagnostics or UI.
- Preserve unrelated working-tree changes and untracked artifacts.

## File Map

- `server/providers/openaiCompatibleProvider.js`: interpret APIMart status payloads and control accepted-task polling.
- `server/scripts/verifyProviderContracts.js`: exercise real Provider adapter behavior through submitted and polled response sequences.
- `precisionWorkspace.js`: map persisted precision failure categories to safe user-facing copy.
- `server/scripts/verifyPrecisionUi.js`: exercise failed precision Job rendering through the workspace harness.
- `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`: record the verified reusable diagnosis after RED/GREEN evidence exists.

---

### Task 1: Recognize terminal `data.message` failures

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:980-1020`
- Modify: `server/providers/openaiCompatibleProvider.js:490-520`
- Modify: `server/providers/openaiCompatibleProvider.js:705-745`

**Interfaces:**
- Consumes: `taskStatusFromResponse(response) -> string`, `providerFailureCategory(message, fallback) -> string`.
- Produces: `taskMessageFromResponse(response) -> string`; terminal plain messages feed the existing classified `providerError` path.

- [ ] **Step 1: Add the failing Provider contract scenario**

Add this scenario after the existing structured policy-failure assertions in `verifyProviderContracts.js`:

```js
let terminalMessageCalls = 0;
global.fetch = async () => {
  terminalMessageCalls += 1;
  return terminalMessageCalls === 1
    ? jsonResponse({ data: [{ status: "submitted", task_id: "task_terminal_message_policy" }] })
    : jsonResponse({ data: {
        id: "task_terminal_message_policy",
        status: "completed",
        progress: 100,
        message: "Please try a new call. Your current call may be flagged as containing prohibited words or images."
      } });
};
const terminalMessageFailure = await apimartProvider.generate({
  prompt: { userPrompt: "ordinary product image" }, modelConfig: {}, requestedCount: 1
}).then(
  () => { throw new Error("Terminal policy message should fail"); },
  (error) => error
);
expect(terminalMessageFailure.failureCategory === "content_policy",
  "Terminal data.message policy rejection has a content-policy category");
expect(terminalMessageFailure.providerStatus === "completed",
  "Terminal data.message retains the observed Provider status");
expect(!terminalMessageFailure.message.includes("prohibited words or images"),
  "Terminal data.message raw policy copy must not cross the Provider boundary");
```

Increment the reported Provider verifier case count by one.

- [ ] **Step 2: Run the Provider verifier and observe RED**

Run: `npm.cmd run verify:providers`

Expected: FAIL at `Terminal data.message policy rejection has a content-policy category`; current behavior returns `invalid_response` after seeing completed responses without images.

- [ ] **Step 3: Add terminal-only message extraction**

Add beside `taskErrorFromResponse`:

```js
function taskMessageFromResponse(response) {
  return response?.message
    || response?.result?.message
    || response?.data?.message
    || response?.data?.result?.message
    || "";
}
```

In `resolveAsyncImageTask`, replace the current task-error assignment with:

```js
const status = taskStatusFromResponse(statusResponse);
const taskError = taskErrorFromResponse(statusResponse)
  || (!taskIsPending(status) ? taskMessageFromResponse(statusResponse) : "");
const providerProgress = taskProgressFromResponse(statusResponse);
```

Keep the existing `taskIsFailed(status) || taskError` branch, `providerFailureCategory`, localized content-policy message, upstream task ID, and Provider status unchanged.

- [ ] **Step 4: Run the Provider verifier and observe GREEN**

Run: `npm.cmd run verify:providers`

Expected: PASS; terminal `data.message` becomes sanitized `content_policy` and the raw sentence is absent.

- [ ] **Step 5: Commit the terminal-message repair**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: classify APIMart terminal task messages"
```

---

### Task 2: Reconcile temporarily empty completion without resubmission

**Files:**
- Modify: `server/scripts/verifyProviderContracts.js:1020-1080`
- Modify: `server/providers/openaiCompatibleProvider.js:730-755`

**Interfaces:**
- Consumes: the existing `resolveAsyncImageTask(response, config, input)` polling loop and captured `taskId`.
- Produces: repeated status GETs for the same accepted task until image, explicit error, or existing poll/deadline exhaustion.

- [ ] **Step 1: Add the failing eventual-consistency scenario**

Add this Provider contract scenario after the terminal-message case:

```js
let reconciliationSubmitCalls = 0;
let reconciliationPollCalls = 0;
global.fetch = async (url) => {
  if (String(url).includes("/images/generations")) {
    reconciliationSubmitCalls += 1;
    return jsonResponse({ data: [{ status: "submitted", task_id: "task_empty_completion" }] });
  }
  reconciliationPollCalls += 1;
  if (reconciliationPollCalls === 1) {
    return jsonResponse({ data: {
      id: "task_empty_completion", status: "processing", message: "Queue is active"
    } });
  }
  if (reconciliationPollCalls <= 3) {
    return jsonResponse({ data: { id: "task_empty_completion", status: "completed", progress: 100 } });
  }
  return jsonResponse({ data: {
    id: "task_empty_completion",
    status: "completed",
    result: { images: [{ url: "https://cdn.example.test/reconciled.png" }] }
  } });
};
const reconciled = await apimartProvider.generate({
  prompt: { userPrompt: "reconcile accepted task" }, modelConfig: {}, requestedCount: 1
});
expect(reconciled.outputs.length === 1,
  "A later image resolves a temporarily empty completion");
expect(reconciliationSubmitCalls === 1 && reconciliationPollCalls === 4,
  "Empty completion reconciliation polls one accepted task without resubmission");
```

Increment the reported Provider verifier case count by two: one result assertion and one no-resubmission assertion.

- [ ] **Step 2: Run the Provider verifier and observe RED**

Run: `npm.cmd run verify:providers`

Expected: FAIL with `task task_empty_completion completed without images`; the second empty completion currently terminates before the later image response.

- [ ] **Step 3: Remove premature empty-completion failure**

Delete only this branch from `resolveAsyncImageTask`:

```js
if (!taskIsPending(status) && attempt > 1) {
  throw providerError(`task ${taskId} completed without images. Shape: ${JSON.stringify(responseShape(statusResponse))}`, {
    provider: config.providerLabel,
    upstreamTaskId: taskId,
    providerStatus: status,
    failureCategory: "invalid_response"
  });
}
```

Leave the loop sleep, `taskPollAttempts`, external abort signal, generation deadline, and final timeout error intact. Do not add a POST retry or new timer.

- [ ] **Step 4: Run Provider and async-runner verification**

Run:

```text
npm.cmd run verify:providers
npm.cmd run verify:async-generation
```

Expected: both PASS; the Provider submits once, while accepted-task recovery and bounded runner behavior remain intact.

- [ ] **Step 5: Commit empty-completion reconciliation**

```powershell
git add -- server/providers/openaiCompatibleProvider.js server/scripts/verifyProviderContracts.js
git commit -m "fix: reconcile empty APIMart completions"
```

---

### Task 3: Show safe content-policy feedback in precision UI

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js:610-660`
- Modify: `precisionWorkspace.js:175-205`

**Interfaces:**
- Consumes: `precisionJobFailure(job)` returning `{ message, failureCategory, recoveryPending }`.
- Produces: `precisionErrorMessage(error)` returning safe Chinese content-policy guidance.

- [ ] **Step 1: Add the failing precision UI scenario**

Inside `verifyFailedGenerationErrorDisplay`, add:

```js
const rawPolicyMessage = "Please try a new call. Your current call may be flagged as containing prohibited words or images.";
const policyHarness = createPrecisionBehaviorHarness({
  status: "failed",
  slots: [{ status: "failed", failureCategory: "content_policy", errorMessage: rawPolicyMessage }]
});
await policyHarness.workspace.open({ taskId: "task-1", itemId: "item-1" });
policyHarness.byId("precisionRunEdit").click();
await settleAsyncEvents();
expect(
  policyHarness.byId("precisionFeedback").textContent === "输入图片或描述可能触发供应商内容审核，请调整后重试",
  "Precision feedback localizes content-policy failures"
);
expect(
  !policyHarness.byId("precisionCanvasStatus").textContent.includes("prohibited words or images"),
  "Precision canvas never exposes raw Provider policy copy"
);
```

Increment the reported precision UI case count by two.

- [ ] **Step 2: Run precision UI verification and observe RED**

Run: `npm.cmd run verify:precision-ui`

Expected: FAIL at `Precision feedback localizes content-policy failures`; current precision mapping falls through to the raw slot message.

- [ ] **Step 3: Add the minimal category mapping**

In `precisionErrorMessage`, before authentication and validation handling, add:

```js
if (category === "content_policy") {
  return "输入图片或描述可能触发供应商内容审核，请调整后重试";
}
```

Do not add an automatic retry button or alter `runEdit` ownership guards.

- [ ] **Step 4: Run precision UI and workspace isolation verification**

Run:

```text
npm.cmd run verify:precision-ui
npm.cmd run verify:workspace-isolation
npm.cmd run verify:multi-task-workspace-ui
```

Expected: all PASS; policy copy is safe and the earlier cross-workspace ownership checks remain green.

- [ ] **Step 5: Commit precision UI feedback**

```powershell
git add -- precisionWorkspace.js server/scripts/verifyPrecisionUi.js
git commit -m "fix: localize precision content policy failures"
```

---

### Task 4: Verify broadly and record the diagnosis

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: RED/GREEN output and committed repair from Tasks 1-3.
- Produces: a searchable catalog entry with symptom, root cause, repair, regression tests, verification, evidence, and confirmation date.

- [ ] **Step 1: Run focused risk-matched verification**

Run:

```text
npm.cmd run verify:providers
npm.cmd run verify:async-generation
npm.cmd run verify:precision-provider
npm.cmd run verify:precision-domain
npm.cmd run verify:precision-http
npm.cmd run verify:precision-ui
npm.cmd run verify:workspace-isolation
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run encoding:check
git diff --check
```

Expected: every command exits `0`.

- [ ] **Step 2: Run the complete repository verifier**

Run: `npm.cmd run verify`

Expected: exit `0`. If an unrelated suite fails, preserve its exact output and report it separately; do not weaken this repair to make an unrelated check pass.

- [ ] **Step 3: Read the catalog maintenance workflow**

Read `.agents/skills/diagnosing-frame-errors/references/maintenance-workflow.md` completely and follow its search, merge, evidence, and formatting rules.

- [ ] **Step 4: Add the verified catalog entry**

Add an entry searchable by `completed without images`, `data.message`, `content_policy`, `APIMart`, and precision concurrency. Record:

- Symptom: distinct concurrent precision Jobs appear to fail with `completed without images`.
- Root cause: terminal plain `data.message` was ignored and empty completion failed before eventual result reconciliation.
- Repair: terminal-only message extraction, sanitized policy classification, same-task bounded polling, and precision UI localization.
- Regression: the new Provider contract and precision UI assertions from Tasks 1-3.
- Verification: the exact successful commands from Steps 1-2.
- Evidence: the three implementation commit hashes and confirmation date `2026-08-18`.

- [ ] **Step 5: Validate and commit the catalog entry**

Run: `npm.cmd run encoding:check` and `git diff --check`.

Then commit only the catalog file:

```powershell
git add -f -- .agents/skills/diagnosing-frame-errors/references/error-catalog.md
git commit -m "docs: catalog APIMart terminal response reconciliation"
```

- [ ] **Step 6: Inspect final repository state**

Run:

```text
git status --short --branch
git log -6 --oneline
```

Expected: the repair files are committed; only pre-existing unrelated modifications and untracked artifacts remain.
