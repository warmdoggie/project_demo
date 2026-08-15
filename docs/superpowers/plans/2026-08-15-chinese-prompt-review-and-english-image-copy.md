# Chinese Prompt Review and English Image Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every system-generated suite Prompt readable in Simplified Chinese for artist review while preserving exact English image copy and rejecting generated images with Chinese or unapproved added text.

**Architecture:** Keep `chinesePrompt` as the single editable review/execution Prompt and `englishAdCopy` as the separate exact image-copy lock. Tighten model contracts so generated prose is Chinese, render every controlled Creative IR token through one deterministic localization module, attach a non-executing Chinese copy meaning to each prompt item, and extend the existing fidelity gate with an unapproved-text check.

**Tech Stack:** Node.js 22 CommonJS, existing OpenAI-compatible prompt contracts, deterministic Prompt compiler, browser-native JavaScript UI, custom Node verification scripts.

## Global Constraints

- Do not create a second editable or executable Prompt representation.
- Brand names, SKU values, color numbers, original package text, specification values, units, and the identifiers `Logo`, `SKU`, and `TEMU` may remain in their original form.
- Newly added image advertising copy must remain English-only and must exactly match `englishAdCopy`.
- Chinese copy meanings are review-only and must never enter the generation Prompt.
- A generated language-contract failure gets at most one existing contract-repair attempt; a second failure must preserve the prior Prompt version.
- The hard language gate applies to newly system-generated Prompts, not later manual artist edits.
- Do not add a page-load translation request or a new runtime dependency.
- Preserve slot isolation, Prompt versioning, single-image regeneration, suite generation, storage, and workspace lifecycle behavior.

## File Structure

- Create `server/services/promptReviewLocalization.js`: own Chinese labels, generated-Chinese assertions, allowed-original handling, final review-Prompt leakage checks, and default copy meanings.
- Modify `server/agents/creativeIrValidator.js`: apply the generated-Chinese contract to free Creative IR prose while leaving codes, IDs, and approved English copy untouched.
- Modify `server/agents/openaiCompatibleTemuPromptAgent.js`: tell the planner and its repair request to write artist-facing prose in Simplified Chinese.
- Modify `server/agents/visualIrValidator.js` and `server/agents/openaiCompatiblePromptVisualAnalyzer.js`: require product/style observation descriptions that flow into the review Prompt to use Simplified Chinese while preserving identity originals and controlled codes.
- Modify `server/agents/promptResponseContracts.js`: make the Creative IR example demonstrate Chinese prose.
- Modify `server/agents/mockTemuPromptAgent.js` and `server/agents/mockPromptVisualAnalyzer.js`: keep deterministic providers compliant with the same language contract.
- Modify `server/services/promptClaimRegistry.js`: expose approved English copy meanings from their verified source claims without changing `approvedCopyMap()`.
- Modify `server/services/promptCompiler.js`: localize controlled values, remove literal English ad copy from the Chinese Prompt body, compute the copy meaning, and run the final leakage gate.
- Modify `server/services/promptExecutionPackage.js`: carry `englishAdCopyChineseMeaning` as review metadata.
- Modify `server/services/promptOptimizationService.js`: pass approved-copy meanings, persist review metadata, and append one shared exact-English instruction to both item and suite generation paths.
- Modify `promptOptimizationWorkspace.js`: display the English original, Chinese meaning, and review-only explanation; label the new fidelity check.
- Modify `server/providers/fidelityProvider.js`: require and instruct the unapproved-added-text check.
- Modify `server/scripts/verifyPromptAgentProvider.js`, `server/scripts/verifyPromptCompiler.js`, `server/scripts/verifyPromptOptimization.js`, `server/scripts/verifyPromptOptimizationUi.js`, `server/scripts/verifyPromptSuiteGeneration.js`, and `server/scripts/verifyFidelityProvider.js`: verify the new contracts end to end.

---

### Task 1: Simplified-Chinese Creative IR Contract

