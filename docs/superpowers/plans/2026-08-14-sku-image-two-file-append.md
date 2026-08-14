# SKU Image Two-File Append Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make repeated SKU product-image selections append until two distinct images are retained instead of replacing the previous selection.

**Architecture:** Keep file-selection state in the existing SKU workspace mount adapter. Reuse `FrameUploadFiles.mergeImageFiles(current, incoming, 2)` for append, duplicate filtering, and the two-file bound, then synchronize previews, the native input, and controller state from that merged result.

**Tech Stack:** Browser JavaScript, CommonJS-compatible modules, Node.js `assert` verification scripts.

## Global Constraints

- Every new selection appends to the current SKU product-image selection.
- Retain at most two distinct images and never replace retained images when full.
- Ignore duplicate selections.
- Preserve deletion followed by another append and preserve one-time two-image selection.
- Do not change server APIs, generation behavior, HTML structure, or CSS.

---

### Task 1: Add the repeated-selection regression test

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js:1130-1180`

**Interfaces:**
- Consumes: `mount({ controller, document })` and the existing mounted adapter harness.
- Produces: `verifyMountedSelectionsAppendUntilTwo()`, a regression test invoked by `main()`.

- [ ] **Step 1: Write the failing test**

Add a test that dispatches three separate file-input changes and observes the real mounted preview and input state:

```js
function verifyMountedSelectionsAppendUntilTwo() {
  const { controller } = createScenario();
  const { byId, destroy } = createMountedAdapterHarness(controller);
  const files = byId("skuImageFiles");
  const first = Object.assign(new Blob(["first"], { type: "image/png" }), { name: "first.png" });
  const second = Object.assign(new Blob(["second"], { type: "image/png" }), { name: "second.png" });
  const third = Object.assign(new Blob(["third"], { type: "image/png" }), { name: "third.png" });

  files.files = [first];
  files.dispatchEvent({ type: "change" });
  files.files = [second];
  files.dispatchEvent({ type: "change" });

  assert.deepEqual(files.files, [first, second]);
  assert.equal(byId("skuImageFilePreviews").children.length, 2);

  files.files = [third];
  files.dispatchEvent({ type: "change" });
  assert.deepEqual(files.files, [first, second], "a third selection does not replace retained files");
  assert.equal(byId("skuImageFilePreviews").children.length, 2);
  destroy();
}
```

Call `verifyMountedSelectionsAppendUntilTwo()` from `main()` next to the existing mounted-preview test. This test catches the production bug where the change handler assigns only the latest `FileList`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run verify:sku-image-ui`

Expected: FAIL because `files.files` contains only `second`, not `[first, second]`.

### Task 2: Merge repeated SKU file selections

**Files:**
- Modify: `skuImageWorkspace.js:1-8`
- Modify: `skuImageWorkspace.js:513-520`
- Test: `server/scripts/verifySkuImageUi.js`

**Interfaces:**
- Consumes: `uploadFileCollection.mergeImageFiles(current, incoming, limit)` returning `{ files, duplicateCount, overflowCount }`.
- Produces: a mounted SKU file-input change handler that synchronizes the merged two-file selection.

- [ ] **Step 1: Inject the existing upload collection helper**

Extend the module wrapper with the browser global/CommonJS fallback and factory argument:

```js
const uploadFiles = root?.FrameUploadFiles
  || (typeof require === "function" ? require("./uploadFileCollection.js") : null);
const api = factory(lifecycle, fileUploadUi, uploadFiles);
```

Update the factory signature to `(lifecycle, fileUploadUi, uploadFiles) => {`.

- [ ] **Step 2: Implement the minimal merged-selection handler**

Replace the current overwrite logic with:

```js
bind("skuImageFiles", "change", (event) => {
  const incomingFiles = [...(event.target.files || [])];
  const merged = uploadFiles?.mergeImageFiles(selectedFiles, incomingFiles, 2)
    || { files: [...selectedFiles, ...incomingFiles].slice(0, 2) };
  revokePreviews();
  selectedFiles = merged.files;
  selectedFileCount = selectedFiles.length;
  previews = selectedFiles.map((file) => globalThis.URL?.createObjectURL?.(file) || "");
  fileUploadUi?.replaceInputFiles(event.target, selectedFiles);
  controller.setFiles(selectedFiles);
});
```

This is the only production behavior change.

- [ ] **Step 3: Run targeted verification**

Run: `npm run verify:sku-image-ui`

Expected: PASS, including the new repeated-selection regression test and existing removal/one-time selection cases.

Run: `npm run verify:file-upload-ui`

Expected: PASS, confirming the shared helper and native file-list synchronization remain valid.

- [ ] **Step 4: Check formatting and the focused diff**

Run: `git diff --check`

Expected: no output and exit code 0.

Run: `git diff -- skuImageWorkspace.js server/scripts/verifySkuImageUi.js`

Expected: only the helper injection, merged change handler, and regression test are changed.

- [ ] **Step 5: Commit the implementation**

```bash
git add skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "fix: append SKU image selections"
```
