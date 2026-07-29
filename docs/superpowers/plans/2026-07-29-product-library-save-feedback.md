# 商品库保存反馈与完成提示实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为商品、SKU 和分类图片提供可靠的“保存中/已保存/已上传”按钮状态，并在新建流程完成后收起表单、显示居中对勾提示。

**Architecture:** 将表单快照比较、按钮展示状态和完整上传判定放入现有 `productCardUiAdapters.js`，以纯函数覆盖核心状态逻辑；`app.js` 只负责保存基线、编辑代次和 DOM 同步。新建完成提示使用商品库内的非阻塞状态层，继续依赖现有 mutation ownership 和 committed/refresh 分离契约，不改变后端接口。

**Tech Stack:** 原生 JavaScript、静态 HTML/CSS、现有 Node 验证脚本。

## Global Constraints

- 商品按钮文案必须按 `保存商品` → `保存中…` → `✓ 已保存` 变化。
- SKU 按钮必须逐个独立按 `保存 SKU` → `保存中…` → `✓ 已保存` 变化。
- 图片按钮文案必须按 `上传已分类图片` → `上传中…` → `✓ 已上传` 变化。
- 已保存或已上传状态下按钮禁用；所属内容再次变化后恢复原文案并重新可用。
- 新建商品最后一批图片全部上传成功后收起表单，显示 `商品创建完成` 与 `商品、SKU 和图片均已保存`。
- 编辑已有商品保存成功后不收起表单，只显示 `✓ 修改已保存`。
- 中央提示显示 1.8 秒，不抢占焦点；对勾图标使用 `aria-hidden="true"`，文字容器使用 `role="status"` 和 `aria-live="polite"`。
- 图片部分失败、保存失败或详情刷新失败不得误报流程完成。
- 已提交成功但详情刷新失败时保留现有刷新重试入口，不能再次发送写请求。
- 编辑代次改变后，旧请求不能改变新页面的按钮、提示或折叠状态。
- 不修改 API、数据库、权限、归档、生命周期或并发控制契约。
- 不引入第三方依赖或新的组件系统。
- 执行时必须使用隔离工作区；主目录现有的精度来源与商品库文案未提交修改必须原样保留，且不得进入本功能提交。

---

### Task 1: 增加可测试的保存状态纯逻辑

**Files:**
- Modify: `productCardUiAdapters.js:1-340`
- Test: `server/scripts/verifyProductCardUi.js:1-150`

**Interfaces:**
- Produces: `snapshotFormValues(entries): string`
- Produces: `saveButtonState(options): { label: string, disabled: boolean, tone: "idle" | "busy" | "saved" }`
- Produces: `uploadBatchSucceeded(result): boolean`
- Consumes: existing CommonJS/browser dual export in `productCardUiAdapters.js`.

- [ ] **Step 1: Add failing adapter tests**

Import `snapshotFormValues`, `saveButtonState`, and `uploadBatchSucceeded` from `../../productCardUiAdapters` in `server/scripts/verifyProductCardUi.js`, then add:

```js
assert.equal(
  snapshotFormValues({ brand: "FRAME", productName: "Lip Oil" }),
  snapshotFormValues({ productName: "Lip Oil", brand: "FRAME" }),
  "form snapshots ignore object key order"
);
assert.notEqual(
  snapshotFormValues({ productName: "Lip Oil" }),
  snapshotFormValues({ productName: "Lip Balm" }),
  "form snapshots change when a field changes"
);

assert.deepEqual(saveButtonState({ kind: "card", busy: true }), {
  label: "保存中…", disabled: true, tone: "busy"
});
assert.deepEqual(saveButtonState({ kind: "sku", saved: true, dirty: false }), {
  label: "✓ 已保存", disabled: true, tone: "saved"
});
assert.deepEqual(saveButtonState({ kind: "sku", saved: true, dirty: true }), {
  label: "保存 SKU", disabled: false, tone: "idle"
});
assert.deepEqual(saveButtonState({ kind: "upload", saved: true, dirty: false }), {
  label: "✓ 已上传", disabled: true, tone: "saved"
});
assert.deepEqual(saveButtonState({ kind: "upload", canSubmit: false }), {
  label: "上传已分类图片", disabled: true, tone: "idle"
});

assert.equal(uploadBatchSucceeded({ images: [{ id: "img_1" }], failures: [] }), true);
assert.equal(uploadBatchSucceeded({ images: [{ id: "img_1" }], failures: [{ fileName: "bad.png" }] }), false);
assert.equal(uploadBatchSucceeded({ images: [], failures: [] }), false);
```

