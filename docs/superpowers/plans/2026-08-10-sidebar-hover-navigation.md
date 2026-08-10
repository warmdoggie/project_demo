# Sidebar Hover Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the nine ambiguous character icons with semantic inline SVG icons and make the collapsed FRAME sidebar temporarily expand on hover or keyboard focus while retaining the existing manual pin-open toggle.

**Architecture:** Keep the current static HTML/CSS/JavaScript structure. `index.html` owns accessible navigation markup, `styles.css` owns both temporary expansion states, and the existing `app.js` class toggle remains the single source of persistent expanded state. Static UI contract checks in `server/scripts/verifyUiV2.js` drive both changes before browser-level verification.

**Tech Stack:** HTML5, inline SVG, CSS Grid, CSS `:has()`, media queries, vanilla JavaScript contract checks on Node.js 22.19+

## Global Constraints

- Initial sidebar width remains 76px and expanded width remains 220px.
- Do not change navigation order, labels, routes, permissions, badges, or click behavior.
- Do not add an icon package, external asset, network request, build step, or bitmap.
- Keep the existing `.sidebar-collapsed` click toggle and `aria-expanded` update in `app.js` unchanged.
- Hover expansion applies only inside `@media (min-width: 761px) and (hover: hover)`; `.sidebar :focus-visible:not(.sidebar-toggle)` expansion remains available to keyboard users without treating pin-toggle focus as a preview request.
- Inline SVGs use one `viewBox`, consistent rounded strokes, `currentColor`, and `aria-hidden="true"`.
- Respect `prefers-reduced-motion: reduce` by disabling the new sidebar transitions.
- Limit production changes to `index.html`, `styles.css`, and `server/scripts/verifyUiV2.js`.

---

## File Structure

- Modify `index.html`: give every navigation button a `.nav-icon` inline SVG, a `.nav-label`, and a stable Chinese accessible name.
- Modify `styles.css`: style semantic icons and labels; implement hover/focus temporary expansion; preserve manual expansion and touch behavior.
- Modify `server/scripts/verifyUiV2.js`: encode the markup, interaction, and reduced-motion contracts as static assertions.
- Reference `docs/superpowers/specs/2026-08-10-sidebar-hover-navigation-design.md`: approved behavior and acceptance criteria; no implementation edits.

### Task 1: Semantic Navigation Icons

**Files:**
- Modify: `server/scripts/verifyUiV2.js:47-50`
- Modify: `index.html:29-52`

**Interfaces:**
- Consumes: existing `.nav-item[data-view]` buttons and the `showView(item.dataset.view)` click binding in `app.js`.
- Produces: exactly nine `.nav-icon` elements, nine `.nav-label` elements, and nine decorative inline SVGs. Task 2 styles these class names.

- [ ] **Step 1: Add failing semantic-icon contract checks**

Insert these assertions after the existing sidebar collapse assertions in `server/scripts/verifyUiV2.js`:

```js
const navigationLabels = [
  "选择制作方式",
  "AI 套图策划",
  "AI 单张制作",
  "精确需求制作",
  "商品库",
  "视觉标注",
  "保存历史",
  "美工工作台",
  "审核返修"
];
expect((html.match(/class="nav-icon"/g) || []).length === 9, "Sidebar should render nine semantic navigation icons");
expect((html.match(/class="nav-label"/g) || []).length === 9, "Sidebar should render nine navigation labels");
expect((html.match(/<svg[^>]+aria-hidden="true"/g) || []).length === 9, "Sidebar SVG icons should be decorative to assistive technology");
expect(!/<span>[＋✦◇⌖▦▣◷✓]<\/span>/.test(html), "Sidebar should not use ambiguous character glyphs as navigation icons");
for (const label of navigationLabels) {
  expect(html.includes(`<span class="nav-label">${label}</span>`), `Sidebar should expose the ${label} label`);
}
```

Update the final summary from `cases: 37` to `cases: 50`.

- [ ] **Step 2: Run the icon contract and verify it fails**

Run:

```powershell
npm run verify:ui-v2
```

Expected: FAIL with `Sidebar should render nine semantic navigation icons` because the current markup still uses character glyphs.

