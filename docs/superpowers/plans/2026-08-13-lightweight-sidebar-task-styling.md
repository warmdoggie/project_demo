# Lightweight Sidebar Task Styling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle sidebar task rows as compact, single-layer list items without changing any task behavior.

**Architecture:** Keep the existing task DOM and controller unchanged. Add explicit component-scoped resets and typography rules in `styles.css` so the inner open-task button cannot inherit browser or global button chrome, then verify the exact computed style in a browser-sized fixture and run the existing workspace regressions.

**Tech Stack:** CSS, browser-native DOM, existing Node.js verification scripts, in-app browser visual inspection.

## Global Constraints

- Do not change task grouping, opening, deletion, folding, polling, permission, unread, or “view all” behavior.
- Task title: 13px, weight 500, one line with ellipsis.
- Task status: 12px, weight 400, one line with ellipsis.
- Task row: one visual layer, 8px radius, about 48px minimum height, 6px vertical padding.
- Inner open-task button: transparent background, no border, no shadow, no default padding.
- Trash icon: 14px and low contrast until hover or keyboard focus.
- New-task button: about 30px high and 12px text.
- State styling uses subtle one-pixel borders, with no heavy frame or saturated fill.
- Preserve unrelated dirty-worktree files.

---

### Task 1: Compact task-row component styles

**Files:**
- Modify: `styles.css:55-180`
- Modify: `server/scripts/verifyMultiTaskWorkspaceUi.js`

**Interfaces:**
- Consumes: existing `.generation-task-entry`, `.generation-task-entry-copy`, `.generation-task-delete`, and `.generation-task-new` markup.
- Produces: a task-row component whose inner button has no native chrome and whose text/icon sizes match the approved visual design.

- [ ] **Step 1: Add a failing component-style verification**

Extend `server/scripts/verifyMultiTaskWorkspaceUi.js` with a browser fixture that renders one generated `.generation-task-entry` under the sidebar styles and returns computed values. Assert these literal outcomes:

```js
assert.deepEqual(taskVisual, {
  rowMinHeight: "48px",
  rowPaddingTop: "6px",
  rowPaddingBottom: "6px",
  copyBorderTopWidth: "0px",
  copyBackgroundColor: "rgba(0, 0, 0, 0)",
  copyBoxShadow: "none",
  copyPaddingTop: "0px",
  titleFontSize: "13px",
  titleFontWeight: "500",
  statusFontSize: "12px",
  statusFontWeight: "400",
  trashWidth: "26px",
  trashIconWidth: "14px",
  newTaskHeight: "30px",
  newTaskFontSize: "12px"
});
```

If the current verification harness cannot compute CSS, create `server/scripts/verifySidebarTaskVisual.js` using the project’s existing browser-capable verification pattern, add `verify:sidebar-task-visual` to `package.json`, and run that script instead of testing source text.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm.cmd run verify:sidebar-task-visual` if the dedicated script was needed; otherwise run `npm.cmd run verify:multi-task-workspace-ui`.

Expected: FAIL because `.generation-task-entry-copy` still has native button border/background and the task typography inherits the global 17px size.

- [ ] **Step 3: Apply the minimal scoped CSS fix**

Update `styles.css` with these component rules:

```css
.generation-task-new {
  height: 30px;
  padding: 0 9px;
  font-size: 12px;
  font-weight: 500;
}

.generation-task-entry {
  min-height: 48px;
  padding: 6px 5px 6px 9px;
  border-color: transparent;
  background: color-mix(in srgb, var(--surface-soft) 72%, transparent);
}

.generation-task-entry-copy {
  width: 100%;
  padding: 0;
  border: 0;
  color: inherit;
  background: transparent;
  box-shadow: none;
  text-align: left;
}

.generation-task-entry strong {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.25;
}

.generation-task-entry small {
  font-size: 12px;
  font-weight: 400;
  line-height: 1.2;
}

.generation-task-delete {
  width: 26px;
  height: 26px;
  color: color-mix(in srgb, var(--muted) 70%, transparent);
}

.generation-task-delete svg { width: 14px; height: 14px; }
.generation-task-entry[data-state="generating"] { border-color: color-mix(in srgb, var(--accent) 28%, transparent); }
.generation-task-entry[data-state="failed"],
.generation-task-entry[data-state="partial_failed"] { border-color: color-mix(in srgb, var(--danger) 30%, transparent); }
```

Keep all selectors scoped to `.generation-task-*`; do not change global button or body typography.

- [ ] **Step 4: Run automated regressions**

Run:

```powershell
npm.cmd run encoding:check
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run verify:workspace-ui
npm.cmd run verify:sidebar-task-visual
```

Omit the last command only when Step 1 extended the existing multi-task verification instead. Expected: all commands exit 0.

- [ ] **Step 5: Visually inspect the approved widths and themes**

At an expanded sidebar width near 214px, inspect day and dark themes and confirm:

- no nested black border or filled inner button;
- long title, status, and trash icon do not overlap;
- a row remains about 48px tall;
- the trash icon is muted until hover/focus;
- generating and failed rows use a subtle thin outline;
- no horizontal task-list scrolling at 214px or the existing 760px breakpoint.

- [ ] **Step 6: Commit**

```powershell
git add styles.css server/scripts/verifyMultiTaskWorkspaceUi.js package.json server/scripts/verifySidebarTaskVisual.js
git commit -m "fix: lighten sidebar task list styling"
```

Only include `package.json` and `server/scripts/verifySidebarTaskVisual.js` when the dedicated verification script is created.
