# Precision Replacement Reference Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow users to see and remove precision replacement references one at a time without deleting the source file from the shared asset library.

**Architecture:** Extend the existing `FrameAssetLibrary` facade with one narrow per-input removal method backed by the current selection store. The precision workspace renders replacement-reference thumbnails from the selected assets and synchronizes removals across the shared selection, resolved task assets, and `replacementReferenceIds` submission state.

**Tech Stack:** Browser JavaScript, HTML, scoped CSS, Node.js verification scripts.

## Global Constraints

- Removal affects only the current precision work order; it must not call the reference-library delete API.
- Historical task assets remain stored for audit history but must not enter future exact-edit submissions after removal.
- Only the “指定替换参照” card gains per-item removal in this change.
- Existing object-replacement validation remains the final guard when no replacement reference is selected.
- Preserve unrelated working-tree changes in `index.html`, `app.js`, and verification scripts.

---

### Task 1: Add narrow per-input removal to the asset-library facade

**Files:**
- Modify: `app.js:2075-2079`
- Test: `server/scripts/verifyGenerationUi.js:190-198`

**Interfaces:**
- Consumes: `assetLibrarySelection.get(inputId)` and `assetLibrarySelection.replace(inputId, assets)`.
- Produces: `window.FrameAssetLibrary.remove(inputId, assetId): Asset[]`, returning the remaining selection and notifying existing subscribers through `replace()`.

- [ ] **Step 1: Write the failing facade-contract check**

Add this assertion beside the existing asset-library cleanup checks in `server/scripts/verifyGenerationUi.js` and increment the reported case count by one:

```js
expect(
  app.includes("remove: (inputId, assetId) => assetLibrarySelection.replace(") &&
    app.includes("assetLibrarySelection.get(inputId).filter((asset) => asset.id !== assetId)"),
  "Asset library facade removes one selected asset without deleting the library file"
);
```

- [ ] **Step 2: Run the focused check and verify RED**

Run:

```powershell
npm.cmd run verify:generation-ui
```

Expected: FAIL with `Asset library facade removes one selected asset without deleting the library file` because the facade exposes only `get`, `subscribe`, and `open`.

- [ ] **Step 3: Implement the minimal facade method**

Update `window.FrameAssetLibrary` in `app.js` without exposing the selection store itself:

```js
window.FrameAssetLibrary = {
  get: (inputId) => assetLibrarySelection.get(inputId),
  remove: (inputId, assetId) => assetLibrarySelection.replace(
    inputId,
    assetLibrarySelection.get(inputId).filter((asset) => asset.id !== assetId)
  ),
  subscribe: (listener) => assetLibrarySelection.subscribe(listener),
  open: openReferenceLibrary
};
```

- [ ] **Step 4: Run the focused check and verify GREEN**

Run:

```powershell
npm.cmd run verify:generation-ui
```

Expected: PASS with the updated case count.

- [ ] **Step 5: Commit only Task 1 changes**

Review `git diff -- app.js server/scripts/verifyGenerationUi.js` first. Stage only Task 1 hunks if either file contains earlier work, then commit:

```powershell
git add -p -- app.js server/scripts/verifyGenerationUi.js
git commit -m "feat: remove one asset library selection"
```

### Task 2: Render and remove precision replacement references

**Files:**
- Modify: `index.html:729-734`
- Modify: `precisionWorkspace.js:206-248, 507-580`
- Modify: `styles.css:8354-8365`
- Test: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: `window.FrameAssetLibrary.get("precisionReplacementFile")`, `window.FrameAssetLibrary.remove(inputId, assetId)`, `asset.metadata.referenceAssetId`, and `state.libraryTaskAssets` keys shaped as `precisionReplacementFile:<referenceAssetId>`.
- Produces: `renderReplacementReferences(assets)`, `syncReplacementLibrarySelection(assets)`, and `removeReplacementReference(asset)`. `createExactEdit()` continues to consume only `state.replacementAssets`.