**Files:**
- Create: `server/services/promptReviewLocalization.js`
- Modify: `server/agents/creativeIrValidator.js:1-220`
- Modify: `server/agents/openaiCompatibleTemuPromptAgent.js:145-190, 390-490`
- Modify: `server/agents/visualIrValidator.js:1-140`
- Modify: `server/agents/openaiCompatiblePromptVisualAnalyzer.js:1-24`
- Modify: `server/agents/promptResponseContracts.js:34-58`
- Modify: `server/agents/mockTemuPromptAgent.js:6-65`
- Modify: `server/agents/mockPromptVisualAnalyzer.js:1-35`
- Test: `server/scripts/verifyPromptAgentProvider.js`
- Test: `server/scripts/verifyPromptVisualIr.js`
- Test: `server/scripts/verifyPromptVisualAnalyzerProvider.js`

**Interfaces:**
- Consumes: Creative IR free-prose fields `objective`, `creativeDirection`, and `artDirection.graphicMotifs[]`, plus visual-observation descriptions later interpolated into the review Prompt.
- Produces: `assertGeneratedChinese(value, field) -> string` and `isGeneratedChinese(value) -> boolean` from `promptReviewLocalization.js`; validation errors use `{ repairable: true, issues: [{ field, issueType: "language", expected: "Simplified Chinese", actual }] }` so the existing `runPromptContract()` repair path is reused.

- [ ] **Step 1: Write failing language-contract tests**

In `server/scripts/verifyPromptAgentProvider.js`, add one direct validator failure and one provider repair case. Reuse the script's existing `creativeItem()`, configured fake fetch, and `expect()` helpers:

```js
const englishCreative = creativeItem({
  objective: "Premium hero image",
  creativeDirection: "Place the product on a soft acrylic pedestal"
});
await expectReject(
  () => Promise.resolve(validateCreativeIr([englishCreative], input.slots, input.factRegistry, validatorContext)),
  "VALIDATION_ERROR",
  "English artist-facing Creative IR is rejected"
);

const languageRepaired = await planSlotsWithConfig(input, responseConfig([
  { items: [englishCreative] },
  { items: [creativeItem({ objective: "突出产品主视觉", creativeDirection: "将产品置于柔和亚克力展台上" })] }
]));
expect(languageRepaired.items[0].objective === "突出产品主视觉", "English Creative IR is repaired once into Chinese");
expect(capturedRepair.issues.some((issue) => issue.issueType === "language"), "Repair receives a language issue");
```

Also assert the second invalid response rejects instead of returning a mixed-language item.

In `verifyPromptVisualIr.js`, add failures for English product geometry and English style prose, while keeping product identity originals and color values legal:

```js
expectValidationError(
  () => validateProductVisualIr({ ...product, geometry: { ...product.geometry, containerShape: "round bottle" } }, assets),
  "English product geometry is rejected"
);
expectValidationError(
  () => validateStyleIr({ ...style, lighting: { ...style.lighting, key: "soft upper left" } }, assets),
  "English style prose is rejected"
);
expect(
  validateProductVisualIr({ ...product, colors: [{ role: "主色", value: "Rose Gold", confidence: 0.9 }] }, assets).colors[0].value === "Rose Gold",
  "Observed product color originals may remain unchanged"
);
```

- [ ] **Step 2: Run the provider test to verify it fails**

Run: `npm.cmd run verify:prompt-agent-provider`

Expected: FAIL because English free prose currently passes `validateCreativeIr()` and no language issue reaches the repair request.

- [ ] **Step 3: Add the minimal reusable language assertion**

Create `server/services/promptReviewLocalization.js` with a narrow generated-prose check. Do not apply it to product facts or manually edited Prompts:

```js
const { createHttpError } = require("../utils/errors");

const HAN = /[\u3400-\u9fff]/u;
const LATIN_WORD = /[A-Za-z]{2,}/u;

function isGeneratedChinese(value) {
  const normalized = String(value || "");
  return HAN.test(normalized) && !LATIN_WORD.test(normalized);
}

function assertGeneratedChinese(value, field) {
  const normalized = String(value || "").trim();
  if (isGeneratedChinese(normalized)) return normalized;
  throw createHttpError(400, "VALIDATION_ERROR", `${field} must use Simplified Chinese`, {
    field,
    repairable: true,
    issues: [{ field, issueType: "language", expected: "Simplified Chinese", actual: normalized.slice(0, 120) }]
  });
}

module.exports = { assertGeneratedChinese, isGeneratedChinese };
```

