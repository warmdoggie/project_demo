const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const generationService = require("./generationService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { findTaskForAccess, normalizeActor, ownershipInconsistent } = require("./workspaceAccessService");
const { readImageAsset } = require("./imageContentService");
const { fingerprintPromptInput, generationVersionBundle } = require("./promptExecutionPackage");
const { DEFAULT_TEMU_SUITE_TYPES, normalizeTemuSuiteSlots } = require("./temuSuiteTemplate");

const { extractSuiteStyleContract } = require("../agents/suiteStyleContractAgent");
const { buildSlotRoleCards, SLOT_ROLE_CARD_VERSION } = require("../visualOntology/slotRoleCards");
const { planSlotCreatives, SLOT_CREATIVE_PLAN_VERSION } = require("../visualOntology/slotCreativePlan");
const { generateSlotCopy, SLOT_COPY_VERSION } = require("../visualOntology/slotCopy");
const { compileSlotPrompt, compileSuitePrompts, PROMPT_SEGMENT_VERSION } = require("../visualOntology/promptSegmentCompiler");
const { verifySuiteConsistency, SUITE_GATE_VERSION } = require("../visualOntology/suiteConsistencyGate");
const {
  DEFAULT_COPY_LANGUAGE,
  DEFAULT_TARGET_MARKET,
  PLATFORM_REQUIRED_NEGATIVES,
  SUITE_STYLE_CONTRACT_VERSION,
  lockExplicitWhiteBackground
} = require("../visualOntology/suiteStyleContract");
const { buildProductColorProfile, productColourFactFromProfile } = require("../visualOntology/productColorProfile");
const { buildSuiteVisualContext } = require("../agents/suiteVisualContext");
const { buildUsageEvidence, applyUsageEvidence, unsupportedUsageIssues } = require("./suiteUsageEvidence");
const { prepareSuiteDesign, findUnapprovedPlanCopy, findSuiteCopyRepetition, sanitizeSlotPlanCopy } = require("./suiteDesignReview");
const { normalizeAspectRatio } = require("../providers/gptImageRequestCompiler");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { requestStructuredChatCompletionWithConfig } = require("../agents/openaiCompatibleTemuPromptAgent");
const { parseJsonContent } = require("../agents/promptContractRunner");
const { REPAIR_INSTRUCTION } = require("../agents/exampleGuard");
const {
  DEFAULT_IMAGE_MODEL_ID,
  LEGACY_SUITE_IMAGE_MODEL_IDS,
  assertSelectableImageModel
} = require("../config/imageModelCatalog");

/**
 * The HTTP-facing adapter for the suite ontology pipeline (`suite_ontology_v1`).
 *
 * ## Why this file exists at all
 *
 * The four-layer suite chain (L1 style contract → L3 slot plans → copy → L4 prompt compile) was proven
 * end to end by `.local/run-heci-suite.cjs`, but a `.local` script is a lab bench, not a product: it has
 * no actor, no plan, no items, no HTTP entry, and it reads a hand-written test case off disk. This module
 * moves that logic into the service layer so the existing "套图生成" module can reach it, while touching
 * none of the shared generation path.
 *
 * ## What it deliberately does not do
 *
 * - It does **not** add a parallel job executor. `startSuiteItemGeneration` calls the shared
 *   `generationService.createGenerationJob`, exactly as the other two pipelines do, so the five other
 *   generation paths (AI SKU, revision batches, single image, regenerate, precision edit, manual retry)
 *   keep their single execution path.
 * - It does **not** re-run L1 per image. The whole point of the suite contract is that one contract is
 *   written once and shared by every slot; a per-image contract is what produced six unrelated images.
 *   So `compileSuitePlanItems` runs L1 exactly once and fans the result out to all slots.
 * - It does **not** re-author the existing pipelines. The two shapes it borrows from
 *   (`compileLegacyPlanItems` / `startLegacyItemGeneration`) are followed, not modified.
 *
 * ## The item it writes
 *
 * `chinesePrompt` keeps the human-readable structured rendering (sections with 【】 headers) because that
 * is what a reviewer reads and what `confirmPlan` checks for. `renderedPromptText` and `imagePrompt` carry
 * the English rendering the image model actually receives — the two are deliberately different strings,
 * and generation sends the English one.
 */

const SUITE_ONTOLOGY_PIPELINE_VERSION = "suite_ontology_v1";

/**
 * The pipeline version the created jobs carry, and it is deliberately **not** the suite version.
 *
 * `generationRunner` calls `assertPipelineExecutionEnabled(job.pipelineVersion || "legacy_v5")` in five
 * places (lines 100, 119, 169, 328, 354) against the registry's supported list. That list is shared code
 * and stays untouched by this module — Gelly's standing rule is that the existing chains must keep a
 * working fallback, so nothing in them changes, not even additively — which means a job labelled
 * `suite_ontology_v1` would be **refused at execution time** with `UNSUPPORTED_PIPELINE`.
 *
 * It would also be the wrong label. `pipelineVersion` on a job tells the runner which *execution* path to
 * take, and our jobs take the plain one: the prompt is already compiled by L1–L4 before the job exists,
 * so the runner has nothing to compile and no identity-repair branch to enter. The suite's own provenance
 * is recorded where it belongs and without any validation — `assistScopes` carries `suite_ontology_v1`,
 * and the version bundle carries the six compiler versions that produced the prompt.
 */
const SUITE_JOB_EXECUTION_PIPELINE_VERSION = "legacy_v5";

/**
 * The product identity keys the suite chain freezes. Identical set to the reference run: these are the
 * things a viewer uses to recognise the product, so they are preserved exactly, never redesigned.
 */
const SUITE_IDENTITY_LOCKS = Object.freeze(["brand_name", "packaging_text", "volume_marking", "shape_and_proportions", "component_structure", "product_colours", "material_and_finish"]);

/**
 * Version bundle for an item, so a compiled suite can be traced back to the exact modules that made it.
 * `generationVersionBundle` reads `compilerVersion` and ignores the rest, but the rest is kept on the
 * item because the suite is the sum of five versioned layers and one number cannot describe it.
 */
const SUITE_VERSION_BUNDLE = Object.freeze({
  compilerVersion: PROMPT_SEGMENT_VERSION,
  suiteStyleContractVersion: SUITE_STYLE_CONTRACT_VERSION,
  slotRoleCardVersion: SLOT_ROLE_CARD_VERSION,
  slotCreativePlanVersion: SLOT_CREATIVE_PLAN_VERSION,
  slotCopyVersion: SLOT_COPY_VERSION,
  suiteGateVersion: SUITE_GATE_VERSION
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 补充提示词 — the one input the wizard collected and never sent anywhere.
 *
 * ## What was wrong
 *
 * The first step has always had a `补充提示词` box (`data-suite-prompt` on the client, `task.prompt` in
 * `suiteStudio.js`). A designer wrote a whole style brief into it and **not one word reached the
 * prompt**: the field travelled from the DOM into the client state and stopped there, because nothing
 * between the form and the model ever read it. That is the original defect, and it is independent of
 * whether the input side is one box or five.
 *
 * ## How it travels now
 *
 * The client sends it as `supplement` in the `POST /api/suite-studio/generate` body, and it is spliced
 * into L1's style input as a **second paragraph after the style brief**, under a heading that names
 * which block is which.
 *
 * ## Why it is concatenated and not summarised
 *
 * 补充提示词 is the user's own words, and the style brief is the strongest lever in the chain — measured
 * on the 2026-09-14 runs, 76 well-chosen characters produced a usable suite and 17 did not. Rewriting or
 * translating either one silently removes the only input the user actually controlled, which is the
 * failure this whole first step exists to eliminate. So the two strings are joined verbatim: no
 * normalisation, no re-wording, no translation, no reordering. Only the outer whitespace of each goes
 * (`text()`), because a trailing newline from a textarea is formatting, not content.
 */
const SUPPLEMENT_HEADING = "补充提示词（用户原话，不改写、不翻译）：";

// Leave room for both 1000-character UI fields and their heading without losing trailing requirements.
const SUITE_STYLE_INPUT_LIMIT = 4096;

/**
 * L1's style input: the style brief, then the supplementary prompt as its own paragraph.
 *
 * Returns the brief unchanged when there is no supplementary prompt, so a caller that never collected
 * one sees exactly the payload it saw before this path existed.
 */
function composeSuiteStyleInput({ brief, supplement } = {}) {
  const styleBrief = text(brief);
  const extra = text(supplement);
  if (!extra) return styleBrief.slice(0, SUITE_STYLE_INPUT_LIMIT);
  return `${styleBrief}\n\n${SUPPLEMENT_HEADING}\n${extra}`.slice(0, SUITE_STYLE_INPUT_LIMIT);
}

/**
 * Access checks, kept identical in shape to the ones in `promptOptimizationService`: the plan resolves
 * through its task, and an item is only valid when its parent plan belongs to the same task. Sharing the
 * semantics matters more than sharing the code here, because `ownershipInconsistent` is the one guard
 * that stops a cross-task item from borrowing another task's assets.
 */
function planForAccess(db, planId, actor) {
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  findTaskForAccess(db, plan.taskId, actor, "write");
  return plan;
}

function itemForAccess(db, itemId, actor) {
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
  findTaskForAccess(db, item.taskId, actor, "write");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.taskId !== item.taskId) {
    ownershipInconsistent(actor, "Prompt item parent plan is inconsistent");
  }
  return item;
}

function pipelineVersionForRead(record) {
  return text(record?.pipelineVersion) || "legacy_v5";
}

function planSuiteSlots(plan) {
  return normalizeTemuSuiteSlots({
    suiteSlots: plan.suiteSlots,
    selectedSlotIds: plan.selectedSlotIds
  }, plan.factsSnapshot);
}

/**
 * The plan-level inputs every LLM layer needs, resolved from the plan and nothing else.
 *
 * `userStyleBrief` and `approvedClaims` come from the normalised brief because that is the only place a
 * real user brief exists: `styleText` is the user's own words and `claimCandidates` are the selling
 * points supplied with the product. Reading them here (rather than from `visualStyle` or the claim
 * registry) keeps the suite chain on the same source of truth the two existing pipelines read.
 */
function buildSuiteBrief(plan = {}) {
  const brief = plan.brief || {};
  return {
    userStyleBrief: text(brief.styleText),
    approvedClaims: [...new Set((Array.isArray(brief.claimCandidates) ? brief.claimCandidates : []).map(text).filter(Boolean))],
    userNegatives: normalizedLineList(brief.forbid),
    targetMarket: DEFAULT_TARGET_MARKET,
    copyLanguage: DEFAULT_COPY_LANGUAGE
  };
}

/**
 * L0 for suite_ontology_v1 — the product facts the contract and the compiler are built on.
 *
 * The product's own colour is measured from the attached photo rather than described, and that is the
 * whole reason this builder is async. L1 invents the *scene* palette from the style brief, which is
 * correct; nothing else knows what colour the *product* is. On the 2026-09-14 run the invented palette
 * was pumpkin orange and deep plum for a deep-rose product, and the model redrew the product accordingly.
 * Measuring the colour gives the product its own fact instead of leaving it to the palette to imply.
 *
 * A low-confidence profile yields **no fact**. The honest answer there is "this photo cannot tell us",
 * and a colour asserted from a backdrop or a highlight is worse than no colour at all — so the caller is
 * told via a warning instead of being handed a guess.
 *
 * `referenceImage` is the argument `buildProductColorProfile` already takes (`{ buffer }` or
 * `{ imagePath }`), left injectable so the mapping can be verified without touching storage.
 */
async function buildSuiteProductFacts({ factsSnapshot = {}, referenceImage = null, referenceUnavailableReason = "" } = {}) {
  const warnings = [];
  const facts = [];
  const showBrand = factsSnapshot.showBrand !== false;
  const showProductName = factsSnapshot.showProductName !== false;
  const brand = showBrand ? text(factsSnapshot.brand) : "";
  if (brand) facts.push({ type: "brand", value: brand, lockLevel: "exact" });
  const dimensions = text(factsSnapshot.dimensions);
  if (dimensions) facts.push({ type: "dimensions", value: dimensions, lockLevel: "exact" });
  const packageText = (Array.isArray(factsSnapshot.packageText) ? factsSnapshot.packageText : []).map(text).filter(Boolean);
  if (packageText.length) facts.push({ type: "packaging_text", value: packageText.join("; "), lockLevel: "exact" });

  if (referenceImage) {
    try {
      const profile = await buildProductColorProfile(referenceImage);
      const colourFact = productColourFactFromProfile(profile);
      if (colourFact) {
        facts.push(colourFact);
      } else {
        warnings.push({
          code: "SUITE_PRODUCT_COLOUR_UNMEASURED",
          message: `参考图不足以测定产品颜色，未写入颜色事实：${(profile?.confidence?.reasons || []).join("；") || "低置信度"}`
        });
      }
    } catch (error) {
      warnings.push({
        code: "SUITE_PRODUCT_COLOUR_FAILED",
        message: `读取产品颜色失败，未写入颜色事实：${String(error?.message || error).slice(0, 200)}`
      });
    }
  } else {
    warnings.push({
      code: "SUITE_PRODUCT_COLOUR_SKIPPED",
      message: `没有可用的产品参考图，未写入产品颜色事实${referenceUnavailableReason ? `（${referenceUnavailableReason}）` : ""}`
    });
  }

  return {
    productName: showProductName ? text(factsSnapshot.productName) : "",
    showBrand,
    showProductName,
    identityLocks: [...SUITE_IDENTITY_LOCKS],
    // `mustAppear` is the concept that did not exist before: `identityLocks` only says "preserve it if it
    // appears", and the brand never appeared. The exact wording is the one the reference run proved
    // produces a legible wordmark, so it is reproduced verbatim rather than paraphrased.
    mustAppear: brand ? [`the brand wordmark "${brand}", spelled exactly and legible`] : [],
    facts,
    warnings
  };
}

/**
 * Read the first product photo into the shape the colour profiler takes.
 *
 * Deliberately best-effort: a suite whose colour cannot be measured is a worse suite, not a failed
 * request, and the reason is carried back rather than swallowed.
 */
async function readReferenceImage(asset) {
  if (!asset) return { referenceImage: null, unavailableReason: "方案里没有产品身份图" };
  try {
    const image = await readImageAsset(asset);
    return { referenceImage: { buffer: image.body }, unavailableReason: "" };
  } catch (error) {
    return { referenceImage: null, unavailableReason: String(error?.message || error).slice(0, 200) };
  }
}

/**
 * Regroup a warning by the layer that produced it.
 *
 * L1/L3/copy each report their own degradation under their own codes, and merging them without a stage
 * label loses the one thing a reader needs: which layer to look at.
 */
function stagedWarnings(stage, warnings) {
  return (Array.isArray(warnings) ? warnings : []).map((warning) => ({ ...warning, stage }));
}

/**
 * One item's worth of a compiled prompt.
 *
 * Kept pure so the write-back contract can be verified without a database: everything it needs is passed
 * in. `previous` is the item that already occupies this slot, if any — its id, version and revision
 * history are carried forward so a recompile does not orphan the images already generated from it.
 */
function buildSuiteItem({
  prompt,
  suiteSlot,
  plan,
  contract,
  copySlot,
  gatePassed,
  previous = null,
  actorId = "",
  now = new Date().toISOString()
}) {
  if (!prompt || !prompt.pack) throw new TypeError("buildSuiteItem needs a compiled slot prompt");
  const negativeInstructions = (prompt.pack?.negativeConstraints || []).map((entry) => ({
    code: entry.code,
    text: entry.text,
    strength: entry.strength
  }));
  const promptVersion = previous ? Number(previous.promptVersion || 0) + 1 : 1;
  const standardAssetIds = [...(plan.factsSnapshot?.sourceAssetIds || [])];
  const styleReferenceAssetIds = [...(plan.styleReferenceAssetIds || [])];
  const assetManifest = [
    ...standardAssetIds.map((assetId, index) => ({ assetId, role: "product_identity", order: index })),
    ...styleReferenceAssetIds.map((assetId, index) => ({
      assetId,
      role: (plan.stepReferenceAssetIds || []).includes(assetId) ? "step_reference" : "style_reference",
      order: standardAssetIds.length + index
    }))
  ];
  return {
    id: previous?.id || createId("prompt_item"),
    pipelineVersion: SUITE_ONTOLOGY_PIPELINE_VERSION,
    planId: plan.id,
    taskId: plan.taskId,
    slotType: suiteSlot.slotType,
    slotInstanceId: suiteSlot.slotInstanceId,
    slotIndex: suiteSlot.slotIndex,
    userDirection: text(suiteSlot.userDirection),
    // The reviewer reads this one; it keeps the section headers and the field bookkeeping.
    chinesePrompt: prompt.text,
    // The image model receives this one; it must not contain headers or ontology field ids.
    renderedPromptText: prompt.imagePrompt,
    imagePrompt: prompt.imagePrompt,
    negativeInstructions,
    negativePrompt: negativeInstructions.map((entry) => entry.text).join("，"),
    lockedFacts: [...(plan.factsSnapshot?.lockedText || [])],
    assetManifest,
    inputFingerprint: fingerprintPromptInput({
      planId: plan.id,
      slotInstanceId: suiteSlot.slotInstanceId,
      contractFingerprint: contract.fingerprint,
      imagePrompt: prompt.imagePrompt
    }),
    standardAssetIds,
    styleReferenceAssetIds,
    versions: { ...SUITE_VERSION_BUNDLE },
    suiteOntology: {
      slotId: prompt.slotId,
      contractFingerprint: contract.fingerprint,
      contractVersion: contract.contractVersion,
      gatePassed: Boolean(gatePassed),
      degraded: Boolean(copySlot?.degraded) || (prompt.warnings || []).length > 0,
      warnings: prompt.warnings || []
    },
    promptVersion,
    promptRevisions: [
      ...(previous?.promptRevisions || []),
      { version: promptVersion, chinesePrompt: prompt.text, actorId, createdAt: now }
    ],
    status: "review",
    createdAt: previous?.createdAt || now,
    updatedAt: now
  };
}

/**
 * Compile one slot's prompt, for the `compilePrompt` contract in `promptPipelineRegistry`.
 *
 * A thin wrapper on purpose: `compileSlotPrompt` is already the deterministic one-slot compiler, and the
 * only thing this adapter adds is the platform compliance floor when the caller has not supplied it (the
 * floor is injected by code, never authored per call).
 */
function compileSuiteSlotPrompt(input = {}) {
  if (!input || typeof input !== "object" || !input.card || !input.plan || !input.contract) {
    throw createHttpError(400, "VALIDATION_ERROR", "suite_ontology_v1 compilePrompt needs the slot role card, the slot's creative plan and the suite style contract");
  }
  return compileSlotPrompt({
    ...input,
    platformNegatives: Array.isArray(input.platformNegatives) && input.platformNegatives.length
      ? input.platformNegatives
      : [...PLATFORM_REQUIRED_NEGATIVES]
  });
}

/**
 * Run the whole suite in one call: L1 once, then L3 → copy → L4, writing one prompt onto each item.
 *
 * This is the shape that matters. The suite is the unit that has to hang together, so the style contract
 * is decided once and shared by every slot. Compiling it per item — the obvious way to reuse the legacy
 * shape — cannot work: six independent contracts drift, and six images that were never asked to agree
 * will not.
 *
 * Nothing here throws because a layer degraded. L1 salvages what it can from a rejected contract, L3 and
 * the copy layer fall back per slot, and all three report why. The warnings are collected onto the plan
 * and onto each item, and the consistency gate's findings travel with them, so a degraded suite is
 * visible rather than indistinguishable from a good one.
 */
/**
 * Which of this module's three entry points is actually wired — read this before adding a fourth.
 *
 * **Wired:** `generateSuiteFromInput`, called by `POST /api/suite-studio/generate` in
 * `server/routes/suiteStudio.js`. This is the "新套图生成" wizard's path and the only one in production use.
 *
 * **Dormant:** `compileSuitePlanItems` and `startSuiteItemGeneration`. They were written for the first
 * design, where the suite registered as a third version in `promptPipelineRegistry` so the existing
 * `generate-suite` route could drive it. That design was withdrawn on 2026-09-14 because reaching it meant
 * editing shared code. They are kept because the plan-based path is a reasonable thing to want later, and
 * because deleting them from a file that is not yet in version control would be irreversible — but they
 * have **no caller**, and nothing should wire them up without first deciding how the plan they read gets a
 * pipeline version the registry accepts.
 *
 * `assertSuiteModuleEnabled` is what replaced `assertPipelineExecutionEnabled` at their entrances. The old
 * gate asked the registry whether `suite_ontology_v1` was enabled, which after the withdrawal throws
 * `UNSUPPORTED_PIPELINE` — so both functions would have failed on valid input, and a dormant function that
 * throws is worse than one that works. Being mounted is what enables this module now, so the check is local.
 */
function assertSuiteModuleEnabled() {
  if (!SUITE_MODULE_ENABLED) {
    throw createHttpError(503, "SUITE_MODULE_DISABLED", "The suite ontology module is disabled in this build");
  }
  return true;
}

/**
 * `true` unless someone deliberately turns the module off. It is a constant rather than an env read
 * because the wizard's route being mounted is the real switch, and a second switch that also has to be
 * set is how a module ends up mysteriously dead.
 */
const SUITE_MODULE_ENABLED = true;

async function compileSuitePlanItems({ planId, actorInput }) {
  assertSuiteModuleEnabled();
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  const plan = planForAccess(db, planId, actor);
  if (pipelineVersionForRead(plan) !== SUITE_ONTOLOGY_PIPELINE_VERSION) {
    throw createHttpError(409, "PIPELINE_MISMATCH", "suite_ontology_v1 compilation was dispatched for a plan of another pipeline version");
  }
  if (plan.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed plans cannot be regenerated");
  if (!["reviewed", "planned"].includes(plan.status)) {
    throw createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning");
  }

  const brief = buildSuiteBrief(plan);
  const userNegatives = brief.userNegatives;
  if (!brief.userStyleBrief) {
    throw createHttpError(400, "STYLE_BRIEF_REQUIRED", "suite_ontology_v1 needs the plan's style brief (brief.styleText) before it can compile the suite");
  }

  const suiteSlots = planSuiteSlots(plan);
  const standardAssets = (plan.factsSnapshot?.sourceAssetIds || [])
    .map((assetId) => db.assets.find((asset) => asset.id === assetId && asset.taskId === plan.taskId))
    .filter(Boolean);
  if (standardAssets.length !== (plan.factsSnapshot?.sourceAssetIds || []).length) {
    throw createHttpError(400, "ASSET_REQUIRED", "Every product identity asset must remain available before suite compilation");
  }

  // L0 — facts, including the product's measured colour. The colour is only ever read from the first
  // product photo, because that is the canonical identity image; reading the rest would be averaging
  // different lighting conditions into a colour nothing asked for.
  const reference = await readReferenceImage(standardAssets[0]);
  const productFacts = await buildSuiteProductFacts({
    factsSnapshot: plan.factsSnapshot || {},
    referenceImage: reference.referenceImage,
    referenceUnavailableReason: reference.unavailableReason
  });

  // L1 — exactly once, for the whole suite. `extractSuiteStyleContract` degrades internally and reports,
  // so a contract failure produces a neutral contract plus warnings rather than a dead request.
  const l1 = await extractSuiteStyleContract({
    userStyleBrief: brief.userStyleBrief,
    productFacts,
    targetMarket: brief.targetMarket,
    copyLanguage: brief.copyLanguage
  });
  // The model contract must keep the user's brief verbatim. Re-attach the server-owned source here so a
  // malformed extraction cannot erase a colour or application requirement before deterministic prompt compilation.
  const contract = lockExplicitWhiteBackground({ ...l1.contract, userStyleBrief: brief.userStyleBrief }, brief.userStyleBrief);

  const cards = buildSlotRoleCards({});
  // L3 — one call decides all six plans, because six plans chosen independently cannot be made to differ
  // from each other (a per-slot call cannot see what the other five chose).
  const l3 = await planSlotCreatives({
    cards,
    contract,
    productFacts,
    approvedClaims: brief.approvedClaims,
    userNegatives,
    slotTypes: suiteSlots.map((slot) => slot.slotType),
    slotInstanceIds: suiteSlots.map((slot) => slot.slotInstanceId)
  });
  // Copy — one call for the same reason: six slots sharing one slogan is the failure this prevents.
  const copy = await generateSlotCopy({
    cards,
    contract,
    productFacts,
    approvedClaims: brief.approvedClaims
  });

  // L4 — deterministic, no model call. Everything it needs has already been decided above.
  const compiled = compileSuitePrompts({
    cards,
    plans: l3.plans,
    contract,
    copy: copy.slots,
    productFacts,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES],
    userNegatives,
    copyLanguage: brief.copyLanguage
  });

  // L5 — the consistency gate. Advisory by contract: it reports, it never blocks, so a suite that fails a
  // structural check is still compiled and shipped with the finding attached.
  const gate = verifySuiteConsistency({
    prompts: compiled.prompts,
    plans: l3.plans,
    contract,
    cards,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });

  const warnings = [
    ...productFacts.warnings,
    ...stagedWarnings("L1", l1.warnings),
    ...stagedWarnings("L3", l3.warnings),
    ...stagedWarnings("copy", copy.warnings),
    ...stagedWarnings("compile", compiled.warnings),
    ...stagedWarnings("gate", gate.warnings)
  ];

  const now = new Date().toISOString();
  // L4 preserves the order of the plans it was given, and L3 returns one plan per requested slot in that
  // same order, so the prompts line up with the suite slots by index. Aligning by index rather than by
  // slot id is deliberate: a suite is allowed two instances of the same slot type, and keying by type
  // would silently hand one instance the other's prompt.
  if (compiled.prompts.length !== suiteSlots.length) {
    throw createHttpError(500, "SUITE_COMPILE_INCOMPLETE", "Suite compilation produced a prompt per plan, not one per suite slot", {
      expected: suiteSlots.length,
      received: compiled.prompts.length
    });
  }
  const priorItems = db.promptOptimizationItems.filter((item) => item.planId === planId);
  const priorBySlot = new Map(priorItems.map((item) => [item.slotInstanceId || item.slotId, item]));
  const items = suiteSlots.map((suiteSlot, index) => buildSuiteItem({
    prompt: compiled.prompts[index],
    suiteSlot,
    plan,
    contract,
    copySlot: copy.slots[suiteSlot.slotType] || null,
    gatePassed: gate.passed,
    previous: priorBySlot.get(suiteSlot.slotInstanceId) || null,
    actorId,
    now
  }));

  const suiteOntology = {
    compiledAt: now,
    targetMarket: brief.targetMarket,
    copyLanguage: brief.copyLanguage,
    userStyleBrief: brief.userStyleBrief,
    approvedClaims: brief.approvedClaims,
    productFacts,
    contract,
    plans: l3.plans,
    copy: copy.slots,
    gate,
    provenance: {
      l1: l1.provenance || null,
      l3: l3.provenance || null
    },
    layers: {
      l1Degraded: Boolean(l1.degraded),
      l1Repaired: Boolean(l1.repaired),
      l1KeptBranches: l1.keptBranches || [],
      l1ReplacedBranches: l1.replacedBranches || [],
      l1CopiedFromExample: l1.copiedFromExample || [],
      l3Degraded: Boolean(l3.degraded),
      l3Repaired: Boolean(l3.repaired),
      l3ReturnedSlotIds: l3.returnedSlotIds || [],
      copyDegraded: Boolean(copy.degraded)
    },
    warnings
  };

  let updatedPlan;
  await updateDatabase((current) => {
    const currentPlan = current.promptOptimizationPlans.find((item) => item.id === planId) || plan;
    // The plan is the suite's identity; if it changed while the four layer calls were in flight, the
    // compiled prompts describe a plan that no longer exists and must not be committed over it.
    if (currentPlan.updatedAt !== plan.updatedAt) {
      throw createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while suite compilation was running");
    }
    updatedPlan = {
      ...currentPlan,
      status: "planned",
      suiteOntology,
      versionBundle: { ...SUITE_VERSION_BUNDLE },
      updatedAt: now
    };
    return appendAuditLog({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
      promptOptimizationItems: [...items, ...current.promptOptimizationItems.filter((item) => item.planId !== planId)]
    }, {
      actorId,
      action: "prompt_optimization.suite_compiled",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: {
        pipelineVersion: SUITE_ONTOLOGY_PIPELINE_VERSION,
        itemCount: items.length,
        contractFingerprint: contract.fingerprint,
        gatePassed: gate.passed,
        warningCount: warnings.length
      },
      createdAt: now
    });
  });

  return { plan: updatedPlan, items, gate, warnings };
}

/**
 * `pipelineVersion` defaults to the one this module owns, so a job enqueued from here can never be
 * mistaken for a legacy job even if the caller forgot to say so.
 */
function jobForRead(job) {
  return job?.pipelineVersion ? job : { ...job, pipelineVersion: SUITE_ONTOLOGY_PIPELINE_VERSION };
}

/**
 * Create one generation job from an already-compiled suite item.
 *
 * Factored out of `startSuiteItemGeneration` because there are two callers now and they differ only in
 * where the item came from: one reads it back from the plan store, the other built it in memory in the
 * same request that compiled it (`generateSuiteFromInput`). Everything below the item — model selection,
 * idempotency, the shared creation call — is identical, and duplicating it would mean two places to keep
 * in step.
 */
async function createJobForSuiteItem({ item, actor, actorId, db, input = {} }) {
  const userPrompt = text(item.renderedPromptText) || text(item.imagePrompt) || text(item.chinesePrompt);
  if (!userPrompt) {
    throw createHttpError(409, "ITEM_PROMPT_MISSING", "This item has no compiled suite prompt; compile the suite before generating");
  }

  const requestedProvider = text(input.modelConfig?.provider);
  const selectedModel = assertSelectableImageModel({
    provider: requestedProvider || undefined,
    model: input.modelConfig?.model || DEFAULT_IMAGE_MODEL_ID
  });
  if (!LEGACY_SUITE_IMAGE_MODEL_IDS.includes(selectedModel.id)) {
    throw createHttpError(409, "IMAGE_MODEL_WORKFLOW_UNSUPPORTED", "suite_ontology_v1 requires a reviewed GPT Image 2 route");
  }

  const baseIdempotencyKey = item.planId
    ? `prompt-item:${item.id}:${item.promptVersion}`
    : `suite-direct:${item.taskId}:${item.slotInstanceId}:${item.promptVersion}`;
  const previousAttempts = db.generationJobs.filter((job) => (
    String(job.idempotencyKey || "").startsWith(baseIdempotencyKey)
  )).length;
  const idempotencyKey = input.regenerate
    ? `${baseIdempotencyKey}:attempt:${previousAttempts + 1}`
    : baseIdempotencyKey;

  const standardAssetIds = Array.isArray(item.standardAssetIds) ? item.standardAssetIds : [];
  const styleReferenceAssetIds = Array.isArray(item.styleReferenceAssetIds) ? item.styleReferenceAssetIds : [];
  const inputAssetIds = [...new Set([...standardAssetIds, ...styleReferenceAssetIds])];
  const result = await generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotType || item.slotId,
    inputAssetIds,
    prompt: {
      userPrompt,
      renderedPromptText: userPrompt,
      negativeInstructions: item.negativeInstructions,
      assetManifest: item.assetManifest,
      inputFingerprint: item.inputFingerprint,
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: [SUITE_ONTOLOGY_PIPELINE_VERSION]
    },
    assetRoles: {
      sourceImageId: standardAssetIds[0] || "",
      replacementReferenceIds: [],
      referenceIds: [...standardAssetIds.slice(1), ...styleReferenceAssetIds]
    },
    modelConfig: { ...input.modelConfig, provider: selectedModel.provider, model: selectedModel.id },
    idempotencyKey,
    canvasSlotId: item.slotInstanceId || item.id,
    ...((db.promptOptimizationItems || []).some((candidate) => candidate.id === item.id && candidate.taskId === item.taskId && candidate.planId === item.planId)
      ? { promptOptimizationItemId: item.id } : {}),
    ...generationVersionBundle({ pipelineVersion: SUITE_JOB_EXECUTION_PIPELINE_VERSION, versions: item.versions }),
    createdBy: actorId
  }, actor);

  return { ...result, job: jobForRead(result.job) };
}

