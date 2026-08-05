# Single Canvas Library-First Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-canvas direct upload controls with two compact library-first selectors and keep image uploading inside the shared asset-library modal.

**Architecture:** Keep the existing `singleProductFile` and `singleReferenceFile` input IDs as hidden configuration anchors for `FrameAssetLibrary`, while exposing two buttons in the canvas that open the existing library modal through `data-reference-library-target`. Reuse the existing library fetch, selection, upload, and generation mapping; only adapt the single-canvas DOM, summary rendering, modal copy, and layout.

**Tech Stack:** Static HTML, CSS, browser JavaScript, Node.js assertion scripts.

## Global Constraints

- Only the single-image canvas and the shared reference-library modal may change; other upload entry points must keep their current behavior.
- The single-canvas main surface must not open the native file picker.
- `singleProductFile` and `singleReferenceFile` must remain the generation input IDs.
- No new dependency, asset category, search, filter, backend endpoint, or storage protocol.
- Desktop layout shows the two selectors side by side; narrow screens stack them without overflow.

---

### Task 1: Single-canvas library-first selectors

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `index.html:542-587`
- Modify: `app.js:432-448, 521-530, 1852-1867`
- Modify: `styles.css:5021-5067, 5215-5295`

**Interfaces:**
- Consumes: existing `data-reference-library-target`, `assetLibrarySelection.configure(inputId, { multiple })`, and `openReferenceLibrary(inputId)` behavior.
- Produces: hidden `#singleProductFile` and `#singleReferenceFile` inputs; visible `.single-material-picker` buttons; summary nodes `#singleProductFileLabel` and `#singleReferenceFileLabel`.

- [ ] **Step 1: Write the failing structure assertions**

Add assertions that isolate the single-workspace HTML and require the new structure:

```js
const singleInspector = html.slice(
  html.indexOf('<aside class="brief-inspector single-inspector">'),
  html.indexOf('<section class="canvas-workspace single-workspace">')
);
const singleWorkspace = html.slice(
  html.indexOf('<section class="canvas-workspace single-workspace">'),
  html.indexOf('<aside class="ai-assistant single-assistant">')
);

assert(!singleInspector.includes('id="singleProductFile"'), "single product selection should leave the inspector");
assert(singleWorkspace.includes('class="single-material-pickers"'), "single canvas should expose a compact material picker row");
for (const inputId of ["singleProductFile", "singleReferenceFile"]) {
  assert(singleWorkspace.includes(`id="${inputId}"`), `${inputId} should remain a canvas-scoped library anchor`);
  assert(singleWorkspace.includes(`data-reference-library-target="${inputId}"`), `${inputId} should open the library from the canvas`);
}
assert(!singleWorkspace.includes('data-save-upload="singleProductFile"'), "single product selection should not expose a save row");
assert(!singleWorkspace.includes('data-save-upload="singleReferenceFile"'), "single reference selection should not expose a save row");
assert.strictEqual((html.match(/data-save-upload=/g) || []).length, 3, "only non-single direct uploads should keep manual library saving");
```

Update the reusable-input inventory assertions so the two single inputs still require `multiple` and a library target, but no longer require a direct-upload control.

- [ ] **Step 2: Run the test and verify the expected failure**

Run:

```powershell
npm run verify:multi-upload
```

Expected: FAIL because `.single-material-pickers` is absent and `singleProductFile` still lives in the inspector.

- [ ] **Step 3: Move the two inputs and render compact library buttons**

Replace the inspector upload block and the existing reference frame with one canvas-scoped material section:

```html
<section class="single-materials-frame">
  <div class="frame-label"><span>MATERIALS</span><b>上传素材</b></div>
  <div class="single-material-pickers">
    <div class="single-material-picker-wrap">
      <input type="file" id="singleProductFile" accept="image/*" multiple hidden>
      <button type="button" class="single-material-picker" data-reference-library-target="singleProductFile">
        <span>＋</span>
        <span><strong>选择白底产品图</strong><small id="singleProductFileLabel">从素材库选择</small></span>
      </button>
    </div>
    <div class="single-material-picker-wrap">
      <input type="file" id="singleReferenceFile" accept="image/*" multiple hidden>
      <button type="button" class="single-material-picker" data-reference-library-target="singleReferenceFile">
        <span>＋</span>
        <span><strong>选择参考图</strong><small id="singleReferenceFileLabel">从素材库选择</small></span>
      </button>
    </div>
  </div>
</section>
```

Keep `.output-frame` immediately after this section inside `.single-canvas-area`.

- [ ] **Step 4: Remove orphaned direct-upload JavaScript and update selection summaries**

Remove the `singleProductFile` branch from `updateUploadLabel`, remove `setupMiniUpload("#singleProductFile")`, and remove the `#singleReferenceFile` native change listener. Update the library-only summaries:

```js
if (inputId === "singleReferenceFile") {
  document.querySelector("#singleReferenceFileLabel").textContent = count
    ? `已从素材库选择 ${count} 张`
    : "从素材库选择";
}
if (inputId === "singleProductFile") {
  document.querySelector("#singleProductFileLabel").textContent = count
    ? `已从素材库选择 ${count} 张`
    : "从素材库选择";
}
```

- [ ] **Step 5: Add the compact layout**

Change the single canvas to a full-width material row above the output and add focused selectors:

```css
.single-canvas-area {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(560px, 1fr);
}

.single-materials-frame {
  display: grid;
  gap: 10px;
}

.single-material-pickers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.single-material-picker {
  width: 100%;
  min-height: 72px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  text-align: left;
  border: 1px dashed var(--line-strong);
  border-radius: var(--control-radius);
  background: var(--surface-soft);
}

@media (max-width: 760px) {
  .single-material-pickers { grid-template-columns: 1fr; }
}
```

Match the surrounding project tokens and remove single-reference preview selectors made obsolete by this change; do not alter shared `.reference-visual` styles used elsewhere.

- [ ] **Step 6: Run the focused checks**

Run:

```powershell
npm run verify:multi-upload
npm run verify:generation-ui
```

Expected: both commands PASS; the reusable input IDs remain present and generation UI assertions continue to pass.

- [ ] **Step 7: Commit Task 1**

```powershell
git add server/scripts/verifyMultiImageUpload.js index.html app.js styles.css
git commit -m "feat: make single canvas uploads library first"
```

---

### Task 2: Asset-library upload and empty-state clarity

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `index.html:1105-1114`
- Modify: `app.js:1948-1953, 2047-2056`

**Interfaces:**
- Consumes: `#referenceLibraryUpload`, `refreshReferenceLibrary()`, `referenceLibraryTargetId`, and `/api/reference-assets/upload`.
- Produces: visible “上传图片” control and `#referenceLibraryUploadFeedback` status text inside the modal.

- [ ] **Step 1: Write failing modal assertions**

Add exact assertions for the simplified upload copy and feedback node:

```js
assert(/id="referenceLibraryUpload"[^>]*multiple/.test(html), "asset library should accept multiple image uploads");
assert(html.includes("上传图片"), "asset library should expose a concise upload action");
assert(html.includes('id="referenceLibraryUploadFeedback"'), "asset library should expose upload feedback");
assert(app.includes('document.querySelector("#referenceLibraryUploadFeedback")'), "library uploads should update modal-local feedback");
```

- [ ] **Step 2: Run the test and verify the expected failure**

Run:

```powershell
npm run verify:multi-upload
```

Expected: FAIL because `referenceLibraryUploadFeedback` does not exist.

- [ ] **Step 3: Simplify the modal upload and empty-state copy**

Change the existing modal upload label and add an `aria-live` node:

```html
<label class="reference-library-upload">
  <input type="file" id="referenceLibraryUpload" accept="image/*" multiple>
  <span>＋</span> 上传图片
</label>
<p class="reference-library-upload-feedback" id="referenceLibraryUploadFeedback" aria-live="polite"></p>
```

Use this empty state in `renderReferenceLibrary()`:

```js
grid.innerHTML = '<p class="reference-library-empty">素材库还是空的。点击上方“上传图片”添加第一张素材。</p>';
```

- [ ] **Step 4: Keep upload success and failure inside the modal**

Replace the upload change handler body with explicit modal feedback while preserving the current target and selection:

```js
document.querySelector("#referenceLibraryUpload").addEventListener("change", async (event) => {
  const files = [...event.target.files];
  if (!files.length) return;
  const feedback = document.querySelector("#referenceLibraryUploadFeedback");
  const formData = new FormData();
  files.forEach((file) => formData.append("files", file));
  feedback.textContent = "正在上传…";
  try {
    await apiRequest("/api/reference-assets/upload", { method: "POST", body: formData });
    event.target.value = "";
    await refreshReferenceLibrary();
    feedback.textContent = `已上传 ${files.length} 张图片，可直接选择使用`;
  } catch (error) {
    feedback.textContent = error.message || "上传失败，请重试";
  }
});
```

- [ ] **Step 5: Run focused and full verification**

Run:

```powershell
npm run verify:multi-upload
npm run verify:generation-ui
npm run verify
```

Expected: all commands PASS with no new warnings or encoding failures.

- [ ] **Step 6: Browser verification**

Open the local app and verify:

1. The inspector has no product-image upload block.
2. Two compact selectors appear side by side above the output canvas.
3. Clicking either selector opens the library and never opens the native file picker.
4. Uploading inside the library refreshes the grid and reports success.
5. Confirming a product or reference selection updates only the corresponding selector count.
6. At widths below 760 px, selectors stack without clipping.

- [ ] **Step 7: Commit Task 2**

```powershell
git add server/scripts/verifyMultiImageUpload.js index.html app.js
git commit -m "feat: centralize single canvas uploads in asset library"
```
