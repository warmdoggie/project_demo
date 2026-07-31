# Precision Preview and Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make selected precision source images appear immediately, remove stale navigation references, and give the single-image and precision workspaces one consistent, better-proportioned three-column layout.

**Architecture:** Keep the existing upload and version APIs unchanged. Add a small local-preview lifecycle inside `precisionWorkspace.js`, then update the existing static UI verification to lock the async ordering and removed-node cleanup. Centralize desktop creator column widths as CSS custom properties and make the precision comparison area content-driven instead of consuming all remaining viewport height.

**Tech Stack:** Browser JavaScript, HTML/CSS Grid, Node.js static verification scripts, npm scripts.

## Global Constraints

- Do not change backend upload, task, precision-item, or source-version APIs.
- Do not restore the removed item strip, add-item navigation, or batch upload capability.
- Do not crop source images; previews continue using `object-fit: contain`.
- A failed registration keeps the local preview visible, marks it unsaved, and keeps strict editing disabled.
- Reuse one local `blob:` URL for both preview images and revoke it on replacement or reset.
- Preserve the existing narrow-screen single-column behavior.

## File Map

- Modify `server/scripts/verifyPrecisionUi.js`: statically verify preview ordering, URL lifecycle, failure gating, stale DOM cleanup, shared column tokens, and content-driven precision layout.
- Modify `precisionWorkspace.js`: own the local preview URL, update registration status before network work, gate strict editing, and remove references to deleted navigation nodes.
- Modify `styles.css`: define shared creator column tokens and rebalance the precision comparison stage and version rail.

---

### Task 1: Immediate local preview and safe registration state

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `precisionWorkspace.js:1-25, 140-179, 237-242, 366-384, 500-563`

**Interfaces:**
- Consumes: existing `showPreview(imageId, emptyId, source)`, `updateSourceDimensions(source)`, `uploadRoleFiles(input)`, `refreshWorkspace()`, and `feedback(message, type)` functions.
- Produces: `clearLocalSourcePreview(): void`, `showLocalSourcePreview(file: File): void`, and a `registerSource(input: HTMLInputElement): Promise<void>` flow whose preview and pending state occur before its first `await`.

- [ ] **Step 1: Add failing static assertions for immediate preview and stale-node cleanup**

Add the following assertions after `registerSourceSection` is created in `server/scripts/verifyPrecisionUi.js`:

```js
const localPreviewCall = registerSourceSection.indexOf("showLocalSourcePreview(file)");
const firstRegistrationAwait = registerSourceSection.indexOf("await ");
expect(
  localPreviewCall >= 0 && firstRegistrationAwait >= 0 && localPreviewCall < firstRegistrationAwait,
  "Local source preview is visible before registration performs network work"
);
expect(
  workspace.includes("let localSourcePreviewUrl = null") &&
    workspace.includes("URL.revokeObjectURL(localSourcePreviewUrl)"),
  "Precision source preview owns and revokes one local object URL"
);
expect(
  registerSourceSection.includes('precisionCanvasStatus").textContent = "本地预览 · 正在登记"') &&
    registerSourceSection.includes('precisionCanvasStatus").textContent = "登记失败 · 尚未保存"'),
  "Source registration exposes pending and failed states"
);
expect(
  !workspace.includes("precisionItemStrip") && !workspace.includes("precisionAddItem"),
  "Removed precision item navigation has no JavaScript references"
);
```

Update the final reported case count to match the new assertion total.

- [ ] **Step 2: Run the focused verification and confirm it fails**

Run: `npm run verify:precision-ui`

Expected: FAIL with `Local source preview is visible before registration performs network work`.

- [ ] **Step 3: Add the object-URL lifecycle and immediate preview helper**

In `precisionWorkspace.js`, directly below `let pointerSelection = null;`, add:

```js
  let localSourcePreviewUrl = null;

  function clearLocalSourcePreview() {
    if (!localSourcePreviewUrl) return;
    URL.revokeObjectURL(localSourcePreviewUrl);
    localSourcePreviewUrl = null;
  }

  function showLocalSourcePreview(file) {
    clearLocalSourcePreview();
    localSourcePreviewUrl = URL.createObjectURL(file);
    showPreview("precisionSourcePreview", "precisionSourceEmpty", localSourcePreviewUrl);
    showPreview("precisionCurrentPreview", "precisionCurrentEmpty", localSourcePreviewUrl);
  }
```

