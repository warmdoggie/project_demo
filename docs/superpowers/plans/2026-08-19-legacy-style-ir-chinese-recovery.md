# Legacy Style IR Chinese Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let historical Prompt plans with English image-reference Style IR automatically recover to validated Simplified Chinese before planning, while preserving approved English image copy exactly.

**Architecture:** Add one focused resolver that distinguishes language-only legacy failures from all other Style IR failures and reruns the existing style visual analyzer exactly once. Integrate it before either planning pipeline claims execution; atomically persist only a fully validated recovery after checking the plan version and style-asset set are unchanged.

**Tech Stack:** Node.js CommonJS, existing JSON/PostgreSQL repository abstraction, existing Prompt visual analyzer, script-based verification harness.

## Global Constraints

- Approved image-internal English advertising copy remains byte-for-byte unchanged.
- Artist-facing composition, camera, lighting, material, typography, motif, and excluded-reference descriptions must be Simplified Chinese.
- Do not relax `validateStyleIr()`.
- Only image-reference Style IR failures whose validation issues are all `language` may trigger recovery.
- Failed or conflicting recovery must not overwrite persisted Style IR or begin creative planning.
- No bulk database migration and no unrelated refactor.

---

### Task 1: Recover and persist historical Style IR before planning

**Files:**
- Create: `server/services/styleIrRecoveryService.js`
- Modify: `server/services/promptOptimizationService.js:1-35, 741-763, 983-1003`
- Test: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes: `validateStyleIr(value, assets)`, `promptVisualAnalyzer.analyzeStyle({ assets })`, a persisted plan snapshot, and resolved style assets.
- Produces: `resolvePlanningStyleIr({ styleIr, styleAssets, analyzeStyle }) -> Promise<{ styleIr, recovered, analyzerMeta }>`.
- Produces inside `promptOptimizationService.js`: `recoverPlanningStyleIr({ plan, styleAssets, actor }) -> Promise<{ plan, styleIr }>`; callers use the returned snapshot for later optimistic-concurrency checks.

- [ ] **Step 1: Write failing end-to-end regression cases**

Add cases to `verifyPromptOptimization.js` that create, analyze, and review an `identity_creative_v1` plan with `asset_style`, then replace its persisted image-reference Style IR descriptions with English while leaving approved English copy in `claimRegistry`.

Use this fixture:

```js
const historicalEnglishStyle = {
  sourceType: "image_reference",
  composition: { layoutFamily: "grid collage", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
  lighting: { key: "bright studio", contrast: "medium", shadow: "minimal" },
  palette: { dominant: ["soft white"], accent: [], relationship: "neutral with warm accents" },
  materials: ["plastic", "skin", "hair"],
  typography: { hierarchy: "multi-level", character: "modern sans serif" },
  graphicMotifs: ["circular callouts"],
  sourceAssetIds: ["asset_style"],
  excludedIdentity: ["reference product", "reference logo", "reference package text"]
};
```

Wrap `promptVisualAnalyzer.analyzeStyle` to count calls and return the existing mock analyzer's Chinese Style IR. Assert:

```js
expect(recoveryCalls === 1, "Historical English Style IR is re-analyzed exactly once before planning");
expect(persisted.styleIr.excludedIdentity[0] === "参考产品", "Recovered Chinese Style IR is persisted");
expect(persisted.claimRegistry.some((claim) => claim.copyCandidates?.some((copy) => copy.text === "WATERPROOF HOLD")),
  "Style recovery preserves approved English image copy exactly");
expect(db.auditLogs.some((entry) => entry.action === "prompt_optimization.style_ir_recovered" && entry.entityId === planId),
  "Successful recovery is auditable");
```

Add four companion cases before production code:

1. Valid Chinese Style IR reaches planning with zero recovery analyzer calls.
2. Invalid enum `contrast: " medium"` fails with `VALIDATION_ERROR`, makes zero recovery calls, and leaves Style IR unchanged.
3. A recovery analyzer response that remains English fails with `VALIDATION_ERROR`, leaves Style IR unchanged, and creates no Prompt items.
4. A recovery analyzer that updates the plan's `updatedAt` during its call simulates a concurrent edit; recovery fails with `PROMPT_PLAN_CHANGED` and does not overwrite that edit.

- [ ] **Step 2: Run the regression verification and confirm RED**

Run: `npm run verify:prompt-optimization`

Expected: FAIL on the historical English Style IR case with `styleIr.composition.layoutFamily must use Simplified Chinese`; no production recovery exists yet.

- [ ] **Step 3: Implement the language-only resolver**

Create `server/services/styleIrRecoveryService.js`:

```js
const { validateStyleIr } = require("../agents/visualIrValidator");
const { createHttpError } = require("../utils/errors");

function languageOnly(error) {
  const issues = error?.details?.issues;
  return error?.code === "VALIDATION_ERROR"
    && Array.isArray(issues)
    && issues.length > 0
    && issues.every((issue) => issue?.issueType === "language");
}

function sameAssetIds(styleIr, styleAssets) {
  const actual = [...new Set(styleIr.sourceAssetIds || [])].sort();
  const expected = [...new Set(styleAssets.map((asset) => asset.id))].sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

async function resolvePlanningStyleIr({ styleIr, styleAssets, analyzeStyle }) {
  try {
    return { styleIr: validateStyleIr(styleIr, styleAssets), recovered: false, analyzerMeta: null };
  } catch (error) {
    if (styleIr?.sourceType !== "image_reference" || !languageOnly(error)) throw error;
  }
  const result = await analyzeStyle({ assets: styleAssets });
  const recovered = validateStyleIr(result.data, styleAssets);
  if (!sameAssetIds(recovered, styleAssets)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Recovered Style IR must reference every supplied style asset", {
      field: "styleIr.sourceAssetIds",
      issues: [{ field: "styleIr.sourceAssetIds", issueType: "asset_mismatch" }]
    });
  }
  return { styleIr: recovered, recovered: true, analyzerMeta: result.meta || null };
}

module.exports = { resolvePlanningStyleIr };
```

Do not catch errors from the analyzer or second validation; they stay terminal and occur before persistence.

- [ ] **Step 4: Integrate atomic recovery into both planning pipelines**

In `promptOptimizationService.js`, import `resolvePlanningStyleIr`. Add `recoverPlanningStyleIr({ plan, styleAssets, actor })` that calls the resolver with `promptVisualAnalyzer.analyzeStyle`. If no recovery occurred, return the validated Style IR immediately.

For a recovered result, call `updateDatabase()`, re-run `planForAccess(current, plan.id, actor, "write")`, and compare the current plan's `updatedAt` and ordered `styleReferenceAssetIds` with the original snapshot. On a difference throw:

```js
createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while historical style recovery was running")
```

Otherwise persist `{ ...currentPlan, styleIr: resolved.styleIr, updatedAt: recoveredAt }` and append:

```js
{
  actorId: actor.id,
  action: "prompt_optimization.style_ir_recovered",
  entityType: "promptOptimizationPlan",
  entityId: plan.id,
  metadata: {
    styleAssetCount: styleAssets.length,
    provider: resolved.analyzerMeta?.provider || null,
    model: resolved.analyzerMeta?.resolvedModel || resolved.analyzerMeta?.requestedModel || null
  },
  createdAt: recoveredAt
}
```

Never put raw Style IR strings, provider responses, URLs, or asset IDs in audit metadata.

Change `compileLegacyPlanItems()` and `compileIdentityPlanItems()` from `const plan` to `let plan`. After resolving the complete style-asset list and before creating/claiming planning execution, call:

```js
const resolvedStyle = await recoverPlanningStyleIr({ plan, styleAssets: styleReferenceAssets, actor });
plan = resolvedStyle.plan;
```

For the identity path, use `resolvedStyle.styleIr` instead of direct `validateStyleIr(plan.styleIr, styleAssets)`. For the legacy path, all downstream planner/compiler inputs read returned `plan.styleIr`. Before recovery, both paths reject a style-asset count mismatch so missing assets never trigger a model call.

- [ ] **Step 5: Run focused verification and confirm GREEN**

Run:

```powershell
npm run verify:prompt-optimization
npm run verify:prompt-visual-ir
npm run verify:prompt-visual-provider
npm run verify:prompt-compiler
```

Expected: all exit 0; recovery happens exactly once for the historical case, zero times for clean/non-language cases, and approved English image copy is unchanged.

- [ ] **Step 6: Run mutation-oriented checks**

Confirm the assertions catch these realistic breaks:

- Removing `languageOnly()` makes the invalid-enum case call the analyzer.
- Persisting before second validation overwrites Style IR in the still-English case.
- Removing the `updatedAt` comparison overwrites the concurrent edit.
- Rebuilding `claimRegistry` instead of spreading the current plan changes `WATERPROOF HOLD`.

- [ ] **Step 7: Commit the implementation**

```powershell
git add -- server/services/styleIrRecoveryService.js server/services/promptOptimizationService.js server/scripts/verifyPromptOptimization.js
git commit -m "fix: recover historical English style IR"
```

---

### Task 2: Verify the complete Prompt boundary

**Files:**
- Modify only if a regression is exposed: the three Task 1 files.
- Test: existing Prompt verification scripts.

**Interfaces:**
- Consumes: Task 1 planning behavior and existing Prompt compiler localization rules.
- Produces: evidence that English remains only in approved copy/product originals while artist-facing prose stays Chinese.

- [ ] **Step 1: Run the Prompt pipeline verification set**

```powershell
npm run verify:prompt-pipeline
npm run verify:prompt-optimization-ui
npm run encoding:check
```

Expected: all commands exit 0 with no warnings or encoding failures.

- [ ] **Step 2: Inspect final diff for surgical scope**

```powershell
git diff HEAD^ --check
git diff HEAD^ --stat
git status --short
```

Expected: only the resolver, Prompt optimization service, and regression script changed in the implementation commit; unrelated pre-existing changes remain untouched.

- [ ] **Step 3: Commit a test-driven correction only if required**

If Step 1 exposes a regression, first add/tighten an assertion, confirm RED, make the smallest correction in Task 1 files, rerun to GREEN, then commit:

```powershell
git add -- server/services/styleIrRecoveryService.js server/services/promptOptimizationService.js server/scripts/verifyPromptOptimization.js
git commit -m "test: close style IR recovery regression"
```