This first task only validates model-authored free prose. Mixed text such as `柔和 soft light` is also rejected and repaired. Controlled English codes remain legal IR and are localized in Task 2.

- [ ] **Step 4: Apply the assertion and change model examples/policies**

In `creativeIrValidator.js`, call `assertGeneratedChinese()` for `objective`, `creativeDirection`, and each non-empty `graphicMotifs` entry after the existing type/length checks:

```js
assertGeneratedChinese(text(item.objective, `${slot.id}.objective`), `${slot.id}.objective`);
assertGeneratedChinese(text(item.creativeDirection, `${slot.id}.creativeDirection`), `${slot.id}.creativeDirection`);
stringList(artDirection.graphicMotifs, `${slot.id}.artDirection.graphicMotifs`, { max: 12 })
  .forEach((motif, index) => assertGeneratedChinese(motif, `${slot.id}.artDirection.graphicMotifs[${index}]`));
```

Turn the three currently free `productPresentation` fields into controlled codes in `TOKEN_ENUMS` and validate them with `enumValue()`:

```js
grouping: ["single", "paired", "compact", "series"],
occlusion: ["none", "partial"],
contactSurface: ["soft acrylic pedestal", "acrylic pedestal", "mirror pedestal", "stone surface", "fabric surface"]
```

This prevents new English prose from entering through fields that the compiler treats as controlled display values. Keep the existing contract example values valid.

Add these exact planner-policy requirements in `openaiCompatibleTemuPromptAgent.js`:

```js
"Write objective, creativeDirection, and every graphicMotifs entry in Simplified Chinese for artist review.",
"Keep enum tokens, IDs, brand names, SKU values, color numbers, package text, and approved English copy exactly as supplied."
```

Change only the free-prose values in the `creative_ir` contract example and mock agent to Chinese. Keep enum tokens such as `medium_closeup`, IDs, and strategy IDs unchanged.

Apply the same helper in `visualIrValidator.js` to prose that is later rendered into the artist Prompt:

- Product: geometry values, material descriptions, uncertainty descriptions, and color roles must be Chinese.
- Product identity-anchor values and color values remain exact observed originals and are not language-validated.
- Style: layout family, lens character, lighting key/shadow, palette relationship, material descriptions, typography descriptions, graphic motifs, and excluded-identity descriptions must be Chinese.
- Existing style codes `sourceType`, `visualDensity`, `negativeSpace`, `viewAngle`, and `contrast`, plus asset IDs, remain controlled codes for Task 2 localization.

Add `"Write artist-facing observation descriptions in Simplified Chinese"` to both visual-analyzer policies, update their contract examples, and change mock visual descriptions to Chinese. Add policy assertions to `verifyPromptVisualAnalyzerProvider.js`; the existing vision-contract repair mechanism must receive the same `language` issue when a provider returns English prose.

- [ ] **Step 5: Run the targeted contract tests**

Run:

```powershell
npm.cmd run verify:prompt-agent-provider
npm.cmd run verify:prompt-contract-runner
npm.cmd run verify:prompt-visual-ir
npm.cmd run verify:prompt-visual-provider
```

Expected: all PASS; direct English prose fails validation, one corrected response passes, two invalid responses stop after the existing single repair, visual descriptions are Chinese, and observed identity/color originals remain unchanged.

- [ ] **Step 6: Commit the contract change**

```powershell
git add -- server/services/promptReviewLocalization.js server/agents/creativeIrValidator.js server/agents/openaiCompatibleTemuPromptAgent.js server/agents/visualIrValidator.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/agents/promptResponseContracts.js server/agents/mockTemuPromptAgent.js server/agents/mockPromptVisualAnalyzer.js server/scripts/verifyPromptAgentProvider.js server/scripts/verifyPromptVisualIr.js server/scripts/verifyPromptVisualAnalyzerProvider.js
git commit -m "feat: require Chinese suite creative prose"
```

