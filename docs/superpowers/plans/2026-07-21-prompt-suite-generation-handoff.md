# Prompt Suite Generation Handoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route Prompt draft suites to the preview image model, retry persisted failed slots, and open successful Prompt results in the existing suite canvas.

**Architecture:** A shared image-role resolver selects preview/final models for Gemini-family providers. The backend exposes a persisted Prompt-suite projection in task detail, and the frontend converts that projection into the existing `renderSuiteJob` shape before navigating through a narrow global bridge.

**Tech Stack:** Node.js CommonJS services, Express APIs, browser JavaScript, existing script-based verification harness.

## Global Constraints

- Keep six independent Generation Jobs and their existing idempotency records.
- Authentication and permission failures are never retried inside a single Provider request.
- At least one successful image triggers canvas navigation; zero successes remains in the Prompt workspace.
- No paid Provider call is part of implementation verification without separate approval.

---

### Task 1: Preview/final model routing

**Files:**
- Create: `server/providers/imageRoleModel.js`
- Modify: `server/providers/geminiProvider.js`
- Modify: `server/providers/apimartProvider.js`
- Test: `server/scripts/verifyRuntimeConfig.js`
- Test: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Produces: `resolveImageRoleModel(input, env, fallback)` returning an explicit, preview, or final model string.
- Consumes: `input.modelConfig.model`, `input.modelConfig.quality`, `PREVIEW_IMAGE_MODEL`, `FINAL_IMAGE_MODEL`.

- [ ] Add failing assertions that APIMart draft requests use `PREVIEW_IMAGE_MODEL`, final requests use `FINAL_IMAGE_MODEL`, and explicit model values win.
- [ ] Run `npm run verify:providers` and confirm the draft-model assertion fails with `gemini-3-pro-image`.
- [ ] Implement `resolveImageRoleModel` and use it from both Gemini and APIMart providers.
- [ ] Run `npm run verify:providers` and `npm run verify:config`; expect both commands to exit 0.

### Task 2: Retry persisted failed Prompt slots

**Files:**
- Modify: `server/services/promptSuiteGenerationService.js`
- Test: `server/scripts/verifyPromptSuiteGeneration.js`

**Interfaces:**
- Consumes: latest Generation Job status for each `promptOptimizationItemId`.
- Produces: a new attempt when the latest job is `failed`; returns the existing job while it is queued/running/succeeded.

- [ ] Add a failing test that marks a suite slot Job failed and calls `startPromptSuiteGeneration` again.
- [ ] Run `npm run verify:prompt-suite-generation`; expect the new-attempt assertion to fail because the old idempotent Job is returned.
- [ ] Pass `regenerate: true` only for explicitly requested slots or latest failed slots.
- [ ] Run `npm run verify:prompt-suite-generation`; expect all cases to pass.

### Task 3: Persisted suite projection and automatic canvas handoff

**Files:**
- Create: `server/services/promptSuiteTaskView.js`
- Modify: `server/services/taskService.js`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Test: `server/scripts/verifyPromptSuiteGeneration.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`
- Test: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Produces: `buildPromptSuiteTaskView({ jobs, items, versions }) -> { entries } | null`.
- Produces: `window.FrameSuiteWorkspace.openTask(taskId)`.
- Consumes: task detail `promptSuite.entries`, each containing slot identity, latest Job ID, underlying slot status, and result Version ID.

- [ ] Add failing service assertions for latest Job selection, slot ordering, failure retention, and version mapping.
- [ ] Add failing UI assertions for the global bridge, Prompt success-count gate, and Prompt-suite rendering path.
- [ ] Run the three target verification scripts and confirm the new assertions fail for missing behavior.
- [ ] Implement the backend projection and include it in `getTaskDetail`.
- [ ] Implement `renderPromptSuiteTask`, expose `FrameSuiteWorkspace.openTask`, and call it only when generation produced at least one version.
- [ ] Make failed Prompt cards display the persisted Provider error message.
- [ ] Run `npm run verify:prompt-suite-generation`, `npm run verify:prompt-optimization-ui`, and `npm run verify:generation-ui`; expect all to exit 0.

### Task 4: Regression gate

**Files:**
- Verify only.

- [ ] Run `npm run verify:providers`, `npm run verify:config`, `npm run verify:generation-state`, `npm run verify:async-generation`, `npm run verify:prompt-suite-generation`, `npm run verify:prompt-optimization`, `npm run verify:prompt-optimization-ui`, and `npm run verify:generation-ui`.
- [ ] Run `git diff --check`; expect no whitespace errors.
- [ ] Report the pre-existing full-suite encoding blocker for `.tmp_docx` separately from business-test results.
- [ ] Do not run a paid image smoke test until the user separately authorizes one low-cost image request.