This creates one object URL and reuses it for both preview elements.

- [ ] **Step 4: Rewrite source registration around the local-first state transition**

Replace `registerSource()` with this structure, preserving the existing API endpoints and success copy:

```js
  async function registerSource(input) {
    const file = input.files[0];
    if (!file) return;

    showLocalSourcePreview(file);
    byId("precisionSourceLabel").textContent = file.name;
    byId("precisionCanvasStatus").textContent = "本地预览 · 正在登记";
    byId("precisionRunEdit").disabled = true;
    feedback("正在登记原稿，预览已可查看……");

    try {
      await updateSourceDimensions(file);
      const assets = await uploadRoleFiles(input);
      if (!assets[0]) throw new Error("原稿上传未返回可用素材");
      state.sourceAsset = assets[0];
      const data = await apiRequest(`/api/precision-items/${state.itemId}/source-versions`, {
        method: "POST",
        body: { assetId: state.sourceAsset.id, title: "外部原稿 V1" }
      });
      state.sourceVersion = data.version;
      state.currentVersion = data.version;
      state.currentAsset = state.sourceAsset;
      await refreshWorkspace();
      byId("precisionCanvasStatus").textContent = "原稿已锁定 · 可开始精修";
      byId("precisionRunEdit").disabled = false;
      feedback("原稿已登记为 V1，未允许修改的内容将默认保持不变。", "success");
    } catch (error) {
      byId("precisionCanvasStatus").textContent = "登记失败 · 尚未保存";
      byId("precisionRunEdit").disabled = true;
      feedback(`原稿登记失败：${error.message}`, "error");
      throw error;
    }
  }
```

Remove the `precisionItemStrip` update from `ensureWorkspace()` and remove the `precisionAddItem` event binding from `bind()`. Change the source-file change listener so it does not overwrite the more specific failure message:

```js
    byId("precisionSourceFile").addEventListener("change", (event) => {
      registerSource(event.target).catch(() => {});
    });
```

In `reset()`, call `clearLocalSourcePreview()` before clearing state and disable strict editing until a source is registered:

```js
    clearLocalSourcePreview();
    byId("precisionRunEdit").disabled = true;
```

When `open()` restores a persisted `state.sourceAsset`, enable `precisionRunEdit` after the asset is loaded. In the existing reference-library subscription, selecting a source image may enable the button because `runEdit()` already calls `resolveLibrarySelections()` before `createExactEdit()`; that ordering guarantees the library source is persisted before an edit request is submitted. A failed local-file registration remains disabled until the user selects another local file or chooses a valid library source.

- [ ] **Step 5: Run the focused verification and encoding check**

Run:

```powershell
npm run verify:precision-ui
npm run encoding:check
```

Expected: both commands exit 0; precision verification reports the updated case count and encoding reports `Encoding check passed.`

- [ ] **Step 6: Commit the local-preview fix**

```powershell
git add -- precisionWorkspace.js server/scripts/verifyPrecisionUi.js
git commit -m "fix: preview precision sources before upload"
```

---

### Task 2: Shared creator widths and balanced precision comparison stage

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `styles.css:6934-6946, 5589-5594, 8292-8363`

**Interfaces:**
- Consumes: existing `.creator-shell`, `.single-creator-shell`, `.precision-creator-shell`, `.precision-workspace`, `.precision-compare-stage`, `.precision-frame`, and responsive breakpoints.
- Produces: `--creator-left-column` and `--creator-right-column` shared CSS tokens plus a three-row, content-aligned precision workspace.

- [ ] **Step 1: Add failing static layout assertions**

Add these assertions near the existing precision style checks in `server/scripts/verifyPrecisionUi.js`:

```js
expect(
  styles.includes("--creator-left-column: clamp(270px, 15vw, 300px)") &&
    styles.includes("--creator-right-column: clamp(310px, 18vw, 340px)"),
  "Single and precision creators share desktop column tokens"
);
expect(
  styles.includes("grid-template-columns: var(--creator-left-column) minmax(0, 1fr) var(--creator-right-column)"),
  "Creator workspaces consume the shared three-column scale"
);
expect(
  styles.includes("grid-template-rows:auto auto auto") &&
    styles.includes("height:clamp(420px,58vh,620px)") &&
    !styles.includes("grid-template-rows:auto auto minmax(390px,1fr) auto"),
  "Precision comparison height is content-driven and the version rail follows it"
);
expect(
  styles.includes("width:min(100%,520px)") && styles.includes("justify-self:center"),
  "Precision source and result frames remain equal and centered"
);
```

