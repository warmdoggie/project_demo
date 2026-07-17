# TEMU 彩妆 Prompt 优化工作台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 TEMU 彩妆商品提供图位驱动的中文 Prompt 策划、英文图片文案、单图生图及产品保真验证闭环。

**Architecture:** 新建独立的 TEMU Prompt 优化领域服务，保存产品事实、图位方案和保真报告到现有 repository collections。服务端生成并校验逐图计划，再复用现有 `generationService` 和 `generationRunner` 执行单图任务；完成的版本由验证服务写入可追溯的验证状态。前端在现有套图工作区增加“优化 Prompt”模式与图位卡片，不改变既有套图流程。

**Tech Stack:** Node.js、Express、Vanilla JavaScript、PostgreSQL/SQLite/JSON repository、现有 mock/OpenAI-compatible generation provider；可选 OpenAI-compatible text/vision provider。

## Global Constraints

- 入口只收集产品名、产品事实、产品标准图、色号/规格图、风格参考图和图位；不显示品类选择。
- 中文 `chinesePrompt` 供美工审核和生图；图内广告文案 `englishAdCopy` 必须独立保存。
- 标准图是品牌、Logo、包装、色号、标签文字、容量和规格的唯一事实来源；风格参考图只可影响氛围、构图和风格。
- 未登记 SKU、色号、规格、品牌、Logo、包装文字，或 Prompt 改写锁定事实时，服务端必须拒绝执行。
- 任何 OCR 或视觉比对不确定的结果为 `manual_review_required`，绝不能自动通过。
- 第一版只支持 TEMU 商品图片；不包含上架、竞品抓取、批量 SKU 导入和真实合规审批。
- 真实文本或视觉模型调用可能产生费用，必须通过明确的环境变量选择，开发和自动化验证默认使用 mock。

---

## 文件结构

| 文件 | 责任 |
| --- | --- |
| `server/repositories/jsonRepository.js` | 增加 `promptOptimizationPlans`、`promptOptimizationItems`、`verificationReports` 三个持久化 collection。 |
| `server/services/productFacts.js` | 规范化、快照和校验产品不可变事实。 |
| `server/services/temuSlotCatalog.js` | 定义全部主图/详情页图位、所需事实和特殊字段。 |
| `server/agents/mockTemuPromptAgent.js` | 无费用地产生确定性的逐图方案。 |
| `server/agents/temuPromptAgent.js` | 定义真实 Agent 与 mock Agent 的统一接口。 |
| `server/services/promptOptimizationService.js` | 创建计划、生成/修改/确认逐图方案、启动单图任务。 |
| `server/services/productFidelityService.js` | 规则、OCR 和视觉比对结果归一化，并写入版本状态。 |
| `server/routes/promptOptimizations.js` | 暴露计划、Prompt 编辑、生成和验证 API。 |
| `server/routes/verificationReports.js` | 提供版本验证报告读取和人工放行 API。 |
| `server/scripts/verifyPromptOptimization.js` | 服务端契约验证。 |
| `server/scripts/verifyPromptOptimizationUi.js` | 静态 UI 契约验证。 |
| `index.html`、`styles.css`、`app.js` | 工作台、图位卡片、逐图审核、验证报告和交互。 |

## Task 1: 图位目录与不可变产品事实

**Files:**
- Create: `server/services/temuSlotCatalog.js`
- Create: `server/services/productFacts.js`
- Create: `server/scripts/verifyProductFacts.js`
- Modify: `package.json`

**Interfaces:**
- Produces `SLOT_CATALOG` with `main` and `detail` groups; each item is `{ id, group, title, description, requiredFacts, requiresModelProfile, restrictedClaim }`.
- Produces `normalizeProductFacts(input)` → `{ productName, brand, packageText, skus, dimensions, claims, lockedText, sourceAssetIds }`.
- Produces `validateSelectedSlots(slotIds, facts)` → normalized slot definitions or `VALIDATION_ERROR`.

- [ ] **Step 1: Write the failing contract test**

Create `server/scripts/verifyProductFacts.js` with assertions for all 17 slots, deduplication, and fact requirements:

