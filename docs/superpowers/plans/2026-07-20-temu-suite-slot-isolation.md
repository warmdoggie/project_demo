# TEMU Suite Slot Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the ambiguous “one Prompt, N candidates” suite flow with six ordered TEMU slot instances that compile and generate independently, while preserving intentional multi-panel composition inside any single slot.

**Architecture:** Add a small deterministic suite-template module that owns slot-instance identity and defaults. Keep the existing Prompt V2 planner/compiler as the per-slot engine, extend its public contract from unique slot types to ordered slot instances, and add a suite-start service that creates one `requestedCount: 1` job per confirmed item. Route the primary suite UI into the TEMU Prompt workspace, remove platform inputs, and let the UI replace types per position without rebuilding unrelated slots.

**Tech Stack:** Node.js CommonJS, Express 5, browser JavaScript, HTML/CSS, repository-backed service tests implemented as `server/scripts/verify*.js`.

## Global Constraints

- New tasks always use the exact platform value `TEMU`; retain the persisted `platform` field and keep historical non-TEMU tasks readable.
- The default ordered slot types are exactly `hero`, `core_selling_point`, `usage_scene`, `product_detail`, `comparison`, `dimensions`.
- Every generated suite slot uses its own Prompt item, Generation Job, `canvasSlotId`, and `requestedCount: 1`.
- `requestedCount: 1` controls provider output count only; it must not limit panels, colors, faces, steps, angles, or products explicitly requested inside the current slot Prompt.
- Prevent suite contact sheets by isolating other slots' objectives and adding `NO_SUITE_CONTACT_SHEET`; do not reject an image merely because it contains multiple regions.
- The `dimensions` slot requires verified dimensions/specification facts and must never invent them.
- Do not rewrite the visual analyzer, Creative IR planner, copy agent, or product-fidelity algorithm in this change.
- Preserve existing dirty-worktree changes in `server/agents/apimartPromptVisualAnalyzer.js`, `server/index.js`, and unrelated untracked files.

---

## File Structure

- Create `server/services/temuSuiteTemplate.js`: default ordered slot instances, normalization, replacement, and legacy `selectedSlotIds` compatibility.
- Create `server/services/promptSuiteGenerationService.js`: atomically validate a confirmed six-item plan, then start one idempotent job per item.
- Create `server/scripts/verifyTemuSuiteTemplate.js`: template, replacement, duplicate-type, and dimensions-gate checks.
- Create `server/scripts/verifyPromptSuiteGeneration.js`: six independent jobs, prompt isolation, idempotency, and partial retry checks.
- Modify `server/services/promptOptimizationService.js`: persist `suiteSlots`, bind Prompt items to instance IDs, and expose a reusable per-item starter.
- Modify `server/services/promptCompiler.js`: compile current-slot scope and the structured contact-sheet negative without constraining intentional multi-panel layouts.
- Modify `server/services/promptExecutionPackage.js`: retain `slotInstanceId`, `slotIndex`, and `slotType` in the execution package/fingerprint.
- Modify `server/routes/promptOptimizations.js`: add the confirmed-plan suite generation endpoint.
- Modify `server/services/taskService.js` and `server/services/promptBriefNormalizer.js`: canonicalize all new task/platform inputs to `TEMU`.
- Modify `index.html`, `app.js`, `promptOptimizationWorkspace.js`, and `styles.css`: remove platform selectors, route suite creation into the TEMU workbench, render six replaceable positions, and add “generate all” progress.
- Modify `server/scripts/verifyPromptCompiler.js`, `server/scripts/verifyPromptOptimization.js`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifyGenerationUi.js`, `server/scripts/verifyUiV2.js`, and `server/scripts/verifyHttpApi.js`: cover the new contracts and remove assertions for candidate-count UI.
- Modify `package.json`: register the two new verification scripts and insert them into `npm run verify`.

---

### Task 1: Ordered TEMU Suite Template

**Files:**
- Create: `server/services/temuSuiteTemplate.js`
- Create: `server/scripts/verifyTemuSuiteTemplate.js`
- Modify: `server/services/temuSlotCatalog.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `validateSelectedSlots(slotTypeIds, facts)` from `temuSlotCatalog.js` for slot-type facts.
- Produces: `DEFAULT_TEMU_SUITE_TYPES`, `createDefaultTemuSuiteSlots()`, `normalizeTemuSuiteSlots(input, facts)`, and `replaceTemuSuiteSlot(slots, slotInstanceId, slotType, facts)`.
- Slot instance shape: `{ slotInstanceId: string, slotIndex: number, slotType: string }`.

