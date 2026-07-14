# Compact Upload Preview and Library Save Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep multi-image upload panels compact with a horizontal thumbnail rail and let users manually save current local images into the reusable reference library.

**Architecture:** Extend the existing pure upload helper with pending-save selection, then wire five upload inputs to explicit library-save buttons. Reuse the existing reference-library upload API; keep current workflow files local while recording successful save identities for the current page session.

**Tech Stack:** Vanilla JavaScript, HTML/CSS, Express, existing reference asset API, Node.js verification scripts.

## Global Constraints

- Thumbnail rail stays one row high with approximately 66px square items and horizontal scrolling.
- Each upload entry still retains at most 8 images.
- Saving to the reference library is manual, never automatic.
- Successfully saved files are not submitted twice in the same page session.
- Failed saves keep all local files and remain retryable.
- No new runtime dependency and no server API change.
- Root UI and `ui-redesign-liquid-glass` mirror remain identical.

---

### Task 1: Pending-save behavior and compact layout contract

**Files:**
- Modify: `uploadFileCollection.js`
- Modify: `ui-redesign-liquid-glass/uploadFileCollection.js`
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `styles.css`
- Modify: `ui-redesign-liquid-glass/styles.css`

**Interfaces:**
- Consumes: current `File[]` and a `Set<string>` of identities saved in this page session.
- Produces: `filesPendingLibrarySave(files, savedIdentities) -> File[]` through `FrameUploadFiles`.

- [ ] **Step 1: Add failing pure and CSS contract checks**

Add to `verifyMultiImageUpload.js`:

```js
const { filesPendingLibrarySave } = require("../../uploadFileCollection");
assert.deepStrictEqual(filesPendingLibrarySave([a, b], new Set([fileIdentity(a)])), [b]);
assert(/\.upload-preview-grid\s*\{[\s\S]*?display:\s*flex;/.test(css));
assert(/overflow-x:\s*auto/.test(css));
assert(/flex:\s*0\s+0\s+66px/.test(css));
assert(/\.mini-upload\s*>\s*\.upload-copy/.test(css));
```

- [ ] **Step 2: Run the focused verifier and confirm RED**

Run: `npm run verify:multi-upload`

Expected: FAIL because `filesPendingLibrarySave` and compact rail CSS do not exist.

- [ ] **Step 3: Implement the pending-save helper**

Add and export:

```js
function filesPendingLibrarySave(files = [], savedIdentities = new Set()) {
  return files.filter((file) => !savedIdentities.has(fileIdentity(file)));
}
```

- [ ] **Step 4: Replace growing grid rules with a compact rail**

Use explicit `.upload-copy` selectors for the header text container. Make `.upload-preview-grid` a single-row flex rail with `overflow-x: auto`, `overflow-y: hidden`, scroll snapping, a thin scrollbar, and 66px fixed-basis thumbnail/add items. Keep filenames and remove controls inside each thumbnail.

- [ ] **Step 5: Run focused verification and confirm GREEN**

Run: `npm run verify:multi-upload`

Expected: PASS with the increased case count.

### Task 2: Manual save buttons and reference-library integration

**Files:**
- Modify: `index.html`
- Modify: `ui-redesign-liquid-glass/index.html`
- Modify: `app.js`
- Modify: `ui-redesign-liquid-glass/app.js`
- Modify: `styles.css`
- Modify: `ui-redesign-liquid-glass/styles.css`
- Modify: `server/scripts/verifyMultiImageUpload.js`

**Interfaces:**
- Consumes: `selectedUploadFiles`, `FrameUploadFiles.filesPendingLibrarySave`, `apiRequest`, and `refreshReferenceLibrary`.
- Produces: `savedLibraryFileIdentities: Map<string, Set<string>>`, `updateLibrarySaveButton(input)`, and `saveUploadFilesToLibrary(input, button)`.

- [ ] **Step 1: Add failing wiring assertions**

Assert that root HTML contains exactly five `[data-save-upload]` buttons targeting the five current file inputs, app code contains `savedLibraryFileIdentities`, calls `/api/reference-assets/upload`, filters through `filesPendingLibrarySave`, refreshes the library, and CSS contains `.upload-library-save`.

- [ ] **Step 2: Run focused verification and confirm RED**

Run: `npm run verify:multi-upload`

Expected: FAIL on missing save buttons or save-state wiring.

- [ ] **Step 3: Add explicit upload header classes and save buttons**

Change each mini-upload header to `<div class="upload-copy">`. Add a sibling button for every input:

```html
<button type="button" class="upload-library-save" data-save-upload="suiteProductFile" disabled>保存到素材库</button>
```

Use the corresponding input id for `referenceFile`, `suiteReferenceFile`, `singleProductFile`, and `singleReferenceFile`.

- [ ] **Step 4: Implement save state and button rendering**

Maintain one saved identity set per input id. `updateLibrarySaveButton(input)` sets `disabled` and copy according to: empty -> disabled “保存到素材库”; pending files -> enabled “保存到素材库”; all saved -> disabled “已保存”. Call it after selection, deletion, and save completion.

- [ ] **Step 5: Implement the manual save request**

`saveUploadFilesToLibrary(input, button)` must:

```js
const pending = FrameUploadFiles.filesPendingLibrarySave(
  selectedUploadFiles.get(input) || [],
  savedLibraryFileIdentities.get(input.id) || new Set()
);
const formData = new FormData();
pending.forEach((file) => formData.append("files", file));
const data = await apiRequest("/api/reference-assets/upload", { method: "POST", body: formData });
```

Match returned assets to pending files by file name and byte size, record successful file identities, call `refreshReferenceLibrary()`, update local feedback, and leave unconfirmed files retryable. Catch failures without clearing `selectedUploadFiles`.

- [ ] **Step 6: Register button listeners and style button states**

Bind every `[data-save-upload]` button to its input. Style the button as a compact secondary glass control with visible disabled, saving, success, and error states.

- [ ] **Step 7: Run focused and project verification**

Run: `npm run verify:multi-upload`

Expected: PASS.

Run: `npm run verify`

Expected: all existing and new verification scripts exit 0.

### Task 3: Browser acceptance

**Files:**
- Modify only feature files above if acceptance exposes a defect.

**Interfaces:**
- Consumes: completed compact upload and manual library save flow.
- Produces: verified desktop/narrow-screen presentation and reusable reference asset.

- [ ] **Step 1: Restart the local server and verify served assets**

Confirm `http://localhost:3000/`, `app.js`, and `uploadFileCollection.js` all return the current sources.

- [ ] **Step 2: Check layout at desktop and 375px viewport**

Verify the rail remains one row, the upload panel height does not increase with additional thumbnails, horizontal scrolling is available, and the save button remains reachable.

- [ ] **Step 3: Check save behavior**

With an authenticated local user, upload images, click “保存到素材库”, confirm “已保存”, open the reference library from another entry, and confirm the assets appear. Add one new image and confirm only the new image becomes pending.

- [ ] **Step 4: Final verification and diff review**

Run: `npm run verify`, `node --check app.js`, and `git diff --check`.

Expected: all commands exit 0. Review `git status --short` and preserve unrelated user changes.
