# Five-Module Homepage and AI SKU Image Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a five-module homepage and a lightweight single-SKU workflow that generates two texture candidates plus two optional model-effect candidates, then saves only the selected results to saved history.

**Architecture:** Keep the existing task, asset upload, generation job, slot polling, version selection, and history systems. Add a server-owned SKU-image facts normalizer and prompt compiler, a small orchestration service with three HTTP operations (prefill, generate, select), and a standalone browser controller that owns the new workspace state. The homepage routes the existing product-card entry to `productLibrary` and the new image entry to `skuImage` without coupling either workflow.

**Tech Stack:** Vanilla HTML/CSS/JavaScript, Node.js CommonJS, Express 5, existing JSON/PostgreSQL repository abstraction, existing generation providers, Node `assert/strict` verification scripts.

## Global Constraints

- Process exactly one SKU per task; do not add a batch queue.
- Require one white-background product image and allow one optional alternate/open-state image.
- Generate exactly two `texture` candidates on every run.
- Generate exactly two `model` candidates only when the user enables model-effect output.
- Treat confirmed color and texture fields as authoritative; visual analysis only suggests values.
- Save only selected results to ordinary saved history.
- Do not store `productCardId`, product-card SKU IDs, or product-library relationships.
- Do not add canvas editing, background controls, typography controls, drag-and-drop layout, or new dependencies.
- Preserve unrelated working-tree files, including `docs/superpowers/plans/2026-08-01-disable-automatic-fidelity.md`.

---

## File Structure

**Create**

- `server/services/skuImagePromptCompiler.js` — validates confirmed SKU facts, maps product types to model application regions, converts visual IR to suggestions, and compiles texture/model prompts.
- `server/services/skuImageService.js` — owns SKU-image workflow authorization, prefill, two-candidate job creation, group regeneration, and selected-result validation.
- `server/routes/skuImages.js` — exposes prefill, generation, and selection HTTP endpoints.
- `server/scripts/verifySkuImagePromptCompiler.js` — domain and prompt contract verification.
- `server/scripts/verifySkuImageService.js` — persistence, candidate-count, partial-group, and history-selection verification.
- `server/scripts/verifySkuImageHttp.js` — real Express route contract verification with mock providers.
- `skuImageWorkspace.js` — testable browser controller plus DOM adapter for the new workspace.
- `server/scripts/verifySkuImageUi.js` — controller and static UI contract verification.

**Modify**

- `package.json` — add the four targeted verification commands and include them in `npm run verify`.
- `server/services/taskService.js` — accept the `sku_image` workflow type and update its validation message.
- `server/services/generationService.js` — keep new SKU-image candidates out of saved history until explicit selection.
- `server/index.js` — mount the new router and serve `skuImageWorkspace.js`.
- `index.html` — create the split five-module homepage and the left-input/right-results SKU workspace.
- `styles.css` — add scoped homepage zones, workspace states, selected candidate styling, and responsive rules.
- `app.js` — register the new view, route both new cards, mount the workspace, and label SKU-image history items.

---

### Task 1: SKU Facts and Prompt Compiler

**Files:**

- Create: `server/services/skuImagePromptCompiler.js`
- Create: `server/scripts/verifySkuImagePromptCompiler.js`
- Modify: `package.json`

**Interfaces:**

- Produces: `normalizeSkuImageFacts(input) -> { productType, skuName, colorDescription, colorValue, textureType, notes, confirmed }`
- Produces: `suggestSkuImageFacts(productVisualIr) -> { colorDescription, textureType, uncertainties }`
- Produces: `compileSkuImagePrompt({ kind, facts, assetIds }) -> generationPrompt`
- `kind` is exactly `"texture"` or `"model"`.
- `generationPrompt` matches the existing `generationService.createGenerationJob()` prompt shape.

- [ ] **Step 1: Write the failing domain verification**

Create `server/scripts/verifySkuImagePromptCompiler.js` with concrete assertions:

```js
const assert = require("node:assert/strict");
const {
  compileSkuImagePrompt,
  normalizeSkuImageFacts,
  suggestSkuImageFacts
} = require("../services/skuImagePromptCompiler");

const facts = normalizeSkuImageFacts({
  productType: "唇釉",
  skuName: "04 Watermelon",
  colorDescription: "明亮西瓜红，略带冷调",
  colorValue: "#D7193F",
  textureType: "水润镜面",
  notes: "半透明，高光明显",
  confirmed: true
});
assert.equal(facts.skuName, "04 Watermelon");
assert.equal(facts.confirmed, true);

const texture = compileSkuImagePrompt({ kind: "texture", facts, assetIds: ["asset_primary"] });
assert.match(texture.userPrompt, /large visible cosmetic swatch/i);
assert.match(texture.userPrompt, /#D7193F/);
assert.match(texture.userPrompt, /preserve.*packaging.*logo.*text/i);
assert.deepEqual(texture.assetManifest, [{ assetId: "asset_primary", role: "product_identity", order: 0 }]);

const model = compileSkuImagePrompt({ kind: "model", facts, assetIds: ["asset_primary"] });
assert.match(model.userPrompt, /lip close-up/i);
assert.match(model.negativePrompt, /complex background/i);

assert.deepEqual(suggestSkuImageFacts({
  colors: [{ role: "formula", value: "watermelon red", confidence: 0.82 }],
  materials: ["glossy liquid"],
  uncertainties: ["transparent package may shift color"]
}), {
  colorDescription: "watermelon red",
  textureType: "glossy liquid",
  uncertainties: ["transparent package may shift color"]
});

assert.throws(() => compileSkuImagePrompt({
  kind: "texture",
  facts: { ...facts, confirmed: false },
  assetIds: ["asset_primary"]
}), /confirm color and texture facts/i);
assert.throws(() => compileSkuImagePrompt({ kind: "scene", facts, assetIds: ["asset_primary"] }), /kind/i);

console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
```