```js
const { normalizeProductFacts } = require("../services/productFacts");
const { validateSelectedSlots } = require("../services/temuSlotCatalog");

const facts = normalizeProductFacts({
  productName: "Velvet Lip Gloss", brand: "FRAME", packageText: ["FRAME", "03"],
  skus: [{ id: "03", label: "03 Rose" }], sourceAssetIds: ["asset_standard"]
});
expect(validateSelectedSlots(["hero", "product_detail"], facts).length === 2, "selected slots are retained");
expectReject(() => validateSelectedSlots(["sku_series"], { ...facts, skus: [] }), "SKU slot requires SKU facts");
expectReject(() => normalizeProductFacts({ productName: "", sourceAssetIds: [] }), "product name and standard asset are required");
```

- [ ] **Step 2: Verify that the test fails**

Run: `node server/scripts/verifyProductFacts.js`  
Expected: `MODULE_NOT_FOUND` for `productFacts`.

- [ ] **Step 3: Implement the catalog and fact normalizer**

Implement all selected card IDs exactly once: `hero`, `usage_scene`, `multi_angle`, `ambient_scene`, `model`, `core_selling_point`, `product_detail`, `comparison`, `dimensions`, `specification_table`, `accessories`, `craft`, `sku_series`, `ingredients`, `usage_advice`, `after_sales`, `purchase_guide`.

```js
function normalizeProductFacts(input = {}) {
  const productName = text(input.productName);
  const sourceAssetIds = uniqueStrings(input.sourceAssetIds);
  if (!productName || sourceAssetIds.length === 0) throw validation("productName and sourceAssetIds are required");
  return {
    productName, brand: text(input.brand), packageText: uniqueStrings(input.packageText),
    skus: normalizeSkus(input.skus), dimensions: text(input.dimensions),
    claims: uniqueStrings(input.claims), lockedText: uniqueStrings([input.brand, ...(input.packageText || [])]),
    sourceAssetIds
  };
}
```

`validateSelectedSlots` must reject unknown/duplicate IDs, require at least one card, require SKU data for `sku_series`, dimensions for `dimensions`/`specification_table`, and a `modelProfile` for `model`.

- [ ] **Step 4: Run contract and global checks**

Run: `node server/scripts/verifyProductFacts.js && npm run encoding:check`  
Expected: JSON output containing `{ "ok": true }`, then `Encoding check passed.`

- [ ] **Step 5: Commit**

```bash
git add package.json server/services/temuSlotCatalog.js server/services/productFacts.js server/scripts/verifyProductFacts.js
git commit -m "feat: define TEMU slots and locked product facts"
```

## Task 2: 持久化计划和逐图 Prompt 策划

**Files:**
- Modify: `server/repositories/jsonRepository.js`
- Create: `server/agents/mockTemuPromptAgent.js`
- Create: `server/agents/temuPromptAgent.js`
- Create: `server/services/promptOptimizationService.js`
- Create: `server/scripts/verifyPromptOptimization.js`
- Modify: `package.json`

**Interfaces:**
- `createPromptOptimization(input, actorId)` → `{ plan, items }`.
- `generatePlanItems(planId, actorId)` → `{ plan, items }`.
- `savePlanItemPrompt(itemId, input, actorId)` → updated item.
- `confirmPlan(planId, actorId)` → confirmed plan.
- Agent method `planSlots({ facts, slots, styleReferenceAssetIds, visualStyle })` → `{ items }`.

- [ ] **Step 1: Write the failing service contract**

In `verifyPromptOptimization.js`, create a plan with `hero` and `core_selling_point`, generate it through mock, and assert:

```js
expect(items.length === 2, "one item is created for each selected slot");
expect(items.every((item) => item.chinesePrompt.includes("包装文字不得改写")), "locked prompt constraint exists");
expect(items.every((item) => /^[\x00-\x7F\s\p{P}]+$/u.test(item.englishAdCopy)), "ad copy is English only");
await expectReject(() => savePlanItemPrompt(items[0].id, { chinesePrompt: "换成不存在的 05 色号" }), "unknown locked fact is rejected");
```

