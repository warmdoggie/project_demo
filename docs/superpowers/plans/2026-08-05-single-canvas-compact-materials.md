# Single Canvas Compact Materials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Match the single-image canvas material area to the precision canvas's compact spacing while showing removable, nameless thumbnail rails for product and reference images and giving the output preview the remaining height.

**Architecture:** Keep the existing `singleProductFile` and `singleReferenceFile` selection store and generation data flow. Add two canvas-scoped list containers, render their selected library assets from `app.js`, and apply single-workflow CSS that mirrors precision sizing without sharing stateful component classes.

**Tech Stack:** Static HTML, CSS Grid/Flexbox, browser JavaScript, Node.js assertion scripts.

## Global Constraints

- Keep only the white-background product and reference image inputs.
- Preserve the existing input IDs, multi-selection behavior, library modal, and generation payload.
- Do not change the left inspector, right assistant, prompt editor, backend APIs, or unrelated upload components.
- Render no visible file names; retain file names in image alt text and delete-button aria labels.
- Product and reference deletion must remain isolated by input ID.
- Preserve unrelated workspace changes.

---

### Task 1: Render selected single-canvas materials inside their own pickers

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: `librarySelectionForInput(inputId)`, `window.FrameAssetLibrary.remove(inputId, assetId)`, `singleProductFile`, and `singleReferenceFile`.
- Produces: `[data-single-material-list="<inputId>"]`, `renderSingleMaterialSelection(inputId)`, `.single-material-selection-item`, and `.single-material-selection-remove`.

- [ ] **Step 1: Add failing contract assertions**

Extend `verifyMultiImageUpload.js` with literal assertions for both list anchors and the shared renderer:

```js
for (const inputId of ["singleProductFile", "singleReferenceFile"]) {
  assert(
    singleWorkspace.includes(`data-single-material-list="${inputId}"`),
    `${inputId} should render selected thumbnails inside its picker`
  );
}
assert(app.includes("function renderSingleMaterialSelection(inputId)"), "single materials should share one renderer");
assert(app.includes("window.FrameAssetLibrary?.remove(inputId, asset.id)"), "single thumbnail removal should target its own input");
assert(!app.includes('className = "single-material-selection-name"'), "single thumbnails should not render visible names");
assert(app.includes("event.stopPropagation()"), "thumbnail removal should not reopen the library");
```

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm.cmd run verify:multi-upload`

Expected: FAIL because neither list anchor nor renderer exists.

- [ ] **Step 3: Add the two list anchors**

Append this sibling after each `.single-material-picker`, changing the input ID for the second anchor:

```html
<div class="single-material-selection-list"
     data-single-material-list="singleProductFile"
     aria-live="polite"></div>
```

- [ ] **Step 4: Implement the shared library-selection renderer**

Add `renderSingleMaterialSelection(inputId)` beside `renderLibrarySelectionSummary`. It clears the matching list, then appends one item containing only an `img` and remove `button` for every selected asset. Use `asset.thumbnailUrl || asset.url` for the image, `asset.fileName || "素材图"` for alt/aria text, and call both `window.FrameAssetLibrary?.remove(inputId, asset.id)` and `renderLibrarySelectionSummary(inputId)` when removing.

- [ ] **Step 5: Wire both summary branches to the renderer**

After updating `singleProductFileLabel` or `singleReferenceFileLabel`, call:

```js
renderSingleMaterialSelection(inputId);
```

- [ ] **Step 6: Confirm GREEN**

Run: `npm.cmd run verify:multi-upload`

Expected: PASS with both roles using the same isolated renderer.

### Task 2: Compact the material row and expand the output preview

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: `.single-canvas-area`, `.single-materials-frame`, `.single-material-picker`, `.single-material-selection-list`, and `.output-frame`.
- Produces: a 66px compact material-header row, a 42px horizontal thumbnail rail, and a remaining-height output frame without a `58vh` cap.

- [ ] **Step 1: Add failing layout assertions**

Assert the single-view CSS contains these contracts:

```js
assert(/grid-template-rows:\s*auto minmax\(0, 1fr\)/.test(fittedSingleCanvasCss), "single output should consume remaining height");
assert(/gap:\s*12px/.test(fittedSingleCanvasCss), "single canvas sections should use compact spacing");
assert(/padding:\s*10px 14px 14px/.test(fittedSingleCanvasCss), "single materials should align with precision padding");
assert(/min-height:\s*66px/.test(singleMaterialCss), "single pickers should match precision height");
assert(/grid-auto-flow:\s*column/.test(singleMaterialCss) && /overflow-x:\s*auto/.test(singleMaterialCss), "single thumbnails should scroll in one row");
assert(!/max-height:\s*58vh/.test(singleViewCss), "single output should not keep the old preview cap");
```

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm.cmd run verify:multi-upload`

Expected: FAIL on the old 24px gap, 24–28px padding, 72px picker height, and `58vh` output cap.

- [ ] **Step 3: Apply the compact single-workflow layout**

In the final `body[data-view="single"]` override layer, set:

```css
body[data-view="single"] .single-canvas-area,
body[data-view="single"] #singleView .single-canvas-area {
  grid-template-rows:auto minmax(0,1fr);
  gap:12px;
  padding:10px 14px 14px;
  overflow:hidden;
}
body[data-view="single"] .single-materials-frame { gap:8px; }
body[data-view="single"] .single-material-picker { min-height:66px; font-size:14px; }
body[data-view="single"] .output-frame { min-height:0; }
```

- [ ] **Step 4: Add the in-box thumbnail rail styles**

Use a 42px column-flow grid with `overflow-x:auto`, `overflow-y:hidden`, 6px gaps, thin scrollbar styling, 42px square images, and a 16px absolute delete button. When a list is non-empty, place the border on `.single-material-picker-wrap` and remove the duplicate border from its header button.

- [ ] **Step 5: Remove the output height cap**

Override the empty, loading, and generated output states with `height:100%`, `max-height:none`, `aspect-ratio:auto`, and `min-height:0`. Keep generated images on their existing contained-preview path.

- [ ] **Step 6: Run focused and adjacent verification**

Run: `npm.cmd run verify:multi-upload`

Expected: PASS.

Run: `npm.cmd run verify:asset-library-selection`

Expected: PASS.

Run: `npm.cmd run verify:ui-v2`

Expected: PASS.

- [ ] **Step 7: Run final verification and inspect the scoped diff**

Run: `npm.cmd run encoding:check`

Expected: PASS.

Run: `npm.cmd run verify`

Expected: exit code 0.

Run: `git diff --check`

Expected: no whitespace errors.

Run: `git diff -- index.html app.js styles.css server/scripts/verifyMultiImageUpload.js`

Expected: every changed line maps to the two compact material pickers, their thumbnails, or the expanded output preview.
