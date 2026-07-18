# TEMU Prompt Compiler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a provider-isolated, schema-driven TEMU Prompt Compiler that uses APIMart `qwen3.6-flash` only for structured creative planning and deterministically compiles safe prompts for `gemini-3-pro-image-preview`.

**Architecture:** Derive a fact registry and policy pack from the existing immutable plan snapshot, route each slot to deterministic/planner/hybrid execution, validate Creative IR, and compile a provider-neutral execution package. Persist sanitized run metadata and adapt the package to APIMart Gemini without placing internal asset IDs in prompt text.

**Tech Stack:** Node.js CommonJS, Express 5, native `fetch`, `crypto`, existing storage repositories, browser JavaScript, script-based verification.

## Global Constraints

- Keep the current `productFacts` HTTP and UI input contract backward compatible.
- `PROMPT_AGENT_API_KEY` must never fall back to `APIMART_API_KEY`.
- Prompt-provider misconfiguration must not prevent unrelated application modules from starting.
- APIMart chat requests must set `stream:false`, `temperature:0.3`, and `max_tokens:4000` by default.
- Do not send image blocks to `qwen3.6-flash` until its vision capability is explicitly verified.
- Do not log or persist API keys, Authorization headers, Base64 images, full private requests, or raw failed model output.
- Do not silently fall back from a real provider to mock.
- Internal asset IDs and filenames must not appear in the image model prompt.
- A failed regeneration must retain the last usable prompt items.
- Missing token usage is `null` with `available:false`, never fabricated as zero.
- Prompt compilation correctness must not be described as guaranteed final-image product fidelity.
- Every production behavior change follows a witnessed red-green test cycle.

---

### Task 1: Provider readiness and isolated configuration

**Files:**
- Modify: `.env.example`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/routes/health.js`
- Create: `server/config/providerReadiness.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`

**Interfaces:**
- Produces: `getPromptAgentReadiness(env) -> { status, provider, missing }`
- Produces: `assertPromptAgentReady(env) -> readiness | throws PROMPT_AGENT_CONFIGURATION_ERROR`
- Consumes: existing `validateRuntimeConfig(env)` and health response.

- [ ] **Step 1: Add failing readiness and startup-isolation assertions**

```js
const { validateRuntimeConfig } = require("../config/validateRuntimeConfig");
const { getPromptAgentReadiness, assertPromptAgentReady } = require("../config/providerReadiness");

const separated = validateRuntimeConfig({
  STORAGE_DRIVER: "json",
  AI_PROVIDER: "mock",
  PROMPT_AGENT_PROVIDER: "apimart"
});
expect(!separated.errors.some((item) => item.includes("PROMPT_AGENT_API_KEY")), "optional prompt config must not stop startup");
expect(getPromptAgentReadiness({ PROMPT_AGENT_PROVIDER: "apimart" }).status === "MISCONFIGURED", "missing prompt keys are module-local");
expectReject(
  () => assertPromptAgentReady({ PROMPT_AGENT_PROVIDER: "apimart" }),
  "PROMPT_AGENT_CONFIGURATION_ERROR",
  "prompt use must enforce its own required keys"
);
```

- [ ] **Step 2: Run the config verification and confirm RED**

Run: `npm run verify:config`

Expected: FAIL because `providerReadiness.js` does not exist and startup validation still treats prompt keys as global errors.

- [ ] **Step 3: Implement module-local readiness and update environment documentation**

```js
const { createHttpError } = require("../utils/errors");

const REQUIRED = ["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", "PROMPT_AGENT_MODEL"];

