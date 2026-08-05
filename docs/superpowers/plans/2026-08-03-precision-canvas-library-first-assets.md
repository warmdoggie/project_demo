# Precision Canvas Library-First Assets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move all four precision-reference inputs from the brief inspector into a compact library-first material row above the precision comparison canvas.

**Architecture:** Preserve the four existing precision input IDs as hidden role and selection anchors, then expose one `data-reference-library-target` button per role inside the canvas workspace. Reuse the shared asset-library modal and the existing `PrecisionWorkspace` subscription; only the DOM location, responsive layout, and per-card selection summaries change.

**Tech Stack:** Static HTML, CSS, browser JavaScript, Node.js assertion scripts.

## Global Constraints

- Only the precision workspace and its scoped tests may change.
- The four precision material cards must open the shared asset library and must not open the native file picker.
- `precisionSourceFile` remains single-select; `precisionReplacementFile`, `precisionAngleFile`, and `precisionLayoutFile` remain multi-select.
- `precisionManualFile` remains a direct local upload and never gains a library target.
- Existing precision roles, APIs, source preview, delivery dimensions, custom region selection, versions, and execution flow remain unchanged.
- No new dependency, asset category, search, filter, endpoint, or storage behavior.
- Preserve unrelated working-tree changes in `index.html`, `server/scripts/verifySkuImageUi.js`, and `tmp/` during integration.

---

### Task 1: Move precision material entries into the comparison workspace

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `index.html:710-738`
- Modify: `styles.css:8358-8420`

**Interfaces:**
- Consumes: the existing four input IDs, `data-precision-role` values, and `data-reference-library-target` initialization in `app.js`.
- Produces: `.precision-materials-bar`, `.precision-material-pickers`, four `.precision-material-picker` buttons, and four hidden file inputs inside `.precision-workspace`.

- [ ] **Step 1: Write failing structure and layout assertions**

Add scoped precision DOM assertions:

```js
const precisionInspector = html.slice(
  html.indexOf('<aside class="brief-inspector">', html.indexOf('id="precisionView"')),
  html.indexOf('<section class="canvas-workspace precision-workspace">')
);
const precisionWorkspaceHtml = html.slice(
  html.indexOf('<section class="canvas-workspace precision-workspace">'),
  html.indexOf('<aside class="ai-assistant precision-assistant">')
);
const precisionInputs = [
  ["precisionSourceFile", "source_image", false],
  ["precisionReplacementFile", "replacement_reference", true],
  ["precisionAngleFile", "product_angle", true],
  ["precisionLayoutFile", "layout_reference", true]
];

expect(!precisionInspector.includes('class="precision-upload"'), "Precision inspector should not retain direct material uploads");
expect(!precisionInspector.includes('class="precision-more-assets"'), "Precision inspector should not retain the more-assets disclosure");
expect(precisionWorkspaceHtml.includes('class="precision-material-pickers"'), "Precision workspace should expose the compact material row");
for (const [inputId, role, multiple] of precisionInputs) {
  expect(!precisionInspector.includes(`id="${inputId}"`), `${inputId} should leave the precision inspector`);
  expect(precisionWorkspaceHtml.includes(`id="${inputId}"`), `${inputId} should remain in the precision workspace`);
  expect(precisionWorkspaceHtml.includes(`data-precision-role="${role}"`), `${inputId} should preserve ${role}`);
  expect(precisionWorkspaceHtml.includes(`data-reference-library-target="${inputId}"`), `${inputId} should open the asset library`);
  expect(new RegExp(`id="${inputId}"[^>]*${multiple ? "multiple[^>]*hidden" : "hidden"}`).test(precisionWorkspaceHtml), `${inputId} should preserve its selection cardinality and remain hidden`);
}
```

Add responsive CSS assertions:

```js
expect(/\.precision-material-pickers\s*\{[\s\S]*?grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/.test(styles), "Precision material row should use four desktop columns");
expect(/@media \(max-width:1180px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(styles), "Precision material row should collapse to two columns");
expect(/@media \(max-width:640px\)[\s\S]*?\.precision-material-pickers\s*\{[^}]*grid-template-columns:1fr/.test(styles), "Precision material row should collapse to one column");
```

