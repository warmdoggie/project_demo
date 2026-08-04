# Precision Full-Image Default Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove precision-region controls and drag selection from the frontend while keeping the precision workspace available and submitting every edit as the normalized full image.

**Architecture:** Keep the existing precision workflow and backend contract unchanged. Replace mutable frontend region state with one frozen full-image constant, remove only the UI and event-handling code that offered region selection, and retain the standalone geometry utility and backend capability code for future model support.

**Tech Stack:** Static HTML/CSS, browser JavaScript, Node.js assertion verification scripts.

## Global Constraints

- Keep the precision method card, sidebar entry, workspace, uploads, version history, manual delivery, APIs, Provider gates, and model configuration unchanged.
- Submit exactly `{ x: 0, y: 0, width: 1, height: 1 }` as `editRegion` for every precision edit.
- Keep “必须保持不变”, “只允许修改”, and “精确修改指令” as prompt constraints without promising pixel-level locking.
- Keep `precisionRegionSelection.js` and its standalone verification scripts available for future region-capable models, but do not load it in the current frontend.
- Do not modify unrelated existing work in `app.js`, `index.html`, or other dirty files.

---

### Task 1: Make the precision frontend full-image only

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `index.html:762-776,1227`
- Modify: `precisionWorkspace.js:1-596`
- Modify: `styles.css:8377-8392`
- Test: `server/scripts/verifyPrecisionUi.js`
- Regression: `server/scripts/verifyPrecisionRegionSelection.js`
- Regression: `server/scripts/verifyPrecisionRegionSelectionHttp.js`

**Interfaces:**
- Consumes: existing `POST /api/precision-items/:itemId/exact-edits` request field `editRegion`.
- Produces: frontend constant `FULL_IMAGE_REGION = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })` and request bodies with `editRegion: FULL_IMAGE_REGION`.
- Preserves: `window.PrecisionWorkspace`, `createExactEdit()`, `precisionRegionSelection.js`, and all server-side region validation/provider contracts.

- [ ] **Step 1: Replace the old UI assertions with failing full-image assertions**

In `server/scripts/verifyPrecisionUi.js`, replace the custom-selection assertion block with:

```js
expect(!html.includes('id="precisionRegion"'), "Precision UI omits the region selector");
expect(!html.includes('id="precisionRegionOverlay"'), "Precision canvas omits the region overlay");
expect(!html.includes('id="precisionSelectionHint"'), "Precision canvas omits the drag-selection hint");
expect(!html.includes('<script src="precisionRegionSelection.js"></script>'), "Precision UI does not load dormant region geometry");
expect(!workspace.includes('addEventListener("pointerdown"'), "Precision canvas does not bind pointer selection");
expect(!workspace.includes("setPointerCapture"), "Precision canvas does not capture selection pointers");
expect(
  workspace.includes("const FULL_IMAGE_REGION = Object.freeze({ x: 0, y: 0, width: 1, height: 1 })") &&
    workspace.includes("editRegion: FULL_IMAGE_REGION"),
  "Precision edits always submit the normalized full image"
);
expect(!styles.includes(".precision-region-overlay") && !styles.includes(".precision-selection-hint"), "Removed region UI leaves no orphaned selection styles");
```

Change the library-subscription slice end marker from the removed `renderRegion();` call to the start of `async function open`.

- [ ] **Step 2: Run the focused UI verification and confirm RED**

Run: `npm run verify:precision-ui`

Expected: FAIL at `Precision UI omits the region selector`, proving the existing region UI is still present.

- [ ] **Step 3: Remove only the region-selection markup and script loading**

In `index.html`, delete `#precisionRegionOverlay`, `#precisionSelectionHint`, the complete label containing `#precisionRegion`, and only the `precisionRegionSelection.js` script tag. Leave the precision method card, `data-view="precision"` navigation, and `precisionWorkspace.js` load intact.

- [ ] **Step 4: Replace mutable region state with one full-image request constant**

In `precisionWorkspace.js`, add after the module opening:

```js
  const FULL_IMAGE_REGION = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });
```

Remove `editRegion`, `customRegion`, and `regionKey` from `state`; remove `pointerSelection` and `regionPresets`; delete `renderRegion`, `regionFromPointerEvent`, `startRegionSelection`, `updateRegionSelection`, and `finishRegionSelection` in full.

Change the request field in `createExactEdit()` to:

```js
      editRegion: FULL_IMAGE_REGION
```

Remove all `renderRegion()` calls, the `#precisionRegion` change listener, pointer listeners, resize listener, and selection cleanup/reset assignments. Keep `showPreview()`, `bind()`, and `reset()` otherwise unchanged.

- [ ] **Step 5: Remove styles orphaned by the deleted selection UI**

In `styles.css`, delete only `.precision-frame.current-frame.has-image`, `.precision-region-overlay`, `.precision-region-overlay span`, `.precision-frame.current-frame.is-selecting .precision-region-overlay`, `.precision-selection-hint`, and its hidden/selecting rule. Keep image sizing and `.precision-frame.current-frame > img` protections unchanged.

- [ ] **Step 6: Run focused verification and confirm GREEN**

Run: `npm run verify:precision-ui`

Expected: PASS with the updated case count and no error output.

- [ ] **Step 7: Run retained region-contract regressions**

Run: `npm run verify:precision-region-selection`

Expected: PASS with `{ "ok": true, "cases": 4 }`, proving the dormant geometry utility remains usable.

Run: `npm run verify:precision-region-selection-http`

Expected: PASS with `{ "ok": true, "cases": 3 }`, proving the retained utility is still served for future consumers.

- [ ] **Step 8: Run precision workflow regressions**

Run: `npm run verify:precision-provider`

Expected: PASS, proving Provider capability behavior is unchanged.

Run: `npm run verify:precision-http`

Expected: PASS, proving the precision HTTP workflow still accepts normalized edit regions.

- [ ] **Step 9: Review the surgical diff**

Run `git diff --check`, then inspect `git diff -- index.html precisionWorkspace.js styles.css server/scripts/verifyPrecisionUi.js`.

Expected: no whitespace errors; every changed production line traces to removing region selection or enforcing full-image submission; unrelated dirty changes remain untouched.

- [ ] **Step 10: Commit the implementation files**

```powershell
git add -- index.html precisionWorkspace.js styles.css server/scripts/verifyPrecisionUi.js
git commit -m "fix: default precision edits to full image"
```
