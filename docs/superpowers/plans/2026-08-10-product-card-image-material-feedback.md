# Product Card Image Material Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show confirmed product-card images in the TEMU Prompt product-standard area and the single-image product material area with an explicit “来自商品卡” marker.

**Architecture:** Add a small pure adapter that converts a confirmed chooser result into presentation-only material entries and identifies the correct product input for each workflow. Existing renderers merge those entries with library selections without writing into file inputs or the asset-library store; confirmation continues to be the only event that refreshes product-card feedback.

**Tech Stack:** Browser JavaScript, CommonJS-compatible UI adapters, HTML/CSS, Node.js assertion scripts.

## Global Constraints

- TEMU Prompt product-card images render only in `temuStandardFiles`, never in `temuStyleReferenceFiles`.
- Single-image product-card images render only in `singleProductFile`, never in `singleReferenceFile`.
- Product-card feedback is presentation-only and must not mutate file inputs, `FrameAssetLibrary`, task creation, `inputAssetIds`, provider limits, or image priority.
- Confirmed product-card images have no per-thumbnail delete button; changing them requires reopening the product-card chooser.
- Closing or navigating within the chooser without confirmation must not change the last confirmed feedback.
- Reconfirming replaces the old product-card feedback with the latest confirmed image order.

---

### Task 1: Pure product-card material feedback adapter

**Files:**
- Modify: `productCardUiAdapters.js:1-460`
- Test: `server/scripts/verifyProductCardUi.js:1-620`

**Interfaces:**
- Consumes: `workflow: "promptOptimization" | "single"` and the confirmed chooser `result` containing `images`.
- Produces: `buildProductCardMaterialFeedback(workflow, result) -> { inputId: string, items: Array<{ id, fileName, thumbnailUrl, sourceLabel, removable }> }`.

- [ ] **Step 1: Write the failing adapter tests**

Add `buildProductCardMaterialFeedback` to the destructured adapter imports in `server/scripts/verifyProductCardUi.js`, then add assertions that define placement, order, source marking, immutability, and empty behavior:

```js
const confirmedImages = [
  { id: "image_primary", fileName: "primary.png", url: "/uploads/primary.png", thumbnailUrl: "/uploads/thumb-primary.png" },
  { id: "image_angle", fileName: "angle.png", url: "/uploads/angle.png" }
];
const confirmedResult = { images: confirmedImages };

assert.deepEqual(buildProductCardMaterialFeedback("promptOptimization", confirmedResult), {
  inputId: "temuStandardFiles",
  items: [
    { id: "image_primary", fileName: "primary.png", thumbnailUrl: "/uploads/thumb-primary.png", sourceLabel: "来自商品卡", removable: false },
    { id: "image_angle", fileName: "angle.png", thumbnailUrl: "/uploads/angle.png", sourceLabel: "来自商品卡", removable: false }
  ]
});
assert.equal(buildProductCardMaterialFeedback("single", confirmedResult).inputId, "singleProductFile");
assert.deepEqual(buildProductCardMaterialFeedback("single", confirmedResult).items.map((item) => item.id), ["image_primary", "image_angle"]);
assert.deepEqual(buildProductCardMaterialFeedback("precision", confirmedResult), { inputId: "", items: [] });
assert.deepEqual(buildProductCardMaterialFeedback("single", null), { inputId: "singleProductFile", items: [] });
assert.deepEqual(confirmedImages, [
  { id: "image_primary", fileName: "primary.png", url: "/uploads/primary.png", thumbnailUrl: "/uploads/thumb-primary.png" },
  { id: "image_angle", fileName: "angle.png", url: "/uploads/angle.png" }
]);
```

- [ ] **Step 2: Run the adapter test to verify RED**

Run: `npm.cmd run verify:product-card-ui`

Expected: FAIL because `buildProductCardMaterialFeedback` is not exported.

- [ ] **Step 3: Implement the minimal pure adapter**

