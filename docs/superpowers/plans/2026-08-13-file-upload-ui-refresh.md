# File Upload UI Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three visible native file controls with the approved compact/card upload UI and removable thumbnail-only selections without changing upload or asset-library behavior.

**Architecture:** Keep each native file input in the DOM as the system picker and hide it visually. Add a small shared browser helper for rendering thumbnail tiles and rebuilding a file input after deletion, then adapt the SKU and TEMU workspaces to call it while retaining their existing state and submission paths.

**Tech Stack:** Plain HTML, CSS, browser JavaScript, Node.js verification scripts, built-in `assert`.

## Global Constraints

- Do not change upload APIs, file-count rules, accepted formats, required-field validation, asset-library selection, or form submission behavior.
- SKU product-white-background input uses the compact button treatment.
- TEMU product-standard and style-reference inputs use the card treatment.
- Selected local files render only square thumbnails and an accessible top-right delete button; never render file names.
- Preserve keyboard activation of the native picker and keep asset-library summaries independent.
- Match the existing light background, blue-gray border, radius, and theme colors; add no dependency.
- Preserve unrelated dirty-worktree changes and touch only files listed below.

---

### Task 1: Shared removable-thumbnail behavior

**Files:**
- Create: `fileUploadUi.js`
- Create: `server/scripts/verifyFileUploadUi.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `FrameFileUploadUi.replaceInputFiles(input, files, createDataTransfer?)` to rebuild `input.files` after a deletion.
- Produces: `FrameFileUploadUi.renderThumbnailPreviews({ document, target, items, onRemove, altPrefix })` where each item is `{ url: string }` and each delete callback receives its zero-based index.

- [ ] **Step 1: Write the failing behavior test**

Create `server/scripts/verifyFileUploadUi.js` with a minimal fake document and real helper calls. Assert that two items produce two `.file-upload-preview-item` wrappers, each wrapper contains one image and one `button[type=button]`, no filename text is present, the button has `aria-label="删除第 1 张图片"`, and clicking the second button calls `onRemove(1)`. Also inject a fake transfer object and assert `replaceInputFiles` assigns exactly the retained file array.

- [ ] **Step 2: Run the test and verify RED**

Run: `node server/scripts/verifyFileUploadUi.js`

Expected: FAIL because `fileUploadUi.js` does not exist.

- [ ] **Step 3: Implement the minimal shared helper**

Create a UMD-style browser/CommonJS module matching existing root helpers:

```js
(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameFileUploadUi = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function replaceInputFiles(input, files, createDataTransfer = () => new DataTransfer()) {
    const transfer = createDataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
  }

  function renderThumbnailPreviews({ document, target, items = [], onRemove, altPrefix = "已选择图片" }) {
    target.replaceChildren();
    items.forEach((item, index) => {
      const wrapper = document.createElement("div");
      wrapper.className = "file-upload-preview-item";
      const image = document.createElement("img");
      image.src = item.url;
      image.alt = `${altPrefix} ${index + 1}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "file-upload-preview-remove";
      remove.setAttribute("aria-label", `删除第 ${index + 1} 张图片`);
      remove.textContent = "×";
      remove.addEventListener("click", () => onRemove(index));
      wrapper.append(image, remove);
      target.append(wrapper);
    });
  }

  return { renderThumbnailPreviews, replaceInputFiles };
});
```

Add `"verify:file-upload-ui": "node server/scripts/verifyFileUploadUi.js"` to `package.json`.

- [ ] **Step 4: Run the helper verification and verify GREEN**

Run: `npm run verify:file-upload-ui`

Expected: PASS with explicit checks for thumbnail rendering, deletion callback, absence of names, and rebuilt file list.

### Task 2: SKU compact picker and deletion flow

**Files:**
- Modify: `index.html` around `#skuImageFiles`
- Modify: `skuImageWorkspace.js` in `mount()` preview rendering and file-change binding
- Modify: `styles.css` around `.sku-image-upload` and `.sku-image-file-previews`
- Modify: `server/scripts/verifySkuImageUi.js`

**Interfaces:**
- Consumes: `FrameFileUploadUi.renderThumbnailPreviews` from Task 1.
- Preserves: `controller.setFiles(files)` and the existing two-file cap.

- [ ] **Step 1: Write the failing SKU UI tests**

Extend the mounted-adapter test to choose two files and assert two preview wrappers are rendered. Dispatch `click` on the first wrapper's delete button and assert one wrapper remains and generation readiness remains true; delete the last and assert zero remain and generation becomes disabled. Extend the static contract to require `.file-upload-native-input`, `.sku-image-upload-trigger`, `.file-upload-preview-remove`, and the `fileUploadUi.js` script include, while rejecting a visible native control structure.

- [ ] **Step 2: Run the SKU verification and verify RED**

Run: `npm run verify:sku-image-ui`

Expected: FAIL because previews are plain images without delete buttons and the compact trigger markup/styles do not exist.

- [ ] **Step 3: Implement the compact SKU markup and behavior**

Keep the label text and native input, but add a visible trigger body:

```html
<label class="sku-image-upload">
  <span>产品白底图（1–2 张）</span>
  <span class="sku-image-upload-control">
    <span class="sku-image-upload-trigger">＋ 添加图片</span>
    <small>支持 JPG、PNG、WebP，最多 2 张</small>
  </span>
  <input class="file-upload-native-input" id="skuImageFiles" type="file" ...>
</label>
```

In `skuImageWorkspace.mount`, keep `selectedFiles` alongside preview URLs. On change, cap at two and call the existing controller. Render local or stored URLs through `renderThumbnailPreviews`; local delete removes the indexed file and URL, revokes only the removed object URL, calls `controller.setFiles(nextFiles)`, and clears `input.value` when none remain. Stored server-task previews remain display-only because they are not pending input files.

- [ ] **Step 4: Add the approved SKU styles**

Visually hide `.file-upload-native-input` with the standard clipped technique, style `.sku-image-upload-control` as the compact rounded row, and style the shared preview wrapper as a square tile with an absolutely positioned circular delete button. Use `object-fit: cover`; do not render filename text.

- [ ] **Step 5: Run SKU and helper checks and verify GREEN**

Run: `npm run verify:file-upload-ui && npm run verify:sku-image-ui`

Expected: both commands PASS.

### Task 3: TEMU card pickers and removable local previews

**Files:**
- Modify: `index.html` around `#temuStandardFiles` and `#temuStyleReferenceFiles`
- Modify: `promptOptimizationWorkspace.js` in `mount()`, draft restore, and local file bindings
- Modify: `styles.css` around `.temu-upload-field`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: both `FrameFileUploadUi` methods from Task 1.
- Preserves: `workspaceFiles(inputId)`, `captureDraft()`, `restoreDraft()`, and independent `FrameAssetLibrary` summaries.

- [ ] **Step 1: Write the failing TEMU UI tests**

Add static contracts requiring each TEMU upload field to contain a `.temu-upload-card-control`, a dedicated preview container (`temuStandardFilePreviews`, `temuStyleFilePreviews`), and the visually hidden input class. Add a focused helper-driven DOM scenario that selects two local files, renders thumbnail-only entries, deletes one entry, and verifies the retained input file is the one returned by `workspaceFiles`/collection. Assert the existing library summary IDs and buttons remain present.

- [ ] **Step 2: Run the TEMU verification and verify RED**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL because card controls, local preview containers, and deletion behavior are absent.

- [ ] **Step 3: Implement the TEMU card markup and state handling**

For each field, keep its current title and help text, hide the native input, and add a card control containing an icon tile, action title, supporting copy, and right-side plus. Add an adjacent `aria-live="polite"` local preview container. Bind both inputs to create object URLs and render thumbnails. On delete, rebuild the corresponding FileList through `replaceInputFiles`, revoke the removed URL, rerender, and capture the updated draft. During `restoreDraft`, render restored attachment files from the draft rather than discarding their visual state; keep library selection restoration untouched.

- [ ] **Step 4: Add the approved TEMU card styles**

Style `.temu-upload-card-control` with the existing surface, blue-gray border, rounded corners, icon tile, copy block, and plus affordance. Reuse the shared square preview and delete styles from Task 2. Keep the existing `.temu-library-selection-summary` and reference-library buttons separate.

- [ ] **Step 5: Run TEMU and related checks and verify GREEN**

Run: `npm run verify:file-upload-ui && npm run verify:prompt-optimization-ui && npm run verify:asset-library-selection`

Expected: all commands PASS.

### Task 4: Integration verification and visual QA

**Files:**
- Modify only files from Tasks 1–3 if verification exposes a scoped defect.

**Interfaces:**
- Consumes: completed SKU and TEMU upload UI.
- Produces: verified behavior matching the approved design spec.

- [ ] **Step 1: Run focused automated regression checks**

Run:

```powershell
npm run encoding:check
npm run verify:file-upload-ui
npm run verify:sku-image-ui
npm run verify:prompt-optimization-ui
npm run verify:asset-library-selection
npm run verify:multi-upload
```

Expected: every command exits 0 with no failures.

- [ ] **Step 2: Start the local app and visually inspect both workspaces**

Open the SKU and TEMU workspaces at desktop and narrow widths. Verify the native controls are invisible, keyboard activation opens the picker, local selection shows only square thumbnails plus `×`, deletion updates readiness/required validation, and library selection remains visually independent.

- [ ] **Step 3: Review the scoped diff**

Run: `git diff --check` and `git diff -- fileUploadUi.js index.html styles.css skuImageWorkspace.js promptOptimizationWorkspace.js package.json server/scripts/verifyFileUploadUi.js server/scripts/verifySkuImageUi.js server/scripts/verifyPromptOptimizationUi.js`

Expected: no whitespace errors, no filename rendering in local preview markup, and no unrelated changes included.

