# Slot-Driven Six-Prompt Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 TEMU 六槽套图和“生成六条提示词”合成一条槽位驱动流程，使六个定位严格对应六条可独立换定位、改写、确认、生成和重试的 Prompt/图片任务。

**Architecture:** `suiteSlots` 是唯一上游，`slotInstanceId` 是跨 Prompt、版本、Generation Job 和画布结果的稳定身份。首次规划可以由 Prompt Provider 分批或一次返回，但服务层必须聚合并校验为每个槽位实例正好一条 Creative IR；单槽重做复用同一规划/编译路径，只替换目标 Prompt item。旧 `suiteView` 仅保留历史任务回放，新建入口统一进入 `promptOptimizationView`。

**Tech Stack:** Node.js、Express、原生浏览器 JavaScript、JSON/PostgreSQL 存储抽象、现有 Prompt Agent/Creative IR/Prompt Compiler、现有 Generation Job 生命周期、脚本式 Node 验证。

## Global Constraints

- 新建流程固定为 `TEMU`，不恢复投放平台选择。
- 默认六槽依次为 `hero`、`core_selling_point`、`usage_scene`、`product_detail`、`comparison`、`dimensions`。
- `slotInstanceId` 唯一且稳定；`slotType` 允许重复。
- 六个槽位必须生成正好六个独立 Prompt item；同类型槽位也必须有不同 Creative IR。
- 每个生图任务固定 `requestedCount = 1`，不得退回单个 `requestedCount = 6` 的新建逻辑。
- 每条 Prompt 只描述当前槽位，并包含 `NO_SUITE_CONTACT_SHEET`；不得禁止当前槽位明确要求的对比、多色、多角度或步骤拼接。
- 规格槽只能使用用户提供或已核验的真实规格，缺失时进入可操作的阻塞状态。
- 旧图片和旧 Prompt 版本保留；新版本失败时不得覆盖旧版本。
- 保留当前工作区正在开发的 Prompt Provider 分批/重试、模型选择、画布聚合和浅色界面改动，不重置、不覆盖、不夹带重构。
- 执行本计划前先完成并提交当前 `codex/prompt-suite-handoff` 工作；随后使用 `superpowers:using-git-worktrees` 创建隔离分支 `codex/slot-driven-six-prompts`。
- 真实 Provider 验证可能计费，必须在执行时单独获得用户授权；自动化验证默认使用 mock。

---

## File Structure

- `server/agents/creativeIrValidator.js`：校验 Creative IR 与槽位实例、顺序和类型一一对应。
- `server/agents/apimartTemuPromptAgent.js`：向真实 Prompt Provider 提交带实例身份的槽位契约，聚合分批结果。
- `server/agents/mockTemuPromptAgent.js`：为离线测试按实例生成可区分的 Creative IR。
- `server/services/promptOptimizationService.js`：把六个 `suiteSlots` 路由为六个实例级规划单元，持久化 Prompt 版本，并提供单槽重做。
- `server/services/promptQualityGate.js`：拒绝同类型槽位复用相同创意签名。
- `server/routes/promptOptimizations.js`：暴露单槽 Prompt 重做接口。
- `promptOptimizationWorkspace.js`：展示六张 Prompt 卡片，触发单槽定位替换和 Prompt 重做，并保留旧结果状态。
- `index.html`：统一新建入口和按钮文案，旧画布不再作为新建入口。
- `app.js`：统一首页/侧栏路由，同时保留历史任务进入旧画布的路径。
- `styles.css`：增加 Prompt 卡片的待更新、生成中、旧结果和失败状态。
- `server/scripts/verifyPromptAgentProvider.js`：验证真实 Agent 契约的实例身份与分批聚合。
- `server/scripts/verifyPromptOptimization.js`：验证六条 Prompt、重复类型差异和单槽版本隔离。
- `server/scripts/verifyPromptOptimizationUi.js`：验证入口统一及逐槽 Prompt 操作。
- `server/scripts/verifyPromptSuiteGeneration.js`：验证 Prompt 版本到独立 Job/画布结果的绑定不回退。
- `server/scripts/verifyHttpApi.js`：验证单槽 Prompt 重做的 HTTP 生命周期。
- `server/scripts/verifyGenerationUi.js`：验证历史旧画布仍可读取、新建入口不再进入旧逻辑。

---

### Task 1: Make Creative IR Identity Slot-Instance Aware