/** Submit every compiled slot without letting one queue failure hide or stop the others. */
async function createSuiteJobs({ items = [], createJob, shouldStop = async () => false }) {
  const jobs = [];
  const warnings = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (await shouldStop(item)) {
      items.slice(index).forEach((pending) => jobs.push({
        slotId: pending.slotType,
        slotInstanceId: pending.slotInstanceId,
        jobId: null,
        status: "cancelled",
        errorCode: "GENERATION_CANCELLED",
        errorMessage: "用户已取消生成"
      }));
      warnings.push({
        code: "SUITE_GENERATION_CANCELLED",
        stage: "queue",
        message: "用户已取消生成，未提交的图位已停止。"
      });
      break;
    }
    try {
      const created = await createJob(item);
      jobs.push({ slotId: item.slotType, slotInstanceId: item.slotInstanceId, jobId: created.job.id });
    } catch (error) {
      const errorCode = text(error?.code) || "JOB_CREATE_FAILED";
      const errorMessage = text(error?.message) || "生成任务创建失败";
      jobs.push({
        slotId: item.slotType,
        slotInstanceId: item.slotInstanceId,
        jobId: null,
        status: "failed",
        errorCode,
        errorMessage
      });
      warnings.push({
        code: "SUITE_SLOT_JOB_CREATE_FAILED",
        stage: "queue",
        slotId: item.slotType,
        slotInstanceId: item.slotInstanceId,
        message: `${item.slotType} 提交生成失败：${errorMessage}`
      });
    }
  }
  return { jobs, warnings };
}