- [ ] **Step 2: Verify that it fails**

Run: `node server/scripts/verifyPromptOptimization.js`  
Expected: `MODULE_NOT_FOUND` for `promptOptimizationService`.

- [ ] **Step 3: Add collections and deterministic mock agent**

Append empty arrays to both `emptyDatabase` and `normalizeDatabase`:

```js
promptOptimizationPlans: [],
promptOptimizationItems: [],
verificationReports: []
```

The mock agent must create one item per slot with stable `slotId`, objective, composition, `englishAdCopy`, `chinesePrompt`, `negativePrompt`, `lockedFacts`, `standardAssetIds`, and `styleReferenceAssetIds`. Its Chinese prompt must include all `lockedText` and the literal instruction `包装文字不得改写，不得新增 SKU、色号或功效`.

`temuPromptAgent.js` must choose `mock` unless `PROMPT_AGENT_PROVIDER=apimart`; fail startup/use with `CONFIGURATION_ERROR` when `apimart` is selected without endpoint, key and model configuration. Do not silently fall back from a configured real provider.

- [ ] **Step 4: Implement plan lifecycle service**

Plans begin in `draft`, become `planned` after the agent succeeds, and become `confirmed` only when every selected slot has a nonempty Chinese prompt. Save an immutable `factsSnapshot` in the plan. `savePlanItemPrompt` must reject edits containing an unregistered SKU or text that conflicts with `lockedText`, append a prompt revision record, and add audit actions `prompt_optimization.created`, `prompt_optimization.planned`, `prompt_optimization.revised`, `prompt_optimization.confirmed`.

- [ ] **Step 5: Run the service contract**

Run: `node server/scripts/verifyPromptOptimization.js`  
Expected: `{ "ok": true, "cases": 12 }`.

- [ ] **Step 6: Commit**

```bash
git add package.json server/repositories/jsonRepository.js server/agents server/services/promptOptimizationService.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: plan TEMU prompt optimization items"
```

## Task 3: API、素材归属与单图生图启动

**Files:**
- Create: `server/routes/promptOptimizations.js`
- Modify: `server/index.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/generationService.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- `POST /api/prompt-optimizations` creates a plan.
- `POST /api/prompt-optimizations/:id/generate` creates plan items without starting image generation.
- `GET /api/prompt-optimizations/:id` returns plan, items and reports.
- `PATCH /api/prompt-optimization-items/:id/prompt` edits one Chinese prompt.
- `POST /api/prompt-optimizations/:id/confirm` confirms it.
- `POST /api/prompt-optimization-items/:id/generation-jobs` starts one idempotent image job.

- [ ] **Step 1: Extend the failing HTTP test**

After authenticated task/asset setup in `verifyHttpApi.js`, post a plan and assert `201`; call `/generate`, `/confirm`, then start one item twice with the same key and assert the same job ID. Attempt to start before confirmation and expect `409 PLAN_NOT_CONFIRMED`.

- [ ] **Step 2: Verify failure**

Run: `npm run verify:http`  
Expected: 404 for `/api/prompt-optimizations`.

- [ ] **Step 3: Implement authenticated routes**

All writes require `admin`, `operator`, or `designer`; pass `req.currentUser.id` to the service. Mount route before generic `/api` generation routes in `server/index.js`.

`startItemGeneration` must call the existing `createGenerationJob` with:

```js
{
  requestedCount: 1, imageType: item.slotId, inputAssetIds: item.standardAssetIds,
  prompt: { userPrompt: item.chinesePrompt, negativePrompt: item.negativePrompt,
    preservedElements: item.lockedFacts, assistScopes: ["temu_prompt_optimization"] },
  idempotencyKey: `prompt-item:${item.id}:${item.promptVersion}`,
  canvasSlotId: item.id
}
```

Expand `IMAGE_TYPES` in `generationService.js` to include all slot IDs, so the job remains compatible with existing lifecycle code. Persist `promptOptimizationItemId` on the job and its generated versions.

- [ ] **Step 4: Run HTTP verification**

Run: `npm run verify:http`  
Expected: `{ "ok": true }` with the existing cases plus prompt-optimization lifecycle cases.

- [ ] **Step 5: Commit**

```bash
git add server/routes/promptOptimizations.js server/index.js server/services/promptOptimizationService.js server/services/generationService.js server/scripts/verifyHttpApi.js
git commit -m "feat: expose TEMU prompt optimization API"
```

## Task 4: 产品保真验证和人工放行

**Files:**
- Create: `server/services/productFidelityService.js`
- Create: `server/routes/verificationReports.js`
- Modify: `server/services/generationService.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- `verifyGeneratedVersion(versionId, actorId)` → `{ report, version }`.
- `getVerificationReport(versionId)` → report.
- `manualApproveVerification(versionId, reason, actorId)` → report.
- Report status is exactly `passed`, `failed`, or `manual_review_required`.