- [ ] **Step 2: Run the focused verification and confirm RED**

Run:

```powershell
npm.cmd run verify:product-card-ui
```

Expected: FAIL because the three adapter exports do not exist.

- [ ] **Step 3: Implement the pure helpers**

Add before the adapter return block:

```js
function snapshotFormValues(entries = {}) {
  return JSON.stringify(Object.keys(entries).sort().map((key) => {
    const value = entries[key];
    return [key, Array.isArray(value) ? value.map((item) => String(item ?? "")) : String(value ?? "")];
  }));
}

function saveButtonState(options = {}) {
  const kind = options.kind || "card";
  const idleLabel = kind === "upload" ? "上传已分类图片" : kind === "sku" ? "保存 SKU" : "保存商品";
  if (options.busy) {
    return { label: kind === "upload" ? "上传中…" : "保存中…", disabled: true, tone: "busy" };
  }
  if (options.saved && options.dirty === false) {
    return { label: kind === "upload" ? "✓ 已上传" : "✓ 已保存", disabled: true, tone: "saved" };
  }
  return { label: idleLabel, disabled: options.canSubmit === false, tone: "idle" };
}

function uploadBatchSucceeded(result = {}) {
  return Array.isArray(result.images)
    && result.images.length > 0
    && (!Array.isArray(result.failures) || result.failures.length === 0);
}
```

Export the functions alongside the existing adapter exports:

```js
snapshotFormValues,
saveButtonState,
uploadBatchSucceeded,
```

- [ ] **Step 4: Run focused verification and confirm GREEN**

Run:

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run encoding:check
git diff --check
```

Expected: all commands exit `0`; product-card UI reports `{ "ok": true }`.

- [ ] **Step 5: Commit the pure state model**

```powershell
git add -- productCardUiAdapters.js server/scripts/verifyProductCardUi.js
git commit -m "test: define product library save states"
```

---

### Task 2: 接入商品、SKU 与图片按钮的已保存状态

**Files:**
- Modify: `app.js:87-99,697-1180,1235-1310`
- Modify: `styles.css:8370-8595`
- Test: `server/scripts/verifyProductCardUi.js`

**Interfaces:**
- Consumes: `FrameProductCardUiAdapters.snapshotFormValues(entries)` from Task 1.
- Consumes: `FrameProductCardUiAdapters.saveButtonState(options)` from Task 1.
- Produces: `productLibraryState.saveBaselines`, `productLibraryState.saveUi`, and DOM synchronization helpers.
- Preserves: `runCommittedMutation`, `productMutationContextIsCurrent`, and the existing refresh retry contract.

- [ ] **Step 1: Add failing wiring and behavior-contract assertions**

Add these source contracts near the existing committed-mutation assertions:

```js
for (const required of [
  "refreshProductCardSaveButton",
  "refreshProductSkuSaveButton",
  "refreshProductImageUploadButton",
  "snapshotFormValues",
  "data-save-state"
]) assert.ok(app.includes(required) || css.includes(required), `Missing save-state integration ${required}`);