**Files:**
- Modify: `server/agents/creativeIrValidator.js`
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/agents/mockTemuPromptAgent.js`
- Test: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Consumes: planner slot `{ id, slotType, slotInstanceId, slotIndex, title, description }`, where `id` and `slotType` are the TEMU catalog type.
- Produces: Creative IR item containing `slotId`, `slotType`, `slotInstanceId`, `slotIndex`, `objective`, `creativeDirection`, `strategyId`, `composition`, `camera`, `lighting`, `background`, `productPresentation`, `artDirection`, `referenceControl`, `copy`, and `props`; `slotId` remains the legacy type alias, while `slotInstanceId` is the unique identity.
- Produces: `validateCreativeIr(items, slots, factRegistry, context) -> CreativeIrItem[]` with exact order/identity validation.

- [ ] **Step 1: Add failing instance-contract tests**

Extend the imports and the existing fixture helpers in `server/scripts/verifyPromptAgentProvider.js`:

```js
const mockAgent = require("../agents/mockTemuPromptAgent");
const { validateCreativeIr } = require("../agents/creativeIrValidator");
const { resolvePromptStrategy } = require("../services/promptStrategyRegistry");
```

Add `slotType: "hero"`, `slotInstanceId: "suite_slot_01"`, and `slotIndex: 1` to the object returned by `creativeItem()`. Change the single slot returned by `input()` to:

```js
slots: [{
  id: "hero",
  slotType: "hero",
  slotInstanceId: "suite_slot_01",
  slotIndex: 1,
  title: "首屏主视觉",
  description: "展示产品整体形象"
}],
```

Then append cases that send two `core_selling_point` instances and require both identities to survive mock and validator processing:

```js
const repeatedTypeSlots = [
  { id: "core_selling_point", slotType: "core_selling_point", slotInstanceId: "suite_slot_02", slotIndex: 2, title: "卖点 A", description: "强调显色" },
  { id: "core_selling_point", slotType: "core_selling_point", slotInstanceId: "suite_slot_03", slotIndex: 3, title: "卖点 B", description: "强调质地" }
];
const repeatedInput = { ...input(), slots: repeatedTypeSlots };
const repeatedResult = await mockAgent.planSlots({
  ...repeatedInput
});
expect(repeatedResult.items.length === 2, "Repeated slot types still return one Creative IR per instance");
expect(
  repeatedResult.items.map((item) => item.slotInstanceId).join(",") === "suite_slot_02,suite_slot_03",
  "Creative IR retains ordered slot-instance identities"
);
expect(
  repeatedResult.items[0].creativeDirection !== repeatedResult.items[1].creativeDirection,
  "Repeated slot types receive distinct creative directions"
);
```

Add a validator rejection with duplicated `slotInstanceId`:

```js
const repeatedStrategies = Object.fromEntries(repeatedTypeSlots.map((slot) => [slot.slotInstanceId, resolvePromptStrategy({
  platform: "TEMU",
  slotId: slot.slotType,
  category: repeatedInput.category,
  generationProvider: repeatedInput.generationProvider
})]));
const repeatedCreativeContext = {
  approvedCopy: repeatedInput.approvedCopy,
  claimRegistry: repeatedInput.claimRegistry,
  assetManifest: [{ assetId: "asset_standard", role: "product_identity", order: 0 }],
  strategies: repeatedStrategies
};
validateCreativeIr(repeatedResult.items, repeatedTypeSlots, repeatedInput.factRegistry, repeatedCreativeContext);
await expectReject(() => Promise.resolve(validateCreativeIr(
  repeatedResult.items.map((item) => ({ ...item, slotInstanceId: "suite_slot_02" })),
  repeatedTypeSlots,
  repeatedInput.factRegistry,
  repeatedCreativeContext
)), "VALIDATION_ERROR", "Duplicate instance identity is rejected");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:prompt-agent-provider`

Expected: FAIL because current Creative IR does not contain `slotInstanceId`/`slotIndex` and repeated types share the same direction.

- [ ] **Step 3: Extend the Creative IR contract**

In `server/agents/creativeIrValidator.js`, add helpers and change identity validation:

```js
function slotTypeOf(slot) {
  return String(slot.slotType || slot.id || "");
}

function slotInstanceIdOf(slot) {
  return String(slot.slotInstanceId || slot.id || "");
}

function validateCreativeItem(item, slot, factRegistry, context = {}) {
  object(item, "item");
  exactKeys(item, [
    "slotId", "slotType", "slotInstanceId", "slotIndex",
    "objective", "creativeDirection", "strategyId", "composition", "camera",
    "lighting", "background", "productPresentation", "artDirection",
    "referenceControl", "copy", "props"
  ], "item");
  const slotType = slotTypeOf(slot);
  const slotInstanceId = slotInstanceIdOf(slot);
  if (item.slotId !== slotType || item.slotType !== slotType) {
    fail("Creative IR slot type does not match the request", { expected: slotType, received: item.slotType || item.slotId });
  }
  if (item.slotInstanceId !== slotInstanceId || item.slotIndex !== slot.slotIndex) {
    fail("Creative IR slot order or instance identity does not match the request", {
      expected: { slotInstanceId, slotIndex: slot.slotIndex },
      received: { slotInstanceId: item.slotInstanceId, slotIndex: item.slotIndex }
    });
  }
  const skill = getSlotSkill(slotType);
  const expectedStrategy = context.strategies?.[slotInstanceId] || context.strategy;
  // Keep the existing field-by-field schema, allowlist, fact, claim and asset validation below this point.
}
```

Replace remaining `getSlotSkill(slot.id)` calls and strategy lookups in this function with `slotType`/`slotInstanceId`. Keep validation error details keyed by `slotInstanceId` where identity is relevant.

- [ ] **Step 4: Emit instance identity from both Prompt agents**

In `server/agents/mockTemuPromptAgent.js`, resolve the skill by type and make the deterministic mock direction instance-specific:

```js
function creativeItem(slot, registry, context = {}) {
  const slotType = slot.slotType || slot.id;
  const slotInstanceId = slot.slotInstanceId || slot.id;
  const skill = getSlotSkill(slotType);
  const strategy = resolvePromptStrategy({
    platform: context.platform || "TEMU",
    slotId: slotType,
    category: context.category || "general",
    generationProvider: context.generationProvider || "apimart-gemini"
  });
  return {
    slotId: slotType,
    slotType,
    slotInstanceId,
    slotIndex: Number(slot.slotIndex || 1),
    objective: slot.description || `Plan ${slotInstanceId}`,
    creativeDirection: `clean commercial ${slotType} variation ${slot.slotIndex || 1}`,
    strategyId: strategy.strategyId,
    // Preserve the existing validated composition, camera, lighting, background,
    // productPresentation, artDirection, referenceControl, copy and props fields.
  };
}
```

In `server/agents/apimartTemuPromptAgent.js`, key strategies and output items by instance:

```js
const strategies = Object.fromEntries(input.slots.map((slot) => {
  const slotType = slot.slotType || slot.id;
  const slotInstanceId = slot.slotInstanceId || slot.id;
  return [slotInstanceId, resolvePromptStrategy({
    platform: input.platform || "TEMU",
    slotId: slotType,
    category: input.category || "general",
    generationProvider: input.generationProvider || "apimart-gemini"
  })];
}));

