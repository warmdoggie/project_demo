# Generation Entry Activation Hotfix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make homepage suite and single-image entry create an isolated local draft before opening the editor, so the task appears in the sidebar and both generation chains have an active workspace.

**Architecture:** Build on exact autosave candidate `bfd3af5`. Keep `startNewGenerationWorkflow` and `workspaceCoordinator.createDraft` as the only state producer; add one small entry adapter that supplies the current coordinator callbacks, refreshes the sidebar after success, and reports failures through the existing visible notice. Do not create workspace identity in button handlers.

**Tech Stack:** Browser JavaScript, IndexedDB workspace drafts, existing workspace coordinator/task-list modules, CommonJS Node verification scripts.

## Global Constraints

- Start from exact candidate `bfd3af5`; preserve its suite-slot autosave handler and tests.
- Suite and single entry must create separate workflow-scoped local drafts through `workspaceCoordinator.createDraft`.
- Preserve coordinator activation token, abort, stale-response and promotion-handle semantics.
- Never reuse a suite draft for single generation or a single draft for suite planning.
- Do not change Prompt/model behavior, paid Provider calls, authorization, database, OSS, dependencies, GitLab, Mihomo or DNS.
- SKU-image and precision entry behavior must remain unchanged.
- Main workspace user changes must remain untouched.

---

### Task 1: Add Failing Homepage Entry Contracts

**Files:**
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Do not modify production code

**Interfaces:**
- Consumes: planned `createGenerationWorkflowEntry({ getCoordinator, getTaskList, clearActive, resetPrecision, resetSku, showView }): (workflowType) => Promise<unknown>` export from `app.js`.
- Produces: RED coverage for suite/single draft creation, sidebar refresh, workflow identity isolation and not-ready rejection.

- [ ] **Step 1: Add the planned import and behavior cases**

Extend the existing `require("../../app")` destructuring with `createGenerationWorkflowEntry`. Add a verifier that records coordinator calls and asserts:

```js
const created = [];
let refreshes = 0;
const launch = createGenerationWorkflowEntry({
  getCoordinator: () => ({
    createDraft: async (workflowType) => {
      created.push(workflowType);
      return { id: `draft-${workflowType}`, workflowType };
    }
  }),
  getTaskList: () => ({ refresh: async () => { refreshes += 1; } }),
  clearActive: async () => {},
  resetPrecision() {},
  resetSku() {},
  showView() {}
});

assert.deepEqual(await launch("suite"), { id: "draft-suite", workflowType: "suite" });
assert.deepEqual(await launch("single"), { id: "draft-single", workflowType: "single" });
assert.deepEqual(created, ["suite", "single"]);
assert.equal(refreshes, 2);
```

Add a second launcher with `getCoordinator: () => null` and require rejection with `code === "GENERATION_WORKSPACE_NOT_READY"`. Assert no draft or refresh occurs.

- [ ] **Step 2: Verify workflow isolation mutations fail the test**

Run:

```powershell
npm.cmd run verify:multi-task-workspace-ui
```

Expected: nonzero exit because `createGenerationWorkflowEntry` is not exported. Any other failure is not valid RED.

- [ ] **Step 3: Commit tests only**

```powershell
git add server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "test: cover suite and single homepage activation"
```

---

### Task 2: Route Homepage Suite and Single Entry Through Draft Creation

**Files:**
- Modify: `app.js`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Produces: `createGenerationWorkflowEntry(options)` and one production `launchGenerationWorkflow(workflowType)` closure.
- Reuses: existing `startNewGenerationWorkflow(workflowType, callbacks)` without changing its workflow semantics.

- [ ] **Step 1: Implement the entry adapter near `startNewGenerationWorkflow`**

```js
function createGenerationWorkflowEntry({
  getCoordinator = () => null,
  getTaskList = () => null,
  clearActive = async () => {},
  resetPrecision = () => {},
  resetSku = () => {},
  showView = () => {}
} = {}) {
  return async (workflowType) => {
    const coordinator = getCoordinator();
    if (!coordinator || typeof coordinator.createDraft !== "function") {
      const error = new Error("工作区尚未准备好，请登录后重试。");
      error.code = "GENERATION_WORKSPACE_NOT_READY";
      throw error;
    }
    const result = await startNewGenerationWorkflow(workflowType, {
      clearActive,
      createDraft: (nextWorkflowType) => coordinator.createDraft(nextWorkflowType),
      resetPrecision,
      resetSku,
      showView
    });
    await getTaskList()?.refresh?.();
    return result;
  };
}
```

Export it beside `startNewGenerationWorkflow`.

- [ ] **Step 2: Create one production launcher and reuse it**

After generation workspace variables are defined, create `launchGenerationWorkflow` with current coordinator/task-list getters and the same clear/reset/show callbacks currently embedded in `taskListOptions.createWorkflow`.

Replace `taskListOptions.createWorkflow` with the shared launcher. In the homepage `[data-method]` handler, call it for only `suite` and `single`:

```js
if (method === "suite" || method === "single") {
  notice.classList.remove("show");
  void launchGenerationWorkflow(method).catch((error) => {
    notice.textContent = error.message || "新建任务失败，请重试。";
    notice.classList.add("show");
  });
  return;
}
```

Keep product-library, SKU-image and precision branches unchanged.

- [ ] **Step 3: Run GREEN and focused regressions**

```powershell
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:single-prompt-draft
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:sku-image-ui
npm.cmd run verify:precision-ui
npm.cmd run encoding:check
```

Expected: every command exits `0`; the multi-task verifier still passes all stale activation, cross-workspace generation and session-switch cases.

- [ ] **Step 4: Commit production change**

```powershell
git add app.js
git commit -m "fix: activate suite and single homepage drafts"
```

---

### Task 3: Integrated Verification and Handoff

**Files:**
- Candidate changes relative to `bfd3af5`: `app.js`, `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: suite-slot autosave candidate plus entry activation commits.
- Produces: reviewed exact SHA ready for release authorization.

- [ ] **Step 1: Run complete automated verification**

Inject only the existing local test variables `DATABASE_URL`, `VISUAL_PILOT_APPROVAL_SECRET` and `VISUAL_PILOT_APPROVAL_KEY_ID`, then run:

```powershell
npm.cmd run verify
```

Expected: exit `0`, including suite Prompt, single generation, multi-task workspace, SKU and precision checks.

- [ ] **Step 2: Audit exact candidate scope**

```powershell
git diff --check bfd3af5..HEAD
git diff --stat bfd3af5..HEAD
git status --porcelain=v1 --untracked-files=all
git rev-parse 'HEAD^{commit}'
```

Expected: clean status; only entry production/test changes beyond the autosave candidate.

- [ ] **Step 3: Browser smoke without paid generation**

With an authenticated test user:

```text
homepage -> AI 生成套图 -> suite draft appears in sidebar
delete slot 6 -> count becomes 5 -> wait 500 ms -> reload -> count remains 5
homepage -> 单张制图 -> single draft appears in sidebar
fill from product card -> draft remains active and visible
```

Do not submit a paid generation request without separate authorization.

- [ ] **Step 4: Request release direction**

Report the exact SHA and evidence. Do not push, deploy, change production state or call paid Providers without explicit authorization.
