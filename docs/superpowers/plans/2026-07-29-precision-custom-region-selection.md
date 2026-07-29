# Precision Custom Region Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users drag a single rectangular edit region on the right-side precision canvas while retaining all existing region presets.

**Architecture:** Add one browser/CommonJS geometry module that converts pointer positions and contained-image bounds into normalized regions. Keep UI state and Pointer Events in `precisionWorkspace.js`; existing preset and exact-edit payload paths consume the same normalized region object.

**Tech Stack:** Vanilla JavaScript, Pointer Events, HTML/CSS, existing Node verification scripts.

## Global Constraints

- Support one rectangular region only.
- Keep the existing center, left, right, top, bottom, and full-image presets.
- Add a `custom` option selected automatically after a valid drag.
- Re-dragging replaces the old region; no move handles, resize handles, multi-region selection, or brush masks.
- Compute against the actual `object-fit: contain` image bounds, excluding canvas letterboxing.
- Reject too-small drags and retain the previous valid region.
- Submit the existing normalized `{ x, y, width, height }` contract; do not change the backend.
- Preserve unrelated uncommitted changes already present in `index.html`, `precisionWorkspace.js`, and `styles.css`.

---

### Task 1: Region Geometry Contract

**Files:**
- Create: `precisionRegionSelection.js`
- Create: `server/scripts/verifyPrecisionRegionSelection.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: canvas bounds `{ left, top, width, height }`, image natural dimensions, and pointer start/end `{ clientX, clientY }`.
- Produces: `window.PrecisionRegionSelection` and CommonJS exports with `getContainedImageRect(frameRect, naturalWidth, naturalHeight)` and `selectionFromPointers(imageRect, start, end, minimumPixels = 8)`.

- [ ] **Step 1: Write the failing geometry verifier**

Create `server/scripts/verifyPrecisionRegionSelection.js` with assertions that:

```js
const assert = require("node:assert/strict");
const {
  getContainedImageRect,
  selectionFromPointers
} = require("../../precisionRegionSelection");

const squareFrame = { left: 100, top: 50, width: 400, height: 400 };
assert.deepEqual(
  getContainedImageRect(squareFrame, 800, 400),
  { left: 100, top: 150, width: 400, height: 200 }
);

const imageRect = { left: 100, top: 150, width: 400, height: 200 };
assert.deepEqual(
  selectionFromPointers(imageRect, { clientX: 300, clientY: 250 }, { clientX: 180, clientY: 190 }),
  { x: 0.2, y: 0.2, width: 0.3, height: 0.3 }
);
assert.deepEqual(
  selectionFromPointers(imageRect, { clientX: 50, clientY: 100 }, { clientX: 550, clientY: 400 }),
  { x: 0, y: 0, width: 1, height: 1 }
);
assert.equal(
  selectionFromPointers(imageRect, { clientX: 120, clientY: 170 }, { clientX: 124, clientY: 174 }),
  null
);

