# Prompt Generation Pending Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore immediate, local pending feedback for “确认并生成 Prompt” and “生成整套并进入成片”.

**Architecture:** Keep the existing task-owned `activity` state and background-operation isolation. Extend the single activity-to-DOM rendering seam so each button and its adjacent status element derive their text, tone, and disabled state from the active workspace snapshot.

**Tech Stack:** Browser JavaScript, Node.js `assert`, VM-based DOM behavior harness, npm scripts.

## Global Constraints

- Do not change server APIs, generation sequencing, workspace isolation, or page structure.
- Pending feedback must render from the active workspace snapshot only.
- Preserve unrelated user changes already present in the worktree.

---

### Task 1: Restore local pending feedback

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `promptOptimizationWorkspace.js:160-168`

**Interfaces:**
- Consumes: `state.activity.approving`, `state.activity.generating`, `state.activity.message`, and `state.activity.tone` from the active suite-workspace snapshot.
- Produces: `applyActivityState()` rendering the two action buttons plus `#temuAnalysisActionStatus` and `#temuSuiteProgress` without changing the operation handlers.

- [ ] **Step 1: Add behavior tests for both pending operations**

Add two async cases to `server/scripts/verifyPromptOptimizationUi.js`. Each case must hold the relevant request with `deferred()`, start the public workspace action, and assert before resolving the request:

```js
assert.equal(harness.byId("temuApproveAnalysis").disabled, true);
assert.equal(harness.byId("temuApproveAnalysis").textContent, "正在生成 Prompt…");
assert.match(harness.byId("temuAnalysisActionStatus").textContent, /正在规划套图差异/);
assert.equal(harness.byId("temuAnalysisActionStatus").dataset.tone, "working");

assert.equal(harness.byId("temuGenerateSuite").disabled, true);
assert.equal(harness.byId("temuGenerateSuite").textContent, "正在启动整套生成…");
assert.equal(harness.byId("temuSuiteProgress").textContent, "正在保存 Prompt 并启动整套生成…");
assert.equal(harness.byId("temuSuiteProgress").dataset.tone, "working");
```

After rejecting each deferred request, assert that the default button label and enabled state return and that the adjacent status element contains the specific error. Register both cases in the existing `tests` array.

- [ ] **Step 2: Run the focused verifier and confirm RED**

Run:

```powershell
npm run verify:prompt-optimization-ui
```

Expected: FAIL on the first pending button-label or adjacent-status assertion, proving the current rendering omission.

- [ ] **Step 3: Implement the minimal activity-to-DOM mapping**

Extend `applyActivityState()` in `promptOptimizationWorkspace.js` using the existing controls:

```js
const analysisStatus = document.querySelector("#temuAnalysisActionStatus");
const suiteProgress = document.querySelector("#temuSuiteProgress");
const showingAnalysis = Boolean(state.plan) && state.items.length === 0;
const showingPrompts = state.items.length > 0;

approveButton.textContent = state.activity.approving ? "正在生成 Prompt…" : "确认并生成 Prompt";
generateSuiteButton.textContent = state.activity.generating ? "正在启动整套生成…" : "生成整套并进入成片";

if (analysisStatus && showingAnalysis) {
  analysisStatus.textContent = state.activity.message || "";
  analysisStatus.dataset.tone = state.activity.tone || "";
}
if (suiteProgress && showingPrompts) {
  suiteProgress.textContent = state.activity.message || `${state.items.length} 个图位将分别生成。`;
  suiteProgress.dataset.tone = state.activity.tone || "";
}
```

Keep the current disabled-state assignments. Do not add local mutable flags or write directly from async handlers.

- [ ] **Step 4: Run focused and isolation verifiers and confirm GREEN**

Run:

```powershell
npm run verify:prompt-optimization-ui
npm run verify:workspace-ui
npm run verify:multi-task-workspace-ui
npm run encoding:check
```

Expected: all commands exit 0 with no failed assertions or encoding errors.

- [ ] **Step 5: Inspect the surgical diff**

Run:

```powershell
git diff --check
git diff -- promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
```

Expected: only the activity-rendering seam and its regression tests change; no unrelated formatting or refactoring appears.

- [ ] **Step 6: Commit the fix**

```powershell
git add -- promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: restore prompt generation pending feedback"
```