- [ ] **Step 2: Run the verification and confirm the missing-module failure**

Run: `node server/scripts/verifySkuImagePromptCompiler.js`

Expected: FAIL with `Cannot find module '../services/skuImagePromptCompiler'`.

- [ ] **Step 3: Implement the minimal compiler**

Create `server/services/skuImagePromptCompiler.js`. Use strict string normalization, require `productType`, `skuName`, `colorDescription`, `textureType`, and `confirmed === true`, and map model regions as follows:

```js
const { createHttpError } = require("../utils/errors");

const KINDS = new Set(["texture", "model"]);
const MODEL_REGIONS = new Map([
  ["唇釉", "lip close-up"], ["口红", "lip close-up"],
  ["粉底液", "face close-up"], ["粉饼", "face close-up"], ["腮红", "cheek close-up"],
  ["眼影", "eye close-up"], ["睫毛膏", "eye close-up"], ["眼线", "eye close-up"]
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function invalid(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function normalizeSkuImageFacts(input = {}) {
  return {
    productType: text(input.productType),
    skuName: text(input.skuName),
    colorDescription: text(input.colorDescription),
    colorValue: text(input.colorValue),
    textureType: text(input.textureType),
    notes: text(input.notes),
    confirmed: input.confirmed === true
  };
}

function requireConfirmedFacts(input) {
  const facts = normalizeSkuImageFacts(input);
  const missing = ["productType", "skuName", "colorDescription", "textureType"].filter((key) => !facts[key]);
  if (missing.length) throw invalid("SKU image facts are incomplete", { missing });
  if (!facts.confirmed) throw invalid("Confirm color and texture facts before generation");
  return facts;
}

function suggestSkuImageFacts(productVisualIr = {}) {
  const formulaColor = (productVisualIr.colors || []).find((item) => item.role === "formula")
    || (productVisualIr.colors || [])[0];
  return {
    colorDescription: text(formulaColor?.value),
    textureType: text((productVisualIr.materials || [])[0]),
    uncertainties: (productVisualIr.uncertainties || []).map(text).filter(Boolean)
  };
}

function compileSkuImagePrompt({ kind, facts: inputFacts, assetIds = [] }) {
  if (!KINDS.has(kind)) throw invalid("SKU image kind must be texture or model");
  const facts = requireConfirmedFacts(inputFacts);
  const ids = [...new Set(assetIds.map(text).filter(Boolean))];
  if (!ids.length || ids.length > 2) throw invalid("SKU image generation requires one or two product assets");
  const color = [facts.colorDescription, facts.colorValue].filter(Boolean).join(" / ");
  const identity = "Preserve the supplied product packaging, geometry, logo, and visible package text exactly.";
  const task = kind === "texture"
    ? `Create a clean SKU product image with a large visible cosmetic swatch behind or around the product. Show ${color}, ${facts.textureType}, and ${facts.notes || "the stated finish"}.`
    : `Show the supplied product beside a clean ${MODEL_REGIONS.get(facts.productType) || "application close-up"} with the real applied makeup effect for ${color} and ${facts.textureType} texture.`;
  return {
    userPrompt: `${identity} ${task} Use a simple bright background and no advertising layout.`,
    renderedPromptText: `${identity} ${task}`,
    negativePrompt: "complex background, long advertising copy, decorative typography, changed package, changed logo, changed product geometry",
    preservedElements: ["product geometry", "packaging", "logo", "package text"],
    assetManifest: ids.map((assetId, order) => ({ assetId, role: order === 0 ? "product_identity" : "product_angle", order }))
  };
}

module.exports = { compileSkuImagePrompt, normalizeSkuImageFacts, suggestSkuImageFacts };
```

- [ ] **Step 4: Add and run the targeted package command**

Add `"verify:sku-image-prompt": "node server/scripts/verifySkuImagePromptCompiler.js"` to `package.json` and append `npm run verify:sku-image-prompt` to the root `verify` command.

Run: `npm run verify:sku-image-prompt`

Expected: PASS with `{ "ok": true, "cases": 12 }`.

- [ ] **Step 5: Commit the domain unit**

```bash
git add package.json server/services/skuImagePromptCompiler.js server/scripts/verifySkuImagePromptCompiler.js
git commit -m "feat: compile AI SKU image prompts"
```

---

### Task 2: SKU Workflow Service and Saved-History Boundary

**Files:**

- Create: `server/services/skuImageService.js`
- Create: `server/scripts/verifySkuImageService.js`
- Modify: `server/services/taskService.js`
- Modify: `server/services/generationService.js`
- Modify: `package.json`

**Interfaces:**

- Consumes: `compileSkuImagePrompt()`, `normalizeSkuImageFacts()`, and `suggestSkuImageFacts()` from Task 1.
- Produces: `prefillSkuImage(taskId) -> { suggestions, uncertainties, analyzer }`
- Produces: `generateSkuImages(taskId, { facts, assetIds, kinds, modelConfig, idempotencyKey }, actorId) -> { task, jobs }`
- Produces: `selectSkuImageResults(taskId, versionIds) -> { versions }`
- A returned job entry is `{ kind: "texture" | "model", job }`; each job has `requestedCount === 2`.

- [ ] **Step 1: Write the failing service verification**

