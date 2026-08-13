# Wide Delete Dialog Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Apply the approved 440px delete-dialog width and polished cancel/destructive button styling without changing behavior.

**Architecture:** Keep the current dialog markup and deletion controller unchanged. Extend the existing headless-browser visual fixture with desktop and narrow viewport assertions, then make the smallest scoped CSS changes in `styles.css`.

**Tech Stack:** CSS, Node.js, headless Edge/Chrome visual verification.

## Global Constraints

- Desktop dialog width is 440px with 20px radius and 26px padding.
- Both actions are 40px high with 12px radius and 12px spacing.
- Cancel uses a soft translucent neutral surface; delete uses a filled coral surface with white text and a soft shadow.
- Keyboard focus uses a 3px soft ring with a 2px offset instead of the native black outline.
- At widths below 520px, actions share equal columns and remain inside the dialog.
- Do not change deletion APIs, permissions, confirmation behavior, disabled state, or failure feedback.

---

### Task 1: Wide dialog and polished actions

**Files:**
- Modify: `server/scripts/verifySidebarTaskVisual.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: existing `.generation-task-delete-dialog`, `.generation-task-delete-actions`, `[data-cancel-task-delete]`, and `[data-confirm-task-delete]` markup.
- Produces: the same interaction hooks with updated responsive visual behavior.

- [ ] **Step 1: Update the visual assertions first**

Change the expected dialog width to `440px`, radius to `20px`, and assert literal computed values for 26px padding, 40px button height, 12px button radius and gap, distinct cancel/delete backgrounds, white delete text, non-`none` delete shadow, and a 3px focus outline with 2px offset. Add a narrow 480px fixture run that asserts equal action widths and no viewport overflow.

- [ ] **Step 2: Run the visual verification and confirm RED**

Run: `npm.cmd run verify:sidebar-task-visual`

Expected: FAIL because current production CSS still reports 360px width, 18px radius, 22px padding, 36px actions, and browser-default cancel/focus styling.

- [ ] **Step 3: Implement the minimal scoped CSS**

Update only the `.generation-task-delete-dialog` and `.generation-task-delete-actions` rules, including explicit cancel/destructive styles, hover states, focus-visible ring, and the `@media (max-width: 520px)` equal-column layout.

- [ ] **Step 4: Run focused verification and confirm GREEN**

Run: `npm.cmd run verify:sidebar-task-visual && npm.cmd run verify:multi-task-workspace-ui && npm.cmd run encoding:check`

Expected: all commands exit 0; visual properties match and deletion behavior remains unchanged.

- [ ] **Step 5: Check and review the diff**

Run: `git diff --check && git diff -- styles.css server/scripts/verifySidebarTaskVisual.js`

Expected: no whitespace errors and no changes outside the shared dialog styles or their visual verification.
