# Sidebar Task White Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give sidebar parallel-task entries a distinct soft-white card surface while preserving status borders, dark-theme readability, controls, and scrolling.

**Architecture:** Change only `.generation-task-entry` surface styling in `styles.css`, with a day-theme override for the white appearance. Extend the existing headless-browser task visual verification to compare a normal entry with generating and failed entries, so the test protects both the new surface and existing state signaling.

**Tech Stack:** CSS, Node.js `assert`, headless Edge/Chrome computed-style verification.

## Global Constraints

- Only actual `.generation-task-entry` cards receive the new white surface.
- “新建任务”, “查看全部”, and “收起” controls remain unchanged.
- Generating, failed, and partial-failed state borders remain visually distinct.
- Dark theme keeps a dark readable task surface; it must not use pure white.
- Sidebar and task-list scrolling, dimensions, content, and interactions remain unchanged.

## File Structure

- Modify `styles.css`: define the task-card surface, default outline, shadow, and day-theme white override.
- Modify `server/scripts/verifySidebarTaskVisual.js`: verify the real computed colors, shadow, and state-border differences.

---

### Task 1: Distinct white parallel-task cards

**Files:**
- Modify: `server/scripts/verifySidebarTaskVisual.js:37-117, 128-190`
- Modify: `styles.css:101-154` and the day-theme surface layer near `html[data-theme="day"] .sidebar`

**Interfaces:**
- Consumes: existing `.generation-task-entry` and `data-state` attributes rendered by `workspaceTaskList.js`.
- Produces: a white day-theme card surface with unchanged DOM and preserved state-border selectors.

- [ ] **Step 1: Extend the browser fixture with normal and failed task states**

Keep the existing generating entry, then add these two entries inside `.generation-task-group-panel`:

```html
      <article class="generation-task-entry" data-state="completed">
        <button class="generation-task-entry-copy"><strong>Normal task</strong><small>已完成</small></button>
        <button class="generation-task-delete" aria-label="删除普通任务"></button>
      </article>
      <article class="generation-task-entry" data-state="failed">
        <button class="generation-task-entry-copy"><strong>Failed task</strong><small>失败</small></button>
        <button class="generation-task-delete" aria-label="删除失败任务"></button>
      </article>
```

Read computed styles before switching to dark mode:

```js
      const normalRow = style('.generation-task-entry[data-state="completed"]');
      const failedRow = style('.generation-task-entry[data-state="failed"]');
```

Add these result fields:

```js
        normalRowBackgroundColor: normalRow.backgroundColor,
        normalRowBorderColor: normalRow.borderTopColor,
        normalRowBoxShadow: normalRow.boxShadow,
        generatingBorderDiffersFromNormal: row.borderTopColor !== normalRow.borderTopColor,
        failedBorderDiffersFromNormal: failedRow.borderTopColor !== normalRow.borderTopColor,
```

After setting `document.documentElement.dataset.theme = 'dark'`, read the normal row again and add:

```js
        darkNormalRowBackgroundColor: style('.generation-task-entry[data-state="completed"]').backgroundColor,
```

Expect the exact day surface values introduced in Step 3, both state comparisons to be `true`, a non-`none` shadow, and a dark background different from `rgb(255, 255, 255)`.

- [ ] **Step 2: Run the focused verification and confirm it fails for the current blue-gray surface**

Run: `npm.cmd run verify:sidebar-task-visual`

Expected: FAIL because `normalRowBackgroundColor` is the current translucent blue-gray value instead of the new white value.

- [ ] **Step 3: Implement the minimal task-card surface styling**

Replace only the default border/background declarations in `.generation-task-entry` and add a light shadow:

```css
.generation-task-entry {
  border-color: color-mix(in srgb, var(--line-strong) 44%, transparent);
  background: var(--surface-raised);
  box-shadow: 0 4px 12px rgba(41, 55, 82, .06);
}
```

Do not change the existing generating and failed selectors. Add this override directly after the day-theme `.sidebar` rule:

```css
html[data-theme="day"] .generation-task-entry {
  border-color: rgba(213, 222, 236, .88);
  background: rgb(255, 255, 255);
  box-shadow: 0 5px 14px rgba(59, 76, 108, .08);
}

html[data-theme="day"] .generation-task-entry[data-state="generating"] {
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
}

html[data-theme="day"] :is(.generation-task-entry[data-state="failed"], .generation-task-entry[data-state="partial_failed"]) {
  border-color: color-mix(in srgb, var(--danger) 30%, transparent);
}
```

The repeated day-theme state selectors are required because the later day-theme rule otherwise wins the cascade over the earlier state rules.

- [ ] **Step 4: Run focused and related regression verification**

Run: `npm.cmd run verify:sidebar-task-visual`

Expected: PASS; normal day card is `rgb(255, 255, 255)`, has a visible border and shadow, state comparisons are `true`, and dark surface is not white.

Run: `npm.cmd run verify:sidebar-scroll-layout`

Expected: PASS with `{ "ok": true }`.

Run: `npm.cmd run verify:multi-task-workspace-ui`

Expected: PASS with the repository's current case count.

Run: `npm.cmd run encoding:check`

Expected: PASS.

- [ ] **Step 5: Perform real-sidebar visual acceptance**

Start the app using `npm.cmd run dev`, open `http://localhost:3000/`, and inspect an expanded task group containing several entries. Verify:

```text
1. Each task entry has a clear white card surface against the blue-gray sidebar.
2. “新建任务” and “查看全部/收起” retain their existing blue-gray surfaces.
3. Generating and failed entries retain their colored state outlines.
4. The overall sidebar scrollbar and nested task-list scrollbar behave exactly as before.
5. The account area remains fixed and visible.
```

- [ ] **Step 6: Review and commit only the focused change**

Run: `git diff --check`

Run: `git diff -- styles.css server/scripts/verifySidebarTaskVisual.js`

Expected: only task-entry surface CSS and its computed-style verification changed.

Commit:

```bash
git add styles.css server/scripts/verifySidebarTaskVisual.js
git commit -m "style: distinguish sidebar task cards"
```