Create `server/scripts/verifySkuImageService.js`. Follow the temporary JSON-storage pattern from `verifyPhase3.js`, set `VISUAL_ANALYZER_PROVIDER=mock`, create one `sku_image` task and one `product_white_bg` asset, then assert this lifecycle:

```js
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sku-image-service-"));
  process.env.STORAGE_DRIVER = "json";
  process.env.AI_PROVIDER = "mock";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationRunner = require("../services/generationRunner");
  const generationService = require("../services/generationService");
  const historyService = require("../services/historyService");
  const skuImageService = require("../services/skuImageService");

  const task = await taskService.createTask({ title: "04 Watermelon", sku: "04", workflowType: "sku_image", imageTypes: ["sku", "model"] });
  const asset = await assetService.createAsset(task.id, { type: "product_white_bg", fileName: "04.png", mimeType: "image/png", url: "/uploads/04.png" });
  const facts = { productType: "唇釉", skuName: "04 Watermelon", colorDescription: "西瓜红", colorValue: "#D7193F", textureType: "水润镜面", notes: "半透明", confirmed: true };
  const started = await skuImageService.generateSkuImages(task.id, {
    facts, assetIds: [asset.id], kinds: ["texture", "model"], modelConfig: { provider: "mock" }, idempotencyKey: "sku-service-test"
  }, "designer_1");
  assert.deepEqual(started.jobs.map((item) => item.kind), ["texture", "model"]);
  assert.ok(started.jobs.every((item) => item.job.requestedCount === 2));
  started.jobs.forEach(({ job }) => generationRunner.enqueueGenerationJob(job.id));

  const details = [];
  for (const { job } of started.jobs) {
    let detail;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      detail = await generationService.getGenerationJob(job.id);
      if (["succeeded", "partial_failed", "failed"].includes(detail.job.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(detail.versions.length, 2);
    assert.ok(detail.versions.every((version) => version.isSaved === false));
    details.push(detail);
  }
  assert.equal((await historyService.listHistory({ workflowType: "sku_image" })).length, 0);
  const selected = await skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[1].versions[0].id]);
  assert.equal(selected.versions.length, 2);
  assert.deepEqual((await historyService.listHistory({ workflowType: "sku_image" })).map((item) => item.imageType).sort(), ["model", "sku"]);
  await assert.rejects(() => skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[0].versions[1].id]), /one texture/i);
  console.log(JSON.stringify({ ok: true, cases: 11 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
```

- [ ] **Step 2: Run the service verification and confirm it fails**

Run: `node server/scripts/verifySkuImageService.js`

Expected: FAIL because `taskService` rejects `workflowType: "sku_image"` or `skuImageService` does not exist.

- [ ] **Step 3: Admit the new workflow and hide unselected candidates**

In `server/services/taskService.js`, change the workflow set and exact validation copy:

```js
const WORKFLOW_TYPES = new Set(["suite", "single", "precision", "sku_image"]);
throw createHttpError(400, "VALIDATION_ERROR", "workflowType must be suite, single, precision, or sku_image");
```

In `server/services/generationService.js`, make initial persistence conditional without changing other workflows:

```js
isSelected: false,
isSaved: task.workflowType !== "sku_image",
```

- [ ] **Step 4: Implement the orchestration service**

Create `server/services/skuImageService.js` with these concrete rules:

```js
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const promptVisualAnalyzer = require("../agents/promptVisualAnalyzer");
const generationService = require("./generationService");
const versionService = require("./versionService");
const { compileSkuImagePrompt, normalizeSkuImageFacts, suggestSkuImageFacts } = require("./skuImagePromptCompiler");
const { createHttpError } = require("../utils/errors");

const KIND_IMAGE_TYPE = Object.freeze({ texture: "sku", model: "model" });
const PRODUCT_TYPES = new Set(["product_white_bg", "product_angle", "product_standard"]);

function fail(status, code, message, details) {
  throw createHttpError(status, code, message, details);
}

async function context(taskId, assetIds) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) fail(404, "NOT_FOUND", "SKU image task was not found");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const ids = [...new Set((assetIds || []).map(String))];
  const assets = ids.map((id) => db.assets.find((item) => item.id === id && item.taskId === taskId && PRODUCT_TYPES.has(item.type))).filter(Boolean);
  if (assets.length !== ids.length || assets.length < 1 || assets.length > 2) fail(400, "VALIDATION_ERROR", "Use one or two task-owned product images");
  return { db, task, assets };
}

async function prefillSkuImage(taskId) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) fail(404, "NOT_FOUND", "SKU image task was not found");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const assets = db.assets.filter((item) => item.taskId === taskId && PRODUCT_TYPES.has(item.type)).slice(0, 2);
  if (!assets.length) fail(400, "VALIDATION_ERROR", "Upload a product image before prefill");
  const result = await promptVisualAnalyzer.analyzeProduct({ assets });
  const { uncertainties, ...suggestions } = suggestSkuImageFacts(result.data);
  return { suggestions, uncertainties, analyzer: result.meta };
}

async function generateSkuImages(taskId, input = {}, actorId) {
  const { task, assets } = await context(taskId, input.assetIds);
  const facts = normalizeSkuImageFacts(input.facts);
  const kinds = [...new Set(Array.isArray(input.kinds) ? input.kinds : ["texture"] )];
  if (!kinds.length || kinds.some((kind) => !KIND_IMAGE_TYPE[kind])) fail(400, "VALIDATION_ERROR", "kinds must contain texture or model");
  await updateDatabase((db) => ({
    ...db,
    tasks: db.tasks.map((item) => item.id === taskId ? {
      ...item,
      title: facts.skuName,
      sku: facts.skuName,
      brief: { ...item.brief, skuImageFacts: facts },
      updatedAt: new Date().toISOString()
    } : item)
  }));
  const jobs = [];
  for (const kind of kinds) {
    const prompt = compileSkuImagePrompt({ kind, facts, assetIds: assets.map((asset) => asset.id) });
    const result = await generationService.createGenerationJob(task.id, {
      inputAssetIds: assets.map((asset) => asset.id),
      imageType: KIND_IMAGE_TYPE[kind],
      requestedCount: 2,
      prompt,
      modelConfig: input.modelConfig,
      idempotencyKey: `${String(input.idempotencyKey || Date.now())}:${kind}`,
      createdBy: actorId
    });
    jobs.push({ kind, job: result.job });
  }
  return { task: { ...task, title: facts.skuName, sku: facts.skuName }, jobs };
}

async function selectSkuImageResults(taskId, versionIds) {
  const ids = [...new Set(Array.isArray(versionIds) ? versionIds.map(String) : [])];
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task || task.workflowType !== "sku_image") fail(404, "NOT_FOUND", "SKU image task was not found");
  const versions = ids.map((id) => db.generatedVersions.find((item) => item.id === id && item.taskId === taskId)).filter(Boolean);
  if (versions.length !== ids.length) fail(400, "VALIDATION_ERROR", "Selections must belong to the SKU image task");
  const texture = versions.filter((item) => item.imageType === "sku");
  const model = versions.filter((item) => item.imageType === "model");
  if (texture.length !== 1 || model.length > 1 || texture.length + model.length !== versions.length) {
    fail(400, "VALIDATION_ERROR", "Select exactly one texture result and at most one model result");
  }
  return versionService.selectVersions(ids);
}

module.exports = { generateSkuImages, prefillSkuImage, selectSkuImageResults };
```