selectedSlots: input.slots.map((slot) => ({
  id: slot.slotType || slot.id,
  slotType: slot.slotType || slot.id,
  slotInstanceId: slot.slotInstanceId || slot.id,
  slotIndex: Number(slot.slotIndex || 1),
  title: slot.title,
  description: slot.description,
  skill: getSlotSkill(slot.slotType || slot.id)
})),
```

Build every `outputContract.items[]` item with `slotId`, `slotType`, `slotInstanceId`, and `slotIndex`, and read `strategies[slotInstanceId]`. Update `normalizeCreativeItems()` to match object-shaped provider responses by `slotInstanceId` before falling back to legacy `slotId`.

Change the planner policy sentence to:

```js
"Return strict JSON only, with exactly one Creative IR item per selected slotInstanceId and in the requested order. Repeated slotType values are separate creative assignments and must not reuse the same composition signature."
```

- [ ] **Step 5: Run the focused tests and verify GREEN**

Run: `npm run verify:prompt-agent-provider`

Expected: PASS with all prior cases plus the new repeated-type instance cases.

- [ ] **Step 6: Commit Task 1**

```bash
git add server/agents/creativeIrValidator.js server/agents/apimartTemuPromptAgent.js server/agents/mockTemuPromptAgent.js server/scripts/verifyPromptAgentProvider.js
git commit -m "feat: bind prompt planning to suite slot instances"
```

---

### Task 2: Generate and Persist Six Prompt Items by Slot Instance

**Files:**
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/services/promptQualityGate.js`
- Test: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes: `plan.suiteSlots: Array<{ slotInstanceId, slotIndex, slotType }>`.
- Produces: planner slots with both catalog type and instance identity.
- Produces: `generatePlanItems(planId, actorId, options?) -> { plan, items }`, where optional `options.targetSlotInstanceIds` limits planning/persistence to selected instances.
- Produces: six Prompt items keyed by `slotInstanceId`; unrelated items retain IDs, versions and revisions during targeted planning.

- [ ] **Step 1: Add failing duplicate-type and isolation tests**

In `server/scripts/verifyPromptOptimization.js`, use a six-slot fixture containing two `core_selling_point` instances:

```js
suiteSlots: [
  { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" },
  { slotInstanceId: "suite_slot_02", slotIndex: 2, slotType: "core_selling_point" },
  { slotInstanceId: "suite_slot_03", slotIndex: 3, slotType: "core_selling_point" },
  { slotInstanceId: "suite_slot_04", slotIndex: 4, slotType: "usage_scene" },
  { slotInstanceId: "suite_slot_05", slotIndex: 5, slotType: "comparison" },
  { slotInstanceId: "suite_slot_06", slotIndex: 6, slotType: "dimensions" }
]
```

After planning, assert:

```js
expect(planned.items.length === 6, "Six suite positions compile to six Prompt items");
expect(new Set(planned.items.map((item) => item.slotInstanceId)).size === 6, "Prompt items keep unique instance identities");
const repeatedItems = planned.items.filter((item) => item.slotType === "core_selling_point");
expect(repeatedItems.length === 2, "Repeated slot types remain separate Prompt items");
expect(
  repeatedItems[0].creativePlan.slotInstanceId !== repeatedItems[1].creativePlan.slotInstanceId,
  "Repeated types keep separate Creative IR identities"
);
expect(
  repeatedItems[0].renderedPromptText !== repeatedItems[1].renderedPromptText,
  "Repeated types compile to distinct final prompts"
);
```

- [ ] **Step 2: Run the service test and verify RED**

Run: `npm run verify:prompt-optimization`

Expected: FAIL because `generatePlanItems()` currently deduplicates by `slotType` and maps Creative IR back by type.

- [ ] **Step 3: Build planner inputs from instances instead of unique types**

In `server/services/promptOptimizationService.js`, retain `slotTypeIds` only for fact/catalog validation, then build instance-level planner slots:

```js
const suiteSlots = planSuiteSlots(plan);
const slotTypeIds = [...new Set(suiteSlots.map((slot) => slot.slotType))];
const catalogSlots = validateSelectedSlots(slotTypeIds, plan.factsSnapshot);
const catalogByType = new Map(catalogSlots.map((slot) => [slot.id, slot]));
const routes = routeSlots(slotTypeIds);
const plannedTypeIds = new Set([...routes.planner, ...routes.hybrid]);
const targetIds = new Set((options.targetSlotInstanceIds || []).map(String));
const targetSuiteSlots = targetIds.size
  ? suiteSlots.filter((slot) => targetIds.has(slot.slotInstanceId))
  : suiteSlots;
if (targetIds.size && targetSuiteSlots.length !== targetIds.size) {
  throw createHttpError(400, "VALIDATION_ERROR", "Prompt regeneration references an unknown suite slot");
}
const plannerSlots = targetSuiteSlots
  .filter((slot) => plannedTypeIds.has(slot.slotType))
  .map((slot) => ({
    ...catalogByType.get(slot.slotType),
    id: slot.slotType,
    slotType: slot.slotType,
    slotInstanceId: slot.slotInstanceId,
    slotIndex: slot.slotIndex
  }));
```

Change the function signature to:

```js
async function generatePlanItems(planId, actorId = "local-user", options = {})
```

Key resolved strategies by `slotInstanceId`, validate the provider result against `plannerSlots`, and map Creative IR by instance:

```js
const strategies = Object.fromEntries(plannerSlots.map((slot) => [slot.slotInstanceId, resolvePromptStrategy({
  platform: plan.platform || "TEMU",
  slotId: slot.slotType,
  category: plan.brief?.category || "general",
  generationProvider: "apimart-gemini"
})]));

const creativeByInstance = new Map(result.items.map((item) => [item.slotInstanceId, item]));
if (creativeByInstance.size !== result.items.length || plannerSlots.some((slot) => !creativeByInstance.has(slot.slotInstanceId))) {
  throw validation("Planner returned duplicate or unknown Creative IR slot instances");
}

const packages = targetSuiteSlots.map((suiteSlot) => compilePromptItem({
  slotInstanceId: suiteSlot.slotInstanceId,
  slotIndex: suiteSlot.slotIndex,
  facts: plan.factsSnapshot,
  registry,
  skill: getSlotSkill(suiteSlot.slotType),
  constraints: buildExistingPromptConstraints(plan, approvedCopy),
  creativeIr: creativeByInstance.get(suiteSlot.slotInstanceId) || null,
  assets: assetManifestInput
}));
```

`buildExistingPromptConstraints` in the snippet means extracting the existing inline `constraints` object into this exact local helper so batch and targeted paths use identical values:

```js
function buildExistingPromptConstraints(plan, approvedCopy) {
  return {
    platform: "TEMU",
    category: plan.brief?.category || "general",
    generationProvider: "apimart-gemini",
    visualStyle: plan.visualStyle,
    approvedCopy,
    claimRegistry: plan.claimRegistry || [],
    productVisualIr: plan.productVisualIr,
    styleIr: plan.styleIr
  };
}
```

- [ ] **Step 4: Merge targeted items without touching other versions**

Replace the final prompt-item persistence with instance-keyed merging:

```js
const replacementIds = new Set(items.map((item) => item.slotInstanceId));
const untouchedItems = current.promptOptimizationItems.filter((item) => (
  item.planId !== planId || !replacementIds.has(item.slotInstanceId || item.slotId)
));
return {
  ...current,
  promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
  promptOptimizationItems: [...items, ...untouchedItems]
};
```

For a full run, `replacementIds` contains all six instances. For a targeted run, only the target item is replaced and its `promptVersion` increments.

- [ ] **Step 5: Enforce meaningful variation for repeated types**

In `server/services/promptQualityGate.js`, keep the existing whole-suite check and add a repeated-type collision check:

```js
const signaturesByType = new Map();
for (const item of items) {
  const itemSignature = signature(item);
  if (!itemSignature) continue;
  const slotType = item.slotType || item.slotId;
  const existing = signaturesByType.get(slotType) || new Set();
  if (existing.has(itemSignature)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Repeated slot types must use distinct creative signatures", {
      slotType,
      slotInstanceId: item.slotInstanceId,
      signature: itemSignature
    });
  }
  existing.add(itemSignature);
  signaturesByType.set(slotType, existing);
}
```

Update the mock Agent’s instance variation, when needed, so the repeated fixture uses different allowed layout/view/background combinations and passes this gate.

- [ ] **Step 6: Run service and compiler verification**

Run: `npm run verify:prompt-optimization && npm run verify:prompt-compiler`

Expected: both commands PASS; the service reports six unique items and repeated types compile differently.

- [ ] **Step 7: Commit Task 2**

```bash
git add server/services/promptOptimizationService.js server/services/promptQualityGate.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: compile six prompts by suite slot instance"
```

---

### Task 3: Add Single-Slot Position Replacement and Prompt Regeneration

