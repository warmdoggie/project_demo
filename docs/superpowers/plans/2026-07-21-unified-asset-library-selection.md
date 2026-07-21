# 全站统一素材库选择 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 除人工完成稿外，让全站所有业务图片上传入口都能直接复用现有素材库，不下载、不重复上传文件。

**Architecture:** 用一个浏览器端纯状态模块统一管理每个上传入口的单选、多选、去重与变更事件；共享弹窗只负责展示和确认。后端新增批量“素材库记录 → 任务资产”引用接口，先完整校验再原子写入；普通生成、TEMU 和精修页面只负责把入口映射为自己的资产类型和业务角色。

**Tech Stack:** 原生 JavaScript、Express 5、现有存储仓库抽象、Node.js 合约测试、HTML/CSS。

## Global Constraints

- 精修人工完成稿保留现有上传与登记流程，不增加素材库选择。
- 素材库弹窗展示全部图片，不增加类型筛选、标签或搜索。
- 带 `multiple` 的入口允许多选；单图入口严格限制一张。
- 本地上传与素材库选择可以并存；素材库选择按记录 ID 去重。
- 复用素材不得下载成浏览器 `File`，不得重新上传二进制文件。
- 批量引用必须先完整校验再写入，不产生部分成功状态。
- 保留现有素材库上传、保存、删除与已引用文件保留语义。

---

### Task 1: 独立的素材选择状态模块

**Files:**
- Create: `assetLibrarySelection.js`
- Create: `server/scripts/verifyAssetLibrarySelection.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `FrameAssetLibrarySelection.createSelectionStore()`。
- Store methods: `configure(inputId, { multiple })`, `get(inputId)`, `replace(inputId, assets)`, `toggle(inputId, asset)`, `clear(inputId)`, `subscribe(listener)`。
- Selection records retain the server asset shape and deduplicate by `asset.id`.

- [ ] **Step 1: Write the failing contract test**

```js
const assert = require("assert/strict");
const { createSelectionStore } = require("../../assetLibrarySelection");

const a = { id: "ref-a", fileName: "a.png" };
const b = { id: "ref-b", fileName: "b.png" };
const store = createSelectionStore();
store.configure("multi", { multiple: true });
store.configure("single", { multiple: false });

store.replace("multi", [a, a, b]);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-a", "ref-b"]);
store.replace("single", [a]);
assert.throws(() => store.replace("single", [a, b]), /only one asset/i);
store.toggle("multi", a);
assert.deepEqual(store.get("multi").map((asset) => asset.id), ["ref-b"]);
assert.deepEqual(store.get("single").map((asset) => asset.id), ["ref-a"]);
```

- [ ] **Step 2: Run the test and verify RED**

Run: `node server/scripts/verifyAssetLibrarySelection.js`

Expected: FAIL with `Cannot find module '../../assetLibrarySelection'`.

- [ ] **Step 3: Implement the minimal UMD module**

```js
(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameAssetLibrarySelection = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function createSelectionStore() {
    const configs = new Map();
    const selections = new Map();
    const listeners = new Set();
    const notify = (inputId) => listeners.forEach((listener) => listener(inputId, get(inputId)));
    const get = (inputId) => [...(selections.get(inputId) || [])];
    const configure = (inputId, config = {}) => configs.set(inputId, { multiple: config.multiple !== false });
    const replace = (inputId, assets = []) => {
      const unique = [...new Map(assets.filter((asset) => asset?.id).map((asset) => [asset.id, asset])).values()];
      if (configs.get(inputId)?.multiple === false && unique.length > 1) throw new Error(`${inputId} accepts only one asset`);
      selections.set(inputId, unique);
      notify(inputId);
      return get(inputId);
    };
    const toggle = (inputId, asset) => {
      const current = get(inputId);
      const exists = current.some((candidate) => candidate.id === asset.id);
      return replace(inputId, exists ? current.filter((candidate) => candidate.id !== asset.id) : [...current, asset]);
    };
    const clear = (inputId) => replace(inputId, []);
    const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    return { clear, configure, get, replace, subscribe, toggle };
  }
  return { createSelectionStore };
});
```

- [ ] **Step 4: Register and run the focused test**

Add to `package.json`:

```json
"verify:asset-library-selection": "node server/scripts/verifyAssetLibrarySelection.js"
```

Run: `npm run verify:asset-library-selection`

Expected: PASS with `{ "ok": true }`.

- [ ] **Step 5: Commit**

```bash
git add assetLibrarySelection.js server/scripts/verifyAssetLibrarySelection.js package.json
git commit -m "feat: add reusable asset library selection state"
```

### Task 2: 原子创建任务素材引用

**Files:**
- Modify: `server/services/assetService.js`
- Modify: `server/routes/assets.js`
- Modify: `server/scripts/verifyReferenceLibrary.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Produces: `assetService.createAssetsFromReferenceLibrary(taskId, input, actorId)`.
- HTTP: `POST /api/tasks/:taskId/assets/from-reference-library`.
- Body: `{ referenceAssetIds: string[], type: string, metadata?: object, selectionMode?: "single"|"multiple", sortOrder?: number }`.
- Response: `{ assets: TaskAsset[] }`, status `201`.

