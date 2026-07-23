# Reference Asset Stale Selection Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent deleted reference-asset IDs from remaining selected or reaching task asset reuse requests.

**Architecture:** Extend the existing browser-side selection store with a global asset-removal operation. The UI uses it immediately after deletion and performs one current-library preflight before creating task assets, filtering unavailable selections while keeping the backend's strict 404 validation unchanged.

**Tech Stack:** Browser JavaScript, CommonJS verification scripts, Node.js `assert/strict`, npm scripts.

## Global Constraints

- Keep backend unknown-ID behavior strict: `404 NOT_FOUND` remains unchanged.
- Do not change upload deduplication, deletion storage semantics, or generation providers.
- Preserve valid selections when one stale selection is removed.
- Show a clear reselection error only when an input has no valid selected library asset left.

---

## File Structure

- Modify `assetLibrarySelection.js`: own cross-input removal of a selected asset ID.
- Modify `server/scripts/verifyAssetLibrarySelection.js`: behavior-level regression coverage for cross-input removal and notifications.
- Modify `app.js`: synchronize deletion and preflight library IDs before task asset creation.
- Modify `server/scripts/verifyGenerationUi.js`: structural verification that both UI paths use the synchronization helper.

### Task 1: Remove a Deleted Asset From Every Confirmed Selection

**Files:**
- Modify: `assetLibrarySelection.js`
- Test: `server/scripts/verifyAssetLibrarySelection.js`

**Interfaces:**
- Consumes: `assetId: string` passed to the selection store.
- Produces: `removeAsset(assetId): string[]`, returning affected input IDs and notifying each affected subscriber once.

- [ ] **Step 1: Write the failing selection-store test**

Add two inputs containing `ref-a`, clear prior notifications, call the wished-for API, and assert that only `ref-a` is removed:

```js
store.replace("multi", [a, b]);
store.replace("single", [a]);
changes.length = 0;

assert.deepEqual(store.removeAsset("ref-a").sort(), ["multi", "single"]);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-b"]);
assert.deepEqual(store.get("single"), []);
assert.deepEqual(changes, [["multi", ["ref-b"]], ["single", []]]);
assert.deepEqual(store.removeAsset("missing"), []);
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:asset-library-selection`

Expected: FAIL with `TypeError: store.removeAsset is not a function`.

- [ ] **Step 3: Implement the minimal global removal operation**

Add this method inside `createSelectionStore` and expose it in the returned store API:

