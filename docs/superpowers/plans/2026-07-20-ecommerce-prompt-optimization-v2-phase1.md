# Ecommerce Prompt Optimization V2 Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair the TEMU prompt-optimization information path so product/style images and user-approved selling points reliably reach a deterministic, provider-adapted final prompt.

**Architecture:** Keep Fact Registry, Slot Skill, Creative IR validation, deterministic Prompt Compiler, version bundles, fingerprints, and generation gating authoritative. Add a multimodal analysis boundary, explicit claim/copy approval, a minimal Creative IR V2 extension, capability-based model configuration, and a review gate before prompt compilation.

**Tech Stack:** Node.js CommonJS, Express 5, native `fetch`/Undici, existing JSON/PostgreSQL repository abstraction, plain browser JavaScript, existing script-based verification harness. Add no runtime dependency.

## Global Constraints

- Do not copy source, templates, or string-patch implementations from `prompt-optimizer`, DLPO, or `prompt-ab-test`.
- Product/style analyzer output is untrusted and must pass an exact schema validator.
- Image observations create candidates only; they never overwrite manually verified facts.
- Only verified claims may be referenced; only approved copy may enter the rendered image prompt.
- Final prompt text remains deterministic compiler output.
- Product assets and style assets must retain distinct roles; style references may not donate product identity, logos, package text, or claims.
- Provider configuration failures are module-local and never silently fall back to mock or another real provider.
- Existing prompt version, asset manifest, input fingerprint, stale-plan check, idempotency, audit log, and confirmation gates must remain effective.
- Phase 1 generates one Creative IR per selected slot; multi-candidate experiments and automatic IR iteration remain out of scope.
- No new runtime package is permitted.

---

## File Structure

Create these focused modules:

- `server/config/promptModelRoles.js` — resolves capability-role model settings and readiness.
- `server/services/promptBriefNormalizer.js` — separates concise user input into facts, claims, style, preserve, and forbid fields without invention.
- `server/services/promptClaimRegistry.js` — owns claim/copy state transitions and approval invariants.
- `server/services/promptAssetContent.js` — converts task-owned local/external assets into safe multimodal content blocks.
- `server/agents/visualIrValidator.js` — exact Product Visual IR and Style IR schemas.
- `server/agents/mockPromptVisualAnalyzer.js` — deterministic test analyzer.
- `server/agents/apimartPromptVisualAnalyzer.js` — APIMart/OpenAI-compatible multimodal analyzer.
- `server/agents/promptVisualAnalyzer.js` — analyzer provider selection.
- `server/agents/mockPromptCopyAgent.js` — deterministic copy candidate for tests.
- `server/agents/apimartPromptCopyAgent.js` — structured English copy candidate generation.
- `server/agents/promptCopyAgent.js` — copy provider selection.
- `server/services/promptStrategyRegistry.js` — minimal Phase 1 platform/slot/category/provider strategy records.
- `server/services/promptProviderAdapter.js` — provider-specific final prompt section ordering without fact mutation.

Modify existing orchestration, compiler, HTTP, UI, configuration, and test files listed under each task. Do not split unrelated existing files.

---

### Task 1: Capability-Based Prompt Model Configuration

**Files:**
- Create: `server/config/promptModelRoles.js`
- Modify: `server/config/providerReadiness.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: environment variables and the existing `createHttpError()` helper.
- Produces: `getPromptRoleConfig(role, env)`, `getPromptRoleReadiness(role, env)`, and `assertPromptRoleReady(role, env)`.

- [ ] **Step 1: Write failing role-configuration assertions**

Add to `server/scripts/verifyRuntimeConfig.js`:

```js
const {
  getPromptRoleConfig,
  getPromptRoleReadiness
} = require("../config/promptModelRoles");

const visual = getPromptRoleConfig("visual_analyzer", {
  PROMPT_AGENT_PROVIDER: "apimart",
  PROMPT_AGENT_BASE_URL: "https://example.com/v1",
  PROMPT_AGENT_API_KEY: "secret",
  VISUAL_ANALYZER_MODEL: "qwen3.7-plus"
});
expect(visual.model === "qwen3.7-plus", "Visual analyzer uses its role model");
expect(visual.requiresImages === true, "Visual analyzer declares image capability");

const planner = getPromptRoleConfig("creative_planner", {
  PROMPT_AGENT_PROVIDER: "apimart",
  PROMPT_AGENT_BASE_URL: "https://example.com/v1",
  PROMPT_AGENT_API_KEY: "secret",
  CREATIVE_PLANNER_MODEL: "qwen3.6-flash"
});
expect(planner.model === "qwen3.6-flash", "Planner uses its role model");

const missingVisual = getPromptRoleReadiness("visual_analyzer", {
  PROMPT_AGENT_PROVIDER: "apimart",
  PROMPT_AGENT_BASE_URL: "https://example.com/v1",
  PROMPT_AGENT_API_KEY: "secret"
});
expect(missingVisual.status === "MISCONFIGURED", "Missing role model is rejected");
expect(missingVisual.missing.includes("VISUAL_ANALYZER_MODEL"), "Readiness names the missing role key");
```

- [ ] **Step 2: Run configuration verification and confirm failure**

Run: `npm run verify:config`

Expected: FAIL with `Cannot find module '../config/promptModelRoles'`.

- [ ] **Step 3: Implement role configuration**

Create `server/config/promptModelRoles.js`:

```js
const { createHttpError } = require("../utils/errors");