- [ ] **Step 3: Replace all nine character icons with accessible inline SVG markup**

In `index.html`, keep every existing `button` class, `data-view`, badge, order, and label. Give each button an explicit Chinese `aria-label`, then use this structure and path mapping:

```html
<button class="nav-item active" data-view="request" aria-label="选择制作方式">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"></rect><path d="M12 8v8M8 12h8"></path></svg>
  </span>
  <span class="nav-label">选择制作方式</span>
</button>
<button class="nav-item" data-view="promptOptimization" aria-label="AI 套图策划">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 1.4 4.1 4.1 1.4-4.1 1.4L12 14l-1.4-4.1-4.1-1.4 4.1-1.4L12 3Z"></path><path d="m18 15 .8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8L18 15Z"></path></svg>
  </span>
  <span class="nav-label">AI 套图策划</span>
</button>
<button class="nav-item" data-view="single" aria-label="AI 单张制作">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"></rect><circle cx="9" cy="10" r="1.5"></circle><path d="m5.5 18 4.5-4.5 3 3 2.5-2.5 3 3"></path></svg>
  </span>
  <span class="nav-label">AI 单张制作</span>
</button>
<button class="nav-item" data-view="precision" aria-label="精确需求制作">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><path d="M12 2v4M12 18v4M2 12h4M18 12h4"></path><circle cx="12" cy="12" r="1"></circle></svg>
  </span>
  <span class="nav-label">精确需求制作</span>
</button>
<button class="nav-item" data-view="productLibrary" aria-label="商品库">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 8 8-4 8 4-8 4-8-4Z"></path><path d="m4 8 8 4 8-4v8l-8 4-8-4V8Z"></path><path d="M12 12v8"></path></svg>
  </span>
  <span class="nav-label">商品库</span>
</button>
<button class="nav-item" data-view="visualAnnotation" aria-label="视觉标注">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"></rect><path d="M9 4v16M15 4v16M4 9h16M4 15h16"></path><circle cx="15" cy="9" r="1.5"></circle></svg>
  </span>
  <span class="nav-label">视觉标注</span>
</button>
<button class="nav-item" data-view="history" aria-label="保存历史">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><path d="M3 3v5h5M12 7v5l3 2"></path></svg>
  </span>
  <span class="nav-label">保存历史</span>
</button>
<button class="nav-item" data-view="workspace" aria-label="美工工作台">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>
  </span>
  <span class="nav-label">美工工作台</span>
  <b class="nav-badge">3</b>
</button>
<button class="nav-item" data-view="review" aria-label="审核返修">
  <span class="nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 12 4 4 7-8"></path><path d="m10 16 3 3 8-10"></path></svg>
  </span>
  <span class="nav-label">审核返修</span>
  <b class="nav-badge muted">2</b>
</button>
```

- [ ] **Step 4: Run the icon contract and verify it passes**

Run:

```powershell
npm run verify:ui-v2
```

Expected: PASS with JSON containing `"ok": true` and `"cases": 50`.

- [ ] **Step 5: Inspect the task diff for scope and encoding**

Run:

```powershell
git diff --check -- index.html server/scripts/verifyUiV2.js
git diff -- index.html server/scripts/verifyUiV2.js
npm run encoding:check
```

Expected: no whitespace errors; only the nine navigation buttons, UI checks, and case count change; encoding check passes.

- [ ] **Step 6: Commit the semantic icons**

```powershell
git add -- index.html server/scripts/verifyUiV2.js
git commit -m "feat: add semantic sidebar icons"
```

Expected: one commit containing only Task 1 files.

### Task 2: Temporary Sidebar Expansion and Visual Verification

**Files:**
- Modify: `server/scripts/verifyUiV2.js:47-65`
- Modify: `styles.css:175-325`
- Modify: `styles.css:4439-4465`
- Modify: `styles.css:5182-5226`

**Interfaces:**
- Consumes: Task 1 `.nav-icon` and `.nav-label` markup; existing `.app-shell.sidebar-collapsed`, `.sidebar`, and `#sidebarToggle` state.
- Produces: CSS-only hover and focus preview states. The existing JavaScript toggle continues to control persistent expansion without a second state variable.