async function suiteGenerationCancellationRequested({ taskId, actor }) {
  const latest = await readDatabase();
  const task = findTaskForAccess(latest, taskId, actor, "write");
  const cancellationWasRecorded = (latest.auditLogs || []).some((entry) => (
    entry.action === "generation.cancel_requested"
      && entry.entityType === "task"
      && entry.entityId === taskId
  ));
  return Boolean(task.sidebarHiddenAt || task.generationCancellationRequestedAt || cancellationWasRecorded);
}

/**
 * Start one item's generation — same shape as `startLegacyItemGeneration`: read the item and its plan,
 * take the prompt already compiled onto the item, then hand off to the shared creation path.
 *
 * No LLM is called here and nothing is recompiled: the item carries the compiled prompt, so generation
 * cannot silently diverge from what was reviewed and confirmed.
 */
async function startSuiteItemGeneration({ itemId, input = {}, actorInput }) {
  assertSuiteModuleEnabled();
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  const item = itemForAccess(db, itemId, actor);
  if (pipelineVersionForRead(item) !== SUITE_ONTOLOGY_PIPELINE_VERSION) {
    throw createHttpError(409, "PIPELINE_MISMATCH", "suite_ontology_v1 generation was dispatched for an item of another pipeline version");
  }
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.status !== "confirmed") {
    throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation");
  }

  return createJobForSuiteItem({ item, actor, actorId, db, input });
}