- [ ] **Step 1: Add failing verification assertions**

Add tests for a mock passed report, a package text mismatch failure, an OCR uncertainty requiring manual review, and a manual approval with a nonempty reason. Assert that empty manual-approval reason is rejected.

- [ ] **Step 2: Verify failure**

Run: `node server/scripts/verifyPromptOptimization.js`  
Expected: `MODULE_NOT_FOUND` for `productFidelityService`.

- [ ] **Step 3: Implement provider-neutral report normalization**

Use this decision rule:

```js
function resolveStatus(checks) {
  if (checks.some((check) => check.required && check.state === "mismatch")) return "failed";
  if (checks.some((check) => check.required && check.state === "unknown")) return "manual_review_required";
  return "passed";
}
```

Create checks for `package_text`, `logo`, `sku`, `product_count`, `package_shape`, `primary_color`, `english_ad_copy`, `image_quality`. The mock adapter must return deterministic checks from injected test evidence; production adapters may populate OCR/vision evidence later but must preserve this schema. Update `generatedVersion.verificationStatus`, `verificationScore`, and `verificationReportId`; write audit events `verification.completed` and `verification.manually_approved`.

- [ ] **Step 4: Trigger verification at completion**

After `completeSlot` persists a generated version for a prompt-optimization item, queue `verifyGeneratedVersion(version.id, job.createdBy)` without blocking the provider worker. A verification exception must set the version to `manual_review_required`, not `passed`.

- [ ] **Step 5: Add and mount report routes**

Expose `GET /api/versions/:id/verification-report` and `POST /api/versions/:id/verification-report/manual-approve`; require the same write roles for manual approval.

- [ ] **Step 6: Verify and commit**

Run: `node server/scripts/verifyPromptOptimization.js && npm run verify:http`  
Expected: all verification states and manual approval assertions pass.

```bash
git add server/services/productFidelityService.js server/routes/verificationReports.js server/services/generationService.js server/index.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: verify TEMU product fidelity"
```

## Task 5: Prompt 优化工作台 UI 与图位卡片

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Create: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `package.json`

**Interfaces:**
- UI root `#promptOptimizationView`.
- Card inputs use `data-temu-slot-id` and group attributes `data-temu-slot-group="main|detail"`.
- Client functions: `collectPromptOptimizationInput()`, `createPromptOptimizationPlan()`, `renderPromptOptimizationItems(detail)`, `renderVerificationReport(report)`.

- [ ] **Step 1: Write static UI checks**

Assert the HTML contains all 17 `data-temu-slot-id` values, selected-count nodes `#temuMainSelectedCount` and `#temuDetailSelectedCount`, fields for product name/standard images/style references, and per-item Chinese Prompt + English ad copy outputs. Assert `app.js` contains all four interface functions and `styles.css` contains `.temu-slot-card.is-selected`.

- [ ] **Step 2: Verify failure**

Run: `node server/scripts/verifyPromptOptimizationUi.js`  
Expected: missing `#promptOptimizationView` assertion.

- [ ] **Step 3: Build the isolated workspace**