- [ ] **Step 1: Add failing CSS interaction contract checks**

Insert these checks after the Task 1 sidebar assertions in `server/scripts/verifyUiV2.js`:

```js
expect(/@media\s*\(hover:\s*hover\)[\s\S]*?\.app-shell\.sidebar-collapsed:has\(\.sidebar:hover\)/.test(css), "Collapsed sidebar should preview-expand on hover-capable devices");
expect(/\.app-shell\.sidebar-collapsed:has\(\.sidebar :focus-visible\)/.test(css), "Collapsed sidebar should preview-expand for keyboard focus");
expect(/\.app-shell[^{]*\{[^}]*transition:\s*grid-template-columns\s+\.2s/.test(css), "Sidebar grid width should transition smoothly");
expect(/\.nav-icon\s+svg\s*\{[^}]*stroke:\s*currentColor;[^}]*stroke-linecap:\s*round;[^}]*stroke-linejoin:\s*round;/.test(css), "Sidebar SVG icons should share the semantic line-icon style");
expect(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.app-shell[\s\S]*?transition:\s*none/.test(css), "Sidebar transitions should respect reduced-motion preferences");
```

Update the final summary from `cases: 50`; browser-discovered responsive regressions bring the completed contract total to `cases: 62`.

- [ ] **Step 2: Run the interaction contract and verify it fails**

Run:

```powershell
npm run verify:ui-v2
```

Expected: FAIL with `Collapsed sidebar should preview-expand on hover-capable devices`.

- [ ] **Step 3: Replace generic span styling with semantic icon and label styling**

In the base navigation block near `.nav-item`, replace `.nav-item > span` and `.nav-item.active > span` rules with:

```css
.nav-icon {
  width: 20px;
  min-width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  color: #5d5963;
}

.nav-icon svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.nav-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-item.active .nav-icon {
  color: var(--accent);
}
```

In the later `Simplified visual hierarchy` block, remove the `.nav-item > span { display: none; }` rule. Keep `.nav-item` padding, but restore a visible icon/label gap:

```css
.nav-item {
  gap: 12px;
  padding-right: 15px;
  padding-left: 15px;
}
```

- [ ] **Step 4: Make collapsed styles target `.nav-icon` and `.nav-label` precisely**

In the collapse block, replace the current font-size-based hiding rules with:

```css
.app-shell {
  transition: grid-template-columns .2s var(--ease);
}

.app-shell.sidebar-collapsed .nav-item {
  justify-content: center;
  padding: 0;
}

.app-shell.sidebar-collapsed .nav-icon {
  display: grid;
}

.app-shell.sidebar-collapsed .nav-label {
  display: none;
}
```

Do not change the existing `.app-shell.sidebar-collapsed` width, sidebar toggle position, user card, or brand rules in this step.

- [ ] **Step 5: Add focus preview expansion outside the hover media query**

Add this block immediately after the existing collapsed sidebar rules. It mirrors the normal expanded state while keyboard focus remains inside the sidebar:

```css
.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) {
  grid-template-columns: 220px minmax(0, 1fr);
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .sidebar {
  padding-right: 16px;
  padding-left: 16px;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .brand {
  justify-content: flex-start;
  padding: 0 8px;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .brand > span:last-child,
.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .nav-label {
  display: inline;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .user-card > span:nth-child(2) {
  display: flex;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .user-card button {
  display: block;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .nav-item {
  justify-content: flex-start;
  padding-right: 15px;
  padding-left: 15px;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .generation-task-sidebar {
  display: grid;
}

.app-shell.sidebar-collapsed:has(.sidebar :focus-visible) .user-card {
  justify-content: flex-start;
  padding-right: 11px;
  padding-left: 11px;
}
```

- [ ] **Step 6: Add equivalent hover preview only for hover-capable devices**

Add the desktop hover block after the focus block:

```css
@media (hover: hover) {
  .app-shell.sidebar-collapsed:has(.sidebar:hover) {
    grid-template-columns: 220px minmax(0, 1fr);
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .sidebar {
    padding-right: 16px;
    padding-left: 16px;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .brand {
    justify-content: flex-start;
    padding: 0 8px;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .brand > span:last-child,
  .app-shell.sidebar-collapsed:has(.sidebar:hover) .nav-label {
    display: inline;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .user-card > span:nth-child(2) {
    display: flex;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .user-card button {
    display: block;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .nav-item {
    justify-content: flex-start;
    padding-right: 15px;
    padding-left: 15px;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .generation-task-sidebar {
    display: grid;
  }

  .app-shell.sidebar-collapsed:has(.sidebar:hover) .user-card {
    justify-content: flex-start;
    padding-right: 11px;
    padding-left: 11px;
  }
}
```

Keep globally simplified elements such as `.workspace-card`, `.sidebar-tip`, and `.nav-badge` hidden; hover expansion should not reintroduce intentionally removed visual clutter.

- [ ] **Step 7: Add reduced-motion behavior**

Add this focused rule near the other responsive rules:

```css
@media (prefers-reduced-motion: reduce) {
  .app-shell,
  .nav-label {
    transition: none;
  }
}
```

- [ ] **Step 8: Run targeted and adjacent automated verification**

Run:

```powershell
npm run verify:ui-v2
npm run verify:generation-ui
npm run verify:visual-annotation-ui
npm run encoding:check
```

Expected: all four commands pass; the completed `verify:ui-v2` contract reports `"cases": 62`; existing generation and visual-annotation navigation checks remain green.

- [ ] **Step 9: Start the local app and perform desktop browser verification**

Start the app in a hidden background process if it is not already running:

```powershell
Start-Process -FilePath "C:\Program Files\nodejs\node.exe" -ArgumentList "server/index.js" -WorkingDirectory "C:\Users\EDY\Desktop\project_demo-main" -WindowStyle Hidden
```

Open `http://localhost:3000` using the in-app browser and verify at a desktop viewport:

1. Initial rail is 76px and shows nine distinct icons.
2. Hovering anywhere inside the rail expands the grid column to 220px and reveals all labels.
3. Moving between navigation buttons does not collapse or flicker.
4. Leaving the sidebar restores 76px and the main content reclaims the space.
5. Clicking the circular toggle pins 220px after pointer exit; clicking again restores temporary expansion.
6. Clicking each navigation button still changes to its original view and preserves the active orange icon.
7. Tabbing through sidebar controls expands it with visible focus and readable labels.

Expected: all seven checks pass without clipping, horizontal overflow, or content overlap.

- [ ] **Step 10: Verify narrow/touch and reduced-motion behavior**

Using the same browser session:

1. Emulate a narrow viewport at 390px wide; confirm the existing top navigation remains compact and its position, hidden labels, and scroll width do not change when the circular toggle state changes.
2. Emulate `prefers-reduced-motion: reduce`; confirm the rail changes width without animation.
3. Return to the desktop viewport and confirm no navigation label is truncated at 220px.

Expected: all three checks pass. If a layout issue appears, change only the sidebar rules introduced in this task, rerun Steps 8-10, and record the final verified behavior in the handoff.

- [ ] **Step 11: Inspect the final diff and commit the interaction**

Run:

```powershell
git diff --check -- styles.css server/scripts/verifyUiV2.js
git diff -- styles.css server/scripts/verifyUiV2.js
git status --short
git add -- styles.css server/scripts/verifyUiV2.js
git commit -m "feat: expand sidebar on hover"
```

Expected: no whitespace errors; production changes remain limited to the three globally approved files across Tasks 1-2; untracked runtime directories such as `server/storage/objects/` and `tmp/` are not staged.

## Final Verification

- [ ] Run `npm run verify:ui-v2` and confirm `"ok": true`, `"cases": 62`.
- [ ] Run `npm run verify:generation-ui` and confirm it passes.
- [ ] Run `npm run verify:visual-annotation-ui` and confirm it passes.
- [ ] Run `npm run encoding:check` and confirm it passes.
- [ ] Run `git status --short` and confirm only pre-existing runtime artifacts remain untracked.
- [ ] Summarize the two implementation commits and browser checks without claiming the full repository-wide `npm run verify` passed unless it was actually run.