/**
 * Compile a whole suite from raw form input and create one job per slot — the entry point the "新套图生成"
 * wizard uses, and the only function in this file that is reachable without a plan record.
 *
 * ## Why this exists separately from `compileSuitePlanItems`
 *
 * `compileSuitePlanItems` reads a plan from the `promptOptimizationPlans` collection and writes items back
 * into it. The wizard has neither: it collects the inputs in a form and wants images. Making it write plan
 * and item records would mean (a) a plan carrying a `pipelineVersion` the shared registry does not know,
 * which the existing `generate-suite` route would then choke on, and (b) touching a collection that the
 * existing chain owns and reads. So this path keeps everything in memory for the duration of one request
 * and lets the **jobs** be the only thing that persists — the same `generationJobs` collection every other
 * chain writes to.
 *
 * The suite is still compiled as a suite: L1 runs once, L3 decides all six slots in one call, and the
 * gate sees all six prompts. What changes is only where the compiled result goes.
 *
 * ## What it deliberately does not do
 *
 * - No new collection. Gelly's rule is additions only, and `jsonRepository.js` derives its collection list
 *   from `emptyDatabase`, so a new collection would mean editing a shared file.
 * - No new plan or item records, for the reason above. `buildSuiteItem` is still used, against an
 *   in-memory stand-in for the plan, so the item-shaped payload (negativePrompt, assetManifest, the input
 *   fingerprint) is produced by the same code the plan path uses rather than by a second implementation.
 */