Add a navigation entry and a dedicated section. Do not alter the existing `#suiteView` controls. Render the screenshot’s two groups as cards with title, short description, icon container, checkbox semantics, and an explicit selected count. The initial form contains product name, optional structured product facts, standard product image upload, color/specification upload, style-reference upload, and style text.

Use the existing multi-upload helper and reference-library chooser. Mark standard assets separately from style assets in client-side draft metadata.

- [ ] **Step 4: Implement API interaction and review**

Create task/assets first through existing APIs, create a prompt-optimization plan, request planning, render each item, and allow save of only `chinesePrompt`. Display `englishAdCopy` as read-only copy. Disable confirm until every rendered item has a Chinese prompt. After confirmation, provide a per-item “生成此图” action and poll through `GenerationLifecycle.pollJob`.

- [ ] **Step 5: Implement verification states**

On a generated version, fetch its report and render original reference thumbnail, generated image, score, individual checks and action buttons. `passed` shows “保真通过”; `failed` shows “验证未通过”; `manual_review_required` shows “需人工确认”. Manual approval must open a reason input and must not send an empty reason.

- [ ] **Step 6: Run UI contract checks**

Run: `node server/scripts/verifyPromptOptimizationUi.js && npm run verify:generation-ui`  
Expected: both emit `{ "ok": true }`.

- [ ] **Step 7: Commit**

```bash
git add package.json index.html styles.css app.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: add TEMU prompt optimization workspace"
```

## Task 6: 回归验证、配置说明和交付检查

**Files:**
- Modify: `.env.example`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `README.md`
- Modify: `package.json`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Config keys: `PROMPT_AGENT_PROVIDER=mock`, `PROMPT_AGENT_BASE_URL`, `PROMPT_AGENT_API_KEY`, `PROMPT_AGENT_MODEL`, `FIDELITY_PROVIDER=mock`, `FIDELITY_SCORE_THRESHOLD=0.85`.
- Add scripts `verify:product-facts`, `verify:prompt-optimization`, and `verify:prompt-optimization-ui`; include all in `npm run verify`.

- [ ] **Step 1: Write failing configuration cases**

Extend the configuration verification to assert default mock configuration passes; `PROMPT_AGENT_PROVIDER=apimart` without base URL/key/model fails; and `FIDELITY_SCORE_THRESHOLD=1.2` fails with `CONFIGURATION_ERROR`.

- [ ] **Step 2: Verify failure**

Run: `npm run verify:config`  
Expected: failure because new configuration rules do not exist.

- [ ] **Step 3: Implement explicit configuration validation**

Validate provider names against `mock` and `apimart`; validate threshold is a finite number in `[0, 1]`; never print API keys in errors. Document that mock is the no-cost default, while real Agent/vision settings require explicit configuration and may incur charges.

- [ ] **Step 4: Run focused and complete regression suite**

Run: `npm run verify:product-facts && npm run verify:prompt-optimization && npm run verify:prompt-optimization-ui && npm run verify`  
Expected: every command exits `0`; no live AI provider call occurs.

- [ ] **Step 5: Inspect the delivered UI manually**

Run: `npm run dev`  
Expected: opening the local app shows the new workbench, all 17 cards can be toggled, a mock plan can be generated, and a mock version shows a verification status.

- [ ] **Step 6: Commit**

```bash
git add .env.example server/config/validateRuntimeConfig.js README.md package.json server/scripts/verifyPromptOptimization.js
git commit -m "docs: configure TEMU prompt optimization"
```

## Plan Self-Review

- Spec coverage: Task 1 implements all requested choice cards and product-fact rules; Tasks 2–3 implement Chinese Prompt/English copy and per-image planning/execution; Task 4 implements hard-fail, uncertain, and manual-review fidelity states; Task 5 provides the designer workflow; Task 6 safeguards configuration and regression coverage.
- Boundary check: no task adds automatic TEMU listing, product scraping, bulk SKU import, or a real compliance review system.
- Type consistency: all plan items use `slotId`, `chinesePrompt`, `englishAdCopy`, `lockedFacts`, `standardAssetIds`, `styleReferenceAssetIds`, and versions use `verificationStatus`, `verificationScore`, `verificationReportId` consistently.