const ROLE_SPECS = Object.freeze({
  visual_analyzer: Object.freeze({ modelKey: "VISUAL_ANALYZER_MODEL", requiresImages: true, structuredOutput: true }),
  creative_planner: Object.freeze({ modelKey: "CREATIVE_PLANNER_MODEL", requiresImages: false, structuredOutput: true }),
  copy_agent: Object.freeze({ modelKey: "COPY_AGENT_MODEL", requiresImages: false, structuredOutput: true }),
  patch_agent: Object.freeze({ modelKey: "PATCH_MODEL", requiresImages: false, structuredOutput: true }),
  evaluator: Object.freeze({ modelKey: "EVALUATOR_MODEL", requiresImages: true, structuredOutput: true })
});

function value(env, key) {
  return String(env?.[key] || "").trim();
}

function spec(role) {
  const resolved = ROLE_SPECS[role];
  if (!resolved) throw createHttpError(500, "CONFIGURATION_ERROR", `Unknown prompt model role: ${role}`);
  return resolved;
}

function getPromptRoleConfig(role, env = process.env) {
  const roleSpec = spec(role);
  return {
    role,
    provider: value(env, "PROMPT_AGENT_PROVIDER").toLowerCase() || "mock",
    baseUrl: value(env, "PROMPT_AGENT_BASE_URL"),
    apiKey: value(env, "PROMPT_AGENT_API_KEY"),
    model: value(env, roleSpec.modelKey),
    modelKey: roleSpec.modelKey,
    path: value(env, "PROMPT_AGENT_PATH") || "/chat/completions",
    proxyUrl: value(env, "PROMPT_AGENT_PROXY_URL") || value(env, "APIMART_PROXY_URL"),
    requiresImages: roleSpec.requiresImages,
    structuredOutput: roleSpec.structuredOutput
  };
}

function getPromptRoleReadiness(role, env = process.env) {
  const config = getPromptRoleConfig(role, env);
  if (config.provider === "mock") return { status: "MOCK", role, provider: "mock", missing: [] };
  const missing = ["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", config.modelKey]
    .filter((key) => !value(env, key));
  return { status: missing.length ? "MISCONFIGURED" : "READY", role, provider: config.provider, missing };
}

function assertPromptRoleReady(role, env = process.env) {
  const readiness = getPromptRoleReadiness(role, env);
  if (readiness.status === "MISCONFIGURED") {
    throw createHttpError(503, "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt model role is not configured", readiness);
  }
  return getPromptRoleConfig(role, env);
}

module.exports = { ROLE_SPECS, assertPromptRoleReady, getPromptRoleConfig, getPromptRoleReadiness };
```

Update `providerReadiness.js` so `getPromptAgentReadiness()` delegates to `getPromptRoleReadiness("creative_planner")`; remove the hard-coded `qwen3.6-flash` equality check.

Add to `.env.example`:

```dotenv
VISUAL_ANALYZER_MODEL=qwen3.7-plus
CREATIVE_PLANNER_MODEL=qwen3.6-flash
COPY_AGENT_MODEL=qwen3.6-flash
PATCH_MODEL=qwen3.6-flash
EVALUATOR_MODEL=qwen3.7-plus
PREVIEW_IMAGE_MODEL=gemini-3.1-flash-image
FINAL_IMAGE_MODEL=gemini-3-pro-image
```

- [ ] **Step 4: Run configuration verification**

Run: `npm run verify:config`

Expected: PASS and existing unrelated provider checks remain green.

- [ ] **Step 5: Commit**

```bash
git add server/config/promptModelRoles.js server/config/providerReadiness.js server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js .env.example package.json
git commit -m "feat: configure prompt models by capability role"
```

---

### Task 2: Brief Normalization and Claim/Copy State

**Files:**
- Create: `server/services/promptBriefNormalizer.js`
- Create: `server/services/promptClaimRegistry.js`
- Create: `server/scripts/verifyPromptBriefAndClaims.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: sanitized request data.
- Produces: `normalizePromptBrief(input)` and claim functions `createClaimRegistry(values)`, `reviewClaims(registry, input)`, `approvedCopyMap(registry)`.

- [ ] **Step 1: Create the failing domain verification**

Create `server/scripts/verifyPromptBriefAndClaims.js`:

```js
const { normalizePromptBrief } = require("../services/promptBriefNormalizer");
const { approvedCopyMap, createClaimRegistry, reviewClaims } = require("../services/promptClaimRegistry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const brief = normalizePromptBrief({
  platform: "TEMU",
  category: "cosmetics",
  appearanceText: "透明波浪瓶身",
  claims: ["水润光泽", "水润光泽"],
  visualStyle: "暖桃色、干净、高级",
  preserve: ["Logo"],
  forbid: ["额外商品"]
});
expect(brief.claimCandidates.length === 1, "Brief de-duplicates claims");
expect(brief.appearanceText === "透明波浪瓶身", "Brief preserves user appearance text");

const claims = createClaimRegistry(brief.claimCandidates);
expect(claims[0].status === "pending", "New claims start pending");

const reviewed = reviewClaims(claims, {
  verifiedClaimIds: [claims[0].claimId],
  approvedCopies: [{ claimId: claims[0].claimId, copyId: "copy_001", text: "GLASS-LIKE SHINE" }]
});
expect(reviewed[0].status === "approved", "Approved copy advances claim state");
expect(approvedCopyMap(reviewed).copy_001 === "GLASS-LIKE SHINE", "Approved copy is addressable by id");

let rejected = false;
try {
  reviewClaims(claims, { approvedCopies: [{ claimId: claims[0].claimId, copyId: "copy_bad", text: "UNVERIFIED" }] });
} catch (error) {
  rejected = error.code === "VALIDATION_ERROR";
}
expect(rejected, "Unverified claims cannot receive approved copy");
console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
```