- [ ] **Step 1: Write the failing template verification**

Create `server/scripts/verifyTemuSuiteTemplate.js` with these exact cases:

```js
const {
  DEFAULT_TEMU_SUITE_TYPES,
  createDefaultTemuSuiteSlots,
  normalizeTemuSuiteSlots,
  replaceTemuSuiteSlot
} = require("../services/temuSuiteTemplate");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const facts = { productName: "Lip color", claims: ["verified color payoff"], dimensions: "10 ml; 12 × 24 × 85 mm" };
const defaults = createDefaultTemuSuiteSlots();
expect(DEFAULT_TEMU_SUITE_TYPES.join(",") === "hero,core_selling_point,usage_scene,product_detail,comparison,dimensions", "Default types must be exact");
expect(defaults.length === 6, "Default suite must contain six positions");
expect(new Set(defaults.map((slot) => slot.slotInstanceId)).size === 6, "Position identity must be unique");
expect(defaults.every((slot, index) => slot.slotIndex === index + 1), "Positions must be ordered 1..6");

const replaced = replaceTemuSuiteSlot(defaults, "suite_slot_03", "core_selling_point", facts);
expect(replaced[2].slotType === "core_selling_point", "A position type must be replaceable");
expect(replaced[0] === defaults[0] && replaced[3] === defaults[3], "Replacement must preserve unrelated positions");
expect(replaced.filter((slot) => slot.slotType === "core_selling_point").length === 2, "Duplicate slot types must be allowed across distinct positions");

const legacy = normalizeTemuSuiteSlots({ selectedSlotIds: ["hero", "dimensions"] }, facts);
expect(legacy.map((slot) => slot.slotType).join(",") === "hero,dimensions", "Legacy slot ids must normalize in order");

let missingDimensions = false;
try {
  normalizeTemuSuiteSlots({ suiteSlots: defaults }, { productName: "Lip color", claims: ["verified color payoff"] });
} catch (error) {
  missingDimensions = error.code === "VALIDATION_ERROR" && /dimensions/.test(error.message);
}
expect(missingDimensions, "Dimensions positions must require verified dimensions");
console.log("TEMU suite template verification passed.");
```

- [ ] **Step 2: Run the verification and confirm failure**

Run: `node server/scripts/verifyTemuSuiteTemplate.js`

Expected: FAIL with `Cannot find module '../services/temuSuiteTemplate'`.

- [ ] **Step 3: Implement the deterministic template module**

Create `server/services/temuSuiteTemplate.js`:

```js
const { validateSelectedSlots } = require("./temuSlotCatalog");
const { createHttpError } = require("../utils/errors");

const DEFAULT_TEMU_SUITE_TYPES = Object.freeze([
  "hero", "core_selling_point", "usage_scene",
  "product_detail", "comparison", "dimensions"
]);

function slotInstance(slotType, index) {
  return Object.freeze({
    slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
    slotIndex: index + 1,
    slotType
  });
}

function createDefaultTemuSuiteSlots() {
  return DEFAULT_TEMU_SUITE_TYPES.map(slotInstance);
}

function validateInstances(slots, facts) {
  if (!slots.length || slots.length > 6) throw createHttpError(400, "VALIDATION_ERROR", "Suite must contain 1 to 6 ordered slots");
  const ids = slots.map((slot) => slot.slotInstanceId);
  const indexes = slots.map((slot) => slot.slotIndex);
  if (new Set(ids).size !== ids.length || new Set(indexes).size !== indexes.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Suite slot instance ids and indexes must be unique");
  }
  slots.forEach((slot) => validateSelectedSlots([slot.slotType], facts));
  return slots.sort((left, right) => left.slotIndex - right.slotIndex);
}

function normalizeTemuSuiteSlots(input = {}, facts = {}) {
  const source = Array.isArray(input.suiteSlots) && input.suiteSlots.length
    ? input.suiteSlots.map((slot, index) => ({
        slotInstanceId: String(slot.slotInstanceId || `suite_slot_${String(index + 1).padStart(2, "0")}`),
        slotIndex: Number(slot.slotIndex || index + 1),
        slotType: String(slot.slotType || "").trim()
      }))
    : (input.selectedSlotIds || []).map(slotInstance);
  return validateInstances(source, facts);
}

function replaceTemuSuiteSlot(slots, slotInstanceId, slotType, facts = {}) {
  if (!slots.some((slot) => slot.slotInstanceId === slotInstanceId)) {
    throw createHttpError(404, "NOT_FOUND", "Suite slot instance was not found");
  }
  return validateInstances(slots.map((slot) => slot.slotInstanceId === slotInstanceId ? { ...slot, slotType } : slot), facts);
}

module.exports = { DEFAULT_TEMU_SUITE_TYPES, createDefaultTemuSuiteSlots, normalizeTemuSuiteSlots, replaceTemuSuiteSlot };
```

Do not call `validateSelectedSlots()` once with every type because that legacy validator rejects duplicate types; validate each instance independently as shown.

- [ ] **Step 4: Register and run the template verification**

Add to `package.json`:

```json
"verify:temu-suite-template": "node server/scripts/verifyTemuSuiteTemplate.js"
```

Run: `npm run verify:temu-suite-template`

Expected: `TEMU suite template verification passed.`

- [ ] **Step 5: Commit the template boundary**

```powershell
git add server/services/temuSuiteTemplate.js server/scripts/verifyTemuSuiteTemplate.js package.json
git commit -m "feat: add ordered TEMU suite template"
```

---

### Task 2: Per-Instance Prompt Contract and Contact-Sheet Guard

**Files:**
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/promptExecutionPackage.js`
- Modify: `server/services/promptCompiler.js`
- Modify: `server/scripts/verifyPromptCompiler.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes: `normalizeTemuSuiteSlots(input, facts)` from Task 1.
- Produces: plans with `suiteSlots`; Prompt items/execution packages with `slotInstanceId`, `slotIndex`, `slotType`; compiled negative `{ code: "NO_SUITE_CONTACT_SHEET", text: string }`.
- Compatibility: retain `plan.selectedSlotIds` as a derived ordered list of `slotType` values while consumers migrate.

- [ ] **Step 1: Add failing compiler assertions**

In `server/scripts/verifyPromptCompiler.js`, extend the existing compiled-package assertions:

```js
expect(first.slotType === "hero", "Execution package must retain the current slot type");
expect(first.negativeInstructions.some((item) => item.code === "NO_SUITE_CONTACT_SHEET"), "Every slot must reject whole-suite contact sheets");
expect(first.negativeInstructions.find((item) => item.code === "NO_SUITE_CONTACT_SHEET").text.includes("当前图位"), "Guard must be scoped to the current slot");
expect(!first.negativeInstructions.find((item) => item.code === "NO_SUITE_CONTACT_SHEET").text.includes("禁止拼接"), "Guard must not forbid intentional multi-panel composition");
expect(first.renderedPromptText.includes("只完成当前图位"), "Rendered prompt must state the single-slot boundary");
```

In `server/scripts/verifyPromptOptimization.js`, create a plan using:

```js
suiteSlots: [
  { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" },
  { slotInstanceId: "suite_slot_02", slotIndex: 2, slotType: "core_selling_point" },
  { slotInstanceId: "suite_slot_03", slotIndex: 3, slotType: "core_selling_point" }
]
```

Assert:

```js
expect(created.plan.suiteSlots.length === 3, "Ordered slot instances must persist");
expect(planned.items.filter((item) => item.slotType === "core_selling_point").length === 2, "Duplicate slot types must compile as distinct items");
expect(new Set(planned.items.map((item) => item.slotInstanceId)).size === 3, "Prompt items must bind to unique instances");
```

- [ ] **Step 2: Run focused tests and confirm contract failures**

Run: `npm run verify:prompt-compiler`

Expected: FAIL at `Execution package must retain the current slot type`.

Run: `npm run verify:prompt-optimization`

Expected: FAIL because the service still consumes unique `selectedSlotIds` and identifies items by type.

- [ ] **Step 3: Persist ordered instances and bind items by instance**

In `createPromptOptimization()`, replace the current `slots = validateSelectedSlots(...)` assignment with the first line below, then replace the current `selectedSlotIds` property with the second line and add `suiteSlots` beside it:

```js
const suiteSlots = normalizeTemuSuiteSlots(safeInput, factsSnapshot);
suiteSlots,
selectedSlotIds: suiteSlots.map((slot) => slot.slotType),
```

Keep the existing `platform: "TEMU"` assignment unchanged.

When invoking the planner, pass one entry per instance:

```js
slots: plan.suiteSlots.map((slot) => ({
  id: slot.slotType,
  slotInstanceId: slot.slotInstanceId,
  slotIndex: slot.slotIndex,
  skill: getSlotSkill(slot.slotType)
}))
```

When building items, resolve previous versions and item identity by `slotInstanceId`, then persist:

```js
{
  id: previous?.id || createId("prompt_item"),
  slotId: suiteSlot.slotInstanceId,
  slotInstanceId: suiteSlot.slotInstanceId,
  slotIndex: suiteSlot.slotIndex,
  slotType: suiteSlot.slotType,
  // existing execution package and version fields
}
```

Use `item.slotType` for `getSlotSkill()`, fact requirements, `imageType`, and strategy resolution. Use `item.slotInstanceId` for `canvasSlotId`, idempotency identity, replacement, item lookup, and UI card identity.

- [ ] **Step 4: Compile a precise single-slot boundary**

In `server/services/promptCompiler.js`, add the exact structured negative and current-slot section:

```js
const NO_SUITE_CONTACT_SHEET = Object.freeze({
  code: "NO_SUITE_CONTACT_SHEET",
  text: "只完成当前图位；不要把整套套图、其他图位任务或 5–6 张缩略图联系表/故事板塞进当前画布。当前图位明确要求的多色上脸、对比、多角度、步骤或其他多区域构图仍须正常执行。"
});

sections.scope = linesSection("当前图位边界", [
  `只完成当前 ${skill.slotId} 图位，输出一张最终成品图`,
  "不要展示整套套图或其他图位；保留当前任务明确要求的拼接、对比、多色和多角度构图"
]);

const negativeInstructions = [
  ...skill.negativeElements.map((code) => ({ code, text: NEGATIVE_TEXT[code] || `避免 ${code}` })),
  NO_SUITE_CONTACT_SHEET
];
```

Update `createExecutionPackage()` and its fingerprint source to retain:

```js
slotInstanceId: input.slotInstanceId || input.skill.slotId,
slotIndex: Number(input.slotIndex || 1),
slotType: input.skill.slotId
```

- [ ] **Step 5: Run the Prompt contract checks**

Run: `npm run verify:prompt-compiler`

Expected: `Prompt compiler verification passed.`

Run: `npm run verify:prompt-optimization`

Expected: `Prompt optimization verification passed.`

- [ ] **Step 6: Commit the per-instance Prompt contract**

```powershell
git add server/services/promptOptimizationService.js server/services/promptExecutionPackage.js server/services/promptCompiler.js server/scripts/verifyPromptCompiler.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: isolate TEMU prompts by suite slot"
```

---

### Task 3: Six Independent Generation Jobs