---

### Task 2: Deterministic Chinese Review Prompt and Copy Meaning

**Files:**
- Modify: `server/services/promptReviewLocalization.js`
- Modify: `server/services/promptClaimRegistry.js:1-40`
- Modify: `server/services/promptCompiler.js:7-237`
- Modify: `server/services/promptExecutionPackage.js:34-65`
- Modify: `server/services/promptOptimizationService.js:20-25, 470-580, 785-805`
- Modify: `promptOptimizationWorkspace.js:948-966`
- Test: `server/scripts/verifyPromptCompiler.js`
- Test: `server/scripts/verifyPromptOptimization.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: validated Creative IR, fact registry, `approvedCopyMap(registry)`, and claim registry entries `{ value, copyCandidates[] }`.
- Produces: `reviewLabel(value, field) -> string`, `assertChineseReviewPrompt(prompt, { allowedOriginals, slotInstanceId }) -> string`, `defaultCopyMeaning(slotId) -> string`, and `approvedCopyMeaningMap(registry) -> Record<copyId, claim.value>`; compiled packages and persisted items add `englishAdCopyChineseMeaning: string`.

- [ ] **Step 1: Write failing compiler and claim-meaning tests**

Update the Creative IR fixtures in `verifyPromptCompiler.js` to Chinese free prose but retain controlled English tokens. Add assertions that cover every field which currently leaks English:

```js
const compiled = compilePromptItem(base);
expect(compiled.renderedPromptText.includes("亚克力展台"), "Contact surface is localized");
expect(compiled.renderedPromptText.includes("柔光箱左侧主光"), "Key light is localized");
expect(compiled.renderedPromptText.includes("单件展示"), "Product grouping is localized");
expect(!compiled.renderedPromptText.includes("acrylic pedestal"), "Controlled English tokens do not leak into the review Prompt");
expect(!compiled.renderedPromptText.includes(compiled.englishAdCopy), "English ad copy stays outside the Chinese Prompt body");
expect(compiled.englishAdCopyChineseMeaning === "发现产品细节", "Default English copy has a fixed Chinese meaning");
```

Add an approved-copy case:

```js
const approvedCopyMeanings = approvedCopyMeaningMap(reviewedClaims);
expect(approvedCopyMeanings.copy_001 === reviewedClaims[0].value, "Approved copy meaning comes from its verified source claim");
```

Add a leakage case with a style field such as `sharp diagonal highlight` and expect `VALIDATION_ERROR` details to contain `slotInstanceId` and the leaked fragment. Add an allowed-original case containing `FRAME`, `SKU 03`, `Rose Gold`, and `120 × 20 mm` and expect it to pass.

In `verifyPromptOptimization.js`, plan once successfully, then inject a compiler leakage failure on the next planning attempt and assert the previously persisted item IDs, Prompt versions, and `chinesePrompt` values remain unchanged. This verifies the existing compile-before-commit boundary rather than adding a rollback mechanism.

- [ ] **Step 2: Run compiler tests to verify they fail**

Run:

```powershell
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-brief-claims
```

Expected: FAIL because controlled fields are still emitted as English, the English copy is inside `renderedPromptText`, and no meaning map exists.

- [ ] **Step 3: Add complete deterministic review localization**

Extend `promptReviewLocalization.js` with one frozen mapping that covers every displayable value currently admitted by `temuSlotSkills.js`, `creativeIrValidator.js`, `visualIrValidator.js`, and `promptFactRegistry.js`: fact types, slot IDs, layouts, anchors, depth layers, shot types, angles, elevations, lens styles, depth of field, key/fill lights, contrast, shadows, background types, palettes, textures, environments, prop types/names/positions, grouping, occlusion, alignment, visual-analysis codes, and the low/medium/high scale.

Use a strict lookup for controlled fields:

```js
function reviewLabel(value, field) {
  const label = REVIEW_LABELS[String(value || "")];
  if (label) return label;
  throw createHttpError(400, "VALIDATION_ERROR", `Missing Chinese review label for ${field}`, {
    field,
    value,
    repairable: false,
    issues: [{ field, issueType: "missing_localization", expected: "registered Chinese label", actual: value }]
  });
}
```

Do not use the current fallback that replaces underscores with spaces. This gate must fail when a new controlled code lacks a Chinese label.

Add the exact default-copy meaning table alongside the existing `GENERIC_COPY` meanings:

```js
const DEFAULT_COPY_MEANINGS = Object.freeze({
  hero: "发现产品细节",
  usage_scene: "专为日常使用而设计",
  multi_angle: "查看每个角度",
  ambient_scene: "生来出众",
  model: "查看完整效果",
  core_selling_point: "探索产品",
  product_detail: "近距离查看",
  comparison: "比较产品细节",
  dimensions: "产品尺寸",
  specification_table: "产品规格",
  accessories: "包装内含物",
  craft: "用心制作",
  sku_series: "探索产品系列",
  ingredients: "产品成分",
  usage_advice: "使用方法",
  after_sales: "客户支持",
  purchase_guide: "选择适合的选项"
});
```

- [ ] **Step 4: Add the final generated-Prompt leakage gate**

Implement `assertChineseReviewPrompt()` in `promptReviewLocalization.js`. Remove every exact non-empty `allowedOriginals` literal from a working copy, remove the fixed identifiers `Logo`, `SKU`, and `TEMU`, then reject remaining Latin word runs of two or more letters:

```js
const leaked = scrubbed.match(/[A-Za-z]{2,}(?:[ -][A-Za-z]{2,})*/g) || [];
if (leaked.length) {
  throw createHttpError(400, "VALIDATION_ERROR", "Generated review Prompt contains unexplained English", {
    slotInstanceId,
    leaked: [...new Set(leaked)].slice(0, 12),
    repairable: false,
    issues: leaked.slice(0, 12).map((actual) => ({
      field: `${slotInstanceId}.renderedPromptText`, issueType: "language", expected: "Simplified Chinese or an allowed product original", actual
    }))
  });
}
```

The compiler passes exact fact values plus product visual identity-anchor values and observed product color values as `allowedOriginals`. Do not allow arbitrary style-reference descriptions, because they are not product facts.

- [ ] **Step 5: Compile the Chinese review Prompt and its meaning**

In `promptCompiler.js`:

- Replace `cn()` fallbacks and every raw controlled value interpolation with `reviewLabel(value, field)`.
- Render `productPresentation`, art-direction levels, prop fields, copy zone, and alignment through the same mapping.
- Keep registered fact values and observed product identity originals unchanged.
- Replace the current line containing the literal English copy with `画面广告文字使用上方已确认的独立英文文案；不得在本提示词正文中翻译或改写。`.
- Select `englishAdCopyChineseMeaning` from `constraints.approvedCopyMeanings[copyId]` when `approvedCopyId` exists, otherwise from `defaultCopyMeaning(skill.slotId)`.
- Call `assertChineseReviewPrompt()` after `adaptPromptSections()` and before `createExecutionPackage()`.

Pass the new field through `createExecutionPackage()`:

```js
englishAdCopy: input.englishAdCopy,
englishAdCopyChineseMeaning: input.englishAdCopyChineseMeaning,
```

- [ ] **Step 6: Derive approved meanings and pass them through planning**

Add this non-breaking export in `promptClaimRegistry.js`:

```js
function approvedCopyMeaningMap(registry = []) {
  return Object.fromEntries(registry.flatMap((claim) => (claim.copyCandidates || [])
    .filter((copy) => copy.status === "approved")
    .map((copy) => [copy.copyId, claim.value])));
}
```

In both initial planning and stale-package recompilation in `promptOptimizationService.js`, construct and pass `approvedCopyMeanings` beside `approvedCopy`. Because `...executionPackage` is already persisted, no storage migration is required.

Also replace the deterministic `textStyleIr()` English defaults with Chinese descriptions while keeping its controlled codes unchanged:

```js
composition: { layoutFamily: text(styleText) || "干净商业视觉", visualDensity: "low", negativeSpace: "top_left" },
camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
lighting: { key: "左上方柔光", contrast: "medium", shadow: "柔和落地阴影" },
palette: { dominant: ["中性商业配色"], accent: [], relationship: "遵循用户指定风格" },
typography: { hierarchy: "单一主标题", character: "现代无衬线字体" },
excludedIdentity: ["参考图产品", "参考图 Logo", "参考图包装文字"]
```

- [ ] **Step 7: Show English original and Chinese meaning in the Prompt card**

Update `itemCardMarkup()` in `promptOptimizationWorkspace.js`:

```js
<label><span>图片内英文广告文案</span><input value="${escape(item.englishAdCopy)}" data-temu-english-copy></label>
<p class="temu-copy-meaning"><b>中文释义：</b>${escape(item.englishAdCopyChineseMeaning || "请按已核验卖点理解英文原文")}</p>
<p class="temu-copy-note">成图使用上方英文原文；中文释义仅供审核，不会传给生图模型。</p>
```

Do not add the meaning to `capturePromptCard()` or the PATCH request; it is derived review metadata, not editable execution input.

Add string assertions to `verifyPromptOptimizationUi.js` for the field, note, and absence of meaning in the request body.

- [ ] **Step 8: Run compiler, service, and UI tests**

Run:

```powershell
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-brief-claims
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-optimization-ui
```

Expected: all PASS; generated Prompt bodies contain no unexplained English, product originals survive, approved/default copy meanings are present, and manual Prompt saving still updates only `chinesePrompt` and `englishAdCopy`.

- [ ] **Step 9: Commit the review rendering change**

```powershell
git add -- server/services/promptReviewLocalization.js server/services/promptClaimRegistry.js server/services/promptCompiler.js server/services/promptExecutionPackage.js server/services/promptOptimizationService.js promptOptimizationWorkspace.js server/scripts/verifyPromptCompiler.js server/scripts/verifyPromptOptimization.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyPromptBriefAndClaims.js
git commit -m "feat: render suite prompts for Chinese review"
```

---

### Task 3: Exact English Generation Instruction and Unapproved-Text Fidelity Gate

**Files:**
- Modify: `server/services/promptOptimizationService.js:740-845`
- Modify: `server/providers/fidelityProvider.js:4-70`
- Modify: `promptOptimizationWorkspace.js:1127-1143`
- Test: `server/scripts/verifyPromptOptimization.js`
- Test: `server/scripts/verifyPromptSuiteGeneration.js`
- Test: `server/scripts/verifyFidelityProvider.js`
- Test: `server/scripts/verifyPromptOptimizationUi.js`

**Interfaces:**
- Consumes: persisted `item.chinesePrompt`, `item.renderedPromptText`, `item.englishAdCopy`, original package-text/product facts, and existing fidelity results.
- Produces: `englishCopyInstruction(englishAdCopy) -> string`; generation Prompt text that contains the exact English copy once; required fidelity key `unapproved_text`; UI label `未授权画面文字`.

- [ ] **Step 1: Write failing generation-instruction tests**

In `verifyPromptOptimization.js` and `verifyPromptSuiteGeneration.js`, inspect the created jobs for both single-item and suite generation:

```js
expect(job.prompt.userPrompt.includes(item.englishAdCopy), "Generation receives the exact English ad copy");
expect(job.prompt.userPrompt.includes("不得出现中文广告文字或其他未授权新增文字"), "Generation forbids Chinese and unapproved added text");
expect((job.prompt.userPrompt.match(new RegExp(escapeRegExp(item.englishAdCopy), "g")) || []).length === 1, "Exact English copy is appended once");
expect(!job.prompt.userPrompt.includes(item.englishAdCopyChineseMeaning), "Chinese meaning never enters generation");
```

Cover the exported `startItemGeneration` path, which currently delegates to `startCompiledItemGeneration`, so direct and suite jobs use the same instruction builder.

- [ ] **Step 2: Write failing fidelity tests**

In `verifyFidelityProvider.js`, assert:

```js
expect(REQUIRED_CHECK_KEYS.includes("unapproved_text"), "Fidelity requires an unapproved-text check");
expect(requestText.includes("No Chinese advertising text"), "Inspector is told to reject Chinese added copy");
expect(requestText.includes("original package text"), "Inspector distinguishes preserved package text from added copy");
const failedText = normalizeChecks([{ key: "unapproved_text", required: true, state: "mismatch", score: 0.1, reason: "出现中文文案" }]);
expect(resolveStatus(failedText) === "failed", "Unapproved added text fails fidelity");
```

Add a UI assertion that `verificationCheckLabels.unapproved_text` is `未授权画面文字`.

- [ ] **Step 3: Run the generation and fidelity tests to verify they fail**

Run:

```powershell
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-suite-generation
npm.cmd run verify:fidelity-provider
npm.cmd run verify:prompt-optimization-ui
```

Expected: FAIL because compiled generation does not currently append the exact English instruction and fidelity does not require `unapproved_text`.

- [ ] **Step 4: Use one shared exact-English instruction for every generation path**

Add this private helper in `promptOptimizationService.js`:

```js
function englishCopyInstruction(englishAdCopy) {
  return [
    "【画面文字硬约束】",
    `新增广告文字必须逐字使用以下英文原文，不得翻译、改写、增删或替换：${englishAdCopy}`,
    "除产品包装原有文字和上述英文广告文案外，不得出现中文广告文字或其他未授权新增文字。"
  ].join("\n");
}
```

Build both direct and compiled `userPrompt` values with `[basePrompt, englishCopyInstruction(item.englishAdCopy)].join("\n\n")`. Do not append `englishAdCopyChineseMeaning`. Keep `renderedPromptText` as the Chinese review body for fingerprint/staleness checks; the final `userPrompt` is the review body plus the runtime English-copy instruction.

- [ ] **Step 5: Require the unapproved-text fidelity check**

Add `unapproved_text` to `REQUIRED_CHECK_KEYS` in `fidelityProvider.js`. Extend the inspector text with these exact semantics:

```js
"For english_ad_copy, require the expected English ad copy to appear exactly without translation or rewriting.",
"For unapproved_text, mark mismatch if the generated image adds Chinese advertising text or any text other than the expected English ad copy.",
"Original brand, logo, SKU, color number, and package text visible in the standard product images are allowed original package text, not unapproved added text."
```

The existing `normalizeChecks()` automatically makes the new key mandatory and maps omitted provider evidence to `unknown`; the existing `resolveStatus()` then sends it to manual review instead of guessing a pass.

- [ ] **Step 6: Add the Chinese UI label and run targeted tests**

Add:

```js
unapproved_text: "未授权画面文字",
```

to `verificationCheckLabels`, then run:

```powershell
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-suite-generation
npm.cmd run verify:fidelity-provider
npm.cmd run verify:prompt-optimization-ui
```

Expected: all PASS; both generation routes contain one exact English copy instruction, meanings remain absent, and mismatched/unknown text evidence follows existing failed/manual-review semantics.

- [ ] **Step 7: Commit the generation and fidelity gate**

```powershell
git add -- server/services/promptOptimizationService.js server/providers/fidelityProvider.js promptOptimizationWorkspace.js server/scripts/verifyPromptOptimization.js server/scripts/verifyPromptSuiteGeneration.js server/scripts/verifyFidelityProvider.js server/scripts/verifyPromptOptimizationUi.js
git commit -m "feat: enforce English-only generated image copy"
```

---

### Task 4: Integrated Regression and Acceptance Evidence

**Files:**
- Modify only if a directly related regression is found in the files listed in Tasks 1-3.
- Verify: `server/scripts/verifyPromptAgentProvider.js`
- Verify: `server/scripts/verifyPromptCompiler.js`
- Verify: `server/scripts/verifyPromptOptimization.js`
- Verify: `server/scripts/verifyPromptSuiteGeneration.js`
- Verify: `server/scripts/verifyPromptOptimizationUi.js`
- Verify: `server/scripts/verifyFidelityProvider.js`

**Interfaces:**
- Consumes: the completed Chinese planning contract, localized review package, English copy instruction, and fidelity gate.
- Produces: fresh command output proving the integrated feature and its adjacent Prompt regressions pass.

- [ ] **Step 1: Run the complete targeted Prompt suite**

Run:

```powershell
npm.cmd run encoding:check
npm.cmd run verify:prompt-slot-skills
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-contract-runner
npm.cmd run verify:prompt-agent-provider
npm.cmd run verify:prompt-brief-claims
npm.cmd run verify:prompt-visual-ir
npm.cmd run verify:prompt-visual-provider
npm.cmd run verify:prompt-copy-agent
npm.cmd run verify:prompt-golden-set
npm.cmd run verify:prompt-optimization
npm.cmd run verify:prompt-suite-generation
npm.cmd run verify:prompt-optimization-ui
npm.cmd run verify:fidelity-provider
npm.cmd run verify:fidelity-repair
```

Expected: every command exits `0`.

- [ ] **Step 2: Inspect the final diff for scope and accidental English fallbacks**

Run:

```powershell
git diff --check HEAD~3..HEAD
git diff --stat HEAD~3..HEAD
rg -n "replaceAll\(\"_\", \" \"\)|englishAdCopyChineseMeaning.*userPrompt|中文释义.*userPrompt" server promptOptimizationWorkspace.js
```

Expected: `git diff --check` is clean; only files named in this plan changed; no generic underscore-to-English display fallback remains in the suite Prompt compiler; no Chinese meaning is assembled into a generation Prompt.

- [ ] **Step 3: Perform one local UI acceptance pass with mock providers**

Start the existing development server using its configured local environment, then create a suite with:

- brand `FRAME`;
- SKU `03`;
- color `Rose Gold`;
- specification `120 × 20 mm`;
- one verified Chinese selling point and its approved English copy.

Verify all of the following in the Prompt cards:

1. Artist-facing composition, camera, lighting, background, prop, and creative-direction text is Chinese.
2. `FRAME`, `SKU 03`, `Rose Gold`, and `120 × 20 mm` remain unchanged.
3. The English copy is shown separately with its Chinese meaning and review-only note.
4. Editing and saving the Chinese Prompt does not alter the English copy.
5. The generated job contains the exact English copy and not its Chinese meaning.
6. A fidelity report shows both “英文广告文案” and “未授权画面文字”.

- [ ] **Step 4: Fix only directly related regressions and rerun their failing command**

If a targeted command fails, change only the Task 1-3 files responsible for that failure, rerun the exact failing command, then rerun Step 1. Do not clean up unrelated existing code or working-tree changes.

- [ ] **Step 5: Commit any test-only regression correction**

If Step 4 required a code or test correction:

```powershell
git add -- server/services/promptReviewLocalization.js server/agents/creativeIrValidator.js server/agents/openaiCompatibleTemuPromptAgent.js server/agents/visualIrValidator.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/agents/promptResponseContracts.js server/agents/mockTemuPromptAgent.js server/agents/mockPromptVisualAnalyzer.js server/services/promptClaimRegistry.js server/services/promptCompiler.js server/services/promptExecutionPackage.js server/services/promptOptimizationService.js server/providers/fidelityProvider.js promptOptimizationWorkspace.js server/scripts/verifyPromptAgentProvider.js server/scripts/verifyPromptVisualIr.js server/scripts/verifyPromptVisualAnalyzerProvider.js server/scripts/verifyPromptCompiler.js server/scripts/verifyPromptBriefAndClaims.js server/scripts/verifyPromptOptimization.js server/scripts/verifyPromptSuiteGeneration.js server/scripts/verifyPromptOptimizationUi.js server/scripts/verifyFidelityProvider.js
git commit -m "fix: close Chinese prompt review regressions"
```

If no correction was needed, do not create an empty commit.
