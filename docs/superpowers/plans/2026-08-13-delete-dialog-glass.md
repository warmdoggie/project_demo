# Glass Delete Dialog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shared task-delete confirmation dialog with the approved compact glass design without changing deletion behavior.

**Architecture:** Keep the existing native `dialog`, delegated click handling, and API flow. Add only semantic presentation elements in `index.html`, update the scoped dialog CSS in `styles.css`, and extend the existing headless-browser visual verification to assert observable layout and contrast properties.

**Tech Stack:** HTML, CSS, Node.js, headless Edge/Chrome verification script.

## Global Constraints

- Preserve the existing deletion API, permission checks, cancel behavior, pending state, and failure feedback.
- Use the approved B direction: high-opacity glass surface, soft backdrop, dedicated task-name surface, compact right-aligned actions.
- Support day and dark themes without horizontal overflow.
- Touch only the shared task-delete dialog and its verification.

---

### Task 1: Glass delete dialog

**Files:**
- Modify: `server/scripts/verifySidebarTaskVisual.js`
- Modify: `index.html`
- Modify: `styles.css`

**Interfaces:**
- Consumes: existing `#generationTaskDeleteDialog`, `[data-task-delete-name]`, `[data-cancel-task-delete]`, `[data-confirm-task-delete]`, and `[data-task-delete-feedback]` hooks.
- Produces: the same hooks and native-dialog behavior with the approved presentation.

- [ ] **Step 1: Extend the visual fixture with the real dialog markup and failing assertions**

Add the shared dialog markup to the fixture, call `showModal()`, and assert literal consumer-visible properties: width `360px`, radius `18px`, a non-transparent surface, right-aligned actions, no horizontal overflow at desktop and narrow widths, and a filled danger action distinct from cancel.

- [ ] **Step 2: Run the visual verification and confirm RED**

Run: `npm run verify:sidebar-task-visual`

Expected: FAIL because the current dialog radius/background/action styling does not match the approved glass design.

- [ ] **Step 3: Implement the minimal approved markup and CSS**

In `index.html`, add a decorative trash icon/title wrapper, keep the task name hook, move the explanatory sentence after it, and rename the destructive action to `删除任务`. In `styles.css`, scope the glass surface, backdrop, task-name panel, action buttons, feedback, dark theme, and narrow-screen behavior under `.generation-task-delete-dialog`.

- [ ] **Step 4: Run focused verification and confirm GREEN**

Run: `npm run verify:sidebar-task-visual && npm run verify:multi-task-workspace-ui`

Expected: both commands exit 0; visual properties match and deletion interaction behavior remains intact.

- [ ] **Step 5: Run encoding and diff checks**

Run: `npm run encoding:check && git diff --check`

Expected: both commands exit 0 with no malformed encoding or whitespace errors.

- [ ] **Step 6: Review the final diff**

Run: `git diff -- index.html styles.css server/scripts/verifySidebarTaskVisual.js`

Expected: every changed line traces to the shared delete dialog or its verification; no deletion logic, permission logic, or unrelated styles change.