assert.ok(
  app.includes('document.querySelector("#productCardForm").addEventListener("input"'),
  "editing product facts refreshes the product save state"
);
assert.ok(
  app.includes('document.querySelector("#productSkuList").addEventListener("input"'),
  "editing one SKU refreshes that SKU save state"
);
assert.ok(
  app.includes('document.querySelector("#productImageUploadDrafts").addEventListener("change"'),
  "changing upload classification refreshes the upload state"
);
```

- [ ] **Step 2: Run focused verification and confirm RED**

Run:

```powershell
npm.cmd run verify:product-card-ui
```

Expected: FAIL on the missing save-state integration.

- [ ] **Step 3: Add explicit UI tracking state**

Immediately after the existing `productLibraryState.editorGeneration` initialization, add:

```js
productLibraryState.creationSession = null;
productLibraryState.saveBaselines = { card: null, skus: new Map() };
productLibraryState.saveUi = {
  cardBusy: false,
  skuBusyIds: new Set(),
  uploadBusy: false,
  uploadSaved: false,
  uploadBlocked: false
};
```

Add focused helpers near `captureProductLibraryDraft`:

```js
function formSnapshot(form) {
  return FrameProductCardUiAdapters.snapshotFormValues(Object.fromEntries(new FormData(form).entries()));
}

function applyProductSaveButton(button, state) {
  if (!button) return;
  button.textContent = state.label;
  button.disabled = state.disabled;
  button.dataset.saveState = state.tone;
}

function refreshProductCardSaveButton() {
  const form = document.querySelector("#productCardForm");
  const baseline = productLibraryState.saveBaselines.card;
  applyProductSaveButton(document.querySelector("#saveProductCardButton"), FrameProductCardUiAdapters.saveButtonState({
    kind: "card",
    busy: productLibraryState.saveUi.cardBusy,
    saved: baseline !== null,
    dirty: baseline === null || formSnapshot(form) !== baseline
  }));
}

function refreshProductSkuSaveButton(form) {
  if (!form) return;
  const key = form.dataset.skuId || "new";
  const baseline = productLibraryState.saveBaselines.skus.get(key);
  applyProductSaveButton(form.querySelector('[type="submit"]'), FrameProductCardUiAdapters.saveButtonState({
    kind: "sku",
    busy: productLibraryState.saveUi.skuBusyIds.has(key),
    saved: baseline !== undefined,
    dirty: baseline === undefined || formSnapshot(form) !== baseline
  }));
}

function refreshProductImageUploadButton() {
  const files = [...(document.querySelector("#productImageUpload").files || [])];
  const rows = [...document.querySelectorAll(".product-image-upload-draft")];
  const canSubmit = files.length > 0 && rows.length === files.length && rows.every((row) =>
    row.querySelector("[data-upload-role]").value && row.querySelector("[data-upload-owner]").value
  );
  applyProductSaveButton(document.querySelector("#uploadProductImagesButton"), FrameProductCardUiAdapters.saveButtonState({
    kind: "upload",
    busy: productLibraryState.saveUi.uploadBusy,
    saved: productLibraryState.saveUi.uploadSaved,
    dirty: !productLibraryState.saveUi.uploadSaved,
    canSubmit: canSubmit && !productLibraryState.saveUi.uploadBlocked
  }));
}
```

- [ ] **Step 4: Initialize baselines for new and existing sessions**

Add:

```js
function resetProductSaveTracking(mode) {
  productLibraryState.creationSession = mode === "create"
    ? { editorGeneration: productLibraryState.editorGeneration, cardId: null }
    : null;
  productLibraryState.saveBaselines = { card: null, skus: new Map() };
  productLibraryState.saveUi.cardBusy = false;
  productLibraryState.saveUi.skuBusyIds.clear();
  productLibraryState.saveUi.uploadBusy = false;
  productLibraryState.saveUi.uploadSaved = false;
  productLibraryState.saveUi.uploadBlocked = false;
}

function captureRenderedProductBaselines() {
  productLibraryState.saveBaselines.card = formSnapshot(document.querySelector("#productCardForm"));
  productLibraryState.saveBaselines.skus.clear();
  document.querySelectorAll(".product-sku-card[data-sku-id]").forEach((form) => {
    if (form.dataset.skuId) productLibraryState.saveBaselines.skus.set(form.dataset.skuId, formSnapshot(form));
  });
  refreshProductCardSaveButton();
  document.querySelectorAll(".product-sku-card").forEach(refreshProductSkuSaveButton);
  refreshProductImageUploadButton();
}
```

Use `resetProductSaveTracking("edit")` before rendering a card loaded by `openProductCard`, then call `captureRenderedProductBaselines()` after the render. Use `resetProductSaveTracking("create")` before rendering a blank card from `#newProductCard`; do not capture a card baseline for a blank new item.