**Files:**
- Create: `server/services/promptSuiteGenerationService.js`
- Create: `server/scripts/verifyPromptSuiteGeneration.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/routes/promptOptimizations.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `startItemGeneration(itemId, input, actorId)` from `promptOptimizationService.js`.
- Produces: `startPromptSuiteGeneration(planId, input, actorId) -> { planId, jobs: Array<{ slotInstanceId, slotIndex, slotType, job }> }`.
- HTTP: `POST /api/prompt-optimizations/:id/generate-suite` with `{ modelConfig?: object, regenerateSlotIds?: string[] }`.

- [ ] **Step 1: Write the failing suite-generation verification**

Create `server/scripts/verifyPromptSuiteGeneration.js` using the repository test setup pattern from `verifyPromptOptimization.js`. Seed one confirmed plan and six Prompt items, call `startPromptSuiteGeneration()`, and assert:

```js
expect(result.jobs.length === 6, "Confirmed suite must start six jobs");
expect(result.jobs.every((entry) => entry.job.requestedCount === 1), "Each slot job must request exactly one output");
expect(new Set(result.jobs.map((entry) => entry.job.id)).size === 6, "Slots must not share a Generation Job");
expect(new Set(result.jobs.map((entry) => entry.job.canvasSlotId)).size === 6, "Jobs must bind to distinct slot instances");
expect(result.jobs.every((entry) => entry.job.promptOptimizationItemId), "Every job must retain its Prompt item");
expect(result.jobs.every((entry) => entry.job.prompt.negativeInstructions.some((item) => item.code === "NO_SUITE_CONTACT_SHEET")), "Every job must retain the contact-sheet guard");

const repeated = await startPromptSuiteGeneration(plan.id, {}, "designer_1");
expect(repeated.jobs.every((entry, index) => entry.job.id === result.jobs[index].job.id), "Initial suite start must be idempotent per slot");
```

Also assert an unconfirmed plan returns `PLAN_NOT_CONFIRMED`, an incomplete item set returns `PLAN_INCOMPLETE`, and `{ regenerateSlotIds: ["suite_slot_03"] }` creates a new job only for position 3.

- [ ] **Step 2: Run the verification and confirm failure**

Run: `node server/scripts/verifyPromptSuiteGeneration.js`

Expected: FAIL with `Cannot find module '../services/promptSuiteGenerationService'`.

- [ ] **Step 3: Export the existing item starter without duplicating generation logic**

Keep `startCompiledItemGeneration()` as the only implementation for Prompt V2 generation and export it as `startItemGeneration`. It must continue to set:

```js
{
  requestedCount: 1,
  imageType: item.slotType,
  canvasSlotId: item.slotInstanceId,
  promptOptimizationItemId: item.id,
  idempotencyKey: `prompt-item:${item.id}:${item.promptVersion}`
}
```

For regeneration, append `:attempt:N` only to the selected item.

- [ ] **Step 4: Implement suite orchestration and endpoint**

Create `server/services/promptSuiteGenerationService.js`:

```js
const { readDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");
const promptOptimizationService = require("./promptOptimizationService");

async function startPromptSuiteGeneration(planId, input = {}, actorId = "local-user") {
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((entry) => entry.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  if (plan.status !== "confirmed") throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before suite generation");
  const items = db.promptOptimizationItems
    .filter((item) => item.planId === planId)
    .sort((left, right) => left.slotIndex - right.slotIndex);
  if (items.length !== plan.suiteSlots.length) throw createHttpError(409, "PLAN_INCOMPLETE", "Every suite slot requires one compiled Prompt item");
  const regenerate = new Set(input.regenerateSlotIds || []);
  const jobs = [];
  for (const item of items) {
    const started = await promptOptimizationService.startItemGeneration(item.id, {
      modelConfig: input.modelConfig,
      regenerate: regenerate.has(item.slotInstanceId)
    }, actorId);
    jobs.push({ slotInstanceId: item.slotInstanceId, slotIndex: item.slotIndex, slotType: item.slotType, job: started.job });
  }
  return { planId, jobs };
}

module.exports = { startPromptSuiteGeneration };
```

Add the route:

```js
router.post("/prompt-optimizations/:id/generate-suite", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptSuiteGenerationService.startPromptSuiteGeneration(req.params.id, req.body, req.currentUser?.id));
  } catch (error) {
    next(error);
  }
});
```

- [ ] **Step 5: Add service and HTTP coverage**

Register:

```json
"verify:prompt-suite-generation": "node server/scripts/verifyPromptSuiteGeneration.js"
```

Extend `verifyHttpApi.js` to confirm the endpoint rejects an unconfirmed plan with HTTP `409`/`PLAN_NOT_CONFIRMED`, then returns six distinct job IDs after confirmation.

Run: `npm run verify:prompt-suite-generation`

Expected: `Prompt suite generation verification passed.`

Run: `npm run verify:http`

Expected: `HTTP API verification passed.`

- [ ] **Step 6: Commit independent suite generation**

```powershell
git add server/services/promptSuiteGenerationService.js server/services/promptOptimizationService.js server/routes/promptOptimizations.js server/scripts/verifyPromptSuiteGeneration.js server/scripts/verifyHttpApi.js package.json
git commit -m "feat: generate TEMU suite slots independently"
```

---

### Task 4: TEMU-Only Inputs and Six Replaceable UI Positions

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `styles.css`
- Modify: `server/services/taskService.js`
- Modify: `server/services/promptBriefNormalizer.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `server/scripts/verifyUiV2.js`