- [ ] **Step 2: Register and run the failing verification**

Add to `package.json`:

```json
"verify:prompt-brief-claims": "node server/scripts/verifyPromptBriefAndClaims.js"
```

Run: `npm run verify:prompt-brief-claims`

Expected: FAIL because the two service modules do not exist.

- [ ] **Step 3: Implement the brief normalizer**

Create `server/services/promptBriefNormalizer.js`:

```js
const { sanitizePromptInput } = require("./promptInputSafety");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(text).filter(Boolean))];
}

function normalizePromptBrief(input = {}) {
  const safe = sanitizePromptInput(input, { maxStringLength: 2000, maxTotalLength: 20000 });
  return {
    platform: text(safe.platform) || "TEMU",
    category: text(safe.category) || "general",
    appearanceText: text(safe.appearanceText),
    claimCandidates: list(safe.claims),
    styleText: text(safe.visualStyle),
    preserve: list(safe.preserve),
    forbid: list(safe.forbid)
  };
}

module.exports = { normalizePromptBrief };
```

- [ ] **Step 4: Implement claim/copy transitions**

Create `server/services/promptClaimRegistry.js`:

```js
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function createClaimRegistry(values = []) {
  return [...new Set(values.map(clean).filter(Boolean))].map((value) => ({
    claimId: createId("claim"), value, status: "pending", source: "user_submitted", copyCandidates: []
  }));
}

function reviewClaims(registry = [], input = {}) {
  const verified = new Set(input.verifiedClaimIds || []);
  const copies = input.approvedCopies || [];
  return registry.map((claim) => {
    const selected = copies.filter((copy) => copy.claimId === claim.claimId);
    if (selected.length && !verified.has(claim.claimId)) fail("Approved copy requires a verified claim", { claimId: claim.claimId });
    if (selected.some((copy) => !clean(copy.copyId) || !clean(copy.text) || /[^\x00-\x7F]/.test(copy.text))) {
      fail("Approved copy requires an id and English-only text", { claimId: claim.claimId });
    }
    if (!verified.has(claim.claimId)) return { ...claim, status: "pending", copyCandidates: [] };
    const copyCandidates = selected.map((copy) => ({ copyId: clean(copy.copyId), text: clean(copy.text), status: "approved" }));
    return { ...claim, status: copyCandidates.length ? "approved" : "verified", source: "user_verified", copyCandidates };
  });
}

function approvedCopyMap(registry = []) {
  return Object.fromEntries(registry.flatMap((claim) => claim.copyCandidates || [])
    .filter((copy) => copy.status === "approved").map((copy) => [copy.copyId, copy.text]));
}

module.exports = { approvedCopyMap, createClaimRegistry, reviewClaims };
```

- [ ] **Step 5: Run verification and commit**

Run: `npm run verify:prompt-brief-claims`

Expected: `{ "ok": true, "cases": 7 }`.

```bash
git add server/services/promptBriefNormalizer.js server/services/promptClaimRegistry.js server/scripts/verifyPromptBriefAndClaims.js package.json
git commit -m "feat: add prompt brief and claim approval domain"
```

---

### Task 3: Product Visual IR and Style IR Schemas