- [ ] **Step 5: Register and run the service verification**

Add `"verify:sku-image-service": "node server/scripts/verifySkuImageService.js"` to `package.json` and the root `verify` command.

Run: `npm run verify:sku-image-service`

Expected: PASS with zero history items before selection and exactly two selected history items after selection.

- [ ] **Step 6: Run regression checks and commit**

Run: `npm run verify:generation-state`

Run: `npm run verify:history-selection`

Run: `npm run verify:history-ui`

Expected: all PASS; existing workflows remain initially saved exactly as before.

```bash
git add package.json server/services/taskService.js server/services/generationService.js server/services/skuImageService.js server/scripts/verifySkuImageService.js
git commit -m "feat: orchestrate AI SKU image generation"
```

---

### Task 3: SKU Image HTTP Contract

**Files:**

- Create: `server/routes/skuImages.js`
- Create: `server/scripts/verifySkuImageHttp.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**

- Consumes: all three service functions from Task 2.
- Produces: `POST /api/sku-images/:taskId/prefill` returning `{ suggestions, uncertainties, analyzer }`.
- Produces: `POST /api/sku-images/:taskId/generations` returning `{ task, jobs }` with HTTP 202 and enqueued jobs.
- Produces: `PATCH /api/sku-images/:taskId/selection` returning `{ versions }`.

- [ ] **Step 1: Write the failing HTTP verification**

Create `server/scripts/verifySkuImageHttp.js` as an isolated Express test using `STORAGE_DRIVER=json`, `AUTH_REQUIRED=false`, and mock providers. Mount `taskRoutes`, `assetRoutes`, `skuImageRoutes`, `generationJobRoutes`, and `historyRoutes`. Exercise these exact requests:

```js
const created = await request(baseUrl, "/api/tasks", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ title: "SKU draft", workflowType: "sku_image", imageTypes: ["sku", "model"] })
});
assert.equal(created.response.status, 201);
const taskId = created.payload.data.task.id;

const form = new FormData();
form.append("files", new Blob(["sku-image"], { type: "image/png" }), "04.png");
form.append("type", "product_white_bg");
const upload = await request(baseUrl, `/api/tasks/${taskId}/assets/upload`, { method: "POST", body: form });
assert.equal(upload.response.status, 201);
const assetId = upload.payload.data.assets[0].id;

const prefill = await request(baseUrl, `/api/sku-images/${taskId}/prefill`, { method: "POST" });
assert.equal(prefill.response.status, 200);