Update the reported case count again.

- [ ] **Step 2: Run the focused verification and confirm it fails**

Run: `npm run verify:precision-ui`

Expected: FAIL with `Single and precision creators share desktop column tokens`.

- [ ] **Step 3: Define and consume the shared three-column scale**

Add the tokens to the final light-theme `:root` block in `styles.css`:

```css
  --creator-left-column: clamp(270px, 15vw, 300px);
  --creator-right-column: clamp(310px, 18vw, 340px);
```

Change the desktop single-page and precision shell declarations to use exactly:

```css
grid-template-columns: var(--creator-left-column) minmax(0, 1fr) var(--creator-right-column);
```

Remove the precision-only `210px ... 220px` column override from the `max-width: 1280px` block. Keep its narrower comparison-link override. Keep the existing `max-width: 980px` single-column precision fallback.

- [ ] **Step 4: Make the precision comparison and version rail content-aligned**

Replace the relevant compact precision rules with:

```css
.precision-workspace {
  align-content:start;
  grid-template-rows:auto auto auto;
  min-height:0;
}
.precision-compare-stage {
  align-items:center;
  display:grid;
  gap:12px;
  grid-template-columns:minmax(0,1fr) 48px minmax(0,1fr);
  height:clamp(420px,58vh,620px);
  min-height:0;
  padding:14px;
}
.precision-frame {
  aspect-ratio:1 / 1;
  justify-self:center;
  max-height:100%;
  width:min(100%,520px);
}
```

Retain the existing border, background, overlay, and `object-fit: contain` declarations on the frames. At `max-width: 980px`, set the comparison stage height to `auto`; at `max-width: 640px`, keep the existing single-column comparison layout and rotated link.

- [ ] **Step 5: Run focused and neighboring UI verification**

Run:

```powershell
npm run verify:precision-ui
npm run verify:generation-ui
npm run verify:ui-v2
npm run encoding:check
```

Expected: all four commands exit 0 with no assertion or encoding failures.

- [ ] **Step 6: Commit the layout correction**

```powershell
git add -- styles.css server/scripts/verifyPrecisionUi.js
git commit -m "fix: align creator workspace proportions"
```

---

### Task 3: Browser regression check and final verification

**Files:**
- Verify only: `index.html`, `precisionWorkspace.js`, `styles.css`

**Interfaces:**
- Consumes: the completed local-preview state flow and shared layout rules from Tasks 1 and 2.
- Produces: evidence that the user-visible interaction and responsive layout satisfy the specification without backend changes.

- [ ] **Step 1: Start the existing development server**

Run: `npm run dev`

Expected: the server starts without a missing-module error and prints its local application URL. If PostgreSQL is unavailable, record that infrastructure blocker and still complete static verification; do not change application code to bypass persistence.

- [ ] **Step 2: Verify immediate preview and registration states in the browser**

Open the precision workspace, select a local image, and confirm:

- Both source and current frames display the same local image immediately.
- The file label updates immediately.
- Status reads `本地预览 · 正在登记` while requests are pending.
- Strict editing is disabled until V1 registration succeeds.
- Success changes the status to `原稿已锁定 · 可开始精修` and enables strict editing.
- Simulated or observed registration failure keeps the preview, shows `登记失败 · 尚未保存`, and leaves strict editing disabled.

- [ ] **Step 3: Verify desktop and responsive layout in the browser**

At desktop width, switch between single-image creation and precision creation and confirm the left and right columns do not visibly jump. Confirm both precision frames are equal, centered, fully visible, and the version rail sits directly below the comparison area. At widths below 980px and 640px, confirm the precision layout stacks without horizontal overflow or covered controls.

- [ ] **Step 4: Run the final automated regression set**

Run:

```powershell
npm run verify:precision-ui
npm run verify:generation-ui
npm run verify:ui-v2
npm run encoding:check
git diff --check
```

Expected: all npm commands exit 0 and `git diff --check` produces no output.

- [ ] **Step 5: Review the final diff scope**

Run: `git status --short`

Expected: only the intended implementation files are changed or committed; pre-existing untracked workspace files remain untouched.