**Files:**
- Create: `server/agents/visualIrValidator.js`
- Create: `server/agents/mockPromptVisualAnalyzer.js`
- Create: `server/scripts/verifyPromptVisualIr.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: untrusted analyzer JSON and role `product_identity` or `style_reference`.
- Produces: `validateProductVisualIr(value, assets)` and `validateStyleIr(value, assets)`.

- [ ] **Step 1: Write schema failure/pass cases**

Create `server/scripts/verifyPromptVisualIr.js` with valid Product Visual IR and Style IR fixtures containing `assetId`, normalized evidence region, confidence, `excludedIdentity`, and `sourceAssetIds`. Assert unknown fields, confidence outside `0..1`, unknown asset IDs, missing `excludedIdentity`, and a style identity anchor are rejected with `VALIDATION_ERROR`.

Use this exact valid fixture shape:

```js
const product = {
  productCount: 1,
  geometry: { containerShape: "wave bottle", capShape: "cylinder", proportions: "tall compact" },
  materials: ["clear glass"],
  colors: [{ role: "liquid", value: "rose pink", confidence: 0.92 }],
  identityAnchors: [{
    type: "package_text", value: "FRAME", assetId: "asset_product",
    evidenceRegion: [0.31, 0.42, 0.66, 0.71], confidence: 0.98
  }],
  uncertainties: []
};
const style = {
  sourceType: "image_reference",
  composition: { layoutFamily: "compact asymmetric hero", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
  lighting: { key: "large soft source upper left", contrast: "medium-low", shadow: "soft grounded" },
  palette: { dominant: ["warm peach", "cream"], accent: ["rose pink"], relationship: "analogous warm" },
  materials: ["translucent acrylic"],
  typography: { hierarchy: "single headline", character: "modern sans serif" },
  graphicMotifs: ["soft curved highlight"],
  sourceAssetIds: ["asset_style"],
  excludedIdentity: ["reference product", "reference logo", "reference package text"]
};
```

- [ ] **Step 2: Run and confirm failure**

Run: `node server/scripts/verifyPromptVisualIr.js`

Expected: FAIL with missing `visualIrValidator`.

- [ ] **Step 3: Implement exact validators**

Create `server/agents/visualIrValidator.js` with small helpers `object`, `exactKeys`, `text`, `textList`, `confidence`, `assetIds`, and `region`. Export only the two public validators. Use exact top-level keys from the fixtures above; reject additional keys. Require Style IR `sourceType` to be exactly `image_reference` or `user_text`; require non-empty `sourceAssetIds` for `image_reference` and an empty list for `user_text`. Enforce:

```js
function region(value, field) {
  if (!Array.isArray(value) || value.length !== 4 || value.some((item) => !Number.isFinite(item) || item < 0 || item > 1)) {
    fail(`${field} must contain four normalized coordinates`, { field });
  }
  return value;
}

function confidence(value, field) {
  if (!Number.isFinite(value) || value < 0 || value > 1) fail(`${field} must be between 0 and 1`, { field });
  return value;
}
```

`validateStyleIr` must reject any top-level `identityAnchors`, `claims`, `logo`, or `packageText` field through exact-key validation.

- [ ] **Step 4: Add deterministic mock analyzer**

Create `server/agents/mockPromptVisualAnalyzer.js`:

```js
async function analyzeProduct({ assets }) {
  return {
    data: {
      productCount: 1,
      geometry: { containerShape: "reference-defined", capShape: "reference-defined", proportions: "reference-defined" },
      materials: ["reference-defined"], colors: [], identityAnchors: [], uncertainties: []
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 },
    sourceAssetIds: assets.map((asset) => asset.id)
  };
}

async function analyzeStyle({ assets }) {
  return {
    data: {
      sourceType: "image_reference",
      composition: { layoutFamily: "clean commercial", visualDensity: "low", negativeSpace: "top_left" },
      camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
      lighting: { key: "soft upper left", contrast: "medium", shadow: "soft grounded" },
      palette: { dominant: ["soft white"], accent: [], relationship: "neutral" },
      materials: [], typography: { hierarchy: "single headline", character: "modern sans serif" },
      graphicMotifs: [], sourceAssetIds: assets.map((asset) => asset.id),
      excludedIdentity: ["reference product", "reference logo", "reference package text"]
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 }
  };
}

module.exports = { analyzeProduct, analyzeStyle };
```

- [ ] **Step 5: Run verification and commit**

Run: `node server/scripts/verifyPromptVisualIr.js`

Expected: all declared schema cases PASS.

```bash
git add server/agents/visualIrValidator.js server/agents/mockPromptVisualAnalyzer.js server/scripts/verifyPromptVisualIr.js package.json
git commit -m "feat: define product and style visual IR"
```

---

### Task 4: Safe Multimodal APIMart Analyzer

**Files:**
- Create: `server/services/promptAssetContent.js`
- Create: `server/agents/apimartPromptVisualAnalyzer.js`
- Create: `server/agents/promptVisualAnalyzer.js`
- Create: `server/scripts/verifyPromptVisualAnalyzerProvider.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: task-owned asset records, role config from Task 1, validators from Task 3.
- Produces: `analyzeProduct(input)` and `analyzeStyle(input)` returning `{ data, meta }`.

- [ ] **Step 1: Write a provider contract test that captures the HTTP body**

Create `server/scripts/verifyPromptVisualAnalyzerProvider.js`. Use temporary `uploadsDir`, write a 4-byte PNG fixture, and assert:

```js
expect(Array.isArray(captured.body.messages[1].content), "Visual request uses multimodal content blocks");
expect(captured.body.messages[1].content[0].type === "text", "Text instruction is first");
expect(captured.body.messages[1].content[1].type === "image_url", "Product image is included");
expect(captured.body.messages[1].content[1].image_url.url.startsWith("data:image/png;base64,"), "Local image is encoded safely");
expect(captured.body.messages[0].content.includes("observations are candidates"), "System policy prevents automatic facts");
expect(!captured.body.messages[0].content.includes("style reference may define product identity"), "Style cannot donate identity");
```

Also assert `/uploads/../secret` is rejected and external `https://` URLs remain URLs rather than being downloaded by this service.

- [ ] **Step 2: Run and confirm failure**

Run: `node server/scripts/verifyPromptVisualAnalyzerProvider.js`

Expected: FAIL because the analyzer modules do not exist.

- [ ] **Step 3: Implement asset content conversion**

Create `server/services/promptAssetContent.js`:

```js
const fs = require("fs/promises");
const path = require("path");
const { uploadsDir } = require("../config/storagePaths");
const { createHttpError } = require("../utils/errors");

async function assetImageBlock(asset) {
  const url = String(asset?.url || "").trim();
  if (/^https:\/\//i.test(url)) return { type: "image_url", image_url: { url, detail: "high" } };
  if (!url.startsWith("/uploads/") || path.basename(url) !== url.slice("/uploads/".length)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Prompt analyzer asset URL is not supported", { assetId: asset?.id });
  }
  const bytes = await fs.readFile(path.join(uploadsDir, path.basename(url)));
  const mimeType = String(asset.mimeType || "image/png");
  return { type: "image_url", image_url: { url: `data:${mimeType};base64,${bytes.toString("base64")}`, detail: "high" } };
}

module.exports = { assetImageBlock };
```

- [ ] **Step 4: Implement APIMart analyzer and provider selector**

`apimartPromptVisualAnalyzer.js` must construct one system message and one user message whose `content` is `[textBlock, ...imageBlocks]`, set `response_format: { type: "json_object" }`, `stream: false`, and use non-thinking structured output. Product and style calls use separate system policies and schemas.

The product system policy must contain:

```text
Return JSON observations only. Image observations are candidates, not verified product facts. Never invent claims, dimensions, certifications, ingredients, accessories, package text, or SKU values. Every identity anchor must cite one supplied product asset id and normalized evidence coordinates.
```

The style system policy must contain:

```text
Return JSON style observations only. Extract transferable composition, camera, lighting, palette, material rendering, typography, visual density, and graphic motifs. Never copy or describe the reference product identity, logo, package text, claims, people identity, or brand. Include excludedIdentity and every supplied style asset id.
```

`promptVisualAnalyzer.js` selects mock or APIMart from `PROMPT_AGENT_PROVIDER`; APIMart calls `assertPromptRoleReady("visual_analyzer")`. Do not fall back after a real-provider error.

- [ ] **Step 5: Verify and commit**

Run:

```bash
node server/scripts/verifyPromptVisualAnalyzerProvider.js
npm run verify:prompt-agent-provider
npm run encoding:check
```

Expected: all PASS; the existing planner provider test remains text-only while the new analyzer test proves image blocks are present.

```bash
git add server/services/promptAssetContent.js server/agents/apimartPromptVisualAnalyzer.js server/agents/promptVisualAnalyzer.js server/scripts/verifyPromptVisualAnalyzerProvider.js package.json
git commit -m "feat: analyze prompt assets with multimodal models"
```

---

### Task 5: Approved Copy Candidate Agent

**Files:**
- Create: `server/agents/mockPromptCopyAgent.js`
- Create: `server/agents/apimartPromptCopyAgent.js`
- Create: `server/agents/promptCopyAgent.js`
- Create: `server/scripts/verifyPromptCopyAgent.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: pending claims and slot copy constraints.
- Produces: `suggestCopies({ claims, slots }) -> { items, meta }`; suggestions never become approved automatically.

- [ ] **Step 1: Write the failing copy-agent contract**

The test must assert one suggestion per claim, English-only text, maximum 8 words, stable `claimId`, no added digits/comparatives/medical terms, and strict JSON. It must reject a response containing `"clinically proven"` when that phrase does not appear in the source claim.

Use this response contract:

```json
{
  "items": [
    {
      "claimId": "claim_001",
      "copyId": "copy_claim_001_01",
      "text": "GLASS-LIKE SHINE"
    }
  ]
}
```

- [ ] **Step 2: Run and confirm failure**

Run: `node server/scripts/verifyPromptCopyAgent.js`

Expected: FAIL because copy-agent modules do not exist.

- [ ] **Step 3: Implement the copy agent**

The APIMart system instruction must state:

```text
Return strict JSON only. Produce one short English visual headline candidate per supplied claim. Do not add facts, numbers, durations, comparisons, certifications, medical language, or performance intensity absent from the exact source claim. Suggestions remain unapproved until the user explicitly approves them.
```

Validate exact keys, ASCII-only copy, `1..8` whitespace-separated words, and claim IDs from input. The mock implementation returns `DISCOVER THE DETAILS` for each input claim so tests do not imply real claim translation.

- [ ] **Step 4: Verify and commit**

Run: `node server/scripts/verifyPromptCopyAgent.js`

Expected: all contract and rejection cases PASS.

```bash
git add server/agents/mockPromptCopyAgent.js server/agents/apimartPromptCopyAgent.js server/agents/promptCopyAgent.js server/scripts/verifyPromptCopyAgent.js package.json
git commit -m "feat: suggest reviewable advertising copy"
```

---

### Task 6: Minimal Creative IR V2, Strategy, and Provider-Aware Compilation

**Files:**
- Create: `server/services/promptStrategyRegistry.js`
- Create: `server/services/promptProviderAdapter.js`
- Modify: `server/agents/creativeIrValidator.js`
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/agents/mockTemuPromptAgent.js`
- Modify: `server/services/promptCompiler.js`
- Modify: `server/services/promptExecutionPackage.js`
- Modify: `server/scripts/verifyPromptCompiler.js`
- Modify: `server/scripts/verifyPromptSlotSkills.js`

**Interfaces:**
- Consumes: approved copy map, Product Visual IR, Style IR, slot skill, provider id.
- Produces: validated Creative IR V2 and a deterministic execution package with provider-adapted prompt text.

- [ ] **Step 1: Extend failing compiler assertions**

Add a compiler case whose inputs include:

```js
const constraints = {
  platform: "TEMU",
  category: "cosmetics",
  generationProvider: "apimart-gemini",
  approvedCopy: { copy_001: "GLASS-LIKE SHINE" },
  claimRegistry: [{ claimId: "claim_001", value: "high shine finish", status: "approved", source: "user_verified" }],
  productVisualIr: productVisualFixture,
  styleIr: styleFixture
};
const creativeIr = {
  ...existingCreativeIr,
  strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
  productPresentation: { grouping: "compact", occlusion: "none", contactSurface: "acrylic pedestal" },
  artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["soft curved highlight"] },
  referenceControl: { productIdentityAssetIds: ["asset_standard_001"], styleAssetIds: ["asset_style_001"] },
  copy: { approvedCopyId: "copy_001", zone: "top_left", alignment: "left", factRefs: [], claimRefs: ["claim_001"] }
};
```

Assert the rendered prompt contains `GLASS-LIKE SHINE`, `warm peach`, `product identity reference`, and `style reference`; does not contain any unapproved claim; and changes `inputFingerprint` when Style IR changes.

- [ ] **Step 2: Run compiler verification and confirm failure**

Run: `npm run verify:prompt-compiler`

Expected: FAIL because V2 keys are rejected or ignored.

- [ ] **Step 3: Implement the Phase 1 strategy registry**

Create `server/services/promptStrategyRegistry.js`:

```js
const { createHttpError } = require("../utils/errors");

const STRATEGIES = Object.freeze({
  "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1": Object.freeze({
    platform: "TEMU", slotId: "hero", category: "cosmetics", intent: "safe_commercial",
    generationProvider: "apimart-gemini", visualDensity: "low",
    allowedPatchPaths: ["/composition", "/camera", "/lighting", "/background", "/artDirection", "/productPresentation"]
  })
});

function getPromptStrategy(strategyId) {
  const strategy = STRATEGIES[strategyId];
  if (!strategy) throw createHttpError(400, "VALIDATION_ERROR", "Unknown prompt strategy", { strategyId });
  return strategy;
}

function defaultPromptStrategy({ platform, slotId, generationProvider }) {
  return Object.freeze({
    strategyId: `${platform.toLowerCase()}.${slotId}.general.default.${generationProvider}.v1`,
    platform, slotId, category: "general", intent: "default", generationProvider,
    visualDensity: "slot_defined",
    allowedPatchPaths: ["/composition", "/camera", "/lighting", "/background", "/artDirection", "/productPresentation"]
  });
}

function resolvePromptStrategy(input) {
  const match = Object.entries(STRATEGIES).find(([, item]) => item.platform === input.platform
    && item.slotId === input.slotId && item.category === input.category
    && item.generationProvider === input.generationProvider);
  return match ? { strategyId: match[0], ...match[1] } : defaultPromptStrategy(input);
}

module.exports = { STRATEGIES, defaultPromptStrategy, getPromptStrategy, resolvePromptStrategy };
```

For slots/categories without a specialized record, `resolvePromptStrategy()` preserves current Slot Skill behavior and returns the concrete default strategy object shown above; both its `strategyId` and resolved fields must be passed to the planner.

- [ ] **Step 4: Extend Creative IR schema and planner contract**

Add exact V2 keys `strategyId`, `productPresentation`, `artDirection`, and `referenceControl`. Extend `copy` with `claimRefs`. Validate all asset IDs against the supplied manifests and all claim/copy IDs against supplied registries. Keep existing unknown-key rejection.

Update planner system policy to say it consumes trusted registries and analyzer observations but cannot emit final prompts. Include Product Visual IR and Style IR as separate named objects in planner input.

- [ ] **Step 5: Implement provider adapter and compiler sections**

Create `server/services/promptProviderAdapter.js`:

```js
function adaptPromptSections(provider, sections) {
  if (provider === "apimart-gemini") {
    return [sections.task, sections.productFacts, sections.productIdentity, sections.composition,
      sections.styleReference, sections.atmosphere, sections.copy, sections.consistency]
      .filter(Boolean).join("\n\n");
  }
  return Object.values(sections).filter(Boolean).join("\n\n");
}

module.exports = { adaptPromptSections };
```

Compiler rules:

- render exact facts once;
- render approved copy by `approvedCopyId`;
- render verified claim values only when referenced and only in a non-advertising `approved selling point` section;
- render Product Visual IR as identity evidence, not invented facts;
- render Style IR under a separate style-reference section;
- explicitly forbid copying style-reference product identity;
- include IR/schema/provider-adapter versions in the execution package fingerprint.

- [ ] **Step 6: Verify and commit**

Run:

```bash
npm run verify:prompt-slot-skills
npm run verify:prompt-compiler
npm run verify:prompt-agent-provider
```

Expected: all PASS, including old deterministic slots.

```bash
git add server/services/promptStrategyRegistry.js server/services/promptProviderAdapter.js server/agents/creativeIrValidator.js server/agents/apimartTemuPromptAgent.js server/agents/mockTemuPromptAgent.js server/services/promptCompiler.js server/services/promptExecutionPackage.js server/scripts/verifyPromptCompiler.js server/scripts/verifyPromptSlotSkills.js
git commit -m "feat: compile approved visual prompt context"
```

---

### Task 7: Analysis and Review Orchestration

**Files:**
- Modify: `server/services/promptOptimizationService.js`
- Modify: `server/routes/promptOptimizations.js`
- Modify: `server/services/promptPlanningRun.js`
- Modify: `server/scripts/verifyPromptOptimization.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: normalized brief, visual analyzer, copy agent, claim review request.
- Produces: plan states `draft -> analyzed -> reviewed -> planned -> confirmed` and HTTP endpoints for analysis/review.

- [ ] **Step 1: Add failing lifecycle tests**

Update `verifyPromptOptimization.js` to assert:

```js
expect(created.plan.status === "draft", "New plan starts draft");
const analyzed = await analyzePromptOptimization(created.plan.id, "designer_1");
expect(analyzed.plan.status === "analyzed", "Visual analysis requires review");
expect(analyzed.plan.productVisualIr && analyzed.plan.styleIr, "Analysis persists both IRs");
expect(analyzed.plan.claimRegistry.every((claim) => claim.status === "pending"), "Claims remain pending");

await expectReject(() => generatePlanItems(created.plan.id, "designer_1"), "PLAN_NOT_REVIEWED", "Planning is blocked before review");

const reviewed = await reviewPromptOptimization(created.plan.id, {
  verifiedClaimIds: [analyzed.plan.claimRegistry[0].claimId],
  approvedCopies: [{ claimId: analyzed.plan.claimRegistry[0].claimId, copyId: "copy_001", text: "HIGH SHINE FINISH" }]
}, "designer_1");
expect(reviewed.plan.status === "reviewed", "Approved facts unlock planning");

const planned = await generatePlanItems(created.plan.id, "designer_1");
expect(planned.items.find((item) => item.slotId === "core_selling_point").renderedPromptText.includes("HIGH SHINE FINISH"), "Approved copy reaches compiler");
```

Assert failed analysis preserves the previous usable analysis and records a sanitized stage `visual_analysis` run.

- [ ] **Step 2: Run and confirm lifecycle failure**

Run: `npm run verify:prompt-optimization`

Expected: FAIL because analyze/review functions and states do not exist.

- [ ] **Step 3: Implement plan creation, analysis, and review**

`createPromptOptimization()` stores:

```js
brief: normalizePromptBrief(safeInput),
claimRegistry: createClaimRegistry(safeInput.productFacts?.claims || []),
productVisualIr: null,
styleIr: null,
analysisRun: null,
status: "draft"
```

`analyzePromptOptimization(planId)`:

1. resolves task-owned standard/style assets;
2. calls product analyzer for standard assets;
3. calls the style analyzer only when style assets exist; otherwise creates a deterministic text-only Style IR with `sourceType: "user_text"`, `sourceAssetIds: []`, `styleText` mapped to `composition.layoutFamily`, neutral defaults for other fields, and the same non-empty `excludedIdentity` deny-list, without claiming image evidence;
4. validates and stores both IRs and analyzer provenance; image-derived Style IR uses `sourceType: "image_reference"`;
5. calls `suggestCopies()` and attaches suggestions to matching pending claim records without approving them;
6. writes audit action `prompt_optimization.analyzed`;
7. returns plan status `analyzed`.

`reviewPromptOptimization(planId, input)` uses `reviewClaims()`, records reviewer and timestamp, and sets status `reviewed`. `generatePlanItems()` rejects any plan outside `reviewed` or `planned`, and passes approved copy, Product Visual IR, Style IR, strategy, and registries into planner/compiler. Export `analyzePromptOptimization` and `reviewPromptOptimization` from `promptOptimizationService.js` alongside the existing public lifecycle functions.

- [ ] **Step 4: Add HTTP endpoints**

Add:

```js
router.post("/prompt-optimizations/:id/analyze", requireRole(writeRoles), async (req, res, next) => {
  try { sendSuccess(res, await promptOptimizationService.analyzePromptOptimization(req.params.id, req.currentUser?.id)); }
  catch (error) { next(error); }
});

router.patch("/prompt-optimizations/:id/review", requireRole(writeRoles), async (req, res, next) => {
  try { sendSuccess(res, await promptOptimizationService.reviewPromptOptimization(req.params.id, req.body, req.currentUser?.id)); }
  catch (error) { next(error); }
});
```

HTTP verification must create → analyze → review → generate; an early generate returns `409 PLAN_NOT_REVIEWED`.

- [ ] **Step 5: Run service and HTTP verification**

Run:

```bash
npm run verify:prompt-optimization
npm run verify:http
```

Expected: both PASS and existing prompt confirmation/generation behavior remains intact after review.

- [ ] **Step 6: Commit**

```bash
git add server/services/promptOptimizationService.js server/routes/promptOptimizations.js server/services/promptPlanningRun.js server/scripts/verifyPromptOptimization.js server/scripts/verifyHttpApi.js
git commit -m "feat: require visual and claim review before prompt planning"
```

---

### Task 8: Prompt Review UI

**Files:**
- Modify: `index.html`
- Modify: `promptOptimizationWorkspace.js`
- Modify: `styles.css`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: analyzed plan with Product Visual IR, Style IR, pending claims, and copy suggestions.
- Produces: explicit user review payload and only then triggers prompt generation.

- [ ] **Step 1: Add failing UI source assertions**

Add assertions for these required DOM/API markers:

```js
expect(html.includes('id="temuAnalysisReview"'), "Analysis review region exists");
expect(html.includes('id="temuProductObservations"'), "Product observations are visible");
expect(html.includes('id="temuStyleObservations"'), "Style observations are visible");
expect(workspace.includes("renderPromptAnalysisReview"), "Workspace renders analysis review");
expect(workspace.includes("collectClaimReview"), "Workspace collects explicit claim approval");
expect(workspace.includes("/analyze"), "Workspace calls analysis endpoint");
expect(workspace.includes("/review"), "Workspace calls review endpoint");
```

- [ ] **Step 2: Run and confirm failure**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL on missing review markers.

- [ ] **Step 3: Add the review region**

Add an initially hidden section after the input form:

```html
<section id="temuAnalysisReview" class="temu-analysis-review" hidden>
  <header><div><small>AI ANALYSIS</small><h3>确认商品观察与卖点文案</h3></div><span id="temuAnalysisState">待确认</span></header>
  <div class="temu-analysis-columns">
    <article><h4>商品观察</h4><div id="temuProductObservations"></div></article>
    <article><h4>风格观察</h4><div id="temuStyleObservations"></div></article>
  </div>
  <div id="temuClaimReview"></div>
  <button type="button" class="primary-button" id="temuApproveAnalysis">确认并生成 Prompt</button>
</section>
```

- [ ] **Step 4: Split create/analyze/review/plan actions in the workspace**

Replace the current immediate `create -> generate` sequence with:

```js
const analyzed = await apiRequest(`/api/prompt-optimizations/${created.plan.id}/analyze`, { method: "POST", body: {} });
state.plan = analyzed.plan;
renderPromptAnalysisReview(analyzed.plan);
document.querySelector("#temuAnalysisReview").hidden = false;
```

`collectClaimReview()` must require an explicit checkbox for each verified claim and one selected/edited English copy before allowing a selling-point slot. It returns:

```js
{
  verifiedClaimIds: [...],
  approvedCopies: [{ claimId, copyId, text }]
}
```

The approval button calls `/review`, then calls `/generate`. Product/style observations are escaped text; low-confidence identity anchors display `需人工核对`. Do not expose internal asset filenames or raw base64.

- [ ] **Step 5: Verify UI and full prompt workflow**

Run:

```bash
npm run verify:prompt-optimization-ui
npm run verify:http
npm run encoding:check
```

Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add index.html promptOptimizationWorkspace.js styles.css server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: review visual facts and claims before planning"
```

---

### Task 9: Image Model Health and Golden-Set Harness

**Files:**
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/routes/health.js`
- Modify: `server/providers/geminiProvider.js`
- Create: `server/scripts/verifyPromptGoldenSet.js`
- Create: `server/fixtures/prompt-golden-set.json`
- Create: `docs/quality/prompt-golden-set-protocol.md`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: role readiness, compiled packages, six deterministic fixture briefs.
- Produces: health output for model roles and a repeatable offline Golden Set contract runner.

- [ ] **Step 1: Write failing health and Golden Set assertions**

Configuration tests must reject preview defaults:

```js
const retired = validateRuntimeConfig({
  STORAGE_DRIVER: "json",
  AI_PROVIDER: "gemini",
  GEMINI_API_KEY: "secret",
  GEMINI_IMAGE_MODEL: "gemini-3-pro-image-preview"
});
expect(retired.errors.some((item) => item.includes("retired preview image model")), "Retired preview is blocked");
```

The Golden Set fixture file contains six non-branded synthetic briefs covering hero, selling point, detail, usage, single-SKU, and multi-SKU. Each fixture includes expected required facts, forbidden text, expected asset roles, and expected approved copy.

The runner compiles each fixture with mock analyzers and asserts:

- every required fact appears exactly once;
- forbidden/unapproved text never appears;
- approved copy appears when supplied;
- product/style asset roles remain distinct;
- all fingerprints are valid SHA-256;
- recompilation is byte-identical.

- [ ] **Step 2: Run and confirm failure**

Run:

```bash
npm run verify:config
node server/scripts/verifyPromptGoldenSet.js
```

Expected: configuration does not yet reject preview names and the Golden Set runner is missing.

- [ ] **Step 3: Add model health checks and GA defaults**

Set direct Gemini fallback to `gemini-3.1-flash-image`; prefer `FINAL_IMAGE_MODEL` when the caller requests final quality and `PREVIEW_IMAGE_MODEL` for draft/preview. Add a retired-model set:

```js
const RETIRED_IMAGE_MODELS = new Set([
  "gemini-3-pro-image-preview",
  "gemini-3.1-flash-image-preview"
]);
```

Expose readiness in `/api/health` as role names and statuses only; never include API keys, base URLs containing credentials, or proxy URLs.

- [ ] **Step 4: Implement the deterministic Golden Set runner and protocol**

The protocol document defines the production dataset extension to 30–50 real cases, blind review, fixed generation model/parameters, 2–3 repeats, hard/soft/engineering metrics, and promotion rule: hard metrics may not regress before human preference and cost are considered.

The script prints:

```json
{
  "ok": true,
  "fixtures": 6,
  "checks": {
    "factCoverage": 1,
    "unauthorizedClaimRate": 0,
    "deterministicRecompileRate": 1
  }
}
```

- [ ] **Step 5: Add the new verifications to the aggregate suite**

Add to `package.json`:

```json
"verify:prompt-visual-ir": "node server/scripts/verifyPromptVisualIr.js",
"verify:prompt-visual-provider": "node server/scripts/verifyPromptVisualAnalyzerProvider.js",
"verify:prompt-copy-agent": "node server/scripts/verifyPromptCopyAgent.js",
"verify:prompt-golden-set": "node server/scripts/verifyPromptGoldenSet.js"
```

Insert all new checks into `npm run verify` before prompt optimization HTTP/UI checks.

- [ ] **Step 6: Run complete verification**

Run: `npm run verify`

Expected: exit code 0; all existing and new verification scripts PASS.

- [ ] **Step 7: Commit**

```bash
git add server/config/validateRuntimeConfig.js server/routes/health.js server/providers/geminiProvider.js server/scripts/verifyRuntimeConfig.js server/scripts/verifyPromptGoldenSet.js server/fixtures/prompt-golden-set.json docs/quality/prompt-golden-set-protocol.md package.json
git commit -m "test: gate prompt v2 with model health and golden set"
```

---

## Final Phase 1 Verification

- [ ] Run `npm run verify` and retain the complete passing output.
- [ ] Run `git diff --check HEAD~9..HEAD` and confirm no whitespace errors.
- [ ] Inspect `git status --short`; only pre-existing unrelated user files may remain.
- [ ] Manually execute one mock workflow: create → analyze → review claim/copy → plan → confirm → generate.
- [ ] If real APIMart credentials are available, run one isolated paid visual-analyzer smoke test with one non-sensitive product image; do not run it automatically or reuse image-generation credentials.
- [ ] Compare `qwen3.7-plus` and `qwen3.6-flash` on the same real Golden Set subset only after the deterministic and mock suites pass.
- [ ] Produce a Phase 1 report containing schema success, fact coverage, unauthorized claim rate, provider/model resolution, P50/P95 analyzer latency, and cost; do not claim model superiority from fewer than the agreed repeated cases.

## Deferred Plans

- Phase 2: multi-candidate strategy experiments, preview generation, pairwise review UI, experiment persistence, and winner selection.
- Phase 3: multidimensional image evaluation, IR PatchSet generation/application, stop/review/continue signals, and bounded iteration.
- Phase 4: curated style retrieval and offline prompt-strategy optimization after sufficient real preference data exists.
