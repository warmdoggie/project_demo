# TEMU Workspace Wheel Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route vertical wheel input over the fixed TEMU result pane to the left internal scroll column while preserving normal page scrolling at the column's boundaries.

**Architecture:** Add one small, deterministic wheel-routing function to `promptOptimizationWorkspace.js` and install it on the unified workspace with a non-passive listener. The router leaves events inside the left column alone, consumes outside vertical input only when the column can move, and otherwise allows the event to bubble to the page.

**Tech Stack:** Browser DOM APIs, CommonJS verification scripts, Node.js `assert/strict`.

## Global Constraints

- Preserve `.temu-stage-column` as the internal vertical scroll container.
- Preserve `.temu-suite-results` as a fixed, non-scrolling pane.
- Do not change CSS height, overflow, responsive breakpoints, or unrelated workspaces.
- Do not add dependencies.
- Horizontal-only wheel input must remain untouched.
- At the internal column's top and bottom boundaries, outer page scrolling must remain available.

---

### Task 1: Route result-pane wheel input to the internal column

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `promptOptimizationWorkspace.js:1-40,43-50,844-883`

**Interfaces:**
- Consumes: a wheel-like event with `deltaX`, `deltaY`, `target`, and `preventDefault()`; a scroll column with `scrollTop`, `scrollHeight`, `clientHeight`, and `contains(target)`.
- Produces: `routePromptWorkspaceWheel(event, scrollColumn): boolean`, returning `true` only when it changes `scrollColumn.scrollTop` and prevents the event's default page scroll.

- [ ] **Step 1: Write the failing router behavior test**

Update the CommonJS import and add focused assertions near the start of `server/scripts/verifyPromptOptimizationUi.js`:

```js
const {
  createPromptOptimizationWorkspaceState,
  routePromptWorkspaceWheel
} = require("../../promptOptimizationWorkspace");

function wheelEvent({ deltaX = 0, deltaY, insideColumn = false }) {
  return {
    deltaX,
    deltaY,
    defaultPrevented: false,
    target: { insideColumn },
    preventDefault() { this.defaultPrevented = true; }
  };
}

const scrollColumn = {
  scrollTop: 120,
  scrollHeight: 1000,
  clientHeight: 400,
  contains(target) { return target.insideColumn; }
};

const rightPaneUp = wheelEvent({ deltaY: -80 });
assert.equal(routePromptWorkspaceWheel(rightPaneUp, scrollColumn), true);
assert.equal(scrollColumn.scrollTop, 40);
assert.equal(rightPaneUp.defaultPrevented, true);

const insideColumn = wheelEvent({ deltaY: 80, insideColumn: true });
assert.equal(routePromptWorkspaceWheel(insideColumn, scrollColumn), false);
assert.equal(scrollColumn.scrollTop, 40);
assert.equal(insideColumn.defaultPrevented, false);

const horizontal = wheelEvent({ deltaX: 80, deltaY: 0 });
assert.equal(routePromptWorkspaceWheel(horizontal, scrollColumn), false);
assert.equal(horizontal.defaultPrevented, false);

scrollColumn.scrollTop = 0;
const atTop = wheelEvent({ deltaY: -80 });
assert.equal(routePromptWorkspaceWheel(atTop, scrollColumn), false);
assert.equal(atTop.defaultPrevented, false);

scrollColumn.scrollTop = 600;
const atBottom = wheelEvent({ deltaY: 80 });
assert.equal(routePromptWorkspaceWheel(atBottom, scrollColumn), false);
assert.equal(atBottom.defaultPrevented, false);
```

Also assert that the browser module installs a non-passive wheel listener:

```js
expect(workspace.includes('addEventListener("wheel", handleWorkspaceWheel, { passive: false })'), "Unified workspace installs non-passive wheel routing");
```

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: FAIL because `routePromptWorkspaceWheel` is not exported or defined.

- [ ] **Step 3: Implement the minimal wheel router**

Add this function above the CommonJS export in `promptOptimizationWorkspace.js` and export it alongside the existing state factory:

```js
function routePromptWorkspaceWheel(event, scrollColumn) {
  if (!event || !scrollColumn || !Number.isFinite(event.deltaY) || event.deltaY === 0) return false;
  if (scrollColumn.contains(event.target)) return false;

  const currentScrollTop = scrollColumn.scrollTop;
  const maxScrollTop = Math.max(0, scrollColumn.scrollHeight - scrollColumn.clientHeight);
  const nextScrollTop = Math.min(maxScrollTop, Math.max(0, currentScrollTop + event.deltaY));
  if (nextScrollTop === currentScrollTop) return false;

  scrollColumn.scrollTop = nextScrollTop;
  event.preventDefault();
  return true;
}

if (typeof module === "object" && module.exports) {
  module.exports = { createPromptOptimizationWorkspaceState, routePromptWorkspaceWheel };
}
```

Inside `mount`, resolve the two existing elements and install the handler once with the workspace's other event bindings:

```js
  const unifiedWorkspace = root.querySelector(".temu-unified-workspace");
  const workspaceScrollColumn = root.querySelector(".temu-stage-column");

  function handleWorkspaceWheel(event) {
    routePromptWorkspaceWheel(event, workspaceScrollColumn);
  }

  unifiedWorkspace?.addEventListener("wheel", handleWorkspaceWheel, { passive: false });
```

- [ ] **Step 4: Run focused and adjacent verification and confirm GREEN**

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: PASS with the existing prompt UI case summary.

Run: `npm.cmd run verify:ui-v2`

Expected: PASS, proving the shared page layout and other workspace scroll policies remain intact.

- [ ] **Step 5: Verify the browser interaction**

Start or reuse the local server at `http://localhost:3000`. In an authenticated TEMU workspace with overflowing left content:

1. Place the pointer over the right result pane and scroll upward; confirm `.temu-stage-column.scrollTop` decreases.
2. Scroll downward over the right result pane; confirm `.temu-stage-column.scrollTop` increases.
3. Set the column to its top and scroll upward; confirm the page can scroll instead and the event is not trapped.
4. Set the column to its bottom and scroll downward; confirm the page can scroll instead and the event is not trapped.
5. Scroll directly over the left column; confirm native internal scrolling remains unchanged.

- [ ] **Step 6: Inspect the surgical diff**

Run: `git diff --check && git diff -- server/scripts/verifyPromptOptimizationUi.js promptOptimizationWorkspace.js`

Expected: no whitespace errors; only the focused regression assertions, pure router, export update, and event binding are present.

- [ ] **Step 7: Commit the implementation**

```bash
git add server/scripts/verifyPromptOptimizationUi.js promptOptimizationWorkspace.js
git commit -m "fix: route TEMU workspace wheel input"
```