**Interfaces:**
- Consumes: default types from Task 1 conceptually; the browser keeps the same literal six defaults because it is not bundled with CommonJS.
- Produces: `collectSuiteSlots() -> Array<{ slotInstanceId, slotIndex, slotType }>` and a bulk call to `/api/prompt-optimizations/:id/generate-suite`.
- Navigation: `data-method="suite"` opens `promptOptimization`; legacy persisted suite tasks remain readable in the old canvas.

- [ ] **Step 1: Replace candidate-count UI assertions with failing slot assertions**

In `verifyGenerationUi.js`, remove assertions requiring `suiteCandidateCount`. Add:

```js
expect(!html.includes('id="suiteCandidateCount"'), "Suite UI must not describe six outputs as candidates");
expect(!html.includes('id="suitePlatform"') && !html.includes('id="singlePlatform"') && !html.includes('id="platform"'), "Platform selectors must be removed");
expect((html.match(/data-suite-slot-instance=/g) || []).length === 6, "TEMU suite editor must expose six ordered positions");
expect(app.includes('method === "suite" ? "promptOptimization"'), "Primary suite entry must open the TEMU workbench");
expect(!app.includes('requestedCount: candidateCount'), "Browser suite flow must not create one multi-candidate job");
```

In `verifyPromptOptimizationUi.js`, add:

```js
expect(workspace.includes("collectSuiteSlots"), "Prompt workspace must submit ordered slot instances");
expect(workspace.includes("generate-suite"), "Prompt workspace must start the confirmed suite in one action");
expect(workspace.includes("regenerateSlotIds"), "A single position must support independent regeneration");
```

- [ ] **Step 2: Run UI checks and confirm failures**

Run: `npm run verify:generation-ui`

Expected: FAIL because candidate count and platform selectors still exist.

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL because ordered instance collection and suite-start UI do not exist.

- [ ] **Step 3: Remove platform inputs and canonicalize TEMU**

Delete the three platform `<select>` controls from `index.html`. Change `createBackendTask()` to always send:

```js
platform: "TEMU"
```

Remove reads/writes of `#platform`, `#suitePlatform`, and `#singlePlatform`. Replace legacy in-memory defaults from `Amazon` to `TEMU`; do not rewrite platform values returned by persisted historical tasks.

In `taskService.js` return:

```js
platform: "TEMU"
```

for every newly normalized task. In `promptBriefNormalizer.js`, return `platform: "TEMU"` regardless of input. Update existing tests to assert new task canonicalization while retaining a repository fixture proving an old `Amazon` task can still be read.

- [ ] **Step 4: Route suite creation to six ordered positions**

Change the method-card handler:

```js
const target = method === "suite" ? "promptOptimization" : method;
showView(target);
```

