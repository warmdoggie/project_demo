# AI SKU Automatic Generation Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn AI SKU generation into one click that uploads references when needed, submits exactly one real two-image SKU job, and automatically saves both successful results to history.

**Architecture:** Keep the existing task, upload, generation-job, polling, version, and history APIs. Resolve an omitted generation Provider from `AI_PROVIDER`, mark successful SKU versions saved at persistence time, and simplify the browser controller so `generate()` performs upload preparation followed by a texture-only generation request.

**Tech Stack:** Browser JavaScript, Express 5, Node.js `assert`, PostgreSQL/legacy JSON verification repositories, existing generation runner/provider adapters, CSS.

## Global Constraints

- Require 1–2 uploaded PNG, JPEG, or WebP product reference images.
- Require a non-whitespace “SKU 图生成要求” Prompt.
- Each user generation action creates exactly one `texture` job with `requestedCount: 2`.
- Remove model-effect generation from the new SKU frontend.
- Save every successfully generated SKU version to history automatically.
- Reuse the current task and uploaded assets for regeneration; create a new generation job and idempotency key.
- Resolve an omitted Provider from `AI_PROVIDER`; use `mock` only when neither the request nor environment supplies a Provider.
- Do not change image model, size, quality, Provider credentials, old selection endpoint, or other workflows.
- Preserve unrelated working-tree edits, especially current precision-workflow, homepage, and stylesheet changes.
- Automated verification must not submit paid Provider requests.

---

### Task 1: Provider Resolution and Automatic SKU History Persistence

**Files:**
- Modify: `server/scripts/verifyGenerationState.js`
- Modify: `server/scripts/verifySkuImageService.js`
- Modify: `server/scripts/verifySkuImageHttp.js`
- Modify: `server/services/generationService.js`

**Interfaces:**
- Consumes: `createGenerationJob(taskId, input)` where `input.modelConfig.provider` may be omitted and `process.env.AI_PROVIDER` may name the runtime Provider.
- Produces: persisted `job.modelConfig.provider` equal to the explicit Provider, otherwise `AI_PROVIDER`, otherwise `mock`; successful generated versions have `isSaved: true`, including SKU workflow versions.

- [ ] **Step 1: Write a failing Provider-resolution test**

Add a focused case to `verifyGenerationState.js` or `verifySkuImageService.js` that creates a generation job without `modelConfig.provider` while temporarily setting `AI_PROVIDER=apimart`:

```js
const previousProvider = process.env.AI_PROVIDER;
process.env.AI_PROVIDER = "apimart";
const providerDefault = await generationService.createGenerationJob(task.id, {
  inputAssetIds: [asset.id],
  imageType: "sku",
  requestedCount: 2,
  prompt: { userPrompt: "Provider persistence contract" },
  modelConfig: { size: "1:1", quality: "draft" },
  idempotencyKey: "sku-provider-default"
});
assert.equal(providerDefault.job.modelConfig.provider, "apimart");
process.env.AI_PROVIDER = previousProvider;
```

Do not enqueue this job, so the test never calls APIMart.

- [ ] **Step 2: Run the Provider test and verify RED**

Run the script containing the new assertion.

Expected: FAIL because `generationService.normalizeInput()` currently persists `mock` when the request omits Provider.

- [ ] **Step 3: Implement persisted Provider resolution**

In `server/services/generationService.js`, change only Provider normalization:

```js
provider: normalizeString(input.modelConfig?.provider)
  || normalizeString(process.env.AI_PROVIDER)
  || "mock",
```

Explicit request Providers continue to win. Do not modify `generationProvider.js`; a correctly persisted Provider makes the existing adapter resolution deterministic and avoids overlapping the user's uncommitted precision-provider work.

- [ ] **Step 4: Run the Provider test and verify GREEN**

Run the same script.

Expected: PASS, with the test restoring `AI_PROVIDER` before any queued mock jobs execute.

- [ ] **Step 5: Write failing automatic-save tests**

In SKU service and HTTP verification, assert successful versions are immediately saved and visible in history before any selection request:

```js
assert.equal(detail.versions.length, 2);
assert.ok(detail.versions.every((version) => version.isSaved === true));
const history = await historyService.listHistory({ workflowType: "sku_image" });
assert.equal(history.length, 2);
```