- [ ] **Step 2: Run the precision UI test and verify RED**

Run:

```powershell
npm.cmd run verify:precision-ui
```

Expected: FAIL because the four inputs still live in the inspector and `.precision-material-pickers` does not exist.

- [ ] **Step 3: Remove the four inspector upload groups**

Delete the two `.precision-upload` labels, their two adjacent library buttons, and the complete `.precision-more-assets` disclosure. Leave the delivery summary and all text requirement fields untouched.

- [ ] **Step 4: Add the canvas-scoped material row**

Insert this section immediately after `.canvas-toolbar` and before `.precision-compare-stage`:

```html
<section class="precision-materials-bar">
  <div class="frame-label"><span>MATERIALS</span><b>精修素材</b></div>
  <div class="precision-material-pickers">
    <div class="precision-material-picker-wrap">
      <input type="file" id="precisionSourceFile" accept="image/*" data-precision-role="source_image" hidden>
      <button type="button" class="precision-material-picker" data-reference-library-target="precisionSourceFile">
        <span>＋</span><span><strong>待精修原稿</strong><small id="precisionSourceLabel">从素材库选择 · 必选</small></span>
      </button>
    </div>
    <div class="precision-material-picker-wrap">
      <input type="file" id="precisionReplacementFile" accept="image/*" multiple data-precision-role="replacement_reference" hidden>
      <button type="button" class="precision-material-picker" data-reference-library-target="precisionReplacementFile">
        <span>＋</span><span><strong>指定替换参照</strong><small id="precisionReplacementLabel">从素材库选择</small></span>
      </button>
    </div>
    <div class="precision-material-picker-wrap">
      <input type="file" id="precisionAngleFile" accept="image/*" multiple data-precision-role="product_angle" hidden>
      <button type="button" class="precision-material-picker" data-reference-library-target="precisionAngleFile">
        <span>＋</span><span><strong>产品角度图</strong><small id="precisionAngleLabel">从素材库选择</small></span>
      </button>
    </div>
    <div class="precision-material-picker-wrap">
      <input type="file" id="precisionLayoutFile" accept="image/*" multiple data-precision-role="layout_reference" hidden>
      <button type="button" class="precision-material-picker" data-reference-library-target="precisionLayoutFile">
        <span>＋</span><span><strong>排版参考图</strong><small id="precisionLayoutLabel">从素材库选择</small></span>
      </button>
    </div>
  </div>
</section>
```

- [ ] **Step 5: Add compact responsive styles**

Replace the obsolete `.precision-more-assets` rules and update the workspace rows:

```css
.precision-workspace { align-content:start; grid-template-rows:auto auto auto auto; min-height:0; }
.precision-materials-bar { display:grid; gap:8px; padding:10px 14px 0; }
.precision-material-pickers { display:grid; gap:10px; grid-template-columns:repeat(4,minmax(0,1fr)); }
.precision-material-picker-wrap { display:flex; min-width:0; }
.precision-material-picker { align-items:center; background:rgba(255,255,255,.35); border:1px dashed var(--line-strong); border-radius:var(--control-radius); color:var(--ink); display:flex; gap:8px; min-height:66px; padding:9px 10px; text-align:left; width:100%; }
.precision-material-picker:hover,.precision-material-picker:focus-visible { background:var(--accent-soft); border-color:var(--accent); }
.precision-material-picker > span:first-child { align-items:center; background:var(--accent-soft); border-radius:50%; color:var(--accent); display:flex; flex:0 0 28px; height:28px; justify-content:center; width:28px; }
.precision-material-picker > span:last-child,.precision-material-picker strong,.precision-material-picker small { display:block; min-width:0; }
.precision-material-picker strong { font-size:14px; font-weight:700; }
.precision-material-picker small { color:var(--muted); font-size:10px; margin-top:3px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

@media (max-width:1180px) {
  .precision-material-pickers { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
@media (max-width:640px) {
  .precision-material-pickers { grid-template-columns:1fr; }
}
```

Keep `.precision-compare-stage` at `height:clamp(420px,58vh,620px)` and keep the source/current frames equal and centered.