Replace the Prompt workbench checkbox selection with an empty ordered-position container:

```html
<div id="temuSuitePositions" class="temu-suite-positions" aria-label="六张套图定位"></div>
```

Render all six rows from a complete browser-side catalog. Keep duplicate selections allowed:

```js
const TEMU_SLOT_OPTIONS = Object.freeze([
  ["hero", "商品主图"], ["usage_scene", "使用场景图"], ["multi_angle", "多角度图"],
  ["ambient_scene", "场景氛围图"], ["model", "模特图"], ["core_selling_point", "核心卖点 / 效果图"],
  ["product_detail", "商品细节图"], ["comparison", "对比图"], ["dimensions", "规格尺寸图"],
  ["specification_table", "规格参数表"], ["accessories", "配件 / 赠品图"], ["craft", "工艺制作图"],
  ["sku_series", "系列展示图"], ["ingredients", "商品成分图"], ["usage_advice", "使用建议图"],
  ["after_sales", "售后保障图"], ["purchase_guide", "购买引导图"]
]);
const DEFAULT_SUITE_TYPES = Object.freeze([
  "hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"
]);

function renderSuitePositions() {
  document.querySelector("#temuSuitePositions").innerHTML = DEFAULT_SUITE_TYPES.map((selectedType, index) => {
    const slotInstanceId = `suite_slot_${String(index + 1).padStart(2, "0")}`;
    const options = TEMU_SLOT_OPTIONS.map(([value, label]) =>
      `<option value="${value}"${value === selectedType ? " selected" : ""}>${label}</option>`
    ).join("");
    return `<div class="temu-suite-position" data-suite-slot-instance="${slotInstanceId}" data-suite-slot-index="${index + 1}">
      <b>${String(index + 1).padStart(2, "0")}</b>
      <select data-suite-slot-type aria-label="第 ${index + 1} 张图片定位">${options}</select>
    </div>`;
  }).join("");
}
```

Add:

```js
function collectSuiteSlots() {
  return [...root.querySelectorAll("[data-suite-slot-instance]")].map((row) => ({
    slotInstanceId: row.dataset.suiteSlotInstance,
    slotIndex: Number(row.dataset.suiteSlotIndex),
    slotType: row.querySelector("[data-suite-slot-type]").value
  }));
}
```

Submit `suiteSlots: input.suiteSlots` to `/api/prompt-optimizations`; derive required fact checks from `suiteSlots.map((slot) => slot.slotType)`. When one select changes after planning, mark only that row stale and require re-planning before it can generate.

- [ ] **Step 5: Add whole-suite start while keeping per-slot generation**

After plan confirmation, show `#temuGenerateSuite`. Its handler calls:

```js
const started = await apiRequest(`/api/prompt-optimizations/${state.plan.id}/generate-suite`, {
  method: "POST",
  body: { modelConfig: { provider: window.FRAME_IMAGE_PROVIDER || "mock" } }
});
await Promise.all(started.jobs.map((entry) => pollPromptItemJob(entry.slotInstanceId, entry.job.id)));
```

Keep each card's existing generation button. For card regeneration send:

```js
body: { regenerateSlotIds: [card.dataset.slotInstanceId] }
```

to the same suite endpoint and poll only the returned matching job. UI progress must display “已完成 X/6 个图位”, not “X 张候选图”.

- [ ] **Step 6: Run focused UI verification**

Run: `npm run verify:prompt-optimization-ui`

Expected: `Prompt optimization UI verification passed.`

Run: `npm run verify:generation-ui`

Expected: `Generation UI verification passed.`

Run: `npm run verify:ui-v2`

Expected: `UI V2 verification passed.`

- [ ] **Step 7: Commit the TEMU suite UI**

```powershell
git add index.html app.js promptOptimizationWorkspace.js styles.css server/services/taskService.js server/services/promptBriefNormalizer.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js server/scripts/verifyUiV2.js
git commit -m "feat: add six-position TEMU suite workspace"
```

---

### Task 5: Full Regression and Release Evidence

**Files:**
- Modify: `package.json`
- Modify: `docs/PROJECT_DAILY_PROGRESS.md`

