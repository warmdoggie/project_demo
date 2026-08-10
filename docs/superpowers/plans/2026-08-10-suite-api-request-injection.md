# Suite Prompt Request Injection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make prompt-suite plan creation use the authenticated request client through explicit dependency injection so `apiRequest is not defined` cannot occur.

**Architecture:** `promptOptimizationWorkspace.js` becomes a mountable browser component that accepts `{ request }`; `index.html` loads its definition before `app.js`; `app.js` mounts it with `apiRequest` after application initialization. A VM behavior test executes the real workspace without a global `apiRequest` binding and proves the injected request reaches the plan-creation orchestration boundary.

**Tech Stack:** Browser JavaScript, Node.js `vm`, existing repository verification scripts.

## Global Constraints

- Do not expose `apiRequest` as a new global.
- Do not change HTTP endpoints, request payloads, providers, models, production configuration, or generated-image behavior.
- Do not push or deploy without the separate exact-SHA authorization gates.

---

### Task 1: Reproduce and fix the missing request dependency

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyWorkspaceIsolationUi.js`
- Modify: `server/scripts/verifyGeneratedObjectPersistence.js` (keep the pre-existing downloader fixture offline under the npm Undici transport baseline)
- Modify: `server/scripts/verifyPrecisionHttp.js` and `server/scripts/verifyPrecisionRegionSelectionHttp.js` (make pre-existing HTTP fixtures self-contained and non-credentialed)
- Modify: `promptOptimizationWorkspace.js`
- Modify: `index.html`
- Modify: `app.js`

**Interfaces:**
- Consumes: `window.FramePromptOptimizationWorkspace.mount({ request })`, where `request(path, options)` returns the standard API payload promise.
- Produces: `window.TemuPromptOptimization` with the existing public methods after a successful mount.

- [x] **Step 1: Write the failing behavior test**

Add a VM harness to `server/scripts/verifyPromptOptimizationUi.js` that evaluates the real workspace with a generic fake DOM and no `apiRequest` global. Inject `injectedRequest` through `FramePromptOptimizationWorkspace.mount({ request: injectedRequest })`, call `TemuPromptOptimization.createPromptOptimizationPlan()`, and assert that the product-card orchestration seam receives the exact injected function as its `apiRequest` option.

- [x] **Step 2: Run the test to verify RED**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: non-zero exit because `FramePromptOptimizationWorkspace.mount` does not exist in the production code.

- [x] **Step 3: Implement the minimal component boundary**

Change the workspace wrapper to:

```js
(function definePromptOptimizationWorkspace(global) {
  function mount({ request } = {}) {
    if (typeof request !== "function") throw new TypeError("Prompt optimization request is required");
    const root = document.querySelector("#promptOptimizationView");
    if (!root) return null;
    const apiRequest = request;
    // Existing workspace body remains unchanged.
    global.TemuPromptOptimization = { /* existing public API */ };
    return global.TemuPromptOptimization;
  }

  global.FramePromptOptimizationWorkspace = { mount };
}(window));
```

Load `promptOptimizationWorkspace.js` immediately before `app.js` in `index.html`, then mount beside the existing SKU workspace mount:

```js
window.FramePromptOptimizationWorkspace?.mount({ request: apiRequest });
```

- [x] **Step 4: Run focused GREEN verification**

Run:

```powershell
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:product-card-ui
npm.cmd run verify:generation-ui
npm.cmd run encoding:check
```

Expected: every command exits zero.

- [x] **Step 5: Run the complete verifier and inspect the diff**

Run: `npm.cmd run verify`

Expected: exit zero with no failed verifier. Then run `git diff --check` and inspect `git diff --stat` to confirm only the four implementation/test files and this approved documentation changed.

- [x] **Step 6: Commit the verified implementation**

```powershell
git add -- app.js index.html promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: inject prompt workspace request client"
```