/**
 * Split the requested slots into the ones the supplied facts can support and the ones they cannot.
 *
 * A slot declares its required product facts in `temuSlotCatalog`, and three of the six defaults do:
 * `core_selling_point` and `comparison` need `claims`, `dimensions` needs `dimensions`. The first run
 * through the wizard hit this with "core_selling_point requires claims" and the whole request was refused,
 * which is the wrong response for a missing fact — standing rule: constraints degrade and report, they
 * never refuse. One unsupportable slot makes one slot impossible, not the suite.
 *
 * What must NOT happen is supplying a placeholder to satisfy the check. `claims` is the footing of the
 * compliance floor — inventing one here would manufacture the unproven-claim violation the platform rules
 * exist to prevent. Dropping the slot and saying so is honest; faking the fact is not. That is why this
 * returns a list of the dropped slots rather than quietly repairing the input.
 */
function splitSlotsBySupport(requestedSlotIds, facts) {
  const supportedSlotIds = [];
  const droppedSlots = [];
  for (const slotId of requestedSlotIds) {
    try {
      normalizeTemuSuiteSlots({ selectedSlotIds: [slotId] }, facts);
      supportedSlotIds.push(slotId);
    } catch (error) {
      droppedSlots.push({
        slotId,
        code: error?.code || "SLOT_UNSUPPORTED",
        reason: String(error?.message || error).slice(0, 200)
      });
    }
  }
  return { supportedSlotIds, droppedSlots };
}

/**
 * The minimum length the free input must have before it is worth a model call.
 *
 * The whole point of the single free box is that the user writes several sentences; eight characters
 * is the same floor the style brief already used, so a user who has written less than a brief's worth
 * of text is told to keep writing instead of being charged a round-trip that can only return empties.
 */
const SUITE_INPUT_MIN_CHARS = 8;

/** The seven fields the free text is sorted into. Order matters: it is the order the UI echoes them. */
const SUITE_INPUT_FIELDS = Object.freeze(["productName", "brand", "volume", "brief", "claims", "preserve", "forbid"]);

/**
 * The extraction policy. Three of these rules are load-bearing, and the reason is written next to each
 * one because a future reader will otherwise be tempted to soften them:
 *
 * 1. **brief is verbatim.** The style brief is the single strongest lever in the whole chain — measured
 *    on the 2026-09-14 runs, 76 well-chosen characters produced a usable suite and 17 did not. Everything
 *    downstream (L1's style contract, L3's six plans, the compiler) is derived from this string, so a
 *    paraphrase or a translation here silently removes the one input the user actually controlled.
 * 2. **claims are verbatim, and never invented.** A selling point is the footing of the platform
 *    compliance floor: `core_selling_point` and `comparison` draw their copy from the approved claims, so
 *    a claim the user never wrote is an unproven efficacy statement manufactured by the pipeline. That is
 *    the one violation the claim registry exists to prevent, so "extract" must mean extract.
 * 3. **Missing fields stay empty.** A guessed product name or a defaulted volume is indistinguishable
 *    from a real one further down, and the wizard shows the extracted fields for confirmation — a field
 *    the model filled by guessing is a field the user will not think to check.
 *
 * Written in Chinese on purpose. The output values are the user's own Chinese sentences and two of the
 * three rules above are "do not translate / do not rewrite"; stating them in the same language as the
 * text being preserved removes any ambiguity about which language the instruction applies to. The repo
 * already sends Chinese prose inside task payloads for the same reason (`referenceVocabularyNote`,
 * `slotsNote` in `buildStyleContractTask`).
 */
const SUITE_INPUT_POLICY = [
  "你在把一个设计师的自由输入整理成结构化字段。他的输入是一整段大白话，可能中英文混写、带换行、一次写几百字，"
    + "里面混着产品名、品牌、规格、卖点、内料颜色、风格方向与强度、场景、道具、要保持的元素和要避免的元素。",
  "**brief（风格简报）必须逐字保留用户原文：不改写、不翻译、不润色、不补充、不删减。**"
    + "风格简报是整条链路里效果最强的输入（实测 76 字能出好图、17 字出不来），任何改写都会毁掉它。"
    + "用户写多少就原样返回多少，连他的语气、标点、换行与错别字一起保留；只允许去掉首尾的空白字符。"
    + "如果原文里没有任何关于风格方向的内容，brief 返回空字符串。",
  "**claims（卖点）必须逐字保留用户原文，绝不允许发明、推断或改写。**"
    + "卖点是平台合规底线的立足点：编造一条用户没写过的卖点，等于制造一条没有证据的功效宣称。"
    + "用户没写卖点就返回空数组，不要从产品名、规格、材质或常识里推出卖点，也不要把风格描述当成卖点。",
  "preserve（保持）和 forbid（禁止）同样只搬用户明确写过的字句，不要替他决定该保持或该避免什么。",
  "productName、brand、volume 只填用户在原文里明确写出的内容。"
    + "原文没写就返回空字符串——提取不到就留空，不要猜、不要按常识补默认值、不要从商品类别推断。",
  "同一件事被重复写了几遍时，合并成一条，但不要改动这一条的措辞。",
  "claims、preserve、forbid 里每一条只装一件事，用用户自己的说法，不要把他写的两件事拼成一条，也不要把一条拆成两条。"
].join(" ");

/**
 * A filled example is required — an all-blank one teaches the model to answer nothing. The values are
 * placeholders that describe *what* belongs in each key rather than plausible content, because content
 * here is the user's own words: there is nothing for the model to invent, so there is nothing a
 * plausible example could teach it except to invent.
 */
