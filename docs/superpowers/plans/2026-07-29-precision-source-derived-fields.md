# Precision Source-Derived Fields Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the editable precision item name, image type, and delivery-size fields, then derive stable internal values and a visible delivery-size summary from the uploaded source image.

**Architecture:** Add one small pure helper for automatic precision metadata and dimension labels, then let `precisionWorkspace.js` read source dimensions before workspace creation and update the summary whenever the source changes. Preserve the existing backend contract by continuing to submit non-empty `title`, `imageType`, and `outputSize` values.

**Tech Stack:** Browser JavaScript, CommonJS-compatible helper module, HTML/CSS, existing Node verification scripts.

## Global Constraints

- Do not change Provider generation, image resizing, cropping, or export behavior.
- Do not require a 1:1 source image; display the actual reduced aspect ratio.
- Preserve unrelated uncommitted workspace changes.
- Keep `imageType: "main"` internally for backend compatibility.
- Never fall back to a fake fixed size such as `1500 × 1500` when dimensions cannot be read.

---

### Task 1: Define automatic precision metadata with a failing behavioral test

**Files:**
- Create: `precisionSourceMetadata.js`
- Create: `server/scripts/verifyPrecisionSourceMetadata.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `aspectRatio(width, height)`, `deliveryLabel(dimensions)`, and `automaticBrief({ itemNumber, operationType, dimensions })`.

- [ ] Write `verifyPrecisionSourceMetadata.js` first with literal expectations:

```js
assert.equal(metadata.deliveryLabel({ width: 1500, height: 1500 }), "1500 × 1500 · 1:1");
assert.equal(metadata.deliveryLabel({ width: 1200, height: 1500 }), "1200 × 1500 · 4:5");
assert.equal(metadata.deliveryLabel(null), "随原稿");
assert.deepEqual(metadata.automaticBrief({ itemNumber: 1, operationType: "background_change", dimensions: { width: 1200, height: 1500 } }), {
  title: "精修项 01 · 背景更换",
  imageType: "main",
  outputSize: "1200 × 1500"
});
```

- [ ] Add `verify:precision-source-metadata` to `package.json` and run it.

Expected RED: module-not-found for `precisionSourceMetadata.js`.

- [ ] Implement the minimal CommonJS/browser IIFE helper. Reduce ratios with a greatest-common-divisor function, accept only positive finite integer dimensions, map all six operation values to their Chinese labels, and return `outputSize: "随原稿"` when dimensions are unavailable.

- [ ] Run `npm run verify:precision-source-metadata`.

Expected GREEN: all literal dimension, ratio, automatic-title, and fallback assertions pass.

---

### Task 2: Remove the fields and derive values from the current source

**Files:**
- Modify: `index.html`
- Modify: `server/index.js`
- Modify: `precisionWorkspace.js`
- Modify: `styles.css`
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `window.PrecisionSourceMetadata` from Task 1.
- Produces: `state.sourceDimensions`, `readSourceDimensions(source)`, `updateDeliverySummary(dimensions)`, and a source-derived `brief()`.

- [ ] Extend `verifyPrecisionUi.js` before production edits to assert:

  - `precisionTitle`, `precisionImageType`, and `precisionOutputSize` are absent from the precision form.
  - `precisionDeliverySize` exists and starts with “随原稿”.
  - `precisionSourceMetadata.js` loads before `precisionWorkspace.js`.
  - `brief()` calls `automaticBrief` instead of reading removed controls.
  - source dimensions are read before `uploadRoleFiles(input)` in `registerSource`.
  - library-source selection updates the same delivery summary.

- [ ] Run `npm run verify:precision-ui`.

Expected RED: the three editable controls still exist and the summary/helper bindings do not.

- [ ] Replace the three controls in `index.html` with one compact read-only block:

```html
<div class="precision-source-delivery" aria-live="polite">
  <span>交付尺寸</span>
  <strong id="precisionDeliverySize">随原稿</strong>
  <small>按原稿像素尺寸记录，不强制 1:1</small>
</div>
```

- [ ] Load `precisionSourceMetadata.js` before `precisionWorkspace.js` and add it to the static-script allowlist in `server/index.js`.

- [ ] In `precisionWorkspace.js`, initialize `state.sourceDimensions = null`. Replace DOM-based title/type/size reads in `brief()` with `PrecisionSourceMetadata.automaticBrief(...)`, then merge the existing production-goal fields unchanged.

- [ ] Implement dimension reading:

  - Prefer `asset.width`, `asset.height`, `asset.metadata.width`, and `asset.metadata.height` for library assets.
  - Otherwise load the local object URL or asset URL in an `Image`, read `naturalWidth`/`naturalHeight`, then revoke temporary object URLs.
  - On failure return `null`, show “尺寸读取失败 · 交付仍随原稿”, and do not block source registration.

- [ ] In `registerSource(input)`, read the selected file dimensions and update state/summary before `uploadRoleFiles(input)` calls `ensureWorkspace()`. This ensures the new task and precision item receive the source-derived `outputSize`.

- [ ] In reference-library selection and restored-workspace paths, update `state.sourceDimensions` and `precisionDeliverySize` from the selected/restored source. Changing the source must replace the old dimensions.

- [ ] Update the “新增制作项” feedback so it no longer asks the user to edit a removed name field.

- [ ] Add scoped `.precision-source-delivery` styling using existing form colors, spacing, and rounded control language.

- [ ] Add `npm run verify:precision-source-metadata` to the aggregate `verify` command next to other precision checks.

- [ ] Run focused verification:

```powershell
npm run verify:precision-source-metadata
npm run verify:precision-ui
npm run encoding:check
```

Expected: all PASS.

- [ ] Inspect `git diff --check` and confirm every changed production line belongs to field removal, automatic metadata, dimension reading, or the read-only summary.