**Files:**
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/routes/promptOptimizations.js`
- Test: `server/scripts/verifyPromptOptimization.js`
- Test: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: `POST /api/prompt-optimizations/:planId/slots/:slotInstanceId/regenerate-prompt` body `{ slotType?: string }`.
- Produces: `regeneratePlanSlotPrompt(planId, slotInstanceId, input, actorId) -> { plan, item, items }`.
- State rule: the target Prompt increments version; untargeted Prompt IDs, versions and revisions remain byte-for-byte stable; the plan returns to `planned` and must be confirmed again before new image generation.

- [ ] **Step 1: Write failing single-slot service tests**

After a confirmed six-item fixture in `server/scripts/verifyPromptOptimization.js`, snapshot unrelated items and regenerate slot 3:

```js
const beforeSlotRegeneration = await getPromptOptimization(created.plan.id);
const untouchedBefore = beforeSlotRegeneration.items
  .filter((item) => item.slotInstanceId !== "suite_slot_03")
  .map((item) => ({ id: item.id, slotInstanceId: item.slotInstanceId, promptVersion: item.promptVersion, promptRevisions: item.promptRevisions }));

const regeneratedPrompt = await regeneratePlanSlotPrompt(
  created.plan.id,
  "suite_slot_03",
  { slotType: "usage_scene" },
  "designer_1"
);
expect(regeneratedPrompt.item.slotInstanceId === "suite_slot_03", "Targeted Prompt regeneration retains instance identity");
expect(regeneratedPrompt.item.slotType === "usage_scene", "Targeted Prompt regeneration applies the replacement type");
expect(regeneratedPrompt.item.promptVersion === 2, "Targeted Prompt regeneration increments only its Prompt version");
expect(regeneratedPrompt.plan.status === "planned", "Changed Prompt requires confirmation before image generation");

const untouchedAfter = regeneratedPrompt.items
  .filter((item) => item.slotInstanceId !== "suite_slot_03")
  .map((item) => ({ id: item.id, slotInstanceId: item.slotInstanceId, promptVersion: item.promptVersion, promptRevisions: item.promptRevisions }));
expect(JSON.stringify(untouchedAfter) === JSON.stringify(untouchedBefore), "Targeted Prompt regeneration preserves the other five items");
```

Add rejection checks for an unknown instance and for changing a target to `dimensions` without verified dimensions.

- [ ] **Step 2: Run the service test and verify RED**

Run: `npm run verify:prompt-optimization`

Expected: FAIL because `regeneratePlanSlotPrompt` is not exported.

- [ ] **Step 3: Implement atomic target-slot preparation**

Import `replaceTemuSuiteSlot` beside `normalizeTemuSuiteSlots`, then add:

```js
async function regeneratePlanSlotPrompt(planId, slotInstanceId, input = {}, actorId = "local-user") {
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  if (!['planned', 'confirmed'].includes(plan.status)) {
    throw createHttpError(409, "PLAN_NOT_READY", "Prompt plan must be planned before a slot can be regenerated");
  }
  const currentSlots = planSuiteSlots(plan);
  const currentSlot = currentSlots.find((slot) => slot.slotInstanceId === slotInstanceId);
  if (!currentSlot) throw createHttpError(404, "NOT_FOUND", "Suite slot instance was not found");
  const nextType = String(input.slotType || currentSlot.slotType).trim();
  const nextSlots = replaceTemuSuiteSlot(currentSlots, slotInstanceId, nextType, plan.factsSnapshot);
  const now = new Date().toISOString();
  await updateDatabase((current) => ({
    ...current,
    promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? {
      ...item,
      suiteSlots: nextSlots,
      selectedSlotIds: nextSlots.map((slot) => slot.slotType),
      status: "planned",
      updatedAt: now
    } : item)
  }));
  const regenerated = await generatePlanItems(planId, actorId, { targetSlotInstanceIds: [slotInstanceId] });
  return {
    plan: regenerated.plan,
    item: regenerated.items.find((item) => item.slotInstanceId === slotInstanceId),
    items: regenerated.items
  };
}
```

When `generatePlanItems()` returns targeted results, load and return all current plan items sorted by `slotIndex`, not only the replacement, so the UI can reconcile state without a second request. Export `regeneratePlanSlotPrompt`.

If the provider call fails, the database update above intentionally leaves the new slot type and `planned` state but does not replace the old Prompt item. The UI can show “定位已变化，旧 Prompt 仍保留，请重试”。

- [ ] **Step 4: Add the HTTP route**

In `server/routes/promptOptimizations.js` add before image-generation routes:

```js
router.post("/prompt-optimizations/:id/slots/:slotInstanceId/regenerate-prompt", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await promptOptimizationService.regeneratePlanSlotPrompt(
      req.params.id,
      req.params.slotInstanceId,
      req.body,
      req.currentUser?.id
    );
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
});
```

- [ ] **Step 5: Add HTTP lifecycle assertions**

In `server/scripts/verifyHttpApi.js`, after planning/confirmation call:

```js
const promptBeforeReplacement = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}`, { headers: authHeaders });
const promptVersionsBefore = Object.fromEntries(promptBeforeReplacement.payload.data.items.map((item) => [item.slotInstanceId, item.promptVersion]));
const replacedPrompt = await request(baseUrl, `/api/prompt-optimizations/${promptPlanId}/slots/suite_slot_03/regenerate-prompt`, {
  method: "POST",
  headers: authHeaders,
  body: { slotType: "usage_scene" }
});
expect(replacedPrompt.status === 200, "Single-slot Prompt regeneration succeeds");
expect(replacedPrompt.payload.data.item.slotInstanceId === "suite_slot_03", "HTTP response retains the target instance");
expect(replacedPrompt.payload.data.item.promptVersion === promptVersionsBefore.suite_slot_03 + 1, "HTTP target Prompt version increments");
expect(
  replacedPrompt.payload.data.items.every((item) => item.slotInstanceId === "suite_slot_03" || item.promptVersion === promptVersionsBefore[item.slotInstanceId]),
  "HTTP regeneration preserves unrelated Prompt versions"
);
```