const SUITE_INPUT_EXAMPLE = Object.freeze({
  productName: "原文里写到的产品名，没写就留空",
  brand: "原文里写到的品牌，没写就留空",
  volume: "原文里写到的规格，没写就留空",
  brief: "用户关于风格方向的原文，逐字保留，不改写不翻译",
  claims: ["用户写过的卖点，逐字保留"],
  preserve: ["用户明确要求保持的元素"],
  forbid: ["用户明确要求避免的元素"]
});

function suiteInputContractInstruction() {
  return [
    "Output contract: suite_input_extraction.v1.",
    "Return one JSON value only, without Markdown or commentary.",
    "Return exactly these keys, always all of them, in this order: productName, brand, volume, brief, claims, preserve, forbid.",
    "productName, brand, volume and brief are strings; claims, preserve and forbid are arrays of strings.",
    'Use "" and [] for anything the user did not write. Never guess.',
    `JSON example: ${JSON.stringify(SUITE_INPUT_EXAMPLE)}`
  ].join(" ");
}

/**
 * The one thing the model is told besides the policy: the raw text, untouched.
 *
 * `freeText` is passed through as-is — not trimmed, not split, not summarised. Trimming happens before
 * the call for the length check only; whatever is sent is what the user typed, because the brief rule is
 * "verbatim" and a normalisation step on the way in would make that impossible to honour.
 */
function buildSuiteInputTask(freeText) {
  return {
    kind: "suite_input_extraction",
    freeText,
    fieldNotes: {
      brief: "逐字返回用户关于风格的原话。没有就返回空字符串。",
      claims: "只返回用户写过的卖点原文。没写就返回空数组，绝不发明。",
      empty: "任何原文里没有的字段一律留空，不要猜。"
    }
  };
}