- [ ] **Step 1: Write failing UI and state-synchronization checks**

Add these checks to `server/scripts/verifyPrecisionUi.js` and update the reported case count:

```js
expect(
  precisionWorkspaceHtml.includes('id="precisionReplacementList"') &&
    precisionWorkspaceHtml.includes('aria-live="polite"'),
  "Replacement references expose a live per-item list"
);
expect(styles.includes(".precision-replacement-list") && styles.includes(".precision-replacement-remove"), "Replacement references have scoped list and remove styles");
expect(workspace.includes("function renderReplacementReferences(assets)"), "Precision workspace renders selected replacement references");
expect(workspace.includes("function syncReplacementLibrarySelection(assets)"), "Library replacement changes synchronize resolved task assets");
expect(workspace.includes('window.FrameAssetLibrary?.remove("precisionReplacementFile", referenceAssetId)'), "Removing a replacement updates the shared selection");
expect(
  workspace.includes("state.replacementAssets = state.replacementAssets.filter") &&
    workspace.includes("state.libraryTaskAssets.delete(cacheKey)"),
  "Removing a replacement clears submission and task-asset state"
);
```

- [ ] **Step 2: Run the precision UI check and verify RED**

Run:

```powershell
npm.cmd run verify:precision-ui
```

Expected: FAIL with `Replacement references expose a live per-item list` because the compact card currently contains only the picker button and summary.

- [ ] **Step 3: Add the replacement-reference list container**

Inside the `precisionReplacementFile` picker wrapper in `index.html`, immediately after the picker button, add:

```html
<div class="precision-replacement-list" id="precisionReplacementList" aria-live="polite"></div>
```

Do not add list containers to the source, product-angle, or layout-reference cards.

- [ ] **Step 4: Add scoped compact-list styles**

Extend the existing precision material styles in `styles.css`:

```css
.precision-material-picker-wrap { display:flex; flex-direction:column; min-width:0; }
.precision-replacement-list { display:grid; gap:6px; }
.precision-replacement-list:empty { display:none; }
.precision-replacement-item { align-items:center; background:rgba(255,255,255,.35); border:1px solid var(--line); border-radius:10px; display:grid; gap:7px; grid-template-columns:28px minmax(0,1fr) 24px; padding:5px; }
.precision-replacement-item img { border-radius:7px; height:28px; object-fit:cover; width:28px; }
.precision-replacement-item span { font-size:9px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.precision-replacement-remove { align-items:center; background:transparent; border:0; color:var(--muted); display:flex; height:24px; justify-content:center; padding:0; width:24px; }
.precision-replacement-remove:hover,.precision-replacement-remove:focus-visible { color:var(--danger); }
```

Keep all selectors precision-scoped and retain the existing responsive material grid.

- [ ] **Step 5: Implement rendering and idempotent per-item removal**

Add these helpers near `resolveLibrarySelections()` in `precisionWorkspace.js`:

```js
function renderReplacementReferences(assets) {
  const list = byId("precisionReplacementList");
  list.innerHTML = "";
  assets.forEach((asset) => {
    const item = document.createElement("div");
    item.className = "precision-replacement-item";

    const image = document.createElement("img");
    image.src = assetUrl(asset);
    image.alt = asset.fileName || "替换参照";

    const name = document.createElement("span");
    name.textContent = asset.fileName || "替换参照";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "precision-replacement-remove";
    remove.setAttribute("aria-label", `删除 ${name.textContent}`);
    remove.textContent = "×";
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeReplacementReference(asset);
    });

    item.append(image, name, remove);
    list.append(item);
  });
}

function removeReplacementReference(asset) {
  const referenceAssetId = asset.metadata?.referenceAssetId || asset.id;
  const cacheKey = `precisionReplacementFile:${referenceAssetId}`;
  const taskAssetId = state.libraryTaskAssets.get(cacheKey)?.id || asset.id;

  window.FrameAssetLibrary?.remove("precisionReplacementFile", referenceAssetId);
  state.libraryTaskAssets.delete(cacheKey);
  state.replacementAssets = state.replacementAssets.filter((candidate) =>
    candidate.id !== taskAssetId && candidate.metadata?.referenceAssetId !== referenceAssetId
  );

  const selected = window.FrameAssetLibrary?.get("precisionReplacementFile") || [];
  const taskOnly = state.replacementAssets.filter((candidate) => !candidate.metadata?.referenceAssetId);
  renderReplacementReferences([...selected, ...taskOnly]);
  byId("precisionReplacementLabel").textContent = selected.length || taskOnly.length
    ? `已指定 ${selected.length + taskOnly.length} 张准确替换参照`
    : "从素材库选择";
  feedback("已移除指定替换参照；素材库原文件仍保留。", "success");
}
```

