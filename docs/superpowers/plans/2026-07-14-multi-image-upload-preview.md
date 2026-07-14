# Multi-Image Upload Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every product/reference image picker retain up to eight images across repeated selections, show removable thumbnail previews, and keep draft assets synchronized.

**Architecture:** Add a small browser/Node-compatible pure helper for file identity, append/deduplicate/limit, and removal. Keep DOM rendering and object-URL ownership in the existing app, but make all change/delete paths use one normalized per-input file collection before persisting draft assets.

**Tech Stack:** Vanilla JavaScript, DOM APIs, Node.js assertion-based verification scripts, existing HTML/CSS.

## Global Constraints

- Each upload entry retains at most 8 images.
- Duplicate identity is `name + size + lastModified`.
- Repeated selection appends; it does not replace existing images.
- Every thumbnail has an accessible per-image delete button.
- No new runtime dependency and no server API change.
- Preserve the promoted root UI and `ui-redesign-liquid-glass` mirror.

---

### Task 1: Pure file-collection behavior

**Files:**
- Create: `uploadFileCollection.js`
- Create: `ui-redesign-liquid-glass/uploadFileCollection.js`
- Create: `server/scripts/verifyMultiImageUpload.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: file-like objects with `name`, `size`, and `lastModified`.
- Produces: `fileIdentity(file) -> string`, `mergeImageFiles(current, incoming, limit = 8) -> { files, duplicateCount, overflowCount }`, and `removeImageFile(files, identity) -> File[]` through `window.FrameUploadFiles` and `module.exports`.

- [ ] **Step 1: Write the failing verification script**

```js
const assert = require("assert");
const { fileIdentity, mergeImageFiles, removeImageFile } = require("../../uploadFileCollection");

const file = (name, size, lastModified) => ({ name, size, lastModified });
const a = file("a.png", 10, 1);
const b = file("b.png", 20, 2);