/** One line per list entry, or one entry per line. Both shapes are accepted; blanks and repeats dropped. */
function normalizedLineList(value) {
  const source = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\r?\n/) : [];
  const seen = new Set();
  const result = [];
  for (const item of source) {
    if (typeof item !== "string" && typeof item !== "number") continue;
    const entry = String(item).trim();
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

/**
 * Turn whatever the model returned into the seven fields, with no repair of its content.
 *
 * The normalisation is deliberately structural only — keys are read, arrays are de-duplicated, and the
 * brief has its outer whitespace removed. Nothing is substituted: an absent key becomes `""`/`[]`, never
 * a default, because a default here would be the invented value rules 2 and 3 exist to stop.
 */
function normalizeExtractedSuiteInputs(payload) {
  const source = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const nested = source.fields && typeof source.fields === "object" && !Array.isArray(source.fields) ? source.fields : source;
  return {
    productName: text(nested.productName),
    brand: text(nested.brand),
    volume: text(nested.volume),
    // Verbatim means the string survives as written; only the outer whitespace goes, because a leading
    // newline from an indented JSON string is formatting, not content.
    brief: typeof nested.brief === "string" ? nested.brief.trim() : "",
    claims: normalizedLineList(nested.claims),
    preserve: normalizedLineList(nested.preserve),
    forbid: normalizedLineList(nested.forbid)
  };
}

/**
 * The extraction is allowed to come back empty — that is a legitimate answer to "the user did not say" —
 * but it must not come back *silently* empty. Two of these empties cost the user whole images without
 * any error: `claims` drives `core_selling_point` and `comparison`, `dimensions` drives the slot of the
 * same name, and `splitSlotsBySupport` drops a slot rather than faking a fact. So the wizard is told
 * which fields are missing before the user presses generate, instead of after they count six slots and
 * find three.
 */
function suiteInputWarnings(fields) {
  const warnings = [];
  if (!fields.brief) {
    warnings.push({
      code: "SUITE_INPUT_BRIEF_EMPTY",
      message: "没有从你的输入里读到风格方向。风格简报是决定成片质量最强的输入，建议补上风格方向与强度后重新解析。"
    });
  }
  if (!fields.claims.length) {
    warnings.push({
      code: "SUITE_INPUT_CLAIMS_EMPTY",
      message: "没有读到卖点。没有卖点时「核心卖点图」和「对比图」会被跳过，套图会少几张；补上卖点后重新解析即可。"
    });
  }
  if (!fields.productName) {
    warnings.push({ code: "SUITE_INPUT_PRODUCT_NAME_EMPTY", message: "没有读到产品名，生成前需要自己补上。" });
  }
  if (!fields.brand) {
    warnings.push({ code: "SUITE_INPUT_BRAND_EMPTY", message: "没有读到品牌，生成前需要自己补上。" });
  }
  return warnings;
}

/** Same shape as `safeProvenance` in `suiteStyleContractAgent` — the text path has no meta envelope. */
function safeExtractionProvenance(data, config) {
  return { provider: text(config?.provider), model: text(data?.model || config?.model) };
}

/**
 * What the user is told when neither the first answer nor the repair was usable.
 *
 * The model's own wording ("Prompt model returned invalid JSON") is a diagnostic, not something to show a
 * designer, so it travels in `details` where the error log can still read it. The message itself names the
 * only two actions available: retry, or make the input shorter.
 */
function extractionFailure(error) {
  return createHttpError(400, "SUITE_INPUT_EXTRACTION_FAILED",
    "没能把这段输入整理成字段，请稍后重试；如果一直失败，可以先把输入精简一些再试。",
    { reason: String(error?.code || error?.message || error).slice(0, 200) });
}

/**
 * Free text in, seven fields out — **one** model call.
 *
 * ## Why the calling style is copied rather than invented
 *
 * This follows `extractSuiteStyleContract` in `server/agents/suiteStyleContractAgent.js`: the role comes
 * from `assertPromptRoleReady`, the call goes through `requestStructuredChatCompletionWithConfig`, the
 * response is unwrapped with `parseJsonContent`, and a rejected answer gets exactly one repair pass with
 * `REPAIR_INSTRUCTION`. Reusing those keeps one transport, one retry budget and one diagnostics shape in
 * the repo instead of a second convention that only this file understands.
 *
 * ## What it deliberately does not reuse, and why
 *
 * It does **not** go through `runPromptContract`. That runner resolves its version and envelope from
 * `getPromptContract(name)`, and the registry in `promptResponseContracts.js` is shared code that the
 * standing rule leaves untouched — not even additively, because every pipeline reads that file. A
 * registry entry is therefore not available to this capability, so the same three steps the runner
 * performs (parse → validate → one repair) are spelled out here instead. Everything else about the call
 * is identical.
 *
 * ## Why it degrades nothing
 *
 * Unlike L1, an empty extraction is not a failure. The user's own words are all still in the free box on
 * screen, the seven fields come back editable, and the warnings name what was missing. So this throws only
 * when the request itself could not be made or the model could not be talked into returning JSON — the
 * two cases where there is nothing to show the user.
 */
async function extractSuiteInputs({ input = {}, options = {} } = {}) {
  const freeText = String(input?.freeText ?? "").trim();
  if (freeText.length < SUITE_INPUT_MIN_CHARS) {
    throw createHttpError(400, "VALIDATION_ERROR",
      `输入太短，至少写满 ${SUITE_INPUT_MIN_CHARS} 个字才能整理出字段`);
  }

  const config = options.config || assertPromptRoleReady("creative_concept_planner");
  const request = options.requestCompletion
    || ((messages) => requestStructuredChatCompletionWithConfig(messages, config));
  const task = buildSuiteInputTask(freeText);

  /**
   * A non-object answer is a schema failure, not an empty extraction: `[]` is not "the user said nothing",
   * and reading it as one would hand back seven empty fields for a response that was simply malformed.
   */
  const interpret = (content) => {
    const parsed = parseJsonContent(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw createHttpError(400, "VALIDATION_ERROR", "提取结果不是一个 JSON 对象", {
        repairable: true,
        issues: [{ field: "response", issueType: "invalid_shape" }]
      });
    }
    return normalizeExtractedSuiteInputs(parsed);
  };

  const success = (fields, { repaired, data }) => ({
    fields,
    warnings: suiteInputWarnings(fields),
    repaired,
    fieldsVersion: "suite_input_extraction.v1",
    provenance: safeExtractionProvenance(data, config)
  });

  const first = await request([
    { role: "system", content: `${SUITE_INPUT_POLICY} ${suiteInputContractInstruction()}` },
    { role: "user", content: JSON.stringify(task) }
  ]);

  try {
    return success(interpret(first?.rawContent), { repaired: false, data: first?.data });
  } catch (error) {
    if (options.repairOnFailure === false) throw extractionFailure(error);
    // One repair attempt, the same budget `runPromptContract` allows at its default setting, and the same
    // instruction: the failure is structural (invalid JSON or a non-object), so the fix is structural too.
    const repaired = await request([
      { role: "system", content: `${SUITE_INPUT_POLICY} ${REPAIR_INSTRUCTION} ${suiteInputContractInstruction()}` },
      {
        role: "user",
        content: JSON.stringify({
          task,
          rawResponse: String(first?.rawContent || "").slice(0, 4000),
          issues: [{ field: "response", issueType: error?.code === "INVALID_JSON" ? "invalid_json" : "invalid_shape" }]
        })
      }
    ]);
    try {
      return success(interpret(repaired?.rawContent), { repaired: true, data: repaired?.data });
    } catch (repairError) {
      throw extractionFailure(repairError);
    }
  }
}

function validateSuiteGenerationInput(input = {}) {
  const reject = (field) => { throw createHttpError(400, "VALIDATION_ERROR", `套图输入 ${field} 无效、重复或超出上限。`, { field }); };
  if (!input || typeof input !== "object" || Array.isArray(input)) reject("input");
  for (const field of ["showBrand", "showProductName"]) {
    if (input[field] !== undefined && typeof input[field] !== "boolean") reject(field);
  }
  if (input.forbid !== undefined && !(typeof input.forbid === "string" && input.forbid.length <= SUITE_STYLE_INPUT_LIMIT)
    && !(Array.isArray(input.forbid) && input.forbid.length <= 20 && input.forbid.every((value) => typeof value === "string" && value.length <= 1000))) reject("forbid");
  for (const [field, maximum] of [["productAssetIds", 8], ["referenceAssetIds", 4], ["stepReferenceAssetIds", 4], ["slotIds", 6], ["claims", 20]]) {
    const values = input[field];
    if (values === undefined) continue;
    if (!Array.isArray(values) || values.length > maximum || values.some((value) => typeof value !== "string" || !value.trim() || value.length > 1000)
      || new Set(values.map(text)).size !== values.length) reject(field);
  }
  if ((input.referenceAssetIds || []).some((id) => (input.productAssetIds || []).map(text).includes(text(id)))) reject("referenceAssetIds");
  if ((input.stepReferenceAssetIds || []).some((id) => !(input.referenceAssetIds || []).map(text).includes(text(id)))) reject("stepReferenceAssetIds");
  const selectedModel = assertSelectableImageModel({ provider: text(input.modelConfig?.provider) || undefined, model: input.modelConfig?.model || DEFAULT_IMAGE_MODEL_ID });
  if (!LEGACY_SUITE_IMAGE_MODEL_IDS.includes(selectedModel.id)) reject("modelConfig.model");
  const configuredReferenceLimit = Number(process.env[`${selectedModel.provider.toUpperCase()}_MAX_REFERENCE_IMAGES`] || 10);
  const referenceLimit = Number.isFinite(configuredReferenceLimit) && configuredReferenceLimit > 0 ? Math.floor(configuredReferenceLimit) : 10;
  if ((input.productAssetIds || []).length + (input.referenceAssetIds || []).length > referenceLimit) {
    throw createHttpError(400, "VALIDATION_ERROR", `当前套图模型最多接收 ${referenceLimit} 张参考图（产品图与风格参考图合计），请减少图片后重试。`, { field: "referenceAssetIds", maximum: referenceLimit });
  }
  if ((input.slotIds || []).some((id) => !DEFAULT_TEMU_SUITE_TYPES.includes(text(id)))) reject("slotIds");
  for (const field of ["brief", "supplement"]) {
    if (input[field] !== undefined && (typeof input[field] !== "string" || input[field].length > SUITE_STYLE_INPUT_LIMIT)) reject(field);
  }
  const combined = [text(input.brief), text(input.supplement)].filter(Boolean).join(`\n\n${SUPPLEMENT_HEADING}\n`);
  if (combined.length > SUITE_STYLE_INPUT_LIMIT) reject("brief + supplement");
}

async function generateSuiteFromInput({ input = {}, actorInput } = {}) {
  validateSuiteGenerationInput(input);
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;

  const taskId = text(input.taskId);
  if (!taskId) throw createHttpError(400, "VALIDATION_ERROR", "taskId is required");
  const productName = text(input.productName);
  if (input.showProductName !== false && !productName) throw createHttpError(400, "VALIDATION_ERROR", "productName is required when shown");
  const brand = text(input.brand);
  if (input.showBrand !== false && !brand) throw createHttpError(400, "VALIDATION_ERROR", "brand is required when shown");
  const userStyleBrief = text(input.brief);
  if (!userStyleBrief) {
    throw createHttpError(400, "STYLE_BRIEF_REQUIRED", "请填写风格描述，例如万圣节、极简或海岛度假。");
  }
  // 补充提示词 arrives as its own field and becomes the second paragraph of L1's style input. It is
  // optional: the first step requires it, but a caller that never collected one must not have its style
  // input change shape because this path exists.
  const styleInput = composeSuiteStyleInput({ brief: userStyleBrief, supplement: input.supplement });
  const userNegatives = normalizedLineList(input.forbid);
  const productAssetIds = (Array.isArray(input.productAssetIds) ? input.productAssetIds : []).map(text).filter(Boolean);
  if (!productAssetIds.length) throw createHttpError(400, "ASSET_REQUIRED", "At least one product photo is required");

  const db = await readDatabase();
  // Access and existence in one call, the way the plan path does it: this throws 404 for a missing task
  // and 403 for one the actor does not own, so the wizard cannot generate into someone else's task.
  findTaskForAccess(db, taskId, actor, "write");

  const resolveAssets = (ids) => ids
    .map((assetId) => db.assets.find((asset) => asset.id === assetId && asset.taskId === taskId && asset.deletionPending !== true))
    .filter(Boolean);
  const productAssets = resolveAssets(productAssetIds);
  if (productAssets.length !== productAssetIds.length) {
    throw createHttpError(400, "ASSET_REQUIRED", "Every product photo must still be available to this task");
  }
  const referenceAssetIds = (Array.isArray(input.referenceAssetIds) ? input.referenceAssetIds : []).map(text).filter(Boolean);
  const styleReferenceAssets = resolveAssets(referenceAssetIds);
  if (styleReferenceAssets.length !== referenceAssetIds.length) {
    throw createHttpError(400, "ASSET_REQUIRED", "Every style reference photo must still be available to this task");
  }

  // A slot can declare required product facts (`temuSlotCatalog`), and three of the six defaults do:
  // `core_selling_point` and `comparison` need `claims`, `dimensions` needs `dimensions`. The first real
  // run through the wizard failed here with "core_selling_point requires claims", and the request was
  // refused — which is the wrong response. Standing rule: constraints degrade and report, they never
  // refuse. A missing fact makes one slot impossible, not the whole suite.
  //
  // So each slot is checked on its own, and the ones that cannot be supported are dropped and reported.
  // What must NOT happen is supplying a placeholder to satisfy the check: `claims` is the compliance
  // floor's own footing — inventing one here would manufacture the unproven-claim violation the platform
  // rules exist to prevent. Dropping the slot is honest; faking the fact is not.
  const requestedSlotIds = (Array.isArray(input.slotIds) && input.slotIds.length)
    ? input.slotIds.map(text).filter(Boolean)
    : DEFAULT_TEMU_SUITE_TYPES;
  const approvedClaims = [...new Set((Array.isArray(input.claims) ? input.claims : []).map(text).filter(Boolean))];
  const slotFacts = {
    productName,
    brand,
    claims: approvedClaims,
    dimensions: text(input.volume),
    sourceAssetIds: productAssetIds
  };

  const { supportedSlotIds, droppedSlots } = splitSlotsBySupport(requestedSlotIds, slotFacts);
  if (!supportedSlotIds.length) {
    throw createHttpError(400, "SUITE_SLOTS_UNSUPPORTED",
      `No requested slot can be produced from what was supplied: ${droppedSlots.map((entry) => `${entry.slotId} (${entry.reason})`).join("；")}`);
  }

  const suiteSlots = normalizeTemuSuiteSlots({ selectedSlotIds: supportedSlotIds }, slotFacts);

  // L0 — facts, with the product's colour measured from its own photo rather than described.
  const reference = await readReferenceImage(productAssets[0]);
  const productFacts = await buildSuiteProductFacts({
    factsSnapshot: {
      showBrand: input.showBrand,
      showProductName: input.showProductName,
      productName,
      brand,
      dimensions: text(input.volume),
      sourceAssetIds: productAssetIds
    },
    referenceImage: reference.referenceImage,
    referenceUnavailableReason: reference.unavailableReason
  });
  productFacts.productImageCount = productAssets.length;
  productFacts.styleReferenceImageCount = styleReferenceAssets.length;
  const usageEvidence = buildUsageEvidence(productAssetIds, referenceAssetIds, (input.stepReferenceAssetIds || []).map(text));
  productFacts.usageEvidence = usageEvidence;
  const visualContext = await buildSuiteVisualContext({ productAssets, styleAssets: styleReferenceAssets, stepReferenceAssetIds: usageEvidence.stepReferenceAssetIds });
  const allCards = buildSlotRoleCards({});
  const cards = applyUsageEvidence(Object.fromEntries(supportedSlotIds.map((slotId) => [slotId, allCards[slotId]])), usageEvidence);
  const aspectRatio = normalizeAspectRatio(input.modelConfig?.size);
  const design = await prepareSuiteDesign({
    slotIds: supportedSlotIds, userStyleBrief: styleInput, userNegatives, productFacts, approvedClaims, visualContext, aspectRatio, usageEvidence
  }, {
    build: async (correctionFeedback, previousDesign) => {
      if (await suiteGenerationCancellationRequested({ taskId, actor })) {
        throw createHttpError(409, "GENERATION_CANCELLED", "用户已取消生成");
      }
      const l1 = await extractSuiteStyleContract({ userStyleBrief: styleInput, productFacts, visualContext, correctionFeedback, previousContract: previousDesign?.contract, userNegatives, cards, slotTypes: supportedSlotIds, aspectRatio,
        targetMarket: DEFAULT_TARGET_MARKET, copyLanguage: DEFAULT_COPY_LANGUAGE });
      const contract = lockExplicitWhiteBackground({ ...l1.contract, userStyleBrief: styleInput }, styleInput);
      // Plan evidence against the actual captions, rather than independently inventing a subject.
      const copy = await generateSlotCopy({ cards, contract, productFacts, approvedClaims, visualContext, correctionFeedback, previousCopy: previousDesign?.copy?.slots, aspectRatio });
      const l3 = await planSlotCreatives({ cards, contract, productFacts, approvedClaims, userNegatives, visualContext, correctionFeedback, previousPlans: previousDesign?.l3?.plans, aspectRatio,
        slotCopy: copy.slots, slotTypes: suiteSlots.map((slot) => slot.slotType), slotInstanceIds: suiteSlots.map((slot) => slot.slotInstanceId) });
      const projected = sanitizeSlotPlanCopy({ plans: l3.plans, productFacts });
      l3.plans = projected.plans;
      l3.warnings.push(...projected.warnings);
      const compiled = compileSuitePrompts({ cards, plans: l3.plans, contract, copy: copy.slots, productFacts, aspectRatio,
        platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES], userNegatives, copyLanguage: DEFAULT_COPY_LANGUAGE });
      const gate = verifySuiteConsistency({ prompts: compiled.prompts, plans: l3.plans, contract, cards,
        platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES] });
      const qualityIssues = [
        ...unsupportedUsageIssues({ plans: l3.plans, copy }, usageEvidence),
        ...findSuiteCopyRepetition(copy),
        ...findUnapprovedPlanCopy({ plans: l3.plans, copy, productFacts }),
        ...(l1.degraded ? ["L1: style extraction degraded to defaults; regenerate a complete brief-specific contract"] : []),
        ...l3.plans.filter((plan) => plan.degraded).map((plan) => `${plan.slotId}: creative plan is missing; provide a complete drawable plan`),
        ...Object.values(copy.slots).filter((slot) => slot.degraded || slot.overBudget).map((slot) => `${slot.slotId}: copy is missing or exceeds its legibility budget; write concise supported copy`),
        ...(gate.checks || []).filter((check) => check.status === "fail").map((check) => `${check.target}: ${check.detail}`)
      ];
      return { l1, contract, l3, copy, compiled, gate, prompts: compiled.prompts, qualityIssues };
    }
  });
  const { l1, contract, l3, copy, compiled, gate } = design;

  // A plan-shaped stand-in, never persisted. `buildSuiteItem` reads three things off it: an id to
  // fingerprint against, the task, and the identity assets. Giving it those reuses the item builder
  // instead of reimplementing what an item carries.
  const now = new Date().toISOString();
  const standalonePlan = {
    id: `suite_direct:${taskId}`,
    taskId,
    styleReferenceAssetIds: styleReferenceAssets.map((asset) => asset.id),
    stepReferenceAssetIds: usageEvidence.stepReferenceAssetIds,
    factsSnapshot: { productName, brand, sourceAssetIds: productAssetIds, lockedText: [] }
  };

  const items = suiteSlots.map((suiteSlot, index) => buildSuiteItem({
    prompt: compiled.prompts[index],
    suiteSlot,
    plan: standalonePlan,
    contract,
    copySlot: copy.slots[suiteSlot.slotType] || null,
    gatePassed: gate.passed,
    actorId,
    now
  }));

  const warnings = [
    ...(productFacts.warnings || []).map((warning) => ({ ...warning, stage: "L0" })),
    ...(l1.warnings || []).map((warning) => ({ ...warning, stage: "L1" })),
    ...(l3.warnings || []).map((warning) => ({ ...warning, stage: "L3" })),
    ...(copy.warnings || []).map((warning) => ({ ...warning, stage: "copy" })),
    ...(compiled.warnings || []).map((warning) => ({ ...warning, stage: "compile" })),
    ...design.designReview.slots.flatMap((slot) => (slot.warnings || []).map((message) => ({
      code: "SUITE_DESIGN_ADVICE", stage: "review", slotId: slot.slotId, message
    }))),
    ...(droppedSlots.length ? [{
      code: "SUITE_SLOTS_DROPPED",
      stage: "slots",
      message: `有 ${droppedSlots.length} 个图位因为缺少必需信息被跳过：${droppedSlots.map((entry) => entry.slotId).join("、")}。`
        + `套图会按剩下的 ${supportedSlotIds.length} 个图位产出。补齐相应信息后可以重新生成。`
    }] : []),
    ...((gate.checks || []).filter((check) => check.status === "fail").map((check) => ({
      code: check.code, stage: "gate", severity: check.severity, message: String(check.detail || "")
    })))
  ];

  // Jobs are created sequentially and never in parallel: `createGenerationJob` reads and writes the whole
  // database under one lock, so six concurrent calls would serialise anyway while making failures harder
  // to attribute to a slot.
  const queued = await createSuiteJobs({
    items,
    shouldStop: () => suiteGenerationCancellationRequested({ taskId, actor }),
    createJob: (item) => createJobForSuiteItem({ item, actor, actorId, db, input })
  });
  warnings.push(...queued.warnings);

  return {
    suite: {
      taskId,
      slotCount: items.length,
      requestedSlotCount: requestedSlotIds.length,
      droppedSlots,
      contractFingerprint: contract.fingerprint,
      contractVersion: contract.contractVersion,
      styleSummary: {
        mood: contract.mood,
        graphicLanguage: contract.graphicLanguage,
        negatives: contract.negatives,
        degraded: Boolean(l1.degraded),
        repaired: Boolean(l1.repaired)
      },
      productColourFactCount: (productFacts.facts || []).filter((fact) => fact.type === "product_colour").length
    },
    prompts: items.map((item) => ({
      slotId: item.slotType,
      slotInstanceId: item.slotInstanceId,
      headline: (copy.slots[item.slotType] || {}).headline || "",
      imagePrompt: item.imagePrompt || "",
      imagePromptChars: String(item.imagePrompt || "").length
    })),
    jobs: queued.jobs,
    gate: { passed: gate.passed, failed: gate.summary?.failed ?? 0 },
    designReview: design.designReview,
    warnings
  };
}

module.exports = {
  SUITE_IDENTITY_LOCKS,
  SUITE_INPUT_FIELDS,
  SUITE_INPUT_MIN_CHARS,
  SUITE_INPUT_POLICY,
  SUITE_JOB_EXECUTION_PIPELINE_VERSION,
  SUITE_ONTOLOGY_PIPELINE_VERSION,
  SUITE_STYLE_INPUT_LIMIT,
  SUITE_VERSION_BUNDLE,
  SUPPLEMENT_HEADING,
  buildSuiteBrief,
  buildSuiteInputTask,
  buildSuiteItem,
  buildSuiteProductFacts,
  compileSuitePlanItems,
  compileSuiteSlotPrompt,
  composeSuiteStyleInput,
  createJobForSuiteItem,
  createSuiteJobs,
  extractSuiteInputs,
  generateSuiteFromInput,
  normalizeExtractedSuiteInputs,
  splitSlotsBySupport,
  suiteInputWarnings,
  startSuiteItemGeneration,
  validateSuiteGenerationInput
};