When the archive filter changes, a card is archived, or the editor switches away, clear the creation session through `resetProductSaveTracking("edit")` so an old request cannot later complete the new flow.

At the end of `renderProductCardDetail`, call `refreshProductCardSaveButton()`, refresh every rendered SKU form with `refreshProductSkuSaveButton`, and call `refreshProductImageUploadButton()`. Baselines must be updated before mutation-driven re-renders so recreated buttons derive the correct state instead of reverting to their original labels.

- [ ] **Step 5: Drive button states from committed mutations**

For `saveProductCard`:

- Set `cardBusy = true` and call `refreshProductCardSaveButton()` before the request.
- Capture `const submittedSnapshot = formSnapshot(form)` before the request.
- In `onCommitted`, set the card baseline to `submittedSnapshot`; if the creation session is current and has no card ID, set it to `result.productCard.id`.
- After every committed render call `refreshProductCardSaveButton()`.
- In `finally`, set `cardBusy = false` and refresh only if the mutation context is still current.

For `saveProductSku`:

```js
const submittedSnapshot = formSnapshot(form);
const busyKey = form.dataset.skuId || "new";
productLibraryState.saveUi.skuBusyIds.add(busyKey);
refreshProductSkuSaveButton(form);
```

In `onCommitted`, remove the busy key, store `submittedSnapshot` under `savedSku.id`, render the detail, then find the matching form by filtering `document.querySelectorAll(".product-sku-card")` on `form.dataset.skuId === savedSku.id` and refresh it. In `finally`, remove the busy key and refresh only the current matching form. A new SKU must move from the `"new"` key to its server ID without affecting other SKU baselines.

For `uploadProductImages`:

- Set `uploadBusy = true`, `uploadSaved = false`, and refresh before the request.
- When the committed result has no failures, set `uploadSaved = true` and `uploadBlocked = false` after `renderCommittedUploadFeedback`, then refresh the button.
- When the committed result has partial failures, set `uploadSaved = false` and `uploadBlocked = true`; keep the existing per-file results visible and require the user to reselect the failed files before retrying, preventing successful files from being uploaded twice.
- When the request fails before any commit, keep both flags false so the same complete batch can be retried.
- In `finally`, clear `uploadBusy` only for the current mutation context.

- [ ] **Step 6: Reset only the edited control**

Add these delegated listeners in `initProductLibrary`:

```js
document.querySelector("#productCardForm").addEventListener("input", refreshProductCardSaveButton);
document.querySelector("#productSkuList").addEventListener("input", (event) => {
  refreshProductSkuSaveButton(event.target.closest(".product-sku-card"));
});
document.querySelector("#productSkuList").addEventListener("change", (event) => {
  refreshProductSkuSaveButton(event.target.closest(".product-sku-card"));
});
document.querySelector("#productImageUploadDrafts").addEventListener("change", () => {
  productLibraryState.saveUi.uploadSaved = false;
  productLibraryState.saveUi.uploadBlocked = false;
  refreshProductImageUploadButton();
});
```

Update the existing file-input change handler so it sets `uploadSaved = false` and `uploadBlocked = false`, renders drafts, and refreshes the button. `renderProductImageUploadDrafts()` must stop assigning `disabled` directly and finish by calling `refreshProductImageUploadButton()`.

- [ ] **Step 7: Style the saved state without changing dimensions**

Add scoped rules:

```css
.product-card-editor button[data-save-state="saved"] {
  background: rgba(72, 203, 154, .14);
  border-color: rgba(72, 203, 154, .36);
  box-shadow: none;
  color: var(--mint);
}
.product-card-editor button[data-save-state="saved"]:disabled { opacity: 1; }
```

- [ ] **Step 8: Run focused checks and commit**