- [ ] **Step 6: Run service and HTTP verification**

Run: `npm run verify:prompt-optimization && npm run verify:http`

Expected: both commands PASS; HTTP output includes the new single-slot lifecycle cases.

- [ ] **Step 7: Commit Task 3**

```bash
git add server/services/promptOptimizationService.js server/routes/promptOptimizations.js server/scripts/verifyPromptOptimization.js server/scripts/verifyHttpApi.js
git commit -m "feat: regenerate one suite prompt by slot"
```

---

### Task 4: Unify New-Suite Entry and Expose Six Prompt Cards

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `styles.css`
- Test: `server/scripts/verifyPromptOptimizationUi.js`
- Test: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: single-slot regeneration response `{ plan, item, items }`.
- Produces: one new-suite navigation target, `promptOptimization`; old `suite` view remains reachable only through historical `openTask(taskId)`.
- Produces: per-card action `[data-temu-regenerate-prompt]` and state `[data-temu-item-status]`.

- [ ] **Step 1: Add failing UI contract assertions**

In `server/scripts/verifyPromptOptimizationUi.js` add:

```js
expect(!html.includes('class="nav-item" data-view="suite"'), "Sidebar no longer exposes the legacy suite creation view");
expect(html.includes('data-view="promptOptimization"') && html.includes("AI 生成套图"), "Sidebar exposes the unified suite workspace");
expect(html.includes('id="temuCreatePlan">生成六条提示词'), "Primary planning action names the six-Prompt outcome");
expect(workspace.includes("regenerate-prompt"), "Workspace can regenerate one Prompt by slot instance");
expect(workspace.includes("data-temu-regenerate-prompt"), "Every Prompt card exposes targeted Prompt regeneration");
expect(workspace.includes("定位已变化"), "Changing one slot marks only its Prompt as stale");
```

In `server/scripts/verifyGenerationUi.js` add:

```js
expect(app.includes('showView("suite")'), "Historical suite tasks can still open the legacy canvas");
expect(app.includes('showView(method === "suite" ? "promptOptimization" : method)'), "New suite creation enters the unified Prompt workspace");
```

- [ ] **Step 2: Run UI tests and verify RED**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui`

Expected: FAIL because the sidebar still exposes `data-view="suite"`, the CTA does not say “生成六条提示词”, and cards lack a Prompt-regeneration action.

- [ ] **Step 3: Route both new-suite entries to the same workspace**

In `index.html`, replace the two suite/Prompt nav buttons with one:

```html
<button class="nav-item" data-view="promptOptimization">
  <span>PT</span>AI 生成套图
</button>
```

Change the main CTA:

```html
<button type="button" class="primary-button" id="temuCreatePlan">生成六条提示词</button>
```

Keep `<section id="suiteView">` in the document for historical playback. In `app.js`, keep `openTask()` calling `showView("suite")` for historical suite records and keep the existing homepage `data-method="suite"` redirect to `promptOptimization`. Do not add any new link that directly opens `suiteView` for creation.

- [ ] **Step 4: Add per-card Prompt regeneration**

Extend `itemCardMarkup(item)` in `promptOptimizationWorkspace.js`:

```js
<div class="temu-item-actions">
  <span data-temu-item-status>等待审核</span>
  <button type="button" class="secondary-button" data-temu-save>保存 Prompt</button>
  <button type="button" class="secondary-button" data-temu-regenerate-prompt>重新生成此条提示词</button>
  <button type="button" class="primary-button" data-temu-generate ${state.plan?.status === "confirmed" ? "" : "disabled"}>生成此图</button>
