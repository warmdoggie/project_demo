# Suite Slot Autosave Hotfix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist suite-slot additions and removals by routing those two click actions through the existing draft autosave scheduler.

**Architecture:** Add one pure click-handler factory in `app.js`, export it for tests, and register it at `document`. The existing suite container mutates its DOM/state before bubbling reaches `document`; the existing delayed autosave then captures the updated draft without duplicating persistence logic.

**Tech Stack:** Browser JavaScript, CommonJS verification scripts, existing IndexedDB draft store and 300ms autosave controller.

## Global Constraints

- Immutable deployed base: `949416df4a943c31bf4414861d80e7484500d7a0`.
- Create a new isolated branch from the deployed base, not current local `main`.
- Production changes are limited to `app.js`; tests are limited to `server/scripts/verifyMultiTaskWorkspaceUi.js`.
- Match only `#temuAddSuiteSlot` and `[data-suite-slot-remove]`.
- Reuse `scheduleActiveGenerationDraftAutosave`; do not duplicate capture/write/debounce logic.
- Do not change Prompt/model behavior, slot algorithms, authorization, database, OSS, dependencies, GitLab, Mihomo, DNS, or listeners.
- New SHA requires fresh push, snapshot-install, release, and backup authorizations.

---

### Task 1: Add the Failing Autosave Click Contract

**Files:**
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Do not modify production code

**Interfaces:**
- Consumes: planned `createSuiteSlotAutosaveClickHandler(schedule): (event) => boolean` export from `app.js`.
- Produces: failing tests for add, remove, unrelated and malformed targets.

- [ ] **Step 1: Create the isolated worktree**

Invoke `using-git-worktrees`. Create `codex/hotfix-suite-slot-autosave` from `949416df4a943c31bf4414861d80e7484500d7a0`, install dependencies, require a clean status, then run:

```powershell
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
```

- [ ] **Step 2: Import and test the planned handler**

Add `createSuiteSlotAutosaveClickHandler` to the existing `require("../../app")` destructuring and add:

```js
let suiteSlotAutosaveSchedules = 0;
const scheduleSuiteSlotAutosave = createSuiteSlotAutosaveClickHandler(() => {
  suiteSlotAutosaveSchedules += 1;
});
const mutationSelector = "#temuAddSuiteSlot, [data-suite-slot-remove]";
const mutationTarget = { closest: (selector) => selector === mutationSelector ? {} : null };
const unrelatedTarget = { closest: () => null };

assert.equal(scheduleSuiteSlotAutosave({ target: mutationTarget }), true);
assert.equal(scheduleSuiteSlotAutosave({ target: mutationTarget }), true);
assert.equal(scheduleSuiteSlotAutosave({ target: unrelatedTarget }), false);
assert.equal(scheduleSuiteSlotAutosave({ target: {} }), false);
assert.equal(suiteSlotAutosaveSchedules, 2, "Only add/remove slot clicks schedule draft autosave once each");
```

- [ ] **Step 3: Run RED**

```powershell
npm.cmd run verify:multi-task-workspace-ui
```

Expected: nonzero exit because `createSuiteSlotAutosaveClickHandler` is not a function. Any other failure is not valid RED.

- [ ] **Step 4: Commit tests only**

```powershell
git add server/scripts/verifyMultiTaskWorkspaceUi.js
git commit -m "test: cover suite slot autosave clicks"
```

---

### Task 2: Implement and Verify the Autosave Wiring

**Files:**
- Modify: `app.js`
- Test: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Produces: `createSuiteSlotAutosaveClickHandler(schedule)` and one document click listener.

- [ ] **Step 1: Add the pure handler factory**

Place near `createDraftAutosaveController`:

```js
function createSuiteSlotAutosaveClickHandler(schedule = () => {}) {
  return (event) => {
    if (!event?.target?.closest?.("#temuAddSuiteSlot, [data-suite-slot-remove]")) return false;
    schedule();
    return true;
  };
}
```

- [ ] **Step 2: Export and register it**

Add the function to the CommonJS export list. After the existing document `input/change` autosave listeners, register:

```js
document.addEventListener(
  "click",
  createSuiteSlotAutosaveClickHandler(scheduleActiveGenerationDraftAutosave)
);
```

- [ ] **Step 3: Run GREEN and focused regressions**

```powershell
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:workspace-coordinator
npm.cmd run verify:production-artifacts
npm.cmd run encoding:check
```

Expected: all exit `0` with no new warnings/errors.

- [ ] **Step 4: Commit production code**

```powershell
git add app.js
git commit -m "fix: autosave suite slot mutations"
```

---

### Task 3: Freeze, Release and Verify the New Candidate

**Files:**
- Candidate changes remain only `app.js` and `server/scripts/verifyMultiTaskWorkspaceUi.js`
- Evidence updates occur on current `main` after acceptance, not in the minimal hotfix branch

**Interfaces:**
- Consumes: exact clean candidate from Tasks 1–2.
- Produces: released exact SHA and browser proof of persistent add/remove behavior.

- [ ] **Step 1: Audit and freshly verify the candidate**

```powershell
git diff --check 949416df4a943c31bf4414861d80e7484500d7a0..HEAD
git diff --stat 949416df4a943c31bf4414861d80e7484500d7a0..HEAD
git status --porcelain=v1 --untracked-files=all
git rev-parse 'HEAD^{commit}'
```

Re-run every command from Task 2 Step 3 before requesting authorization.

- [ ] **Step 2: Obtain fresh exact-SHA gates**

Request push authorization for remote `gitlab`, branch `codex/hotfix-suite-slot-autosave`, and exact base-to-candidate range. Separately request snapshot install, production release and private OSS `PutObject` backup authorization for the new SHA.

- [ ] **Step 3: Push and release through the fixed launcher**

Use the approved Workbench and command-scoped credential path. Fetch/detach exact clean SHA, install its snapshot, then run fixed-launcher release. Do not modify release state manually or alter unrelated services.

- [ ] **Step 4: Verify production and browser persistence**

Require release state, OCI labels, public health, fixed-launcher health and credential cleanup to match the candidate. In the original editable EYEBROW draft:

```text
delete slot 6 -> immediate count 5
wait at least 500 ms
refresh and reopen same draft -> count remains 5
add a slot -> immediate count 6
wait at least 500 ms
refresh and reopen same draft -> count remains 6
```

Do not trigger another paid model request as part of this autosave acceptance.