For a request containing two kinds in the compatibility service test, expect four saved versions. For the HTTP test, change the generation request to `kinds: ["texture"]` and expect exactly two versions and two history items. Keep a partial-result assertion proving only versions that actually exist are saved.

- [ ] **Step 6: Run SKU service and HTTP tests and verify RED**

Run:

```powershell
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
```

Expected: FAIL because SKU versions currently persist with `isSaved: false` and history remains empty until selection.

- [ ] **Step 7: Implement automatic persistence at version creation**

In `generationService.completeSlot()`, change the generated-version field from the SKU exception to unconditional successful persistence:

```js
isSaved: true,
```

Do not auto-save failed slots because they do not create versions. Do not remove or change the legacy selection endpoint.

- [ ] **Step 8: Run Task 1 verification**

Run:

```powershell
npm.cmd run verify:generation-state
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
npm.cmd run verify:history-selection
```

Expected: all commands exit 0.

- [ ] **Step 9: Commit Task 1**

```powershell
git add -- server/services/generationService.js server/scripts/verifyGenerationState.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js
git commit -m "fix: persist real SKU provider and results"
```

---

### Task 2: One-Click Upload and Texture-Only Regeneration

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js`
- Modify: `skuImageWorkspace.js`

**Interfaces:**
- Consumes: selected files stored by `setFiles()`, required `state.userPrompt`, existing `/api/tasks`, `/assets/upload`, and `/api/sku-images/:taskId/generations` endpoints.
- Produces: `generate()` automatically prepares missing task assets then submits `kinds: ["texture"]`; `regenerate()` reuses existing task assets and creates a new texture generation request; no model, selection, or manual-save controller API.

- [ ] **Step 1: Write failing first-generation orchestration tests**

Update the controller test so it does not call `prepare()` before `generate()`:

```js
controller.setFiles([primaryFile]);
controller.setPrompt("Create a clean translucent texture swatch.");
await controller.generate();

assert.ok(requests.some((item) => item.url === "/api/tasks"));
assert.ok(requests.some((item) => item.url.endsWith("/assets/upload")));
const generation = requests.find((item) => item.url.endsWith("/generations"));
assert.deepEqual(generation.body.kinds, ["texture"]);
```

Assert no `/prefill` request occurs, because visual analysis is no longer part of generation readiness.

- [ ] **Step 2: Write failing regeneration and API-surface tests**

After the first successful generation, clear the request log and call `controller.regenerate()`:

```js
await controller.regenerate();
assert.equal(requests.filter((item) => item.url === "/api/tasks").length, 0);
assert.equal(requests.filter((item) => item.url.endsWith("/assets/upload")).length, 0);
assert.equal(requests.filter((item) => item.url.endsWith("/generations")).length, 1);
assert.deepEqual(requests.find((item) => item.url.endsWith("/generations")).body.kinds, ["texture"]);
```

Assert `controller.prepare`, `controller.setIncludeModel`, `controller.select`, and `controller.save` are absent.

- [ ] **Step 3: Run the UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because generation currently requires a separate `prepare()`, regeneration accepts a kind, and the legacy controller APIs still exist.

- [ ] **Step 4: Replace analysis preparation with internal upload preparation**

In `skuImageWorkspace.js`, replace public `prepare()` with an internal function that only creates the task and uploads references:

```js
async function ensureUploaded() {
  if (state.taskId && state.assets.length) return;
  if (!files.length) throw new Error("请选择 1–2 张商品参考图");
  update({ phase: "uploading", message: "正在上传商品参考图…" });
  const created = await request("/api/tasks", {
    method: "POST",
    body: { title: state.facts.skuName || "AI SKU 图草稿", workflowType: "sku_image", imageTypes: ["sku"] }
  });
  const form = createFormData();
  files.forEach((file) => form.append("files", file));
  form.append("type", "product_white_bg");
  const uploaded = await request(`/api/tasks/${created.task.id}/assets/upload`, { method: "POST", body: form });
  update({ taskId: created.task.id, assets: uploaded.assets, phase: "ready", message: "" });
}
```

Retain the existing revision/run guards so a stale upload cannot update state after files change.

- [ ] **Step 5: Make generate and regenerate texture-only**

Implement the public methods as:

```js
async function generate() {
  if (!state.userPrompt.trim()) throw new Error("请填写 SKU 图生成要求");
  await ensureUploaded();
  return runKinds(["texture"]);
}