assert.deepStrictEqual(mergeImageFiles([a], [b]).files, [a, b]);
assert.strictEqual(mergeImageFiles([a], [a]).duplicateCount, 1);
assert.strictEqual(mergeImageFiles([], Array.from({ length: 9 }, (_, i) => file(`${i}.png`, i, i))).files.length, 8);
assert.deepStrictEqual(removeImageFile([a, b], fileIdentity(a)), [b]);
console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
```

- [ ] **Step 2: Run the script and verify RED**

Run: `node server/scripts/verifyMultiImageUpload.js`

Expected: FAIL with `Cannot find module '../../uploadFileCollection'`.

- [ ] **Step 3: Implement the minimal pure helper**

```js
(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameUploadFiles = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function fileIdentity(file) {
    return `${file?.name || ""}::${Number(file?.size) || 0}::${Number(file?.lastModified) || 0}`;
  }

  function mergeImageFiles(current = [], incoming = [], limit = 8) {
    const files = [...current];
    const seen = new Set(files.map(fileIdentity));
    let duplicateCount = 0;
    let overflowCount = 0;
    for (const file of incoming) {
      const identity = fileIdentity(file);
      if (seen.has(identity)) { duplicateCount += 1; continue; }
      if (files.length >= limit) { overflowCount += 1; continue; }
      seen.add(identity);
      files.push(file);
    }
    return { files, duplicateCount, overflowCount };
  }

  function removeImageFile(files = [], identity) {
    return files.filter((file) => fileIdentity(file) !== identity);
  }

  return { fileIdentity, mergeImageFiles, removeImageFile };
});
```

- [ ] **Step 4: Register and run verification**

Create the same helper file in the promoted UI mirror. Add `"verify:multi-upload": "node server/scripts/verifyMultiImageUpload.js"` to `package.json` and include it in `verify`.

Run: `npm run verify:multi-upload`

Expected: PASS with `{ "ok": true, "cases": 4 }`.

- [ ] **Step 5: Commit**

```bash
git add uploadFileCollection.js ui-redesign-liquid-glass/uploadFileCollection.js server/scripts/verifyMultiImageUpload.js package.json
git commit -m "test: define multi-image file collection behavior"
```

### Task 2: Unified append, preview, and delete UI

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `ui-redesign-liquid-glass/index.html`
- Modify: `ui-redesign-liquid-glass/app.js`
- Modify: `ui-redesign-liquid-glass/styles.css`
- Modify: `server/scripts/verifyMultiImageUpload.js`

**Interfaces:**
- Consumes: Task 1 `window.FrameUploadFiles` API and existing `persistUploadedAssets(input, files)`.
- Produces: `selectedUploadFiles: Map<HTMLInputElement, File[]>`, `handleUploadSelection(input, zone, incoming, options)`, and thumbnail buttons with `data-upload-remove`.

- [ ] **Step 1: Extend verification for browser wiring**

Read root HTML, app, and CSS and assert:

```js
assert(html.includes('<script src="uploadFileCollection.js"></script>'));
assert(/const selectedUploadFiles = new Map\(\)/.test(app));
assert(/mergeImageFiles\(current, incoming, 8\)/.test(app));
assert(/data-upload-remove/.test(app));
assert(/input\.value\s*=\s*""/.test(app));
assert(/\.upload-preview-remove/.test(css));
assert.strictEqual(html, mirrorHtml);
assert.strictEqual(app, mirrorApp);
assert.strictEqual(css, mirrorCss);
assert.strictEqual(helper, mirrorHelper);
```

- [ ] **Step 2: Run verification and verify RED**

Run: `npm run verify:multi-upload`

Expected: FAIL on the missing helper script tag or state map.

- [ ] **Step 3: Load the helper before the app**

In both HTML files, replace the final script with:

```html
<script src="uploadFileCollection.js"></script>
<script src="app.js"></script>
```

- [ ] **Step 4: Add persistent per-input collections and shared selection handling**

Add `const selectedUploadFiles = new Map();`, then make every file-input change handler call a shared function which merges `selectedUploadFiles.get(input) || []` with `[...input.files]`, stores the result, clears `input.value`, renders it, updates helper text, and returns duplicate/overflow feedback.

The shared merge must call:

```js
const result = FrameUploadFiles.mergeImageFiles(current, incoming, 8);
selectedUploadFiles.set(input, result.files);
input.value = "";
renderUploadPreview(input, zone, result.files, options);
```

- [ ] **Step 5: Render accessible removal controls**

For every `.upload-preview-thumb`, append:

```js
const remove = document.createElement("button");
remove.type = "button";
remove.className = "upload-preview-remove";
remove.dataset.uploadRemove = FrameUploadFiles.fileIdentity(file);
remove.setAttribute("aria-label", `删除 ${file.name || "图片"}`);
remove.textContent = "×";
remove.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  const next = FrameUploadFiles.removeImageFile(selectedUploadFiles.get(input) || [], remove.dataset.uploadRemove);
  selectedUploadFiles.set(input, next);
  renderUploadPreview(input, zone, next, options);
  updateUploadLabel(input, next, options);
});
```

Only append `.upload-add-thumb` when `visibleFiles.length < 8`.

- [ ] **Step 6: Style the remove button and grid states**

```css
.upload-preview-remove {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255,255,255,.72);
  border-radius: 999px;
  color: #fff;
  background: rgba(18,24,36,.72);
  cursor: pointer;
}

.upload-preview-remove:hover,
.upload-preview-remove:focus-visible { background: #d84f58; }
```

- [ ] **Step 7: Run focused verification**

Run: `npm run verify:multi-upload`

Expected: PASS with all pure and wiring cases.

- [ ] **Step 8: Commit**

```bash
git add index.html app.js styles.css ui-redesign-liquid-glass/index.html ui-redesign-liquid-glass/app.js ui-redesign-liquid-glass/styles.css server/scripts/verifyMultiImageUpload.js
git commit -m "feat: add appendable image upload previews"
```

### Task 3: Regression and browser verification

**Files:**
- Modify only if verification exposes a defect in files from Tasks 1-2.

**Interfaces:**
- Consumes: completed multi-image uploader.
- Produces: verified desktop and narrow-screen behavior with no existing suite regression.

- [ ] **Step 1: Run encoding and UI checks**

Run: `npm run encoding:check`

Expected: `Encoding check passed.`

Run: `npm run verify:ui-v2`

Expected: `{ "ok": true, "cases": 29 }` or the updated expected case count if the verifier adds mirror checks.

- [ ] **Step 2: Run the complete project verification**

Run: `npm run verify`

Expected: exit code 0 with every verifier passing.

- [ ] **Step 3: Browser acceptance check**

Start the local app, log in using the existing local account, and verify the suite product upload at desktop and narrow viewport widths: select two images together, append one, reselect a duplicate, fill to eight, confirm the add tile hides, remove a middle image, and confirm the add tile returns.

- [ ] **Step 4: Review the final diff**

Run: `git diff --check` and `git status --short`.

Expected: no whitespace errors; only intended files are modified by this feature.

- [ ] **Step 5: Commit any verification-only correction**

If Task 3 required a correction, stage only its affected feature files and commit:

```bash
git commit -m "fix: polish multi-image upload interactions"
```