console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
```

- [ ] **Step 2: Run the verifier and confirm RED**

Run: `node server/scripts/verifyPrecisionRegionSelection.js`

Expected: FAIL with `Cannot find module '../../precisionRegionSelection'`.

- [ ] **Step 3: Implement the minimal geometry module**

Create `precisionRegionSelection.js` as a small UMD-style module. `getContainedImageRect` calculates the rendered image rectangle using `Math.min(frameWidth / naturalWidth, frameHeight / naturalHeight)`. `selectionFromPointers` clamps both points into that rectangle, sorts reverse drags, returns normalized coordinates, and returns `null` when pixel width or height is below `minimumPixels`.

The export surface must be exactly:

```js
const api = { getContainedImageRect, selectionFromPointers };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.PrecisionRegionSelection = api;
```

- [ ] **Step 4: Run the verifier and confirm GREEN**

Run: `node server/scripts/verifyPrecisionRegionSelection.js`

Expected: PASS with `{ "ok": true, "cases": 4 }`.

- [ ] **Step 5: Register the verifier**

Add this exact package script:

```json
"verify:precision-region-selection": "node server/scripts/verifyPrecisionRegionSelection.js"
```

Insert `npm run verify:precision-region-selection` immediately before `npm run verify:precision-ui` in the aggregate `verify` script.

- [ ] **Step 6: Run the registered verifier**

Run: `npm run verify:precision-region-selection`

Expected: PASS with four cases.

- [ ] **Step 7: Commit only Task 1 files**

```bash
git add precisionRegionSelection.js server/scripts/verifyPrecisionRegionSelection.js package.json
git commit -m "test: define precision region selection geometry"
```

---

### Task 2: Right-Canvas Drag Selection

**Files:**
- Modify: `index.html:724-746,1023-1029`
- Modify: `precisionWorkspace.js:2-30,177-188,226-247,273-277,345-374`
- Modify: `styles.css:8308-8321`
- Modify: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: `window.PrecisionRegionSelection.getContainedImageRect` and `selectionFromPointers` from Task 1.
- Produces: `state.editRegion`, a normalized region used by `renderRegion()` and `createExactEdit()`.

- [ ] **Step 1: Extend the UI verifier first**

Add assertions to `server/scripts/verifyPrecisionUi.js` for these observable contracts:

```js
expect(html.includes('<option value="custom">自定义框选</option>'), "Precision region supports custom selection");
expect(html.includes('id="precisionSelectionHint"'), "Current-result canvas explains drag selection");
expect(html.includes('<script src="precisionRegionSelection.js"></script>'), "Precision region geometry loads before the workspace");
expect(workspace.includes('addEventListener("pointerdown"'), "Current-result canvas starts pointer selection");
expect(workspace.includes('setPointerCapture'), "Pointer selection remains active outside the initial point");
expect(workspace.includes("state.editRegion"), "Rendered and submitted regions share state");
expect(styles.includes(".precision-selection-hint"), "Custom selection hint has scoped styling");
```

- [ ] **Step 2: Run the UI verifier and confirm RED**

Run: `npm run verify:precision-ui`

Expected: FAIL first at `Precision region supports custom selection`.

- [ ] **Step 3: Add minimal HTML hooks**

In `index.html`:

- Add `<div class="precision-selection-hint" id="precisionSelectionHint">拖拽框选精修区域</div>` inside `.current-frame`.
- Add `<option value="custom">自定义框选</option>` after the existing region presets.
- Load `<script src="precisionRegionSelection.js"></script>` immediately before `<script src="precisionWorkspace.js"></script>`.

- [ ] **Step 4: Add shared region state and rendering**

In `precisionWorkspace.js`:

- Initialize `state.editRegion` to a copy of `regionPresets.center`.
- Change `renderRegion()` to render `state.editRegion` relative to `getContainedImageRect(currentFrame.getBoundingClientRect(), currentImage.naturalWidth, currentImage.naturalHeight)`.
- On a preset select change, copy that preset into `state.editRegion`; ignore `custom` unless a custom region already exists.
- Change `createExactEdit()` to submit `editRegion: state.editRegion`.
- Re-render on current preview image load and `window.resize` so normalized coordinates survive version or layout size changes.

- [ ] **Step 5: Bind Pointer Events on the right frame**

On `pointerdown`, require a loaded visible `precisionCurrentPreview`, save the start point, capture the pointer, and add a selecting class. On `pointermove`, call `selectionFromPointers` and preview valid draft regions. On `pointerup` or `pointercancel`, commit only a non-null region, set `precisionRegion.value = "custom"`, remove the selecting class, and call `renderRegion()`; otherwise restore the prior region.

Use Pointer Events only, and call `event.preventDefault()` during an active selection to avoid native image dragging.

- [ ] **Step 6: Add scoped visual feedback**

In `styles.css`:

- Give `.current-frame` a crosshair cursor only while an image is loaded.
- Style `.precision-selection-hint` as a small unobtrusive pill near the lower center of the image.
- Hide the hint while selecting and after a valid custom region exists.
- Disable native image drag/select behavior with `user-select:none` and `-webkit-user-drag:none` on the current preview.
- Keep `.precision-region-overlay` non-interactive and remove its transition while actively dragging.

- [ ] **Step 7: Run focused verification**

Run:

```text
npm run verify:precision-region-selection
npm run verify:precision-ui
npm run verify:precision-domain
npm run verify:providers
npm run encoding:check
```

Expected: every command exits 0 with no warnings or encoding violations.

- [ ] **Step 8: Inspect the surgical diff**

Run: `git diff --check` and inspect only `index.html`, `precisionWorkspace.js`, `styles.css`, `server/scripts/verifyPrecisionUi.js`, `precisionRegionSelection.js`, `server/scripts/verifyPrecisionRegionSelection.js`, and `package.json`.

Expected: every changed line traces to custom region selection; unrelated pre-existing edits remain untouched.

- [ ] **Step 9: Commit only the exact Task 2 hunks**

Because three target files already contain unrelated uncommitted work, stage only the custom-selection hunks, then commit:

```bash
git commit -m "feat: add right-canvas precision region selection"
```

Do not stage or commit unrelated existing changes.