</div>
```

Bind the action during `renderPromptOptimizationItems()`:

```js
card.querySelector("[data-temu-regenerate-prompt]").addEventListener("click", () => regeneratePromptItem(card));
```

Implement the handler without clearing the existing result container:

```js
async function regeneratePromptItem(card) {
  const slotInstanceId = card.dataset.slotInstanceId;
  const select = root.querySelector(`[data-suite-slot-instance="${slotInstanceId}"] [data-suite-slot-type]`);
  const status = card.querySelector("[data-temu-item-status]");
  const button = card.querySelector("[data-temu-regenerate-prompt]");
  button.disabled = true;
  status.textContent = "正在重新生成此条提示词…";
  try {
    const data = await apiRequest(`/api/prompt-optimizations/${state.plan.id}/slots/${slotInstanceId}/regenerate-prompt`, {
      method: "POST",
      body: { slotType: select.value }
    });
    state.plan = data.plan;
    state.items = data.items;
    const next = data.item;
    card.querySelector("[data-temu-prompt]").value = next.chinesePrompt;
    card.querySelector("header small").textContent = `第 ${next.slotIndex} 张 · ${next.slotType}`;
    card.querySelector("header > span").textContent = `Prompt V${next.promptVersion}`;
    status.textContent = `待确认 · Prompt V${next.promptVersion}`;
    card.classList.remove("is-prompt-stale");
    card.querySelector("[data-temu-generate]").disabled = true;
    document.querySelector("#temuConfirmBar").hidden = false;
    document.querySelector("#temuGenerateBar").hidden = true;
  } catch (error) {
    status.textContent = `生成失败，旧 Prompt 已保留：${error.message}`;
    card.classList.add("is-prompt-stale");
  } finally {
    button.disabled = false;
  }
}
```

- [ ] **Step 5: Mark only the changed slot stale**

Replace the existing slot-select change listener with instance-scoped behavior:

```js
root.querySelectorAll("[data-suite-slot-type]").forEach((select) => {
  select.addEventListener("change", () => {
    const row = select.closest("[data-suite-slot-instance]");
    const card = root.querySelector(`[data-slot-instance-id="${row.dataset.suiteSlotInstance}"]`);
    if (!card) return;
    card.classList.add("is-prompt-stale");
    card.querySelector("[data-temu-item-status]").textContent = "定位已变化，请重新生成此条提示词";
    card.querySelector("[data-temu-generate]").disabled = true;
  });
});
```

Do not rerender all cards when one Prompt is regenerated; updating the target card in place preserves its old image/report DOM until the new image succeeds.

- [ ] **Step 6: Add explicit visual states**

In `styles.css` add:

```css
.temu-plan-item.is-prompt-stale {
  border-color: #e1a94b;
  box-shadow: 0 0 0 2px rgba(225, 169, 75, .16);
}

.temu-plan-item.is-prompt-stale [data-temu-item-status] {
  color: #9a650d;
}

.temu-plan-item .temu-generation-result:not(:empty)::before {
  content: "当前保留结果";
  display: block;
  margin-bottom: 8px;
  color: var(--text-muted);
  font-size: 12px;
}
```

- [ ] **Step 7: Run UI verification**

Run: `npm run verify:prompt-optimization-ui && npm run verify:generation-ui`

Expected: both commands PASS; new-suite navigation has one target and history playback remains covered.

- [ ] **Step 8: Commit Task 4**

```bash
git add index.html app.js promptOptimizationWorkspace.js styles.css server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyGenerationUi.js
git commit -m "feat: unify suite entry around six prompt cards"
```

---

### Task 5: Prove Prompt Versions Stay Bound to Independent Image Jobs

**Files:**
- Modify: `server/services/promptSuiteGenerationService.js`
- Modify: `server/services/promptOptimizationService.js`
- Test: `server/scripts/verifyPromptSuiteGeneration.js`
- Test: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: confirmed Prompt items with unique `slotInstanceId`, `promptVersion`, `inputFingerprint`.
- Produces: one Generation Job per selected item with `requestedCount: 1`, `canvasSlotId = slotInstanceId`, and `promptOptimizationItemId = item.id`.
- Retry rule: a new target Prompt version produces a new target Job; other five latest Jobs remain unchanged.

- [ ] **Step 1: Add failing version-to-job isolation tests**

In `server/scripts/verifyPromptSuiteGeneration.js`, after the initial six jobs:

```js
const originalJobsBySlot = Object.fromEntries(result.jobs.map((entry) => [entry.slotInstanceId, entry.job.id]));
const originalItemsBySlot = Object.fromEntries(planned.items.map((item) => [item.slotInstanceId, {
  id: item.id,
  promptVersion: item.promptVersion
}]));

const regeneratedPrompt = await regeneratePlanSlotPrompt(
  created.plan.id,
  "suite_slot_03",
  { slotType: "usage_scene" },
  "designer_1"
);
await confirmPlan(created.plan.id, "designer_1");
const regeneratedImage = await startPromptSuiteGeneration(created.plan.id, {
  regenerateSlotIds: ["suite_slot_03"]
}, "designer_1");
expect(regeneratedImage.jobs.length === 1, "A changed Prompt starts only one image Job");
expect(regeneratedImage.jobs[0].slotInstanceId === "suite_slot_03", "The new image Job stays on the changed slot");
expect(regeneratedImage.jobs[0].job.id !== originalJobsBySlot.suite_slot_03, "The changed Prompt receives a new image Job");
expect(regeneratedImage.jobs[0].job.requestedCount === 1, "The changed Prompt still requests one image");
expect(
  regeneratedPrompt.items.every((item) => item.slotInstanceId === "suite_slot_03" || (
    item.id === originalItemsBySlot[item.slotInstanceId].id &&
    item.promptVersion === originalItemsBySlot[item.slotInstanceId].promptVersion
  )),
  "Changing one Prompt preserves the other five Prompt records"
);
```

- [ ] **Step 2: Run the focused suite test and verify RED or expose the exact gap**

Run: `npm run verify:prompt-suite-generation`

Expected before Task 3 integration: FAIL because the single-slot Prompt service is missing. If it passes after Task 3, confirm the new assertions executed by checking the reported case count increased.

- [ ] **Step 3: Ensure job idempotency includes the target Prompt version**

In `startItemGeneration()` and `startCompiledItemGeneration()` retain this exact key shape:

```js
const baseIdempotencyKey = `prompt-item:${item.id}:${item.promptVersion}`;
```

In `promptSuiteGenerationService.js`, when choosing a reusable latest job, require it to match the current Prompt item version prefix:

```js
const currentPromptKey = `prompt-item:${item.id}:${item.promptVersion}`;
const latestItemJob = db.generationJobs
  .filter((job) => (
    job.promptOptimizationItemId === item.id &&
    String(job.idempotencyKey || "").startsWith(currentPromptKey)
  ))
  .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))[0];