Add this function to `productCardUiAdapters.js` and export it from the returned adapter object:

```js
function buildProductCardMaterialFeedback(workflow, result) {
  const inputId = {
    promptOptimization: "temuStandardFiles",
    single: "singleProductFile"
  }[workflow] || "";
  if (!inputId) return { inputId: "", items: [] };
  return {
    inputId,
    items: (Array.isArray(result?.images) ? result.images : []).map((image) => ({
      id: text(image?.id),
      fileName: text(image?.fileName) || "商品卡图片",
      thumbnailUrl: text(image?.thumbnailUrl || image?.url),
      sourceLabel: "来自商品卡",
      removable: false
    }))
  };
}
```

- [ ] **Step 4: Run the adapter test to verify GREEN**

Run: `npm.cmd run verify:product-card-ui`

Expected: PASS with `{ "ok": true }`.

- [ ] **Step 5: Commit the adapter and its tests**

```powershell
git add -- productCardUiAdapters.js server/scripts/verifyProductCardUi.js
git commit -m "test: define product card material feedback"
```

---

### Task 2: Render confirmed images in the two product material areas

**Files:**
- Modify: `app.js:1724-1756, 2029-2106`
- Modify: `styles.css:5351-5396, 8221-8248`
- Test: `server/scripts/verifyProductCardUi.js:70-110`

**Interfaces:**
- Consumes: `FrameProductCardUiAdapters.buildProductCardMaterialFeedback(workflow, productCardWorkflowState[workflow]?.result)` from Task 1.
- Produces: `productCardMaterialFeedbackForInput(inputId)`, merged TEMU and single-image material rendering, and `renderProductCardMaterialFeedback(workflow)`.

- [ ] **Step 1: Write failing integration contract assertions**

Add assertions to `server/scripts/verifyProductCardUi.js` that require the renderer, the confirmation-only refresh hook, the source copy, and the two valid destination IDs:

```js
for (const required of [
  "productCardMaterialFeedbackForInput",
  "renderProductCardMaterialFeedback(workflow)",
  "FrameProductCardUiAdapters.buildProductCardMaterialFeedback",
  "来自商品卡"
]) assert.ok(app.includes(required), `Missing product-card material feedback contract ${required}`);
assert.ok(css.includes(".product-card-material-source"), "Product-card thumbnails expose a visible source marker");
assert.ok(css.includes(".single-material-selection-item.from-product-card"), "Single product-card thumbnails have a non-removable visual state");
```

- [ ] **Step 2: Run the integration contracts to verify RED**

Run: `npm.cmd run verify:product-card-ui`

Expected: FAIL on missing product-card material feedback rendering contracts.

- [ ] **Step 3: Add the presentation-only lookup and refresh hook**

In `app.js`, add a lookup that reads only confirmed chooser state:

```js
function productCardMaterialFeedbackForInput(inputId) {
  for (const workflow of ["promptOptimization", "single"]) {
    const feedback = FrameProductCardUiAdapters.buildProductCardMaterialFeedback(
      workflow,
      productCardWorkflowState[workflow]?.result
    );
    if (feedback.inputId === inputId) return feedback.items;
  }
  return [];
}

function renderProductCardMaterialFeedback(workflow) {
  const feedback = FrameProductCardUiAdapters.buildProductCardMaterialFeedback(
    workflow,
    productCardWorkflowState[workflow]?.result
  );
  if (feedback.inputId) renderLibrarySelectionSummary(feedback.inputId);
}
```

Call `renderProductCardMaterialFeedback(workflow);` at the end of `applyProductCardFill`. Do not call it from chooser image checkbox handlers, back buttons, close handlers, or review rendering; this preserves the last confirmed display until another confirmation succeeds.

- [ ] **Step 4: Merge product-card entries into TEMU and single renderers**

Update `renderTemuLibrarySelectionSummary` to merge `librarySelectionForInput(inputId)` with `productCardMaterialFeedbackForInput(inputId)`. Render product-card entries with a dedicated class and visible source copy:

```js
const libraryAssets = librarySelectionForInput(inputId);
const productCardItems = productCardMaterialFeedbackForInput(inputId);
const total = libraryAssets.length + productCardItems.length;
summary.hidden = total === 0;
summary.innerHTML = [
  ...libraryAssets.map((asset) => `<span class="temu-library-selection-item"><img src="${escapeHtml(asset.thumbnailUrl || asset.url)}" alt="${escapeHtml(asset.fileName)}"><span>${escapeHtml(asset.fileName)}</span></span>`),
  ...productCardItems.map((item) => `<span class="temu-library-selection-item from-product-card"><img src="${escapeHtml(item.thumbnailUrl)}" alt="${escapeHtml(`${item.fileName}，${item.sourceLabel}`)}"><span>${escapeHtml(item.fileName)}<small class="product-card-material-source">${escapeHtml(item.sourceLabel)}</small></span></span>`)
].join("");
```

Keep the existing library count wording based only on `libraryAssets.length`, so product-card feedback does not claim to be a library selection.

Update `renderSingleMaterialSelection` to append product-card entries after removable library entries:

```js
productCardMaterialFeedbackForInput(inputId).forEach((entry) => {
  const item = document.createElement("span");
  item.className = "single-material-selection-item from-product-card";
  const image = document.createElement("img");
  image.src = backendAssetUrl(entry.thumbnailUrl);
  image.alt = `${entry.fileName}，${entry.sourceLabel}`;
  const source = document.createElement("small");
  source.className = "product-card-material-source";
  source.textContent = "商品卡";
  item.append(image, source);
  selectionList.append(item);
});
```

Do not create `.single-material-selection-remove` for these entries.

- [ ] **Step 5: Add minimal source-marker styling**

Add CSS that keeps the existing thumbnail dimensions and overlays a compact, readable source marker:

```css
.product-card-material-source {
  display: block;
  margin-top: 2px;
  color: var(--accent);
  font-size: 10px;
  font-weight: 600;
}

.single-material-selection-item.from-product-card .product-card-material-source {
  position: absolute;
  right: 2px;
  bottom: 2px;
  margin: 0;
  padding: 1px 3px;
  border-radius: 4px;
  color: #fff;
  background: rgba(51, 78, 170, .86);
  line-height: 1.2;
}
```

- [ ] **Step 6: Run focused UI tests to verify GREEN**

Run:

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:multi-upload
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:asset-library-selection
```

Expected: every command exits `0`; product-card UI prints `{ "ok": true }` and no command reports an assertion failure.

- [ ] **Step 7: Commit the rendering change**

```powershell
git add -- app.js styles.css server/scripts/verifyProductCardUi.js
git commit -m "feat: show confirmed product card images"
```

---

### Task 3: Final regression verification

**Files:**
- Verify only; no planned production changes.

**Interfaces:**
- Consumes: the adapter and render integration from Tasks 1–2.
- Produces: fresh evidence that feedback rendering does not break chooser, material-library, Prompt optimization, or encoding contracts.

- [ ] **Step 1: Run the final targeted verification set**

Run:

```powershell
npm.cmd run encoding:check
npm.cmd run verify:product-card-selection
npm.cmd run verify:product-card-service
npm.cmd run verify:product-card-ui
npm.cmd run verify:multi-upload
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:asset-library-selection
npm.cmd run verify:providers
```

Expected: all eight commands exit `0` with no assertion failures or encoding errors.

- [ ] **Step 2: Inspect the final diff for scope and generated files**

Run:

```powershell
git status --short
git diff --check HEAD~2..HEAD
git diff --stat HEAD~2..HEAD
```

Expected: only `productCardUiAdapters.js`, `app.js`, `styles.css`, and `server/scripts/verifyProductCardUi.js` appear in the two implementation commits; pre-existing untracked runtime directories remain untouched.