- [ ] **Step 1: Add failing service tests**

Extend `verifyReferenceLibrary.js` with a task and two library records, then assert:

```js
const reused = await assetService.createAssetsFromReferenceLibrary(task.id, {
  referenceAssetIds: [first.id, second.id, first.id],
  type: "product_white_bg",
  selectionMode: "multiple"
}, "user-a");
assert.deepEqual(reused.map((asset) => asset.url), [first.url, second.url]);
assert.ok(reused.every((asset) => asset.metadata.referenceAssetId));
await expectRejects(() => assetService.createAssetsFromReferenceLibrary(task.id, {
  referenceAssetIds: [first.id, second.id], type: "source_image",
  metadata: { precisionItemId: "item" }, selectionMode: "single"
}, "user-a"), "VALIDATION_ERROR");
```

Also snapshot the asset count before a request containing one missing ID and assert it is unchanged after rejection.

- [ ] **Step 2: Run and verify RED**

Run: `npm run verify:reference-library`

Expected: FAIL because `createAssetsFromReferenceLibrary` is undefined.

- [ ] **Step 3: Implement validation and one atomic update**

In `assetService.js`, normalize and deduplicate IDs, reject an empty list, reject more than one ID for `selectionMode: "single"`, validate the task and every reference record before constructing any task assets, then append all created assets inside one `updateDatabase` callback. Reuse `normalizeAssetInput` for type, URL, storage and precision-role validation semantics; set:

```js
metadata: {
  ...input.metadata,
  referenceAssetId: reference.id,
  role: PRECISION_ASSET_TYPES.has(input.type) ? input.type : input.metadata?.role
}
```

Each created task asset copies `fileName`, `mimeType`, `size`, `url`, `thumbnailUrl`, and `storageType` from its reference record and receives an increasing `sortOrder`.

- [ ] **Step 4: Add the HTTP route and failing HTTP assertions**

Add before `router.post("/")`:

```js
router.post("/from-reference-library", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const assets = await assetService.createAssetsFromReferenceLibrary(
      req.params.taskId, req.body, req.currentUser?.id || req.body?.createdBy
    );
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});
```

In `verifyHttpApi.js`, create a reference asset through the existing service, call the endpoint, assert `201`, copied URL, and `metadata.referenceAssetId`; call with a missing ID and assert `404 NOT_FOUND`.

- [ ] **Step 5: Run focused backend tests**

Run: `npm run verify:reference-library && npm run verify:http`

Expected: both PASS; no task assets are written by an invalid batch.

- [ ] **Step 6: Commit**

```bash
git add server/services/assetService.js server/routes/assets.js server/scripts/verifyReferenceLibrary.js server/scripts/verifyHttpApi.js
git commit -m "feat: reuse library images as task assets"
```

### Task 3: 共享素材库弹窗覆盖全部上传入口

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `server/scripts/verifyPrecisionUi.js`

**Interfaces:**
- Consumes: `FrameAssetLibrarySelection.createSelectionStore()`.
- Produces browser global: `window.FrameAssetLibrary` with `get(inputId)`, `subscribe(listener)`, `open(inputId)`.
- Every supported button uses `data-reference-library-target="<input id>"`; single or multiple behavior is derived from the native input's `multiple` attribute.

- [ ] **Step 1: Make UI contracts fail for all ten supported entries**

In `verifyMultiImageUpload.js`, assert `assetLibrarySelection.js` loads before `app.js` and assert a library target exists for:

```js
const reusableInputIds = [
  "referenceFile", "temuStandardFiles", "temuStyleReferenceFiles",
  "suiteProductFile", "suiteReferenceFile", "singleProductFile", "singleReferenceFile",
  "precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"
];
for (const inputId of reusableInputIds) {
  assert(html.includes(`data-reference-library-target="${inputId}"`), `${inputId} should reuse library assets`);
}
assert(!html.includes('data-reference-library-target="precisionManualFile"'));
```

Assert the explicit list contains exactly 11 unique IDs. This is the authoritative inventory of reusable business upload entries; `precisionManualFile` remains the twelfth business upload entry and is excluded.

- [ ] **Step 2: Run and verify RED**

Run: `npm run verify:multi-upload && npm run verify:precision-ui`