This deliberately performs no network request. The filter is idempotent when an asset is already absent.

- [ ] **Step 6: Synchronize modal deselection and resolved task assets**

Add a helper that derives retained library-backed task assets from the latest selected reference IDs:

```js
function syncReplacementLibrarySelection(assets) {
  const selectedIds = new Set(assets.map((asset) => asset.id));
  for (const [cacheKey, taskAsset] of state.libraryTaskAssets.entries()) {
    if (!cacheKey.startsWith("precisionReplacementFile:")) continue;
    const referenceAssetId = cacheKey.slice("precisionReplacementFile:".length);
    if (selectedIds.has(referenceAssetId)) continue;
    state.libraryTaskAssets.delete(cacheKey);
    state.replacementAssets = state.replacementAssets.filter((asset) => asset.id !== taskAsset?.id);
  }
  state.replacementAssets = state.replacementAssets.filter((asset) =>
    !asset.metadata?.referenceAssetId || selectedIds.has(asset.metadata.referenceAssetId)
  );
}
```

In the existing `FrameAssetLibrary.subscribe` replacement branch, call the helper before rendering:

```js
if (inputId === "precisionReplacementFile") {
  syncReplacementLibrarySelection(assets);
  renderReplacementReferences(assets);
  byId("precisionReplacementLabel").textContent = countCopy;
}
```

The subscription already keeps the selected library objects visible while `resolveLibrarySelections()` creates task assets. In `open()`, immediately after restoring `state.replacementAssets`, restore the persisted list and summary so reopened work orders also expose removal controls:

```js
state.replacementAssets = state.workspace.assets.filter((asset) =>
  asset.type === "replacement_reference" && asset.metadata?.precisionItemId === state.itemId
);
renderReplacementReferences(state.replacementAssets);
byId("precisionReplacementLabel").textContent = state.replacementAssets.length
  ? `已指定 ${state.replacementAssets.length} 张准确替换参照`
  : "从素材库选择";
```

- [ ] **Step 7: Run focused checks and verify GREEN**

Run:

```powershell
npm.cmd run verify:precision-ui
npm.cmd run verify:asset-library-selection
node --check precisionWorkspace.js
node --check app.js
```

Expected: all commands exit 0; the precision UI output reports the updated case count.

- [ ] **Step 8: Run adjacent precision regressions**

Run:

```powershell
npm.cmd run verify:precision-domain
npm.cmd run verify:precision-region-selection
npm.cmd run verify:precision-source-metadata
```

Expected: all commands exit 0 with no assertion failures.

- [ ] **Step 9: Review the surgical diff**

Run:

```powershell
git diff --check
git diff -- app.js index.html precisionWorkspace.js styles.css server/scripts/verifyGenerationUi.js server/scripts/verifyPrecisionUi.js
```

Verify every changed production line maps to the per-item replacement removal request and that unrelated existing edits remain intact.

- [ ] **Step 10: Commit Task 2 changes**

Stage only the Task 2 hunks if any file contains unrelated work:

```powershell
git add -p -- index.html precisionWorkspace.js styles.css server/scripts/verifyPrecisionUi.js
git commit -m "feat: remove precision references individually"
```