const generation = await request(baseUrl, `/api/sku-images/${taskId}/generations`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    assetIds: [assetId], kinds: ["texture", "model"], idempotencyKey: "sku-http-1",
    facts: { productType: "唇釉", skuName: "04", colorDescription: "西瓜红", textureType: "水润镜面", confirmed: true },
    modelConfig: { provider: "mock" }
  })
});
assert.equal(generation.response.status, 202);
assert.deepEqual(generation.payload.data.jobs.map((item) => item.job.requestedCount), [2, 2]);
```

Poll both returned job IDs until terminal, assert four versions exist and `/api/history?workflowType=sku_image` is empty, then call selection with one `sku` version and one `model` version and assert the filtered history has exactly two items. Also assert an unconfirmed generation request returns `400 VALIDATION_ERROR` and a two-texture selection returns `400 VALIDATION_ERROR`.

- [ ] **Step 2: Run the HTTP verification and confirm route failure**

Run: `node server/scripts/verifySkuImageHttp.js`

Expected: FAIL because `server/routes/skuImages.js` does not exist or `/api/sku-images/...` returns 404.

- [ ] **Step 3: Implement the router**

Create `server/routes/skuImages.js`:

```js
const express = require("express");
const skuImageService = require("../services/skuImageService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const roles = requireRole(["admin", "operator", "designer"]);

router.post("/sku-images/:taskId/prefill", roles, async (req, res, next) => {
  try { sendSuccess(res, await skuImageService.prefillSkuImage(req.params.taskId)); } catch (error) { next(error); }
});

router.post("/sku-images/:taskId/generations", roles, async (req, res, next) => {
  try {
    const result = await skuImageService.generateSkuImages(req.params.taskId, req.body, req.currentUser?.id || req.body?.createdBy);
    result.jobs.forEach(({ job }) => generationRunner.enqueueGenerationJob(job.id));
    sendSuccess(res, result, 202);
  } catch (error) { next(error); }
});

router.patch("/sku-images/:taskId/selection", roles, async (req, res, next) => {
  try { sendSuccess(res, await skuImageService.selectSkuImageResults(req.params.taskId, req.body?.versionIds)); } catch (error) { next(error); }
});

module.exports = router;
```

In `server/index.js`, require `./routes/skuImages` and mount it with `app.use("/api", skuImageRoutes);` before the 404 handler.

- [ ] **Step 4: Register and run the HTTP command**

Add `"verify:sku-image-http": "node server/scripts/verifySkuImageHttp.js"` to `package.json` and the root `verify` command.

Run: `npm run verify:sku-image-http`

Expected: PASS for creation, prefill, two groups of two candidates, empty pre-selection history, constrained selection, and saved history.

- [ ] **Step 5: Commit the HTTP boundary**

```bash
git add package.json server/index.js server/routes/skuImages.js server/scripts/verifySkuImageHttp.js
git commit -m "feat: expose AI SKU image workflow API"
```

---

### Task 4: Testable Browser Workspace Controller

**Files:**

- Create: `skuImageWorkspace.js`
- Create: `server/scripts/verifySkuImageUi.js`
- Modify: `package.json`

**Interfaces:**

- Consumes: the Task 3 HTTP endpoints and `GenerationLifecycle.pollJob()`.
- Produces: `FrameSkuImageWorkspace.createController(options)` for tests.
- Produces: `FrameSkuImageWorkspace.mount(options)` and `FrameSkuImageWorkspace.open()` for `app.js`.
- Controller state has `phase`, `taskId`, `assets`, `facts`, `factsConfirmed`, `includeModel`, `groups.texture`, `groups.model`, `selected.texture`, `selected.model`, and `message`.

- [ ] **Step 1: Write failing controller tests first**

Create `server/scripts/verifySkuImageUi.js` and require `../../skuImageWorkspace.js`. Use a fake request function that records URL/method/body and returns deterministic task, upload, prefill, generation, polling, and selection data. Assert:

```js
const controller = createController({ request, pollJob, createFormData: () => new TestFormData() });
controller.setFiles([primaryFile, angleFile, ignoredThirdFile]);
await controller.prepare();
assert.equal(controller.getState().assets.length, 2);
assert.equal(controller.getState().facts.colorDescription, "watermelon red");
controller.setField("productType", "唇釉");
controller.setField("skuName", "04 Watermelon");
controller.setField("textureType", "水润镜面");
controller.confirmFacts();
controller.setIncludeModel(true);
await controller.generate();
assert.deepEqual(requests.find((item) => item.url.endsWith("/generations")).body.kinds, ["texture", "model"]);
assert.equal(controller.getState().groups.texture.versions.length, 2);
assert.equal(controller.getState().groups.model.versions.length, 2);
controller.select("texture", "texture_v1");
controller.select("texture", "texture_v2");
assert.equal(controller.getState().selected.texture, "texture_v2");
controller.select("model", "model_v1");
await controller.save();
assert.deepEqual(requests.at(-1).body.versionIds, ["texture_v2", "model_v1"]);
controller.setField("colorDescription", "changed red");
assert.equal(controller.getState().factsConfirmed, false);
```

Also assert that `generate()` rejects before confirmation, `regenerate("texture")` sends only `kinds: ["texture"]`, a failed model poll leaves texture versions intact, and a failed save preserves both selections.

- [ ] **Step 2: Run the UI verification and confirm the missing-module failure**

Run: `node server/scripts/verifySkuImageUi.js`

Expected: FAIL with `Cannot find module '../../skuImageWorkspace.js'`.

- [ ] **Step 3: Implement the controller as a UMD-style helper**

Create `skuImageWorkspace.js` using the same export pattern as `generationLifecycle.js`. Keep network and state logic independent of the DOM:

```js
(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSkuImageWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  function createController(options = {}) {
    const request = options.request;
    const pollJob = options.pollJob;
    const createFormData = options.createFormData || (() => new FormData());
    if (typeof request !== "function" || typeof pollJob !== "function") throw new Error("request and pollJob are required");
    let files = [];
    let state = {
      phase: "idle", taskId: null, assets: [],
      facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
      factsConfirmed: false, includeModel: false,
      groups: { texture: { phase: "idle", job: null, versions: [], assets: [], error: "" }, model: { phase: "idle", job: null, versions: [], assets: [], error: "" } },
      selected: { texture: null, model: null }, message: ""
    };
    const listeners = new Set();
    const snapshot = () => structuredClone(state);
    const update = (patch) => { state = { ...state, ...patch }; listeners.forEach((listener) => listener(snapshot())); };
    const updateGroup = (kind, patch) => update({ groups: { ...state.groups, [kind]: { ...state.groups[kind], ...patch } } });
    function setFiles(next) { files = [...(next || [])].slice(0, 2); update({ factsConfirmed: false }); }
    function setField(key, value) { update({ facts: { ...state.facts, [key]: String(value || "").trim() }, factsConfirmed: false }); }
    function setIncludeModel(value) { update({ includeModel: Boolean(value), selected: { ...state.selected, model: value ? state.selected.model : null } }); }
    function confirmFacts() {
      const required = ["productType", "skuName", "colorDescription", "textureType"];
      if (required.some((key) => !state.facts[key])) throw new Error("请填写并确认颜色与质地资料");
      update({ factsConfirmed: true });
    }
    async function prepare() {
      if (!files.length) throw new Error("请上传产品白底图");
      update({ phase: "preparing", message: "" });
      const created = await request("/api/tasks", { method: "POST", body: { title: state.facts.skuName || "AI SKU 图草稿", workflowType: "sku_image", imageTypes: ["sku", "model"] } });
      const form = createFormData(); files.forEach((file) => form.append("files", file)); form.append("type", "product_white_bg");
      const uploaded = await request(`/api/tasks/${created.task.id}/assets/upload`, { method: "POST", body: form });
      let suggestions = {};
      try { suggestions = (await request(`/api/sku-images/${created.task.id}/prefill`, { method: "POST" })).suggestions || {}; } catch (error) { update({ message: "AI 识别失败，请手工填写资料" }); }
      update({ taskId: created.task.id, assets: uploaded.assets, facts: { ...state.facts, ...Object.fromEntries(Object.entries(suggestions).filter(([, value]) => value)) }, phase: "ready" });
    }
    async function runKinds(kinds) {
      if (!state.taskId || !state.factsConfirmed) throw new Error("请先上传图片并确认颜色与质地资料");
      kinds.forEach((kind) => updateGroup(kind, { phase: "generating", error: "" }));
      const result = await request(`/api/sku-images/${state.taskId}/generations`, { method: "POST", body: {
        facts: { ...state.facts, confirmed: true }, assetIds: state.assets.map((asset) => asset.id), kinds,
        modelConfig: { size: "1:1", quality: "draft" }, idempotencyKey: globalThis.crypto?.randomUUID?.() || `${Date.now()}`
      } });
      await Promise.all(result.jobs.map(async ({ kind, job }) => {
        try {
          const detail = await pollJob({ jobId: job.id, fetchJob: (id) => request(`/api/generation-jobs/${id}`, { method: "GET" }), onUpdate: (next) => updateGroup(kind, { job: next.job }), intervalMs: 1000 });
          updateGroup(kind, { phase: detail.job.status === "failed" ? "failed" : "ready", job: detail.job, versions: detail.versions, assets: detail.assets, error: "" });
        } catch (error) { updateGroup(kind, { phase: "failed", error: error.message || "生成失败" }); }
      }));
    }
    const generate = () => runKinds(state.includeModel ? ["texture", "model"] : ["texture"]);
    const regenerate = (kind) => runKinds([kind]);
    function select(kind, versionId) { update({ selected: { ...state.selected, [kind]: versionId } }); }
    async function save() {
      if (!state.selected.texture) throw new Error("请选择一张产品质地图");
      const versionIds = [state.selected.texture, state.selected.model].filter(Boolean);
      try { const result = await request(`/api/sku-images/${state.taskId}/selection`, { method: "PATCH", body: { versionIds } }); update({ phase: "saved", message: "选中结果已保存到保存历史" }); return result; }
      catch (error) { update({ message: error.message || "保存失败" }); throw error; }
    }
    return { confirmFacts, generate, getState: snapshot, prepare, regenerate, save, select, setField, setFiles, setIncludeModel, subscribe(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); } };
  }
  return { createController };
}));
```

After the pure controller passes, add `mount(options)` and `open()` in the same file. `mount` must bind only IDs inside `#skuImageView`, subscribe one render function, revoke local preview URLs when files change, and expose the controller through `open()` without placing SKU state in `app.js`.