function regenerate() {
  return runKinds(["texture"]);
}
```

Remove `includeModel`, `setIncludeModel`, model group state, selection state, `select()`, `save()`, and their rendering/event bindings. Candidate cards become display-only. When polling returns two succeeded versions, show `2 张结果已保存到历史`.

- [ ] **Step 6: Preserve failure and stale-request behavior**

Adapt existing UI tests so:

- upload failure retains selected files and Prompt for retry;
- generation creation failure allows another click without re-uploading successful assets;
- changing files invalidates in-flight upload and generation results;
- repeated regeneration keeps only the newest group state;
- partial generation displays the actual completed count and failed state.

- [ ] **Step 7: Run Task 2 verification**

Run:

```powershell
npm.cmd run verify:sku-image-ui
npm.cmd run verify:async-generation
```

Expected: both commands exit 0.

- [ ] **Step 8: Commit Task 2**

```powershell
git add -- skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "feat: generate SKU images in one click"
```

---

### Task 3: Simplified SKU Markup and Final Regression

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `server/scripts/verifySkuImageUi.js`

**Interfaces:**
- Consumes: controller expects `#skuImageFiles`, `#skuImageUserPrompt`, optional fact controls, `#skuImageGenerate`, `#skuImageRetryTexture`, `#skuImageTextureResults`, and `#skuImageInputStatus`.
- Produces: one reference picker, one Prompt, optional facts, one generate button, one two-result region, and no analysis/model/manual-save controls.

- [ ] **Step 1: Write failing static UI contract assertions**

Add assertions equivalent to:

```js
assert.ok(!html.includes('id="skuImagePrepare"'));
assert.ok(!html.includes('id="skuImageIncludeModel"'));
assert.ok(!html.includes('id="skuImageModelResults"'));
assert.ok(!html.includes('id="skuImageSave"'));
assert.ok(html.includes('id="skuImageGenerate"'));
assert.ok(html.includes('id="skuImageTextureResults"'));
assert.ok(!workspaceSource.includes('request(`/api/sku-images/${created.task.id}/prefill`'));
assert.ok(!workspaceSource.includes("setIncludeModel"));
```

- [ ] **Step 2: Run the UI test and verify RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL because legacy analysis, model, and save controls still exist.

- [ ] **Step 3: Simplify SKU markup**

In the SKU workspace section of `index.html`:

- keep the required file input and preview container;
- remove `#skuImagePrepare`;
- keep the required Prompt and optional fact fields;
- remove `#skuImageIncludeModel`;
- keep `#skuImageGenerate`;
- keep only the texture result article and `#skuImageRetryTexture`;
- remove the model result article, `#skuImageSave`, and `#skuImageSaveStatus`.

Change visible copy from candidate-selection language to automatic-history language, including “每次固定生成 2 张，成功后自动保存到历史”.

- [ ] **Step 4: Remove orphaned scoped styles**

Delete only selectors exclusively used by removed SKU model-toggle, selected-candidate, checkmark, and save controls. Keep upload, Prompt, skeleton, two-column candidate display, status, and disabled-generate styles. Do not reformat unrelated stylesheet sections.

- [ ] **Step 5: Run focused and full verification**

Run:

```powershell
npm.cmd run verify:sku-image-prompt
npm.cmd run verify:sku-image-service
npm.cmd run verify:sku-image-http
npm.cmd run verify:sku-image-ui
npm.cmd run verify:generation-state
npm.cmd run verify:history-selection
npm.cmd run encoding:check
```

Then run `npm.cmd run verify` with the local `.env`; no command may call a paid image Provider.

Expected: every command exits 0.

- [ ] **Step 6: Review the surgical diff**

Run:

```powershell
git diff --check
git diff -- server/services/generationService.js skuImageWorkspace.js index.html styles.css server/scripts/verifyGenerationState.js server/scripts/verifySkuImageService.js server/scripts/verifySkuImageHttp.js server/scripts/verifySkuImageUi.js
```

Expected: no whitespace errors; all changed lines trace to Provider resolution, automatic saving, one-click upload/generation, UI removal, or covering tests.

- [ ] **Step 7: Commit Task 3**

```powershell
git add -- index.html styles.css server/scripts/verifySkuImageUi.js
git commit -m "fix: simplify automatic SKU generation UI"
```
