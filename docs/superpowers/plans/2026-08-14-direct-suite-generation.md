# Direct Suite Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the manual “确认方案” action so “生成整套并进入成片” saves edits, confirms the plan, and starts the suite in one click.

**Architecture:** Keep the backend `confirmed` state and all existing APIs. Move the existing client-side save-and-confirm sequence into the suite-generation action, reveal the suite action as soon as Prompt planning completes, and leave per-item generation gating unchanged.

**Tech Stack:** Browser JavaScript, static HTML, Node.js verification scripts.

## Global Constraints

- Remove only the suite workflow's standalone “确认方案” button and explanatory bar.
- Keep the per-card “生成此图” display, enabled condition, and request path unchanged.
- Reuse the existing Prompt PATCH, plan confirmation, suite generation, and result navigation APIs.
- Preserve backend confirmation locking and audit behavior.
- Do not modify unrelated homepage copy, workspaces, or generation modes.

---

### Task 1: Direct suite generation flow

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `index.html:329-330`
- Modify: `promptOptimizationWorkspace.js:60-75, 262-270, 549-575, 632-750, 865-875`

**Interfaces:**
- Consumes: existing `savePromptCard(card)`, `POST /api/prompt-optimizations/:id/confirm`, and `POST /api/prompt-optimizations/:id/generate-suite`.
- Produces: `generatePromptSuite()` that saves dirty Prompt cards, confirms an unconfirmed plan, then starts suite generation.

- [ ] **Step 1: Write the failing UI contract checks**

Add assertions to `server/scripts/verifyPromptOptimizationUi.js` that catch these regressions:

```js
expect(!html.includes('id="temuConfirmPlan"'), "Workspace removes the standalone plan confirmation action");
expect(!html.includes('id="temuConfirmBar"'), "Workspace removes the standalone plan confirmation bar");

const planningSuccessSection = workspace.slice(
  workspace.indexOf("async function approvePromptAnalysis"),
  workspace.indexOf("async function createPromptOptimizationPlan")
);
expect(planningSuccessSection.includes('document.querySelector("#temuGenerateBar").hidden = false'), "Planned Prompts immediately expose suite generation");
expect(planningSuccessSection.includes("待生成"), "Planned Prompts use a generation-ready state");

const directSuiteSection = workspace.slice(
  workspace.indexOf("async function generatePromptSuite"),
  workspace.indexOf("function renderVerificationReport")
);
const savePosition = directSuiteSection.indexOf("await savePromptCard(card)");
const confirmPosition = directSuiteSection.indexOf("/confirm");
const generatePosition = directSuiteSection.indexOf("/generate-suite");
expect(savePosition >= 0 && savePosition < confirmPosition, "Suite generation saves dirty Prompt cards before confirmation");
expect(confirmPosition >= 0 && confirmPosition < generatePosition, "Suite generation confirms the plan before starting jobs");
expect(workspace.includes('state.plan?.status === "confirmed" ? "" : "disabled"'), "Per-item generation keeps its confirmation gate");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: FAIL at “Workspace removes the standalone plan confirmation action”.

- [ ] **Step 3: Remove the standalone confirmation UI**

In `index.html`, delete the complete `#temuConfirmBar` element and retain `#temuGenerateBar` unchanged.

In `promptOptimizationWorkspace.js`:

```js
const readOnlyControlIds = [
  "temuCreatePlan", "temuApproveAnalysis", "temuGenerateSuite",
  "temuAddSuiteSlot", "temuStandardFiles", "temuStyleReferenceFiles"
];
```

Remove all `#temuConfirmBar` reads, remove the `confirmCurrentPlan()` function, and remove the `#temuConfirmPlan` click binding.

- [ ] **Step 4: Reveal suite generation after planning**

In the success branch of `approvePromptAnalysis()`, use:

```js
document.querySelector("#temuGenerateBar").hidden = false;
document.querySelector("#temuPlanState").textContent = `待生成 · ${state.items.length} 张`;
```

Keep `#temuGenerateBar` hidden when the plan is invalidated or when a new analysis is awaiting review.

- [ ] **Step 5: Fold save and confirmation into suite generation**

At the start of the `try` block in `generatePromptSuite()`, before the existing `/generate-suite` request, add:

```js
for (const card of document.querySelectorAll("[data-temu-item-id]")) {
  const item = state.items.find((candidate) => candidate.id === card.dataset.temuItemId);
  const prompt = card.querySelector("[data-temu-prompt]").value.trim();
  const englishAdCopy = card.querySelector("[data-temu-english-copy]").value.trim();
  if (prompt !== item.chinesePrompt || englishAdCopy !== item.englishAdCopy) {
    const saved = await savePromptCard(card);
    if (!saved) throw new Error("存在未保存成功的 Prompt，请修正后再生成。");
  }
}
if (state.plan.status !== "confirmed") {
  const confirmed = await apiRequest(`/api/prompt-optimizations/${state.plan.id}/confirm`, { method: "POST", body: {} });
  state.plan = confirmed.plan;
  document.querySelector("#temuPlanState").textContent = `已确认 · ${state.items.length} 张`;
  document.querySelectorAll("[data-temu-generate]").forEach((action) => { action.disabled = false; });
  document.querySelectorAll("[data-temu-save]").forEach((action) => { action.disabled = true; });
}
```

Set the initial progress copy to “正在保存 Prompt 并启动整套生成…”. Keep the existing job request, queued-state handoff, result-stage navigation, error display, and button restoration.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run:

```powershell
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:workspace-ui
```

Expected: both commands exit 0.

- [ ] **Step 7: Commit the behavior change**

```powershell
git add -- index.html promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: generate suites without manual confirmation"
```

---

### Task 2: Prompt workflow regression verification

**Files:**
- Verify only; no production files should change.

**Interfaces:**
- Consumes: the direct suite-generation flow from Task 1.
- Produces: fresh evidence that Prompt planning, confirmation, and suite job creation still satisfy service and HTTP contracts.

- [ ] **Step 1: Run the targeted Prompt workflow suite**

Run:

```powershell
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-suite-generation
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:workspace-ui
```

Expected: all four commands exit 0 with no assertion failures.

- [ ] **Step 2: Inspect the final diff**

Run:

```powershell
git diff --check HEAD~1..HEAD
git status --short
```

Expected: no whitespace errors; pre-existing unrelated untracked files remain untouched.