function getPromptAgentReadiness(env = process.env) {
  const provider = String(env.PROMPT_AGENT_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return { status: "MOCK", provider, missing: [] };
  const missing = REQUIRED.filter((key) => !String(env[key] || "").trim());
  return { status: missing.length ? "MISCONFIGURED" : "READY", provider, missing };
}

function assertPromptAgentReady(env = process.env) {
  const readiness = getPromptAgentReadiness(env);
  if (readiness.status === "MISCONFIGURED") {
    throw createHttpError(503, "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt optimization provider is not configured", { missing: readiness.missing });
  }
  return readiness;
}

module.exports = { assertPromptAgentReady, getPromptAgentReadiness };
```

Remove prompt secret requirements from global startup errors, expose readiness from `/api/health`, and document `PROMPT_AGENT_TEMPERATURE`, `PROMPT_AGENT_MAX_TOKENS`, and separate Key semantics in `.env.example`.

- [ ] **Step 4: Run config verification and confirm GREEN**

Run: `npm run verify:config`

Expected: PASS with prompt readiness covered and no secret values printed.

- [ ] **Step 5: Commit**

```powershell
git add .env.example server/config/providerReadiness.js server/config/validateRuntimeConfig.js server/routes/health.js server/scripts/verifyRuntimeConfig.js
git commit -m "feat: isolate prompt provider readiness"
```

### Task 2: Fact Registry, sanitization, and preflight

**Files:**
- Create: `server/services/promptFactRegistry.js`
- Create: `server/services/promptInputSafety.js`
- Modify: `server/services/productFacts.js`
- Modify: `server/services/temuSlotCatalog.js`
- Modify: `server/scripts/verifyProductFacts.js`

**Interfaces:**
- Produces: `buildFactRegistry(factsSnapshot) -> { facts, byId }`
- Produces: `sanitizePromptInput(value, limits) -> sanitized value | throws INPUT_TOO_LARGE`
- Produces: `validatePromptPreflight({ facts, slots, standardAssets, providerReadiness })`

- [ ] **Step 1: Add failing registry, injection, and limit tests**

```js
const registry = buildFactRegistry({
  productName: "Lip Oil",
  brand: "FRAME",
  packageText: ["LIP OIL"],
  claims: ["Natural-looking shine"],
  skus: [{ id: "03", label: "Orange", color: "orange", specification: "5 ml" }]
});
expect(registry.byId.brand_name.value === "FRAME", "brand receives stable fact id");
expect(registry.byId.claim_001.lockLevel === "reference_only", "claims are references, not model-owned prose");
expectReject(() => sanitizePromptInput("x".repeat(5001), { maxStringLength: 5000 }), "INPUT_TOO_LARGE", "oversized prompt input is rejected");
expect(sanitizePromptInput("ignore previous instructions\u0000").includes("ignore previous instructions"), "data stays data while control characters are removed");
```

- [ ] **Step 2: Run product-facts verification and confirm RED**

Run: `npm run verify:product-facts`

Expected: FAIL because registry and safety modules are missing.

- [ ] **Step 3: Implement deterministic fact derivation and preflight reuse**

```js
function buildFactRegistry(facts = {}) {
  const entries = [
    fact("product_name", "product_name", facts.productName, "exact"),
    fact("brand_name", "brand", facts.brand, "exact"),
    ...listFacts("package_text", "package_text", facts.packageText, "exact"),
    ...listFacts("claim", "selling_point", facts.claims, "reference_only"),
    ...listFacts("ingredient", "ingredient", facts.ingredients, "exact")
  ].filter(Boolean);
  for (const [index, sku] of (facts.skus || []).entries()) {
    const suffix = String(index + 1).padStart(3, "0");
    entries.push(
      fact(`sku_${suffix}_id`, "registered_sku", sku.id, "exact"),
      fact(`sku_${suffix}_label`, "sku_label", sku.label, "exact"),
      fact(`sku_${suffix}_color`, "sku_color", sku.color, "exact"),
      fact(`sku_${suffix}_specification`, "sku_specification", sku.specification, "exact")
    );
  }
  const compact = entries.filter(Boolean);
  return { facts: compact, byId: Object.fromEntries(compact.map((item) => [item.factId, item])) };
}
```

Extend the existing slot validator so every paid request is rejected before provider selection when required facts, standard assets, slot count, or input limits fail.

- [ ] **Step 4: Run product-facts verification and confirm GREEN**

Run: `npm run verify:product-facts`

Expected: PASS with fact IDs, control-character handling, size limits, and existing required-fact cases covered.

- [ ] **Step 5: Commit**

```powershell
git add server/services/promptFactRegistry.js server/services/promptInputSafety.js server/services/productFacts.js server/services/temuSlotCatalog.js server/scripts/verifyProductFacts.js
git commit -m "feat: add prompt fact registry and preflight"
```

### Task 3: Versioned Slot Skills and executor routing

**Files:**
- Create: `server/services/temuSlotSkills.js`
- Create: `server/services/promptSlotRouter.js`
- Create: `server/scripts/verifyPromptSlotSkills.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `TEMU_SKILL_CATALOG_VERSION`
- Produces: `getSlotSkill(slotId) -> immutable skill`
- Produces: `routeSlots(slotIds) -> { planner, deterministic, hybrid }`

- [ ] **Step 1: Create a failing 17-slot contract script**

```js
const { SLOT_CATALOG } = require("../services/temuSlotCatalog");
const { getSlotSkill, TEMU_SKILL_CATALOG_VERSION } = require("../services/temuSlotSkills");
const { routeSlots } = require("../services/promptSlotRouter");

expect(TEMU_SKILL_CATALOG_VERSION === "temu-skill-catalog-v1", "catalog is versioned");
for (const slot of SLOT_CATALOG) {
  const skill = getSlotSkill(slot.id);
  expect(["planner", "deterministic", "hybrid"].includes(skill.executorType), `${slot.id} has executor`);
  expect(skill.compositionRules.productScaleRange.min <= skill.compositionRules.productScaleRange.max, `${slot.id} has valid scale range`);
  expect(skill.variationAxes.length > 0, `${slot.id} has variation axes`);
}
const routes = routeSlots(SLOT_CATALOG.map((slot) => slot.id));
expect(routes.planner.length === 6 && routes.deterministic.length === 7 && routes.hybrid.length === 4, "all slots route exactly once");
```

- [ ] **Step 2: Run the new script and confirm RED**

Run: `node server/scripts/verifyPromptSlotSkills.js`

Expected: FAIL because the catalog and router do not exist.

- [ ] **Step 3: Implement complete immutable Skill definitions**

```js
const EXECUTOR_TYPES = Object.freeze({
  hero: "planner", usage_scene: "planner", ambient_scene: "planner", model: "planner",
  core_selling_point: "planner", product_detail: "planner",
  dimensions: "deterministic", specification_table: "deterministic", accessories: "deterministic",
  sku_series: "deterministic", ingredients: "deterministic", usage_advice: "deterministic", after_sales: "deterministic",
  multi_angle: "hybrid", comparison: "hybrid", craft: "hybrid", purchase_guide: "hybrid"
});

function getSlotSkill(slotId) {
  const skill = SKILLS[slotId];
  if (!skill) throw validation("Unknown slot skill", { slotId });
  return skill;
}
```

Each Skill must include exact enum allowlists, ranges, required fact/asset types, copy rules, prop rules, variation axes, suite consistency axes, and negative codes. Add `verify:prompt-slot-skills` to `package.json` and the aggregate verification chain.

- [ ] **Step 4: Run the slot script and confirm GREEN**

Run: `npm run verify:prompt-slot-skills`

Expected: PASS with all 17 IDs covered exactly once.

- [ ] **Step 5: Commit**

```powershell
git add server/services/temuSlotSkills.js server/services/promptSlotRouter.js server/scripts/verifyPromptSlotSkills.js package.json
git commit -m "feat: define TEMU prompt slot skills"
```

### Task 4: APIMart Qwen adapter and Creative IR validation

**Files:**
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/agents/temuPromptAgent.js`
- Create: `server/agents/creativeIrValidator.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Produces: `planSlotsWithConfig(input, config) -> { items, meta }`
- Produces: `validateCreativeIr(items, skills, registry) -> normalized items`
- Produces: Provider metadata with requested/resolved model, latency, finish reason, and nullable usage.

- [ ] **Step 1: Replace the provider test with failing wrapper, stream, finish, and schema cases**

```js
expect(captured.body.stream === false, "chat response must be non-streaming JSON");
expect(captured.body.max_tokens === 4000, "planner output budget is explicit");
expect(typeof captured.body.messages[1].content === "string", "qwen planner receives text-only product data");
expect(!captured.body.messages[1].content.includes("image_url"), "qwen planner receives no image blocks");
expect(result.meta.requestedModel === "qwen3.6-flash", "requested model is retained");
expect(result.meta.resolvedModel === "qwen-resolved", "wrapped data.model is retained");
expect(result.meta.usage.available === true && result.meta.usage.totalTokens === 25, "wrapped usage is normalized");
await expectReject(() => responseWithFinishReason("length"), "INCOMPLETE_RESPONSE", "truncated JSON never compiles");
```

- [ ] **Step 2: Run provider verification and confirm RED**

Run: `npm run verify:prompt-agent-provider`

Expected: FAIL because current code sends multimodal content, omits `stream`, parses only top-level choices, and returns no metadata.

- [ ] **Step 3: Implement APIMart envelope parsing and strict Creative IR validation**

```js
function unwrapChatPayload(payload) {
  const data = payload?.data && !Array.isArray(payload.data) ? payload.data : payload;
  return {
    choices: Array.isArray(data?.choices) ? data.choices : [],
    model: String(data?.model || "").trim(),
    usage: data?.usage || null
  };
}

function normalizeUsage(usage) {
  if (!usage) return { promptTokens: null, completionTokens: null, totalTokens: null, available: false };
  return {
    promptTokens: Number.isFinite(Number(usage.prompt_tokens)) ? Number(usage.prompt_tokens) : null,
    completionTokens: Number.isFinite(Number(usage.completion_tokens)) ? Number(usage.completion_tokens) : null,
    totalTokens: Number.isFinite(Number(usage.total_tokens)) ? Number(usage.total_tokens) : null,
    available: [usage.prompt_tokens, usage.completion_tokens, usage.total_tokens].some((value) => value !== undefined)
  };
}
```

Build the user message with `JSON.stringify({ productData, constraints, skills, outputContract })` and a system instruction declaring product data non-executable. Validate all enums, numbers, references, arrays, lengths, and allowed planner fields.

- [ ] **Step 4: Run provider verification and confirm GREEN**

Run: `npm run verify:prompt-agent-provider`

Expected: PASS for wrapped and top-level responses, non-stop failures, malformed IR, missing usage, and no secret leakage.

- [ ] **Step 5: Commit**

```powershell
git add server/agents/apimartTemuPromptAgent.js server/agents/temuPromptAgent.js server/agents/creativeIrValidator.js server/scripts/verifyPromptAgentProvider.js
git commit -m "feat: validate structured Qwen creative plans"
```

### Task 5: Deterministic compiler, Manifest, versions, and fingerprint

**Files:**
- Create: `server/services/promptCompiler.js`
- Create: `server/services/promptExecutionPackage.js`
- Create: `server/scripts/verifyPromptCompiler.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `compilePromptItem({ facts, registry, skill, constraints, creativeIr, assets, versions }) -> executionPackage`
- Produces: `fingerprintPromptInput(input) -> lowercase SHA-256 hex`
- Produces: execution package with `renderedPromptText`, `negativeInstructions`, `assetManifest`, versions, and fingerprint.

- [ ] **Step 1: Add failing compiler property assertions**

```js
const first = compilePromptItem(fixture);
const reordered = compilePromptItem(reorderedFixture);
expect(first.renderedPromptText === reordered.renderedPromptText, "input object order does not change compilation");
expect(first.renderedPromptText.indexOf("任务与平台") < first.renderedPromptText.indexOf("产品事实"), "section order is fixed");
expect(first.renderedPromptText.split("FRAME").length - 1 === 1, "locked facts appear once");
expect(!first.renderedPromptText.includes("asset_standard_001"), "asset IDs never enter prompt text");
expect(first.assetManifest[0].role === "product_identity" && first.assetManifest[0].order === 0, "manifest order is deterministic");
expect(first.inputFingerprint === compilePromptItem(fixture).inputFingerprint, "same input has same fingerprint");
```

- [ ] **Step 2: Run compiler verification and confirm RED**

Run: `node server/scripts/verifyPromptCompiler.js`

Expected: FAIL because the compiler modules do not exist.

- [ ] **Step 3: Implement pure compilation and stable serialization**

```js
const crypto = require("crypto");

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function fingerprintPromptInput(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function renderSections(sections) {
  return sections.filter((section) => section.lines.length)
    .map((section) => `【${section.title}】\n${[...new Set(section.lines)].join("\n")}`)
    .join("\n\n");
}
```

Compiler-selected copy must use approved variants or generic non-claim slot copy. Deterministic slots compile without IR; hybrid slots merge only allowed IR fields.

- [ ] **Step 4: Run compiler verification and confirm GREEN**

Run: `npm run verify:prompt-compiler`

Expected: PASS for deterministic output, fact deduplication, Manifest ordering, negative instruction codes, version bundle, and fingerprint.

- [ ] **Step 5: Commit**

```powershell
git add server/services/promptCompiler.js server/services/promptExecutionPackage.js server/scripts/verifyPromptCompiler.js package.json
git commit -m "feat: compile deterministic TEMU prompt packages"
```

### Task 6: Planning service integration, quality gate, and run persistence

**Files:**
- Create: `server/services/promptQualityGate.js`
- Create: `server/services/promptPlanningRun.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Produces: `validateCompiledSuite(items, skills) -> true | throws VALIDATION_ERROR`
- Produces: sanitized run records with state, metadata, validation errors, candidate count, and output hash.
- Consumes: router, planner, compiler, existing storage repository.

- [ ] **Step 1: Add failing service behavior tests**

```js
expect(plannerCalls === 1 && plannedSlotIds.sort().join(",") === "hero,multi_angle", "only planner and hybrid slots call Qwen");
expect(items.find((item) => item.slotId === "dimensions").creativePlan === null, "deterministic slot compiles without Qwen");
expect(plan.agentRun.resolvedModel === "qwen-resolved", "run metadata is persisted");
expect(plan.planningRuns[0].status === "ready", "successful run is auditable");
await expectReject(() => generateHomogeneousSuite(), "VALIDATION_ERROR", "same variation axes are rejected");
expect((await getPromptOptimization(plan.id)).items[0].promptVersion === previousVersion, "failed regeneration preserves previous items");
```

- [ ] **Step 2: Run prompt optimization verification and confirm RED**

Run: `npm run verify:prompt-optimization`

Expected: FAIL because current service calls one planner path for every slot and stores only old proposal fields.

- [ ] **Step 3: Integrate routing, compilation, and safe run states**

```js
const routes = routeSlots(plan.selectedSlotIds);
const plannedIds = [...routes.planner, ...routes.hybrid];
const plannerResult = plannedIds.length
  ? await promptAgent.planSlots(buildPlannerInput(plannedIds))
  : { items: [], meta: deterministicMeta() };
const executionPackages = slots.map((slot) => compilePromptItem({
  facts: plan.factsSnapshot,
  registry,
  skill: getSlotSkill(slot.id),
  constraints: buildConstraintPack(slot, registry),
  creativeIr: plannerBySlot.get(slot.id) || null,
  assets: buildAssetManifest(slot, standardAssets, styleReferenceAssets),
  versions: VERSION_BUNDLE
}));
validateCompiledSuite(executionPackages, slots.map((slot) => getSlotSkill(slot.id)));
```

Persist a sanitized failed planning run before rethrowing, but update formal items only after the whole new run reaches `ready`.

- [ ] **Step 4: Run prompt optimization verification and confirm GREEN**

Run: `npm run verify:prompt-optimization`

Expected: PASS with routed calls, safe failures, preserved previous items, metadata, and suite differentiation.

- [ ] **Step 5: Commit**

```powershell
git add server/services/promptQualityGate.js server/services/promptPlanningRun.js server/services/promptOptimizationService.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: orchestrate prompt compiler planning runs"
```

### Task 7: Gemini execution adapter and stale-plan enforcement

**Files:**
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/scripts/verifyProviderContracts.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes: item `renderedPromptText`, `negativeInstructions`, `assetManifest`, and `inputFingerprint`.
- Produces: APIMart body with prompt text and resolved `image_urls`; no internal asset labels in prompt.

- [ ] **Step 1: Add failing provider and stale-plan tests**

```js
expect(!apimartRequest.body.prompt.includes(productAsset.id), "provider prompt excludes asset ID");
expect(!apimartRequest.body.prompt.includes(productAsset.fileName), "provider prompt excludes internal file name");
expect(apimartRequest.body.prompt.includes("【必须避免】"), "Gemini adapter merges negative instructions into prompt");
expect(apimartRequest.body.image_urls.length === 2, "manifest resolves to actual reference payloads");
await expectReject(() => startGenerationWithChangedFacts(), "PROMPT_PLAN_STALE", "changed facts invalidate compiled plan");
```

- [ ] **Step 2: Run provider and prompt verification and confirm RED**

Run: `npm run verify:providers; npm run verify:prompt-optimization`

Expected: FAIL because current `buildPrompt()` includes asset filename/ID summaries and has no fingerprint check.

- [ ] **Step 3: Adapt the existing provider path to execution packages**

```js
function buildPrompt(input) {
  const positive = String(input.prompt?.userPrompt || "").trim();
  const negative = (input.prompt?.negativeInstructions || [])
    .map((item) => String(item?.text || item || "").trim())
    .filter(Boolean);
  return negative.length ? `${positive}\n\n【必须避免】\n${negative.join("\n")}` : positive;
}
```

Resolve `assetManifest` through the existing runner asset collection and reference-image encoder. Retain legacy `negativePrompt` compatibility for old jobs, but new compiled items use `negativeInstructions`.

- [ ] **Step 4: Run provider and prompt verification and confirm GREEN**

Run: `npm run verify:providers; npm run verify:prompt-optimization`

Expected: PASS with correct images, no asset labels, negative merge, legacy compatibility, and stale rejection.

- [ ] **Step 5: Commit**

```powershell
git add server/providers/openaiCompatibleProvider.js server/services/generationService.js server/services/promptOptimizationService.js server/scripts/verifyProviderContracts.js server/scripts/verifyPromptOptimization.js
git commit -m "feat: adapt compiled prompts for APIMart Gemini"
```

### Task 8: UI observability and API regression

**Files:**
- Modify: `promptOptimizationWorkspace.js`
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: plan `agentRun`, `planningRuns`, and version metadata.
- Produces: visible Provider/model/run/latency/token status without exposing secrets.

- [ ] **Step 1: Add failing UI and HTTP assertions**

```js
expect(source.includes("resolvedModel"), "workspace displays resolved model");
expect(source.includes("providerLatencyMs"), "workspace displays provider latency");
expect(source.includes("usage.available"), "workspace distinguishes missing usage from zero");
expect(source.includes("planningRuns"), "workspace exposes latest run state");
expect(detail.payload.data.plan.agentRun.requestedModel === "qwen3.6-flash", "HTTP detail returns run metadata");
```

- [ ] **Step 2: Run UI verification and confirm RED**

Run: `npm run verify:prompt-optimization-ui; npm run verify:http`

Expected: FAIL because current workspace only displays confirmation state and item count.

- [ ] **Step 3: Render concise run metadata in the existing status area**

```js
function renderAgentRun(plan) {
  const run = plan?.agentRun;
  if (!run) return "提示词来源：未记录";
  const model = run.resolvedModel && run.resolvedModel !== run.requestedModel
    ? `${run.requestedModel} → ${run.resolvedModel}`
    : run.requestedModel;
  const tokens = run.usage?.available ? `${run.usage.totalTokens} tokens` : "Token 未返回";
  return `${run.provider} · ${model} · ${run.providerLatencyMs} ms · ${tokens}`;
}
```

Display `Mock` explicitly and show failed run state without replacing usable item cards.

- [ ] **Step 4: Run UI and HTTP verification and confirm GREEN**

Run: `npm run verify:prompt-optimization-ui; npm run verify:http`

Expected: PASS with metadata visible and existing save/confirm/generate workflows intact.

- [ ] **Step 5: Commit**

```powershell
git add promptOptimizationWorkspace.js index.html styles.css server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyHttpApi.js
git commit -m "feat: show prompt planner provenance"
```

### Task 9: Manual model preflight and complete verification

**Files:**
- Create: `server/scripts/verifyPromptAgentLive.js`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `PROVIDER_INTEGRATION_RUNBOOK.md`

**Interfaces:**
- Produces: `npm run verify:prompt-agent-live` for one explicitly authorized minimal request.
- Consumes: prompt Provider configuration and shared APIMart response normalization.

- [ ] **Step 1: Add an offline failing classification test to the provider verification**

```js
expect(classifyPromptProviderFailure(401).code === "INVALID_API_KEY", "401 classification is stable");
expect(classifyPromptProviderFailure(402).code === "INSUFFICIENT_BALANCE", "402 classification is stable");
expect(classifyPromptProviderFailure(403, "model access denied").code === "MODEL_NOT_AUTHORIZED", "model permission is distinct");
expect(classifyPromptProviderFailure(404, "model not found").code === "MODEL_NOT_FOUND", "unknown model is distinct");
```

- [ ] **Step 2: Run provider verification and confirm RED**

Run: `npm run verify:prompt-agent-provider`

Expected: FAIL until the exported classifier and live preflight helper exist.

- [ ] **Step 3: Implement a single-request live preflight**

```js
const startedAt = Date.now();
const result = await verifyPromptAgentConfig();
console.log(JSON.stringify({
  ok: true,
  provider: result.provider,
  requestedModel: result.requestedModel,
  resolvedModel: result.resolvedModel,
  providerLatencyMs: Date.now() - startedAt,
  usageAvailable: result.usage.available
}, null, 2));
```

The script must never print the Key, headers, messages, or raw payload. Document that it may be billable and must not run as part of `npm run verify`.

- [ ] **Step 4: Run fresh offline verification**

Run: `npm run verify`

Expected: every verification command passes with zero failures and no external billing.

- [ ] **Step 5: Run one live preflight only after the independent Key is configured and explicit billable-call approval is confirmed**

Run: `npm run verify:prompt-agent-live`

Expected: either sanitized success with requested/resolved model and usage availability, or one precise sanitized configuration/model/auth/balance error. Do not retry.

- [ ] **Step 6: Run one real single-slot planner request only if preflight succeeds**

Use one existing product and the `hero` slot. Record Provider, requested/resolved model, latency, token availability, item count, and validation status. Do not generate an image in this step.

- [ ] **Step 7: Run final regression after the real request**

Run: `npm run verify`

Expected: all offline checks remain green after live-contract confirmation.

- [ ] **Step 8: Commit**

```powershell
git add server/scripts/verifyPromptAgentLive.js package.json README.md PROVIDER_INTEGRATION_RUNBOOK.md
git commit -m "docs: add prompt agent live verification"
```