Expected: FAIL on the first missing target, currently `temuStandardFiles` or `suiteProductFile`.

- [ ] **Step 3: Add buttons and load the shared module**

Add compact “从素材库选择” buttons next to every ID in the explicit list that lacks one. Do not add a button beside `precisionManualFile`. Add:

```html
<script src="assetLibrarySelection.js"></script>
```

immediately after `uploadFileCollection.js` and before `app.js`.

- [ ] **Step 4: Replace the page-local selection map with the shared store**

In `app.js`, configure all buttons on startup:

```js
const assetLibrarySelection = FrameAssetLibrarySelection.createSelectionStore();
document.querySelectorAll("[data-reference-library-target]").forEach((button) => {
  const input = document.getElementById(button.dataset.referenceLibraryTarget);
  assetLibrarySelection.configure(input.id, { multiple: input.multiple });
});
```

When rendering cards, single-select targets clear the temporary set before adding a new ID. On confirmation, call `assetLibrarySelection.replace(targetId, selectedAssets)`. Expose only:

```js
window.FrameAssetLibrary = {
  get: (inputId) => assetLibrarySelection.get(inputId),
  subscribe: (listener) => assetLibrarySelection.subscribe(listener),
  open: openReferenceLibrary
};
```

Update summary copy by combining local file count and library count instead of allowing one source to overwrite the other.

- [ ] **Step 5: Run focused UI tests**

Run: `npm run verify:asset-library-selection && npm run verify:multi-upload && npm run verify:precision-ui`

Expected: PASS, with no target for the manual completion file.

- [ ] **Step 6: Commit**

```bash
git add index.html app.js styles.css server/scripts/verifyMultiImageUpload.js server/scripts/verifyPrecisionUi.js
git commit -m "feat: expose the asset library at every image input"
```

### Task 4: 普通套图与单张生成使用素材引用

**Files:**
- Modify: `app.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyMultiImageUpload.js`

**Interfaces:**
- Consumes: `FrameAssetLibrary.get(inputId)` and `POST /api/tasks/:taskId/assets/from-reference-library`.
- Produces: task-owned asset IDs for product and reference inputs without re-uploading library files.

- [ ] **Step 1: Add failing request-shape assertions**

Assert `app.js` contains a helper with the wished-for signature and endpoint:

```js
async function reuseLibraryAssets(taskId, inputId, type, metadata = {})
```

Assert mappings:

```js
suiteProductFile -> product_white_bg
suiteReferenceFile -> reference_layout
singleProductFile -> product_white_bg
singleReferenceFile -> reference_layout
referenceFile -> reference_layout
```

- [ ] **Step 2: Run and verify RED**

Run: `npm run verify:generation-ui && npm run verify:multi-upload`

Expected: FAIL because `reuseLibraryAssets` does not exist.

- [ ] **Step 3: Implement reuse beside existing local upload**

```js
async function reuseLibraryAssets(taskId, inputId, type, metadata = {}) {
  const referenceAssetIds = FrameAssetLibrary.get(inputId).map((asset) => asset.id);
  if (!referenceAssetIds.length) return [];
  const input = document.getElementById(inputId);
  const data = await apiRequest(`/api/tasks/${taskId}/assets/from-reference-library`, {
    method: "POST",
    body: { referenceAssetIds, type, metadata, selectionMode: input.multiple ? "multiple" : "single" }
  });
  return data.assets || [];
}
```

After task creation, combine existing uploaded task assets with reused task assets. Pass the resulting IDs through the existing generation request paths. Do not include pseudo IDs such as `library-<id>` in backend requests.

- [ ] **Step 4: Run focused generation tests**

Run: `npm run verify:generation-ui && npm run verify:multi-upload && npm run verify:http`

Expected: PASS; existing local upload assertions remain green.

- [ ] **Step 5: Commit**

```bash
git add app.js server/scripts/verifyGenerationUi.js server/scripts/verifyMultiImageUpload.js
git commit -m "feat: reuse library assets in suite and single generation"
```

### Task 5: TEMU Prompt 工作台使用产品与风格素材