**Interfaces:**
- Consumes: all verification scripts from Tasks 1–4.
- Produces: one complete offline verification chain and a concise release record.

- [ ] **Step 1: Insert new checks into the full verification chain**

Place the scripts before existing Prompt optimization HTTP/UI checks:

```json
"verify": "npm run encoding:check && npm run verify:config && npm run verify:providers && npm run verify:precision-provider && npm run verify:product-facts && npm run verify:precision-domain && npm run verify:temu-suite-template && npm run verify:prompt-slot-skills && npm run verify:prompt-compiler && npm run verify:prompt-agent-provider && npm run verify:prompt-brief-claims && npm run verify:prompt-visual-ir && npm run verify:prompt-visual-provider && npm run verify:prompt-copy-agent && npm run verify:prompt-golden-set && npm run verify:fidelity-provider && npm run verify:prompt-optimization && npm run verify:prompt-suite-generation && npm run verify:prompt-optimization-ui && npm run verify:generation-state && npm run verify:async-generation && npm run verify:revision-batches && npm run verify:reference-library && npm run verify:vercel && npm run verify:ui-v2 && npm run verify:generation-ui && npm run verify:multi-upload && npm run verify:precision-ui && npm run verify:precision-http && npm run verify:http && npm run verify:phase3 && npm run verify:phase4"
```

- [ ] **Step 2: Run the contract-focused regression set**

Run:

```powershell
npm run verify:temu-suite-template
npm run verify:prompt-compiler
npm run verify:prompt-optimization
npm run verify:prompt-suite-generation
npm run verify:prompt-optimization-ui
npm run verify:generation-ui
npm run verify:http
```

Expected: every command exits `0` and prints its corresponding `passed` message.

- [ ] **Step 3: Run the complete offline verification chain**

Run: `npm run verify`

Expected: exit code `0`; no paid provider call is made.

- [ ] **Step 4: Perform a manual browser smoke check**

Run: `npm run dev`

Verify:

1. “AI 生成套图” opens the TEMU Prompt workbench.
2. No platform dropdown is visible.
3. Six positions appear in the approved order.
4. Position 3 can be changed to another `core_selling_point` without changing positions 1, 2, 4, 5, or 6.
5. Missing dimensions blocks only the dimensions position with a clear message.
6. After confirmation, “生成整套” creates six separately progressing cards.
7. A Prompt containing “三个色号分别上脸并排对比” retains that phrase and is not rejected.
8. Inspecting the six job payloads shows `requestedCount: 1` and distinct `canvasSlotId` values.

- [ ] **Step 5: Record release evidence**

Append to `docs/PROJECT_DAILY_PROGRESS.md`:

```markdown
## 2026-07-20 TEMU 套图槽位隔离

- 套图入口统一为 6 个有序、可替换的 TEMU 图位。
- 每个图位使用独立 Prompt 项和 `requestedCount: 1` 的 Generation Job。
- 增加 `NO_SUITE_CONTACT_SHEET`，仅禁止整套缩略图误生成；保留三色上脸、对比、多角度和步骤拼接。
- 新任务平台固定为 TEMU，历史平台字段继续可读。
- 验证证据：`npm run verify` 通过。
```

- [ ] **Step 6: Commit verification and release notes**

```powershell
git add package.json docs/PROJECT_DAILY_PROGRESS.md
git commit -m "test: verify TEMU suite slot isolation"
```

---

## Plan Self-Review

- Spec coverage: platform removal, exact six defaults, replaceable slot instances, dimensions facts, independent jobs, contact-sheet prevention, intentional multi-panel allowance, retries, backward-readable history, UI, HTTP, and full regression all map to explicit tasks.
- Placeholder scan: the plan contains no deferred implementation markers; every code-changing step names exact files, interfaces, commands, and expected results.
- Type consistency: `slotInstanceId` is the stable position identity, `slotIndex` is the 1-based order, and `slotType` is the TEMU skill/catalog identity across template, plan, item, execution package, job, API, and UI.