Run:

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:ui-v2
npm.cmd run encoding:check
git diff --check
```

Expected: all commands exit `0`.

Commit:

```powershell
git add -- app.js styles.css server/scripts/verifyProductCardUi.js
git commit -m "feat: show product library saved states"
```

---

### Task 3: 收起新建表单并显示中央完成提示

**Files:**
- Modify: `index.html:890-970`
- Modify: `styles.css:8370-8595`
- Modify: `app.js:87-99,630-660,930-1180,1235-1310`
- Test: `server/scripts/verifyProductCardUi.js`

**Interfaces:**
- Consumes: `FrameProductCardUiAdapters.uploadBatchSucceeded(result)` from Task 1.
- Consumes: `productLibraryState.creationSession` and save-state functions from Task 2.
- Produces: `showProductLibraryCompletion(options)` and `completeProductCreation(mutationContext)`.
- Preserves: selected product detail in `productLibraryState.detail` so the left list remains selected after collapse.

- [ ] **Step 1: Add failing completion-state contracts**

Add HTML and wiring assertions:

```js
for (const required of [
  'id="productLibraryCompletion"',
  'role="status"',
  'aria-live="polite"',
  'data-product-library-completion-check',
  'aria-hidden="true"'
]) assert.ok(html.includes(required), `Missing completion contract ${required}`);

for (const required of [
  "showProductLibraryCompletion",
  "completeProductCreation",
  "uploadBatchSucceeded",
  'title: "商品创建完成"',
  'message: "商品、SKU 和图片均已保存"',
  'title: "✓ 修改已保存"',
  "1800"
]) assert.ok(app.includes(required), `Missing completion behavior ${required}`);
```

- [ ] **Step 2: Run focused verification and confirm RED**

Run:

```powershell
npm.cmd run verify:product-card-ui
```

Expected: FAIL because the completion layer and functions are absent.

- [ ] **Step 3: Add the accessible completion layer**

Inside `#productLibraryView`, immediately after the product-library layout, add:

```html
<div class="product-library-completion" id="productLibraryCompletion" role="status" aria-live="polite" hidden>
  <svg data-product-library-completion-check aria-hidden="true" viewBox="0 0 24 24" focusable="false">
    <circle cx="12" cy="12" r="10"></circle>
    <path d="m7.5 12.5 3 3 6-7"></path>
  </svg>
  <strong id="productLibraryCompletionTitle"></strong>
  <span id="productLibraryCompletionMessage"></span>
</div>
```

- [ ] **Step 4: Add the non-blocking completion controller**

Initialize `productLibraryState.completionTimer = null`, then add:

```js
function hideProductLibraryCompletion() {
  window.clearTimeout(productLibraryState.completionTimer);
  productLibraryState.completionTimer = null;
  document.querySelector("#productLibraryCompletion").hidden = true;
}

function showProductLibraryCompletion({ title, message = "" }) {
  hideProductLibraryCompletion();
  const completion = document.querySelector("#productLibraryCompletion");
  document.querySelector("#productLibraryCompletionTitle").textContent = title;
  document.querySelector("#productLibraryCompletionMessage").textContent = message;
  completion.hidden = false;
  productLibraryState.completionTimer = window.setTimeout(hideProductLibraryCompletion, 1800);
}

function creationSessionIsCurrent(mutationContext) {
  const session = productLibraryState.creationSession;
  return Boolean(session
    && session.editorGeneration === mutationContext.editorGeneration
    && session.cardId === productLibraryState.detail?.id);
}

function completeProductCreation(mutationContext) {
  if (!productMutationContextIsCurrent(mutationContext) || !creationSessionIsCurrent(mutationContext)) return;
  document.querySelector("#productCardDetail").hidden = true;
  document.querySelector("#productCardEmpty").hidden = false;
  productLibraryState.creationSession = null;
  showProductLibraryCompletion({
    title: "商品创建完成",
    message: "商品、SKU 和图片均已保存"
  });
}
```

Call `hideProductLibraryCompletion()` whenever the archive filter changes, another product opens, or a new product session starts. Do not move focus while showing or hiding the layer.

- [ ] **Step 5: Trigger the correct completion path**

After a fully refreshed card or SKU save in an edit session, call:

```js
if (!productLibraryState.creationSession) {
  showProductLibraryCompletion({ title: "✓ 修改已保存" });
}
```

After a fully refreshed image upload:

```js
const uploadComplete = FrameProductCardUiAdapters.uploadBatchSucceeded(outcome.value);
const creationReady = creationSessionIsCurrent(mutationContext)
  && (productLibraryState.detail?.skus || []).length > 0;
if (uploadComplete && creationReady) {
  window.setTimeout(() => completeProductCreation(mutationContext), 300);
} else if (uploadComplete && !productLibraryState.creationSession) {
  showProductLibraryCompletion({ title: "✓ 修改已保存" });
}
```

Do not call either success path when `outcome.refreshError` exists or `outcome.value.failures` is non-empty. The 300 ms delay lets `✓ 已上传` render before the new-product form collapses; `completeProductCreation` rechecks mutation ownership after the delay.

- [ ] **Step 6: Style desktop and narrow completion feedback**

Add:

```css
.product-library-completion {
  align-items: center;
  background: rgba(18, 28, 52, .92);
  border: 1px solid rgba(72, 203, 154, .35);
  border-radius: 20px;
  box-shadow: 0 22px 60px rgba(14, 23, 42, .28);
  color: #fff;
  display: grid;
  gap: 6px;
  justify-items: center;
  left: 50%;
  max-width: min(360px, calc(100vw - 32px));
  padding: 22px 28px;
  pointer-events: none;
  position: fixed;
  top: 50%;
  transform: translate(-50%, -50%);
  width: max-content;
  z-index: 80;
}
.product-library-completion[hidden] { display: none; }
.product-library-completion svg {
  fill: rgba(72, 203, 154, .16);
  height: 48px;
  stroke: var(--mint);
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
  width: 48px;
}
.product-library-completion strong { font-size: 18px; }
.product-library-completion span { color: rgba(255, 255, 255, .74); font-size: 13px; }
```

- [ ] **Step 7: Run focused and full automated verification**

Run:

```powershell
npm.cmd run verify:product-card-ui
npm.cmd run verify:ui-v2
npm.cmd run encoding:check
git diff --check
npm.cmd run verify
```

Expected: every command exits `0`; product-card UI reports `{ "ok": true }`.

- [ ] **Step 8: Perform real browser acceptance**

With the existing `.env`, start the isolated app and verify at desktop and 600 px width:

1. Create a product; button becomes `✓ 已保存`.
2. Modify a product field; only the product button returns to `保存商品`.
3. Save two SKUs; each becomes `✓ 已保存`; changing one resets only that SKU.
4. Change file selection or upload classification; the upload button becomes available.
5. Upload a successful batch; button shows `✓ 已上传`, then the new form collapses and the centered check displays for 1.8 seconds.
6. Reopen and edit the created product; successful saves show `✓ 修改已保存` without collapsing.
7. Confirm Tab focus remains visible and the completion layer never steals focus.
8. Confirm no overlap or truncation at the narrow breakpoint.

- [ ] **Step 9: Commit the completion experience**

```powershell
git add -- index.html styles.css app.js server/scripts/verifyProductCardUi.js
git commit -m "feat: complete product creation feedback"
```

---

## Integration and Preservation Check

After all task reviews and the whole-branch review are clean:

1. Re-run `npm.cmd run verify` on the isolated branch.
2. In the main workspace, record `git status --short` and `git diff --stat`.
3. Create a named stash with `git stash push --include-untracked -m "codex: preserve main work before product save feedback merge"`.
4. Merge the reviewed feature branch locally.
5. Restore the named stash, retaining both this feature and all pre-existing precision-source/product-guidance changes in overlapping files.
6. Confirm the same pre-existing modified and untracked file set is restored.
7. Run `npm.cmd run verify:precision-source-metadata`, `npm.cmd run verify:precision-ui`, `npm.cmd run verify:product-card-ui`, `git diff --check`, and `npm.cmd run verify` on the combined main workspace.
8. Only after the combined verification passes, remove the isolated worktree and feature branch.