- [ ] **Step 4: Register and run controller verification**

Add `"verify:sku-image-ui": "node server/scripts/verifySkuImageUi.js"` to `package.json` and the root `verify` command.

Run: `npm run verify:sku-image-ui`

Expected: controller assertions PASS even before page markup exists; static markup assertions added in Task 5 will still fail until that task.

- [ ] **Step 5: Commit the controller unit**

```bash
git add package.json skuImageWorkspace.js server/scripts/verifySkuImageUi.js
git commit -m "feat: add AI SKU image workspace controller"
```

---

### Task 5: Five-Module Homepage and Complete Workspace UI

**Files:**

- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifySkuImageUi.js`

**Interfaces:**

- Consumes: `FrameSkuImageWorkspace.mount({ request, pollJob })` and `.open()` from Task 4.
- Produces: homepage cards with `data-method="productLibrary"` and `data-method="skuImage"`.
- Produces: `#skuImageView` with all IDs consumed by the Task 4 DOM adapter.
- Produces: `views.skuImage` and history label `sku_image -> AI SKU 图` in `app.js`.

- [ ] **Step 1: Add failing static UI assertions**

Extend `server/scripts/verifySkuImageUi.js` to read `index.html`, `styles.css`, `app.js`, and `server/index.js`, then require these contracts:

```js
for (const required of [
  'class="method-home-layout"', 'class="method-creation-zone"', 'class="method-tool-zone"',
  'data-method="productLibrary"', 'data-method="skuImage"', 'id="skuImageView"',
  'id="skuImageFiles"', 'id="skuImageProductType"', 'id="skuImageSkuName"',
  'id="skuImageColorDescription"', 'id="skuImageColorValue"', 'id="skuImageTextureType"',
  'id="skuImageNotes"', 'id="skuImageConfirmFacts"', 'id="skuImageIncludeModel"',
  'id="skuImageGenerate"', 'id="skuImageTextureResults"', 'id="skuImageModelResults"',
  'id="skuImageSave"', 'aria-live="polite"', 'src="skuImageWorkspace.js"'
]) assert.ok(html.includes(required), `Missing SKU image UI contract: ${required}`);
assert.ok(styles.includes(".method-home-layout"));
assert.ok(styles.includes(".sku-image-layout"));
assert.ok(styles.includes(".sku-image-candidate.is-selected"));
assert.ok(styles.includes("@media (max-width: 900px)"));
assert.ok(appSource.includes("skuImage:"));
assert.ok(appSource.includes('method === "productLibrary" || method === "skuImage"'));
assert.ok(appSource.includes('sku_image: "AI SKU 图"'));
assert.ok(serverSource.includes('"/skuImageWorkspace.js"'));
```

- [ ] **Step 2: Run the UI verification and confirm missing-markup failures**

Run: `npm run verify:sku-image-ui`

Expected: FAIL at `Missing SKU image UI contract`.

- [ ] **Step 3: Restructure only the homepage card section**

In `index.html`, keep `.studio-hero` and replace the single `.method-picker` wrapper with:

```html
<section class="method-home-layout" aria-label="首页功能">
  <div class="method-zone method-creation-zone">
    <header><span>CREATE</span><h3>开始创作</h3></header>
    <div class="method-picker">
      <!-- Keep the existing 01, 02, and 03 button contents unchanged. -->
    </div>
  </div>
  <div class="method-zone method-tool-zone">
    <header><span>PRODUCT TOOLS</span><h3>商品工具</h3></header>
    <div class="tool-method-list">
      <button type="button" class="method-card tool-method" data-method="productLibrary">
        <span class="method-number">04</span><span class="method-status">可用</span>
        <strong>商品卡仓库</strong><p>管理商品资料、SKU 和商品图片。</p>
        <span class="method-action">进入商品卡仓库 <i>→</i></span>
      </button>
      <button type="button" class="method-card tool-method sku-tool-method" data-method="skuImage">
        <span class="method-number">05</span><span class="method-status">可用</span>
        <strong>AI SKU 图</strong><p>生成产品质地图和可选模特妆效图。</p>
        <span class="method-action">生成 SKU 图 <i>→</i></span>
      </button>
    </div>
  </div>
</section>
```

Do not change the copy or inner structure of cards 01–03.

- [ ] **Step 4: Add the workspace markup**

Add a new inactive view near the other top-level views. Use one form column and one results column. The results column contains separate `texture` and `model` sections, each with its own status, candidate grid, and retry button. The save button starts disabled.

Required semantic behavior:

```html
<section class="view" id="skuImageView">
  <header class="sku-image-heading">
    <button type="button" class="back-link" data-back="request">← 返回首页</button>
    <div><p class="eyebrow">AI SKU IMAGE</p><h2>生成能看清颜色与质地的 SKU 图</h2></div>
  </header>
  <div class="sku-image-layout">
    <form class="sku-image-input-panel" id="skuImageForm">
      <label class="sku-image-upload"><span>产品白底图（1–2 张）</span><input id="skuImageFiles" type="file" accept="image/png,image/jpeg,image/webp" multiple required></label>
      <label><span>商品类型</span><input id="skuImageProductType" required></label>
      <label><span>SKU / 色号名称</span><input id="skuImageSkuName" required></label>
      <label><span>颜色描述</span><textarea id="skuImageColorDescription" required></textarea></label>
      <label><span>色值或色卡</span><input id="skuImageColorValue"></label>
      <label><span>质地类型</span><input id="skuImageTextureType" required></label>
      <label><span>补充说明</span><textarea id="skuImageNotes"></textarea></label>
      <button type="button" class="secondary-button" id="skuImageConfirmFacts">确认颜色与质地资料</button>
      <label class="sku-image-model-toggle"><input id="skuImageIncludeModel" type="checkbox"><span>同时生成模特妆效</span></label>
      <button type="submit" class="primary-button" id="skuImageGenerate">生成 SKU 图</button>
      <div id="skuImageInputStatus" aria-live="polite"></div>
    </form>
    <section class="sku-image-results" aria-label="生成候选">
      <article class="sku-image-result-group" data-sku-kind="texture"><header><div><h3>产品＋质地</h3><p id="skuImageTextureStatus">固定生成 2 个候选</p></div><button type="button" id="skuImageRetryTexture" class="secondary-button small" hidden>重新生成</button></header><div id="skuImageTextureResults" class="sku-image-candidate-grid"></div></article>
      <article class="sku-image-result-group" data-sku-kind="model"><header><div><h3>模特妆效</h3><p id="skuImageModelStatus">开启后生成 2 个候选</p></div><button type="button" id="skuImageRetryModel" class="secondary-button small" hidden>重新生成</button></header><div id="skuImageModelResults" class="sku-image-candidate-grid"></div></article>
      <button type="button" class="primary-button" id="skuImageSave" disabled>保存选中结果</button>
      <div id="skuImageSaveStatus" aria-live="polite"></div>
    </section>
  </div>
</section>
```

- [ ] **Step 5: Add scoped responsive styling**

Append one scoped section to `styles.css` rather than modifying unrelated rules:

```css
.method-home-layout { display:grid; grid-template-columns:minmax(0, 7fr) minmax(280px, 3fr); gap:20px; margin-top:24px; }
.method-zone > header { display:flex; align-items:baseline; gap:12px; margin-bottom:12px; }
.method-zone > header span { color:var(--muted); font-family:Consolas,monospace; font-size:12px; letter-spacing:.12em; }
.method-zone > header h3 { margin:0; font-size:18px; font-weight:540; }
.method-home-layout .method-picker { margin-top:0; }
.tool-method-list { display:grid; grid-template-rows:1fr 1fr; gap:20px; height:100%; }
.tool-method { min-height:0; padding:28px; }
.tool-method > strong { margin-top:48px; }
.sku-tool-method { border-color:rgba(241,90,36,.28); }
.sku-image-layout { display:grid; grid-template-columns:minmax(300px,.72fr) minmax(520px,1.28fr); gap:18px; }
.sku-image-input-panel,.sku-image-results,.sku-image-result-group { border:1px solid var(--line); border-radius:var(--card-radius); background:var(--surface); }
.sku-image-input-panel { display:grid; gap:14px; padding:24px; }
.sku-image-results { display:grid; gap:16px; padding:24px; }
.sku-image-candidate-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; min-height:180px; }
.sku-image-candidate { position:relative; overflow:hidden; border:2px solid transparent; border-radius:var(--control-radius); background:var(--surface-soft); }
.sku-image-candidate.is-selected { border-color:var(--accent); box-shadow:0 0 0 3px rgba(241,90,36,.14); }
.sku-image-candidate img { width:100%; aspect-ratio:1/1; object-fit:contain; background:#fff; }
@media (max-width:900px) {
  .method-home-layout,.sku-image-layout { grid-template-columns:1fr; }
  .tool-method-list { height:auto; }
  .method-home-layout .method-picker { grid-template-columns:1fr; }
}
@media (max-width:640px) { .sku-image-candidate-grid { grid-template-columns:1fr; } }
```

Adjust selectors to the existing day-theme variables if the visual regression check shows insufficient contrast. Do not change global card variables.

- [ ] **Step 6: Wire routing, history copy, controller mounting, and static serving**

In `app.js`:

```js
skuImage: { el: document.querySelector("#skuImageView"), eyebrow: "商品工具", title: "AI SKU 图" }
```

Extend the method handler so `productLibrary` and `skuImage` call `showView(method)`. In `showView`, call `window.FrameSkuImageWorkspace?.open()` when the name is `skuImage`. Add `sku_image: "AI SKU 图"` to `workflowLabel()`.

At the end of `app.js`, mount once:

```js
window.FrameSkuImageWorkspace?.mount({ request: apiRequest, pollJob: GenerationLifecycle.pollJob });
```

Load `<script src="skuImageWorkspace.js"></script>` before `app.js` in `index.html`. Add `"/skuImageWorkspace.js"` to the explicit front-end script route list in `server/index.js`.

- [ ] **Step 7: Run targeted UI and regression verification**

Run: `npm run verify:sku-image-ui`

Run: `npm run verify:generation-ui`

Run: `npm run verify:ui-v2`

Run: `npm run verify:http`

Expected: all PASS. `verify:generation-ui` may need its old three-card count assertion updated only if it explicitly counts homepage cards; do not relax unrelated assertions.

- [ ] **Step 8: Perform browser checks**

Start the app with the project’s configured PostgreSQL environment and mock providers: `npm start`.

Verify at desktop width:

1. Hero plus all five entries are visible without confusing cards 04–05 with creation methods.
2. Card 04 opens the existing product library; card 05 opens the SKU workspace.
3. Upload accepts no more than two previewed files and prefill failure still permits manual entry.
4. Editing a confirmed color or texture field clears confirmation.
5. Texture-only generation shows two candidates; enabling model effect shows two candidates in each group.
6. Selecting a second candidate in a group clears the first selection in that group.
7. Group retry does not clear the other group.
8. Saving requires one texture choice and preserves selections if the request fails.
9. Saved history contains only the chosen result or results and labels them `AI SKU 图`.

Verify at 900 px and 640 px widths: homepage zones and workspace columns stack without horizontal overflow, hidden controls remain reachable, and focus order follows visual order.

- [ ] **Step 9: Run encoding and complete project verification**

Run: `npm run encoding:check`

Run: `npm run verify:sku-image-prompt && npm run verify:sku-image-service && npm run verify:sku-image-http && npm run verify:sku-image-ui`

Run: `npm run verify`

Expected: every command exits 0. If the full suite needs PostgreSQL, run it with the existing project `DATABASE_URL`; do not replace runtime storage validation with JSON support.

- [ ] **Step 10: Commit the completed UI**

```bash
git add index.html styles.css app.js skuImageWorkspace.js server/index.js server/scripts/verifySkuImageUi.js
git commit -m "feat: add five-module homepage and AI SKU image workspace"
```

---

## Final Acceptance Checklist

- [ ] Homepage desktop layout is three creation cards plus two clearly separated product-tool cards.
- [ ] Mobile layout presents modules 01–05 in order with no horizontal overflow.
- [ ] One task accepts one required and one optional product image only.
- [ ] Visual analysis provides suggestions but never marks facts confirmed.
- [ ] Color or texture edits invalidate prior confirmation.
- [ ] Texture generation always requests two outputs.
- [ ] Model generation requests two outputs only when enabled.
- [ ] Texture and model jobs poll and fail independently.
- [ ] Group regeneration creates only the requested group.
- [ ] Exactly one texture and at most one model result can be saved.
- [ ] Unselected SKU-image versions have `isSaved === false` and are absent from ordinary saved history.
- [ ] Selected history items have workflow label `AI SKU 图` and no product-card relationship.
- [ ] Targeted SKU verifications, encoding verification, existing UI/generation/history regressions, and the complete verification suite pass.
