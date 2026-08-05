# Precision Reference Thumbnail Strips Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show selected replacement, product-angle, and layout references as nameless, removable thumbnail strips inside their own upload boxes, with horizontal overflow instead of vertical stacking.

**Architecture:** Add one list container to each multi-reference picker and replace the replacement-only UI functions with role-aware helpers keyed by input ID. Keep each role's library selection, resolved task assets, labels, and removal state isolated while sharing the DOM renderer and strip styles.

**Tech Stack:** Static HTML, CSS, browser JavaScript, Node.js VM-based verification scripts.

## Global Constraints

- The source-image picker remains unchanged and continues to preview in the large canvas.
- Thumbnail names are not rendered visibly; file names remain available through image alt text and delete-button aria labels.
- All thumbnail strips remain one row and use horizontal scrolling when content overflows.
- No backend API or unrelated upload component changes.
- Preserve unrelated uncommitted workspace changes.

---

### Task 1: Define and verify the shared thumbnail-strip contract

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `index.html`
- Modify: `styles.css`

**Interfaces:**
- Consumes: precision picker input IDs `precisionReplacementFile`, `precisionAngleFile`, and `precisionLayoutFile`.
- Produces: sibling list containers with class `precision-reference-list` and `data-precision-reference-list="<inputId>"`; shared item/remove classes `precision-reference-item` and `precision-reference-remove`.

- [ ] **Step 1: Write failing structural and style assertions**

Add assertions that extract the precision workspace HTML and require one list for each multi-reference input:

```js
for (const inputId of ["precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
  expect(
    precisionWorkspaceHtml.includes(`data-precision-reference-list="${inputId}"`),
    `${inputId} should render references inside its picker`
  );
}
expect(styles.includes(".precision-reference-list {"), "Reference thumbnails share one list style");
expect(styles.includes("overflow-x:auto"), "Reference thumbnail lists scroll horizontally");
expect(styles.includes("grid-auto-flow:column"), "Reference thumbnails stay in one row");
expect(!styles.includes(".precision-replacement-item span"), "Reference thumbnails do not expose file-name text");
```

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm run verify:precision-ui`

Expected: FAIL because the angle/layout list containers and shared strip styles do not exist.

- [ ] **Step 3: Add the three list containers**

In each of the three `.precision-material-picker-wrap` elements, place this sibling immediately after its picker button, changing the input ID for each role:

```html
<div class="precision-reference-list"
     data-precision-reference-list="precisionReplacementFile"
     aria-live="polite"></div>
```

- [ ] **Step 4: Replace vertical replacement-only styles with shared strip styles**

Implement the minimal shared contract:

```css
.precision-material-picker-wrap:has(.precision-reference-list:not(:empty)) {
  border:1px dashed var(--line-strong);
  border-radius:var(--control-radius);
  overflow:hidden;
}
.precision-material-picker-wrap:has(.precision-reference-list:not(:empty)) .precision-material-picker {
  border:0;
  border-radius:0;
}
.precision-reference-list {
  display:grid;
  grid-auto-flow:column;
  grid-auto-columns:42px;
  gap:6px;
  overflow-x:auto;
  overflow-y:hidden;
  padding:0 8px 8px;
  scrollbar-width:thin;
}
.precision-reference-list:empty { display:none; }
.precision-reference-item { height:42px; position:relative; width:42px; }
.precision-reference-item img { border-radius:7px; height:42px; object-fit:cover; width:42px; }
.precision-reference-remove {
  align-items:center;
  background:rgba(20,26,40,.72);
  border:0;
  border-radius:50%;
  color:#fff;
  display:flex;
  height:16px;
  justify-content:center;
  padding:0;
  position:absolute;
  right:2px;
  top:2px;
  width:16px;
}
```

- [ ] **Step 5: Run the focused verification**

Run: `npm run verify:precision-ui`

Expected: structural/style assertions pass; behavior assertions may remain RED until Task 2.

### Task 2: Generalize rendering, synchronization, and removal across all roles

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `precisionWorkspace.js`

**Interfaces:**
- Consumes: `precisionLibraryRoles`, `state.libraryTaskAssets`, `state.replacementAssets`, `state.referenceAssets`, and `window.FrameAssetLibrary`.
- Produces: `renderReferenceList(inputId, assets)`, `currentReferences(inputId, selected)`, `syncReferenceLibrarySelection(inputId, assets)`, and `removeReference(inputId, asset)`.

- [ ] **Step 1: Extend the behavior harness with all three lists**

Add `precisionAngleFile` and `precisionLayoutFile` library fixtures and assert after opening the workspace:

```js
expect(harness.referenceList("precisionReplacementFile").children.length === 2, "Replacement references render");
expect(harness.referenceList("precisionAngleFile").children.length === 1, "Angle references render");
expect(harness.referenceList("precisionLayoutFile").children.length === 1, "Layout references render");
expect(
  !harness.referenceList("precisionAngleFile").children[0].children.some((child) => child.tagName === "SPAN"),
  "Reference items do not render a visible file name"
);
```

Click the angle reference's remove button and assert the replacement and layout counts are unchanged, while `FrameAssetLibrary.remove` receives `precisionAngleFile` and that asset ID.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `npm run verify:precision-ui`

Expected: FAIL because only replacement references are rendered and removable.

- [ ] **Step 3: Implement role-aware asset collection**

Implement `currentReferences(inputId, selected = FrameAssetLibrary.get(inputId))` so replacement references merge with `state.replacementAssets`, while angle/layout references merge with the matching types from `state.referenceAssets`. Deduplicate by `metadata.referenceAssetId || id`.

- [ ] **Step 4: Implement the shared nameless renderer**

Implement `renderReferenceList(inputId, assets)` to find `[data-precision-reference-list="${inputId}"]`, clear it, and append only an image and delete button per item. The image `alt` and delete `aria-label` retain the asset file name; no name `<span>` is created.

- [ ] **Step 5: Implement isolated synchronization and removal**

Generalize cache keys from the replacement-only prefix to `${inputId}:`. On removal, call `FrameAssetLibrary.remove(inputId, referenceAssetId)` when the shared selection contains the reference, delete the matching cache entry, remove the matching task asset from the correct state array, re-render only that input's list, and update only that input's label.

- [ ] **Step 6: Wire library subscriptions and workspace opening**

For each multi-reference input, call `syncReferenceLibrarySelection`, `currentReferences`, and `renderReferenceList`. On workspace open, render persisted `replacement_reference`, `product_angle`, and `layout_reference` assets into their corresponding lists.

- [ ] **Step 7: Run the focused verification and confirm GREEN**

Run: `npm run verify:precision-ui`

Expected: PASS with all three reference roles rendered and isolated.

- [ ] **Step 8: Run broader verification**

Run: `npm run encoding:check`

Expected: PASS.

Run: `npm run verify:precision-domain`

Expected: PASS.

Run: `git diff --check`

Expected: no whitespace errors.

- [ ] **Step 9: Review the scoped diff**

Run: `git diff -- server/scripts/verifyPrecisionUi.js index.html styles.css precisionWorkspace.js`

Expected: every changed line maps to the three shared thumbnail strips; unrelated pre-existing edits in `index.html` remain untouched.