**Files:**
- Modify: `promptOptimizationWorkspace.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes: `FrameAssetLibrary.get("temuStandardFiles")`, `FrameAssetLibrary.get("temuStyleReferenceFiles")`.
- Product standard maps to `product_standard`; style reference maps to `reference_layout`.

- [ ] **Step 1: Add failing UI contract assertions**

Assert the workspace reads both library selections and calls the task reference endpoint with both mappings. Assert the “产品标准图必填” check accepts either local standard files or at least one selected library standard image.

- [ ] **Step 2: Run and verify RED**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL because the workspace only reads native `FileList` values.

- [ ] **Step 3: Implement TEMU adapter**

Extend collected input with:

```js
standardLibraryAssets: window.FrameAssetLibrary?.get("temuStandardFiles") || [],
styleLibraryAssets: window.FrameAssetLibrary?.get("temuStyleReferenceFiles") || []
```

After the task exists, call the shared backend endpoint for each non-empty library selection and merge returned task assets with `uploadAssets(...)` results before populating `state.standardAssets` and `state.styleAssets`.

- [ ] **Step 4: Run TEMU focused tests**

Run: `npm run verify:prompt-optimization-ui && npm run verify:prompt-optimization`

Expected: PASS for library-only standard input, mixed local/library input, and existing local-only flow.

- [ ] **Step 5: Commit**

```bash
git add promptOptimizationWorkspace.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: reuse library images in TEMU prompt workflows"
```

### Task 6: 精修工作台按角色引用素材

**Files:**
- Modify: `precisionWorkspace.js`
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `server/scripts/verifyPrecisionHttp.js`

**Interfaces:**
- Consumes library targets and maps them as follows:
  - `precisionSourceFile -> source_image` (single)
  - `precisionReplacementFile -> replacement_reference`
  - `precisionAngleFile -> product_angle`
  - `precisionLayoutFile -> layout_reference`
- Does not consume `precisionManualFile` from the library.

- [ ] **Step 1: Add failing precision assertions**

In `verifyPrecisionUi.js`, assert the four mappings exist and `precisionManualFile` is absent. In `verifyPrecisionHttp.js`, create a reference record, reuse it into a precision task with `{ metadata: { precisionItemId } }`, and assert the created task asset contains both `metadata.referenceAssetId` and `metadata.role`.

- [ ] **Step 2: Run and verify RED**

Run: `npm run verify:precision-ui && npm run verify:precision-http`

Expected: FAIL because precision does not yet resolve library selections.

- [ ] **Step 3: Implement precision resolution**

Add:

```js
const precisionLibraryRoles = {
  precisionSourceFile: "source_image",
  precisionReplacementFile: "replacement_reference",
  precisionAngleFile: "product_angle",
  precisionLayoutFile: "layout_reference"
};
```

Subscribe to selection changes to update labels and previews immediately. Before an exact edit, ensure the workspace exists, convert any unresolved selected reference IDs to task assets via `/from-reference-library`, and cache the resulting task assets by `inputId + referenceAssetId` so repeated clicks do not create duplicates. If the source came from the library, register it through the existing `/source-versions` endpoint exactly once before creating the edit operation.

- [ ] **Step 4: Preserve manual completion behavior**

Keep `registerManualVersion`, the native `precisionManualFile` change listener, and the manual upload endpoint unchanged. Add a contract assertion that no `FrameAssetLibrary.get("precisionManualFile")` call exists.

- [ ] **Step 5: Run precision tests**

Run: `npm run verify:reference-library && npm run verify:precision-ui && npm run verify:precision-http && npm run verify:precision-domain`

Expected: PASS; exact edit receives task asset IDs for all selected roles.

- [ ] **Step 6: Commit**

```bash
git add precisionWorkspace.js server/scripts/verifyPrecisionUi.js server/scripts/verifyPrecisionHttp.js
git commit -m "feat: reuse library assets in precision workflows"
```

### Task 7: 全量回归与文档收口

**Files:**
- Modify: `README.md` only if it already documents the素材库 workflow; otherwise no documentation change.
- Modify: `package.json` to include `verify:asset-library-selection` in `npm run verify`.

**Interfaces:**
- Full gate: `npm run verify`.

- [ ] **Step 1: Add the new focused gate to the full verification chain**

Insert `npm run verify:asset-library-selection` immediately after `npm run verify:reference-library` in the existing `verify` script.

- [ ] **Step 2: Run encoding and focused gates**

Run:

```bash
npm run encoding:check
npm run verify:asset-library-selection
npm run verify:reference-library
npm run verify:multi-upload
npm run verify:prompt-optimization-ui
npm run verify:precision-ui
npm run verify:precision-http
```

Expected: every command exits `0` with no assertion failures.

- [ ] **Step 3: Run the complete project verification**

Run: `npm run verify`

Expected: exit `0`; all existing and new suites pass.

- [ ] **Step 4: Inspect the final diff and scope**

Run:

```bash
git diff --check
git status --short
git diff --stat
```

Expected: no whitespace errors, no `.env`, generated images, databases, sessions, logs, or unrelated user files staged.

- [ ] **Step 5: Commit verification wiring and any scoped documentation**

```bash
git add package.json README.md
git commit -m "test: verify unified asset library reuse"
```

Only stage `README.md` if it was intentionally changed.