```js
function removeAsset(assetId) {
  const affectedInputIds = [];
  selections.forEach((assets, inputId) => {
    const remaining = assets.filter((asset) => asset.id !== assetId);
    if (remaining.length === assets.length) return;
    selections.set(inputId, remaining);
    notify(inputId);
    affectedInputIds.push(inputId);
  });
  return affectedInputIds;
}

return { clear, configure, get, removeAsset, replace, subscribe, toggle };
```

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm run verify:asset-library-selection`

Expected: PASS with JSON containing `"ok": true`.

- [ ] **Step 5: Commit the selection-store change**

```powershell
git add -- assetLibrarySelection.js server/scripts/verifyAssetLibrarySelection.js
git commit -m "fix: clear deleted reference selections"
```

### Task 2: Synchronize Deletion and Preflight Task Reuse

**Files:**
- Modify: `app.js`
- Test: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: current `referenceLibraryAssets`, workflow asset records with `libraryAssetId` and `sourceInputId`, and `assetLibrarySelection.removeAsset`.
- Produces: `removeReferenceAssetFromSelections(assetId)` for local synchronization and `reconcileWorkflowLibraryAssets(assets)` returning only workflow assets whose library IDs still exist.

- [ ] **Step 1: Write failing UI integration assertions**

Add assertions that require a shared cleanup helper, tolerant delete-404 handling, and a preflight before the asset loop:

```js
expect(app.includes("function removeReferenceAssetFromSelections"), "Deleted references have one shared local cleanup path");
expect(app.includes("assetLibrarySelection.removeAsset(assetId)"), "Deleted references are removed from every confirmed input selection");
expect(app.includes("if (error.status !== 404) throw error"), "Already-deleted reference cleanup tolerates only NOT_FOUND");
expect(app.includes("async function reconcileWorkflowLibraryAssets"), "Task creation preflights selected reference IDs");
expect(app.includes("await reconcileWorkflowLibraryAssets(assets)"), "Task asset creation uses the preflight result");
expect(app.includes("所选参考素材已被删除，请重新选择后再试"), "Stale-only inputs receive an actionable message");
```

- [ ] **Step 2: Run the focused UI check and verify RED**

Run: `npm run verify:generation-ui`

Expected: FAIL at `Deleted references have one shared local cleanup path`.

- [ ] **Step 3: Add the shared local cleanup helper and use it after deletion**

Add a helper near the reference-library rendering code:

```js
function removeReferenceAssetFromSelections(assetId) {
  referenceLibrarySelectedIds.delete(assetId);
  const affectedInputIds = assetLibrarySelection.removeAsset(assetId);
  affectedInputIds.forEach(renderLibrarySelectionSummary);
}
```

Update the delete handler so a concurrent/already-completed deletion still clears stale state, while other failures remain visible:

```js
try {
  await apiRequest(`/api/reference-assets/${asset.id}`, { method: "DELETE" });
} catch (error) {
  if (error.status !== 404) throw error;
}
removeReferenceAssetFromSelections(asset.id);
await refreshReferenceLibrary();
```

- [ ] **Step 4: Add one current-library preflight before task asset creation**

Add a function that fetches the current IDs once, removes missing IDs from local selections, preserves valid workflow assets, and rejects only inputs whose entire library selection disappeared:

```js
async function reconcileWorkflowLibraryAssets(assets) {
  const libraryAssets = assets.filter((asset) => asset.libraryAssetId);
  if (!libraryAssets.length) return assets;

  const data = await apiRequest("/api/reference-assets?limit=200", { method: "GET" });
  referenceLibraryAssets = data.assets || [];
  const availableIds = new Set(referenceLibraryAssets.map((asset) => asset.id));
  const unavailableIds = new Set(
    libraryAssets.map((asset) => asset.libraryAssetId).filter((id) => !availableIds.has(id))
  );
  unavailableIds.forEach(removeReferenceAssetFromSelections);

  const validLibraryInputIds = new Set(
    libraryAssets.filter((asset) => availableIds.has(asset.libraryAssetId)).map((asset) => asset.sourceInputId)
  );
  const invalidInput = libraryAssets.find(
    (asset) => unavailableIds.has(asset.libraryAssetId) && !validLibraryInputIds.has(asset.sourceInputId)
  );
  if (invalidInput) throw new Error("所选参考素材已被删除，请重新选择后再试");

  return assets.filter((asset) => !asset.libraryAssetId || availableIds.has(asset.libraryAssetId));
}
```

At the beginning of `createBackendAssets`, reconcile before entering the existing loop:

```js
async function createBackendAssets(taskId, assets) {
  const reconciledAssets = await reconcileWorkflowLibraryAssets(assets);
  const createdAssets = [];
  for (const asset of reconciledAssets) {
    // existing creation branches remain unchanged
  }
  return createdAssets;
}
```

- [ ] **Step 5: Run focused checks and verify GREEN**

Run: `npm run verify:asset-library-selection`

Expected: PASS with `"ok": true`.

Run: `npm run verify:generation-ui`

Expected: PASS with `"ok": true`.

Run: `npm run verify:reference-library`

Expected: PASS with `"ok": true`; backend strict missing-ID behavior remains covered.

- [ ] **Step 6: Run encoding and neighboring UI verification**

Run: `npm run encoding:check`

Expected: `Encoding check passed.`

Run: `npm run verify:prompt-optimization-ui`

Expected: PASS with `"ok": true`.

- [ ] **Step 7: Commit the UI integration fix**

```powershell
git add -- app.js server/scripts/verifyGenerationUi.js
git commit -m "fix: reject stale reference asset selections"
```

### Task 3: Final Regression Verification

**Files:**
- Verify only; no production files added.

**Interfaces:**
- Consumes: the completed selection-store and UI changes.
- Produces: fresh verification evidence for handoff.

- [ ] **Step 1: Run the combined relevant suite**

Run:

```powershell
npm run encoding:check
npm run verify:asset-library-selection
npm run verify:reference-library
npm run verify:generation-ui
npm run verify:prompt-optimization-ui
npm run verify:multi-upload
```

Expected: every command exits `0`; each verification emits `"ok": true`, and encoding reports `Encoding check passed.`

- [ ] **Step 2: Inspect the final diff and worktree scope**

Run:

```powershell
git diff --check HEAD~2..HEAD
git status --short
```

Expected: no whitespace errors; only pre-existing unrelated untracked files remain.