```

This prevents the handoff logic from reusing a successful Job created from Prompt V1 after the target item advances to V2.

- [ ] **Step 4: Add HTTP proof for target-only image retry**

In `server/scripts/verifyHttpApi.js`, after regenerating and reconfirming the target Prompt, call `generate-suite` with:

```js
body: { regenerateSlotIds: ["suite_slot_03"], modelConfig: { provider: "mock", size: "1:1", quality: "draft" } }
```

Assert one returned Job, `requestedCount === 1`, new target Job ID, and unchanged previously captured Job IDs for the other five slots when the plan detail is reloaded.

- [ ] **Step 5: Run suite and HTTP verification**

Run: `npm run verify:prompt-suite-generation && npm run verify:http`

Expected: both commands PASS; one Prompt version change creates one new image Job only.

- [ ] **Step 6: Commit Task 5**

```bash
git add server/services/promptSuiteGenerationService.js server/services/promptOptimizationService.js server/scripts/verifyPromptSuiteGeneration.js server/scripts/verifyHttpApi.js
git commit -m "fix: bind suite image jobs to prompt versions"
```

---

### Task 6: Full Regression and Manual Workflow Verification

**Files:**
- Modify only if a failing test exposes a scoped defect in files already listed above.
- Test: all scripts referenced by `npm run verify`.

**Interfaces:**
- Consumes: the completed unified workflow.
- Produces: release evidence for mock/offline behavior; no paid Provider call in this task.

- [ ] **Step 1: Run all focused gates**

Run:

```bash
npm run verify:prompt-agent-provider
npm run verify:prompt-optimization
npm run verify:prompt-suite-generation
npm run verify:prompt-optimization-ui
npm run verify:generation-ui
npm run verify:http
```

Expected: every command exits `0`; no test silently switches from configured Provider to mock outside explicit test setup.

- [ ] **Step 2: Run the full repository verification**

Run: `npm run verify`

Expected: exit `0` with all configured verification scripts passing. Expected negative-path API logs such as `401`, `404`, and `PLAN_NOT_CONFIRMED` are acceptable only when their containing script exits `0`.

- [ ] **Step 3: Start the local app for a manual UI smoke test**

Run: `npm run dev`

Expected: local server starts without configuration or syntax errors. Use the in-app browser at the printed localhost URL.

- [ ] **Step 4: Verify the new-suite UI path**

Manually verify:

1. Homepage “AI 生成套图” and sidebar “AI 生成套图” open the same six-slot workspace.
2. The page shows slots 01–06 and a “生成六条提示词” button.
3. Changing slot 3 does not change the other five selects.
4. After mock planning, six Prompt cards appear with unique identities and versions.
5. Changing slot 3 marks only card 3 stale.
6. Regenerating card 3 updates only its Prompt/version and keeps the old result area visible.
7. Reconfirmation enables image generation.
8. Generating or retrying card 3 does not put the other five cards into a loading state.
9. Opening an old historical `requestedCount = 6` record still displays its legacy canvas without exposing that canvas as a new-create entry.

- [ ] **Step 5: Inspect persisted task evidence**

Using the task detail API or existing workspace task view, verify the new plan has:

```text
6 unique promptOptimizationItemId values
6 unique canvasSlotId values
6 Generation Job values with requestedCount=1
only suite_slot_03 gains a new Prompt version and Job after target retry
```

Expected: all four statements are true.

- [ ] **Step 6: Record the real-Provider follow-up without running it**

Report that visual compliance still requires a separately approved paid smoke test covering six differentiated roles, same-role variation, suite consistency, product fidelity, and absence of accidental 5–6-thumbnail contact sheets. Do not call the real Provider during this task.

- [ ] **Step 7: Commit any verification-only updates**

If Task 6 required no source changes, do not create an empty commit. If a scoped verification fixture or assertion changed, stage only those files and run:

```bash
git commit -m "test: verify slot-driven six-prompt workflow"
```

---

## Completion Checklist

- [ ] Both new-suite entry points use `promptOptimizationView`.
- [ ] Six ordered slot instances produce six ordered Prompt items.
- [ ] Repeated `slotType` values retain separate instance identities and distinct creative signatures.
- [ ] Single-slot type change or Prompt regeneration increments only the target Prompt version.
- [ ] Failed target regeneration preserves the old Prompt and image result.
- [ ] Confirmation is required again after a target Prompt changes.
- [ ] Every image Job uses `requestedCount = 1` and the current Prompt version.
- [ ] Single-image retry creates no unrelated Prompt or Job changes.
- [ ] `NO_SUITE_CONTACT_SHEET` remains on every final Prompt without banning intentional comparison/multi-color layouts.
- [ ] Old multi-candidate suite records remain readable in the historical canvas.
- [ ] Focused tests and `npm run verify` pass.
- [ ] Real Provider smoke test remains explicitly gated by separate user approval.