- [ ] **Step 6: Run focused verification**

Run:

```powershell
npm.cmd run verify:precision-ui
npm.cmd run verify:multi-upload
```

Expected: both commands PASS; the precision manual upload remains excluded from library selection.

- [ ] **Step 7: Commit Task 1**

```powershell
git add server/scripts/verifyPrecisionUi.js index.html styles.css
git commit -m "feat: move precision materials into canvas"
```

---

### Task 2: Keep all four precision material summaries synchronized

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `precisionWorkspace.js:535-554`

**Interfaces:**
- Consumes: `window.FrameAssetLibrary.subscribe((inputId, assets) => {})`, `precisionLibraryRoles`, `showPreview()`, and `updateSourceDimensions()`.
- Produces: `precisionSourceLabel`, `precisionReplacementLabel`, `precisionAngleLabel`, and `precisionLayoutLabel` text updates.

- [ ] **Step 1: Write failing summary assertions**

Add a scoped subscription assertion:

```js
const librarySubscription = workspace.slice(
  workspace.indexOf("window.FrameAssetLibrary?.subscribe"),
  workspace.indexOf("renderRegion();", workspace.indexOf("window.FrameAssetLibrary?.subscribe"))
);
for (const [inputId, labelId] of [
  ["precisionSourceFile", "precisionSourceLabel"],
  ["precisionReplacementFile", "precisionReplacementLabel"],
  ["precisionAngleFile", "precisionAngleLabel"],
  ["precisionLayoutFile", "precisionLayoutLabel"]
]) {
  expect(librarySubscription.includes(`inputId === "${inputId}"`), `${inputId} should have a summary branch`);
  expect(librarySubscription.includes(`"${labelId}"`), `${inputId} should update ${labelId}`);
}
```

- [ ] **Step 2: Run the precision UI test and verify RED**

Run:

```powershell
npm.cmd run verify:precision-ui
```

Expected: FAIL because angle and layout selections do not update card labels.

- [ ] **Step 3: Add the missing summary branches and simplify default copy**

Use one count helper inside the subscription and keep the existing source side effects:

```js
window.FrameAssetLibrary?.subscribe((inputId, assets) => {
  if (!precisionLibraryRoles[inputId]) return;
  const countCopy = assets.length ? `已从素材库选择 ${assets.length} 张` : "从素材库选择";
  if (inputId === "precisionSourceFile") {
    byId("precisionSourceLabel").textContent = assets[0]?.fileName || "从素材库选择 · 必选";
    if (assets[0]) showPreview("precisionSourcePreview", "precisionSourceEmpty", assets[0]);
    byId("precisionRunEdit").disabled = !assets[0];
    updateSourceDimensions(assets[0]);
  }
  if (inputId === "precisionReplacementFile") byId("precisionReplacementLabel").textContent = countCopy;
  if (inputId === "precisionAngleFile") byId("precisionAngleLabel").textContent = countCopy;
  if (inputId === "precisionLayoutFile") byId("precisionLayoutLabel").textContent = countCopy;
});
```

- [ ] **Step 4: Run focused and full verification**

Run:

```powershell
npm.cmd run verify:precision-ui
npm.cmd run verify:precision-http
npm.cmd run verify:multi-upload
npm.cmd run verify
```

Expected: all commands PASS with no encoding failures.

- [ ] **Step 5: Browser verification**

Verify the real precision page at desktop and narrow widths:

1. The inspector contains only the delivery summary and text requirement fields.
2. Four compact material cards appear above the comparison stage.
3. Clicking each card opens the shared asset library and never opens the native picker.
4. The source card is single-select; the other three cards accept multiple library selections.
5. Selecting a source updates its filename, source preview, delivery size, and execution readiness.
6. Selecting replacement, angle, and layout assets updates only the matching card count.
7. The cards reflow from four columns to two and then one without shrinking the comparison frames below their existing minimum.

- [ ] **Step 6: Commit Task 2**

```powershell
git add server/scripts/verifyPrecisionUi.js precisionWorkspace.js
git commit -m "feat: summarize precision library selections"
```
