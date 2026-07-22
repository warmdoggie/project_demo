# Prompt Library Selection Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Make Prompt workspace library selections immediately visible while preserving deferred task-level asset reuse.

**Architecture:** Add dedicated summary containers beside the two Prompt image inputs and extend the existing shared summary renderer to populate them from the selection store. Keep Prompt submission and the from-reference-library backend flow unchanged.

**Tech Stack:** Browser JavaScript, HTML, CSS, Node.js verification scripts

## Global Constraints

- Do not populate native file inputs with library assets.
- Do not create tasks or copy assets when the library modal is confirmed.
- Do not change local upload behavior or other workflow selection behavior.
- Product and style selections must remain visually and semantically separate.

---

### Task 1: Render Prompt library selection summaries

**Files:**
- Modify: index.html
- Modify: app.js
- Modify: styles.css
- Modify: server/scripts/verifyPromptOptimizationUi.js

**Interfaces:**
- Consumes: librarySelectionForInput(inputId)
- Produces: #temuStandardLibrarySummary and #temuStyleLibrarySummary

- [ ] **Step 1: Write the failing UI contract test**

Add assertions that both summary containers exist, the summary renderer handles both input IDs, and selected asset thumbnail URLs and file names are escaped before rendering.

```js
expect(html.includes('id="temuStandardLibrarySummary"'),
  "Prompt product library selection has a visible summary");
expect(html.includes('id="temuStyleLibrarySummary"'),
  "Prompt style library selection has a visible summary");
expect(app.includes('inputId === "temuStandardFiles"'),
  "Shared summary renderer handles Prompt product assets");
expect(app.includes('inputId === "temuStyleReferenceFiles"'),
  "Shared summary renderer handles Prompt style assets");
```

- [ ] **Step 2: Run test to verify RED**

Run: npm run verify:prompt-optimization-ui

Expected: FAIL because the two summary containers do not exist.

- [ ] **Step 3: Write minimal implementation**

Add one summary container below each Prompt upload field. Extend renderLibrarySelectionSummary with a helper that renders selected assets as escaped thumbnail and file-name rows, updates the field description to 已从素材库选择 N 张, and hides the summary when the selection is empty.

Use this structure:

```html
<div id="temuStandardLibrarySummary" class="temu-library-selection-summary" hidden></div>
<div id="temuStyleLibrarySummary" class="temu-library-selection-summary" hidden></div>
```

Use the existing escapeHtml function for every URL, alt text, and file name. Add compact grid, thumbnail, and text styles scoped to .temu-library-selection-summary.

- [ ] **Step 4: Run tests to verify GREEN**

Run: npm run verify:prompt-optimization-ui; npm run verify:asset-library-selection; npm run verify:multi-upload

Expected: all scripts exit 0.

- [ ] **Step 5: Commit**

```text
git add index.html app.js styles.css server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: show prompt library selections"
```

### Task 2: Verify deferred asset reuse and full regression

**Files:**
- Verify only

**Interfaces:**
- Consumes: existing Prompt collection and reuseAssets flow
- Produces: verification evidence that selected reference IDs still become task assets

- [ ] **Step 1: Run focused integration verification**

```text
npm run verify:prompt-optimization-ui
npm run verify:asset-library-selection
npm run verify:multi-upload
npm run verify:http
```

Expected: all commands exit 0; the HTTP suite confirms from-reference-library creates task assets.

- [ ] **Step 2: Run complete project verification**

Run: npm run verify

Expected: exits 0.

- [ ] **Step 3: Inspect scope**

```text
git diff --check
git status --short
```

Expected: no whitespace errors and no task-created untracked files.

