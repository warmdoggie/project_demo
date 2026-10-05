const assert = require("node:assert/strict");
const sharp = require("sharp");

const {
  SUITE_IDENTITY_LOCKS,
  SUITE_INPUT_FIELDS,
  SUITE_INPUT_MIN_CHARS,
  SUITE_INPUT_POLICY,
  SUITE_JOB_EXECUTION_PIPELINE_VERSION,
  SUITE_STYLE_INPUT_LIMIT,
  SUPPLEMENT_HEADING,
  splitSlotsBySupport,
  SUITE_ONTOLOGY_PIPELINE_VERSION,
  buildSuiteBrief,
  buildSuiteInputTask,
  buildSuiteItem,
  buildSuiteProductFacts,
  compileSuiteSlotPrompt,
  composeSuiteStyleInput,
  createSuiteJobs,
  extractSuiteInputs,
  normalizeExtractedSuiteInputs,
  suiteInputWarnings
} = require("../services/suiteOntologyPipelineService");
const { createSuiteStyleContract, validateSuiteStyleContract, PLATFORM_REQUIRED_NEGATIVES } = require("../visualOntology/suiteStyleContract");
const { buildStyleContractTask } = require("../agents/suiteStyleContractAgent");
const { SUPPORTED_SLOT_IDS, buildSlotRoleCards } = require("../visualOntology/slotRoleCards");
const { assembleSlotCreativePlans, buildSlotCreativeBriefs, validateRawSlotCreativePlans } = require("../visualOntology/slotCreativePlan");
const { compileSuitePrompts } = require("../visualOntology/promptSegmentCompiler");
const { verifySuiteConsistency } = require("../visualOntology/suiteConsistencyGate");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

/**
 * suite_ontology_v1 adapter — the wiring, not the layers.
 *
 * The four layers (L1/L3/copy/L4) already have their own regression scripts. What is untested without
 * this file is the thing this module adds: that a plan's brief is read from the right fields, that the
 * product's colour is measured or honestly skipped, that one compiled prompt is written onto an item in
 * a shape the existing suite generation path can consume, and that the registry is wired to it.
 *
 * Everything here is deterministic. L1/L3/copy need a model, so they are not exercised — but their
 * *outputs* are built directly from the same public constructors the real layers use, which is what makes
 * the adapter's consumption of them verifiable.
 *
 * Synthetic images are used for the colour cases so the expectations are exact and nothing depends on a
 * file outside the repository.
 */

const SLOT_INSTANCES = SUPPORTED_SLOT_IDS.map((_, index) => `suite_slot_${String(index + 1).padStart(2, "0")}`);
const ontology = getOntologyCatalog();
const fieldById = new Map(ontology.fields.map((field) => [field.fieldId, field]));

function legalCandidates(fieldId) {
  const field = fieldById.get(fieldId);
  if (field.dataType === "number") {
    return field.allowedValues.includes("positive_integer") ? [1, 2] : [0.4, 0.7];
  }
  return field.allowedValues.slice(0, 2);
}

function contract() {
  return createSuiteStyleContract({
    userStyleBrief: "豆沙色系，温柔雾面",
    palette: { roles: { primary: "dusty rose #B57A7A", secondary: "warm cream #E8D5CE", neutral: "pale greige #C9BEB8", accent: "caramel rose #9E6B6B" }, brightness: "bright overall, warmed slightly" },
    lighting: { keyLight: "a large softbox high and left, feathered", fillLight: "a weak frontal bounce", shadowStyle: "a soft contact shadow", contrast: "low contrast, shadows open" },
    materialRendering: ["the gloss reads as a fine matte powder"],
    typography: { voice: "a light editorial serif", scaleRatio: "headline three times the supporting line", alignment: "flush left" },
    graphicLanguage: "one hairline rule plus a small outlined badge carrying the wordmark",
    backgroundFamily: { description: "all studio sweeps in the same warm-white family", members: ["a seamless white sweep", "a pale rose radial gradient", "a warm off-white with a faint glow"] },
    density: "composed, with about half the canvas open",
    mood: ["soft", "premium"],
    negatives: ["no second product"]
  });
}

function rawPlans(cards) {
  return {
    plans: SUPPORTED_SLOT_IDS.map((slotId, index) => ({
      slotId,
      rationale: `frame ${index + 1} is composed around its own job`,
      variations: cards[slotId].variationAxes.map((fieldId) => ({ fieldId, candidates: legalCandidates(fieldId) })),
      expressions: {
        layoutGrammar: `the headline hangs from the upper left (${slotId})`,
        productPlacement: "the product occupies the lower-right third",
        productBase: `the product rests on ${slotId}-specific support`,
        props: [],
        graphicTreatment: `one graphic device for ${slotId}`,
        themeExpression: `the theme is expressed through a distinct treatment for ${slotId}`
      }
    }))
  };
}

function suiteFixture() {
  const style = contract();
  const cards = buildSlotRoleCards({});
  const briefs = buildSlotCreativeBriefs({
    cards, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES
  });
  const assembled = assembleSlotCreativePlans(validateRawSlotCreativePlans(rawPlans(cards)), briefs);
  const compiled = compileSuitePrompts({
    cards,
    plans: assembled.plans,
    contract: style,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  const gate = verifySuiteConsistency({
    prompts: compiled.prompts,
    plans: assembled.plans,
    contract: style,
    cards,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  return { style, cards, plans: assembled.plans, prompts: compiled.prompts, gate };
}

function solid(width, height, background) {
  return sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
}

async function withInset(scene, inset, { top, left }) {
  return sharp(scene).composite([{ input: inset, top, left }]).png().toBuffer();
}

const ROSE = { r: 170, g: 90, b: 105 };
const BLACK = { r: 10, g: 10, b: 12 };
const GREY_SCENE = { r: 150, g: 148, b: 145 };

async function main() {
  const attemptedSlots = [];
  const queued = await createSuiteJobs({
    items: [
      { slotType: "hero", slotInstanceId: "slot_1" },
      { slotType: "usage_scene", slotInstanceId: "slot_2" },
      { slotType: "product_detail", slotInstanceId: "slot_3" }
    ],
    createJob: async (item) => {
      attemptedSlots.push(item.slotType);
      if (item.slotType === "usage_scene") throw Object.assign(new Error("queue unavailable"), { code: "QUEUE_DOWN" });
      return { job: { id: `job_${item.slotType}` } };
    }
  });
  assert.deepEqual(attemptedSlots, ["hero", "usage_scene", "product_detail"],
    "A failed slot does not stop later slots from being submitted");
  assert.deepEqual(queued.jobs, [
    { slotId: "hero", slotInstanceId: "slot_1", jobId: "job_hero" },
    { slotId: "usage_scene", slotInstanceId: "slot_2", jobId: null, status: "failed", errorCode: "QUEUE_DOWN", errorMessage: "queue unavailable" },
    { slotId: "product_detail", slotInstanceId: "slot_3", jobId: "job_product_detail" }
  ], "The response preserves successful jobs and identifies the failed slot in place");
  assert.deepEqual(queued.warnings, [{
    code: "SUITE_SLOT_JOB_CREATE_FAILED",
    stage: "queue",
    slotId: "usage_scene",
    slotInstanceId: "slot_2",
    message: "usage_scene 提交生成失败：queue unavailable"
  }], "A slot submission failure is returned as a readable warning");

  const cancellationChecks = [];
  const cancelled = await createSuiteJobs({
    items: [
      { slotType: "hero", slotInstanceId: "slot_1" },
      { slotType: "usage_scene", slotInstanceId: "slot_2" },
      { slotType: "product_detail", slotInstanceId: "slot_3" }
    ],
    shouldStop: async (item) => {
      cancellationChecks.push(item.slotType);
      return item.slotType === "usage_scene";
    },
    createJob: async (item) => ({ job: { id: `job_${item.slotType}` } })
  });
  assert.deepEqual(cancellationChecks, ["hero", "usage_scene"],
    "Cancellation is checked before each slot and stops checking once requested");
  assert.deepEqual(cancelled.jobs, [
    { slotId: "hero", slotInstanceId: "slot_1", jobId: "job_hero" },
    { slotId: "usage_scene", slotInstanceId: "slot_2", jobId: null, status: "cancelled", errorCode: "GENERATION_CANCELLED", errorMessage: "用户已取消生成" },
    { slotId: "product_detail", slotInstanceId: "slot_3", jobId: null, status: "cancelled", errorCode: "GENERATION_CANCELLED", errorMessage: "用户已取消生成" }
  ], "Cancellation keeps completed submissions and marks every unsubmitted slot without creating it");
  assert.deepEqual(cancelled.warnings, [{
    code: "SUITE_GENERATION_CANCELLED",
    stage: "queue",
    message: "用户已取消生成，未提交的图位已停止。"
  }], "Cancellation is reported once instead of as six unrelated queue failures");
  // --- field mapping: styleText and claimCandidates are the only sources -------------------------
  const brief = buildSuiteBrief({
    brief: {
      styleText: "干净的白底棚拍，雾面质感",
      claimCandidates: ["不粘腻", "不粘腻", "双头"],
      appearanceText: "must not be read",
      preserve: ["must not be read either"],
      forbid: ["不要圆形徽章", "", "不要圆形徽章", "No hands"]
    }
  });
  assert.equal(brief.userStyleBrief, "干净的白底棚拍，雾面质感",
    "userStyleBrief comes from brief.styleText, the user's own words");
  assert.deepEqual(brief.approvedClaims, ["不粘腻", "双头"],
    "approvedClaims comes from brief.claimCandidates, de-duplicated");
  assert.deepEqual(brief.userNegatives, ["不要圆形徽章", "No hands"],
    "The saved plan's user prohibitions are preserved, de-duplicated and ready for L3 planning");
  assert.equal(brief.copyLanguage, "en", "The suite ships English copy");
  assert.equal(brief.targetMarket, "north_america", "The suite targets the default market");

  // --- L0: brand becomes the must-appear wording verbatim ---------------------------------------
  const branded = await buildSuiteProductFacts({
    factsSnapshot: { productName: "双头唇釉", brand: "heci BEAUTY", dimensions: "6ml", packageText: ["dual-ended tube"] }
  });
  assert.deepEqual(branded.identityLocks, [...SUITE_IDENTITY_LOCKS],
    "The identity locks are the three the reference run preserved");
  assert.deepEqual(branded.mustAppear, ['the brand wordmark "heci BEAUTY", spelled exactly and legible'],
    "mustAppear is the exact wording the reference run proved legible, with the brand quoted");
  assert.equal(branded.facts.find((fact) => fact.type === "brand").value, "heci BEAUTY", "The brand is an exact fact");
  assert.equal(branded.facts.find((fact) => fact.type === "dimensions").value, "6ml", "Dimensions travel as a fact");
  assert.equal(branded.facts.some((fact) => fact.type === "product_colour"), false,
    "With no photo attached the colour is not asserted");
  assert.equal(branded.warnings.some((warning) => warning.code === "SUITE_PRODUCT_COLOUR_SKIPPED"), true,
    "A missing photo is reported rather than silently skipped");

  const unbranded = await buildSuiteProductFacts({ factsSnapshot: { productName: "x" } });
  assert.deepEqual(unbranded.mustAppear, [],
    "A product with no brand must not invent a wordmark to render");

  // --- L0: a readable photo becomes one measured colour fact ------------------------------------
  const clean = await withInset(
    await solid(600, 600, BLACK),
    await solid(300, 500, ROSE),
    { top: 50, left: 150 }
  );
  const measured = await buildSuiteProductFacts({
    factsSnapshot: { productName: "双头唇釉", brand: "heci BEAUTY" },
    referenceImage: { buffer: clean }
  });
  const colourFact = measured.facts.find((fact) => fact.type === "product_colour");
  assert.equal(Boolean(colourFact), true, "A readable product photo yields the product's own colour");
  assert.equal(colourFact.lockLevel, "exact", "The measured colour is an exact fact, not a preference");
  assert.equal(colourFact.confidence, "high", "The fact carries the confidence it was measured at");
  assert.match(colourFact.value, /as photographed/, "The fact attributes the colour to the photo");
  assert.equal(productHexesString(measured).includes("#"), true, "The measured hex reaches the fact value");

  // --- L0: an unreadable photo yields no fact, and says why -------------------------------------
  const scene = await withInset(
    await solid(1000, 1000, GREY_SCENE),
    await solid(120, 120, ROSE),
    { top: 440, left: 440 }
  );
  const unreadable = await buildSuiteProductFacts({
    factsSnapshot: { productName: "x", brand: "y" },
    referenceImage: { buffer: scene }
  });
  assert.equal(unreadable.facts.some((fact) => fact.type === "product_colour"), false,
    "A low-confidence photo must produce no colour fact — asking beats asserting a guess");
  assert.equal(unreadable.warnings.some((warning) => warning.code === "SUITE_PRODUCT_COLOUR_UNMEASURED"), true,
    "The low-confidence verdict is reported instead of a colour");

  // --- compilePrompt contract -------------------------------------------------------------------
  const fixture = suiteFixture();
  const slotId = SUPPORTED_SLOT_IDS[0];
  const slotPlan = fixture.plans.find((plan) => plan.slotId === slotId);
  const priorityBrief = "所有图片纯白底，字体不能太大，不要复杂排版，不要镜子、大理石和透明亚克力。";
  const single = compileSuiteSlotPrompt({
    card: fixture.cards[slotId],
    plan: slotPlan,
    contract: fixture.style,
    productFacts: branded
  });
  assert.equal(typeof single.text, "string", "The human rendering is returned");
  assert.equal(typeof single.imagePrompt, "string", "The model rendering is returned");
  assert.notEqual(single.text, single.imagePrompt, "The two renderings are different on purpose");
  assert.match(single.imagePrompt, /attached product photo is the single source of truth/i,
    "The product photo is stated as authoritative when facts are supplied");
  assert.match(single.imagePrompt, /heci BEAUTY/,
    "The must-appear wordmark reaches the compiled prompt");
  const skinToneBrief = "黑色星期五购物节风格，潮流时尚，欧美女模特，面霜膏体为贴近肤色的颜色。";
  const briefLockedStyle = compileSuiteSlotPrompt({
    card: fixture.cards[slotId],
    plan: slotPlan,
    contract: { ...fixture.style, userStyleBrief: skinToneBrief },
    productFacts: branded
  });
  assert.match(briefLockedStyle.imagePrompt, new RegExp(skinToneBrief),
    "The exact user style brief reaches the image prompt so application colour requirements are not lost in L1 extraction");
  const priorityPrompt = compileSuiteSlotPrompt({
    card: fixture.cards[slotId],
    plan: slotPlan,
    contract: { ...fixture.style, userStyleBrief: priorityBrief },
    productFacts: branded
  });
  assert.match(priorityPrompt.imagePrompt, /highest-priority visual specification/i,
    "The generated prompt states that the user's style brief outranks generated style suggestions");
  assert.equal(priorityPrompt.imagePrompt.trim().endsWith(priorityBrief), true,
    "The exact user style brief is repeated as the final visual authority");
  assert.match(priorityPrompt.imagePrompt, /Product identity images define the product\. Style reference images may influence art direction only/i,
    "The image prompt separates product identity references from style references");
  assert.match(priorityPrompt.imagePrompt, /Reference image roles follow upload order: product identity images are uploaded first/i,
    "The image prompt makes the product-first and style-reference order explicit");
  assert.throws(() => compileSuiteSlotPrompt({ plan: slotPlan }), (error) => error?.code === "VALIDATION_ERROR",
    "A compile without a card or contract is rejected");
  assert.equal(single.pack.negativeConstraints.some((entry) => entry.sourceRef.startsWith("l0:platform")), true,
    "The platform compliance floor is injected when the caller supplies none");

  // --- the write-back shape the suite generation path consumes ----------------------------------
  const plan = {
    id: "prompt_plan_suite_1",
    taskId: "task_1",
    factsSnapshot: { sourceAssetIds: ["asset_1"], lockedText: ["heci BEAUTY"] },
    styleReferenceAssetIds: ["reference_1"]
  };
  const built = fixture.prompts.map((prompt, index) => buildSuiteItem({
    prompt,
    suiteSlot: { slotInstanceId: SLOT_INSTANCES[index], slotIndex: index + 1, slotType: prompt.slotId, userDirection: "" },
    plan,
    contract: fixture.style,
    copySlot: null,
    gatePassed: fixture.gate.passed,
    previous: null,
    actorId: "designer_1",
    now: "2026-09-14T00:00:00.000Z"
  }));
  assert.equal(built.length, 6, "One item per slot");
  built.forEach((item) => {
    assert.equal(item.pipelineVersion, SUITE_ONTOLOGY_PIPELINE_VERSION, "Each item declares its pipeline");
    assert.equal(item.renderedPromptText, item.imagePrompt,
      "The generator prompt is the English image rendering, not the sectioned text");
    assert.notEqual(item.chinesePrompt, item.imagePrompt,
      "The reviewer still sees the readable structured prompt");
    assert.equal(item.chinesePrompt.length > 0, true, "confirmPlan requires a non-empty chinesePrompt");
    assert.equal(item.slotIndex >= 1, true, "The suite generation path sorts items by slotIndex");
    assert.equal(item.negativePrompt.length > 0, true, "Negatives are joined for the generation path");
    assert.deepEqual(item.assetManifest, [
      { assetId: "asset_1", role: "product_identity", order: 0 },
      { assetId: "reference_1", role: "style_reference", order: 1 }
    ], "Product and style references are both handed to the model with explicit roles");
    assert.deepEqual(item.standardAssetIds, ["asset_1"], "Product identity assets remain separate from style references");
    assert.deepEqual(item.styleReferenceAssetIds, ["reference_1"], "Style references remain separate from product identity assets");
    assert.equal(item.suiteOntology.contractFingerprint, fixture.style.fingerprint,
      "The item records the contract it was compiled from");
  });

  const creativeBriefs = buildSlotCreativeBriefs({
    cards: fixture.cards,
    contract: { ...fixture.style, userStyleBrief: priorityBrief },
    slotTypes: [...SUPPORTED_SLOT_IDS],
    slotInstanceIds: SLOT_INSTANCES
  });
  assert.equal(creativeBriefs.every((brief) => !brief.backgroundMember), true,
    "Slot planning must not inject a different background when the user brief owns the visual direction");

  const first = built[0];
  const recompiled = buildSuiteItem({
    prompt: fixture.prompts[0],
    suiteSlot: { slotInstanceId: SLOT_INSTANCES[0], slotIndex: 1, slotType: fixture.prompts[0].slotId, userDirection: "" },
    plan,
    contract: fixture.style,
    copySlot: null,
    gatePassed: true,
    previous: first,
    actorId: "designer_1",
    now: "2026-09-14T01:00:00.000Z"
  });
  assert.equal(recompiled.id, first.id, "A recompile keeps the item id, so generated images are not orphaned");
  assert.equal(recompiled.promptVersion, 2, "A recompile bumps the prompt version");
  assert.equal(recompiled.promptRevisions.length, 2, "The revision history is carried forward");

  // --- how the suite reaches generation, after the registry route was withdrawn -------------------
  //
  // The first version of this module plugged into `promptPipelineRegistry` as a third pipeline version.
  // That was withdrawn the same day: Gelly's rule is that the existing chains keep a working fallback, so
  // shared code does not change at all — not even additively, because the registry is a file every
  // pipeline reads. The module has its own router instead, and the assertions below pin the consequences.
  const registry = require("../services/promptPipelineRegistry");
  const service = require("../services/suiteOntologyPipelineService");
  assert.equal(registry.assertPipelineSupported("legacy_v5"), "legacy_v5", "The two original pipelines are still supported");
  assert.equal(registry.assertPipelineSupported("identity_creative_v1"), "identity_creative_v1", "And still resolve, unchanged");
  assert.throws(
    () => registry.getPromptPipeline(SUITE_ONTOLOGY_PIPELINE_VERSION),
    /Unsupported prompt pipeline/,
    "The shared registry does not know suite_ontology_v1 — reaching it through the existing suite route would have meant editing shared code"
  );
  assert.equal(SUITE_JOB_EXECUTION_PIPELINE_VERSION, "legacy_v5",
    "Suite jobs execute on the plain path, so generationRunner's five assertPipelineExecutionEnabled gates accept them");
  assert.match(service.createJobForSuiteItem.toString(), /createGenerationJob/,
    "Generation goes through the shared service; there is no parallel job executor in this module");
  assert.match(service.createJobForSuiteItem.toString(), /SUITE_JOB_EXECUTION_PIPELINE_VERSION/,
    "The job's execution label comes from the named constant, not a literal");
  assert.match(service.createJobForSuiteItem.toString(), /assistScopes: \[SUITE_ONTOLOGY_PIPELINE_VERSION\]/,
    "Provenance is recorded where nothing validates it: assistScopes carries the suite version on the job");
  assert.equal(typeof service.generateSuiteFromInput, "function",
    "The wizard's entry point exists and compiles a suite without any plan record");
  // 补充提示词这条通路必须在真正被调用的那个入口上，而不是只存在于一个没人用的辅助函数里。
  assert.match(service.generateSuiteFromInput.toString(), /composeSuiteStyleInput\(\{ brief: userStyleBrief, supplement: input\.supplement \}\)/,
    "生成入口把 补充提示词 和风格简报一起拼成 L1 的风格输入");
  assert.match(service.generateSuiteFromInput.toString(), /extractSuiteStyleContract\(\{ userStyleBrief: styleInput/,
    "拼好的那一份就是 L1 收到的风格输入");
  assert.match(service.generateSuiteFromInput.toString(), /shouldStop: \(\) => suiteGenerationCancellationRequested\(\{ taskId, actor \}\)/,
    "生成入口在每个图位入列前重新读取任务取消状态");

  // --- a slot whose facts are missing is dropped, not fatal -------------------------------------
  //
  // The first real run through the wizard failed with "core_selling_point requires claims" and refused the
  // whole request. `temuSlotCatalog` does require those facts, but refusing is the wrong response to a
  // missing one — standing rule: degrade and report, never refuse. These assertions pin the split, and pin
  // that the input is never "repaired" by inventing a claim: `claims` is the compliance floor's footing.
  const noFacts = { productName: "x", brand: "y", claims: [], dimensions: "", sourceAssetIds: ["a"] };
  const bare = splitSlotsBySupport(SUPPORTED_SLOT_IDS, noFacts);
  assert.deepEqual(bare.supportedSlotIds, ["hero", "usage_scene", "product_detail"],
    "Without claims or dimensions, the three slots that need neither are still produced");
  assert.deepEqual(bare.droppedSlots.map((entry) => entry.slotId), ["core_selling_point", "comparison", "dimensions"],
    "The three slots that need a missing fact are dropped rather than failing the suite");
  assert.match(bare.droppedSlots[0].reason, /requires claims/,
    "The drop carries the reason, so the wizard can tell the user which field to fill");
  const withClaims = splitSlotsBySupport(SUPPORTED_SLOT_IDS, { ...noFacts, claims: ["hydrating"] });
  assert.equal(withClaims.droppedSlots.length, 1, "Supplying claims restores the two claim-bearing slots");
  assert.equal(bare.droppedSlots.some((entry) => /placeholder|default/i.test(entry.reason)), false,
    "Nothing is substituted to make a slot pass");

  // --- 输入侧提取：自由文本 → 七个字段，一次模型调用 ----------------------------------------------
  //
  // 这一整块全部由假的模型响应驱动，一次真模型都不调。测的是这个能力的**契约**，也就是它承诺过、而模型
  // 无法替它保证的部分：风格简报逐字返回不被改写、卖点绝不发明、提取不到就留空、长文本原样送进去，以及
  // 坏响应只触发一次修复而不是无限重试。
  const extractionCases = await verifyInputExtraction();
  assert.ok(extractionCases >= 25, `输入侧提取至少覆盖 25 个断言，当前 ${extractionCases}`);

  // --- 补充提示词：逐字接进 L1 的风格输入 ----------------------------------------------------------
  const supplementCases = verifySupplementDelivery();
  assert.ok(supplementCases >= 12, `补充提示词通路至少覆盖 12 个断言，当前 ${supplementCases}`);

  console.log(JSON.stringify({
    ok: true,
    cases: 46 + extractionCases + supplementCases,
    pipelineVersion: SUITE_ONTOLOGY_PIPELINE_VERSION,
    identityLocks: SUITE_IDENTITY_LOCKS,
    slotCount: built.length
  }, null, 2));
}

/**
 * 补充提示词 —— 那个「能打字、值却出不去」的字段，现在走哪条通路。
 *
 * 界面第一步一直有「补充提示词」这个框（客户端 `data-suite-prompt` / `task.prompt`），但**没有任何代码读过
 * 它**：设计师把一整段风格简报写进去，一个字都没进提示词。所以这里钉住两件事：值原样拼进 L1 的风格输入，
 * 以及这个拼接不会把风格输入顶出契约的长度上限。
 *
 * 拼接是纯函数，这里直接调；「拼好的东西到底有没有交给 L1」则用真实的下游 task 构造器证明——风格输入经过
 * `buildStyleContractTask` 之后仍然逐字保留，那段文本就是模型实际收到的东西。
 */
function verifySupplementDelivery() {
  let cases = 0;
  const ok = (condition, message) => { cases += 1; assert.ok(condition, message); };
  const eq = (actual, expected, message) => { cases += 1; assert.equal(actual, expected, message); };
  const throws = (fn, check, message) => { cases += 1; assert.throws(fn, check, message); };

  const BRIEF = "要大胆、丰富，不要保守；saturated and editorial, not a timid white studio。";
  const EXTRA = "内料是豆沙玫瑰色，外壳磨砂；必须出现包装上的色号名。";

  // 小标题要说明这是用户原话，且点明两条禁令：不改写、不翻译。
  ok(/补充提示词/.test(SUPPLEMENT_HEADING), "小标题点明这是补充提示词");
  ok(/原话/.test(SUPPLEMENT_HEADING), "并说明它是用户的原话");
  ok(/不改写/.test(SUPPLEMENT_HEADING) && /不翻译/.test(SUPPLEMENT_HEADING),
    "并把「不改写、不翻译」写在它旁边，而不是留给读者猜");

  // 没有补充提示词时，风格输入和以前一模一样 —— 这条路径不该改变既有的调用方看到的形状。
  eq(composeSuiteStyleInput({ brief: BRIEF }), BRIEF, "没有补充提示词时，风格输入就是风格简报本身");
  eq(composeSuiteStyleInput({ brief: BRIEF, supplement: "   \n  " }), BRIEF, "只有空白等于没写");
  eq(composeSuiteStyleInput({ brief: `  ${BRIEF}  `, supplement: EXTRA }).startsWith(BRIEF), true,
    "两端只去掉空白，措辞一个字不动");

  // 有补充提示词时：简报在前，补充在后，两段都在。
  const composed = composeSuiteStyleInput({ brief: BRIEF, supplement: EXTRA });
  ok(composed.includes(BRIEF), "风格简报原样在里面");
  ok(composed.includes(EXTRA), "补充提示词原样在里面");
  ok(composed.indexOf(BRIEF) < composed.indexOf(EXTRA), "顺序是风格简报在前、补充提示词在后");
  ok(composed.includes(SUPPLEMENT_HEADING), "两段之间有明确的小标题");
  ok(composed.includes("\n"), "是一段可以读的多段文本，不是被压成一行");

  // 逐字：换行、标点、中英混写都原样保留 —— 改写或翻译在这里就等于删掉用户唯一真正控制过的输入。
  const tricky = "Bold, saturated — 不要保守。\n第二行：留白要多、道具要少。";
  const composedTricky = composeSuiteStyleInput({ brief: "八个字够了吧", supplement: tricky });
  ok(composedTricky.includes(tricky), "补充提示词逐字保留：换行、破折号、中英混写都在");
  eq(composeSuiteStyleInput({ brief: "八个字够了吧", supplement: ` ${tricky} ` }).includes(tricky), true,
    "只去掉补充提示词两端的空白");

  // 长度上限：风格契约对 userStyleBrief 的硬上限是 2000 字，两个框各 1000 字 + 小标题会超。
  const composedLong = composeSuiteStyleInput({ brief: "a".repeat(1000), supplement: "b".repeat(1000) });
  eq(composedLong.length, SUITE_STYLE_INPUT_LIMIT, `拼出来的风格输入封在 ${SUITE_STYLE_INPUT_LIMIT} 字以内`);
  eq(composedLong.startsWith("a".repeat(1000)), true, "封顶封在尾巴上，风格简报第一位、一个字都不少");
  ok(composedLong.includes(SUPPLEMENT_HEADING), "被截的那一份也还带着小标题，看得出第二段是什么");
  ok(SUITE_STYLE_INPUT_LIMIT <= 2000, "这个上限不超过风格契约自己的 2000 字");

  // 用真实的契约校验证明「封顶封对了」：2000 字收下，2001 字直接拒。
  const base = contract();
  assert.doesNotThrow(() => validateSuiteStyleContract({ ...base, userStyleBrief: composedLong }),
    "封顶之后的风格输入能通过契约校验");
  throws(
    () => validateSuiteStyleContract({ ...base, userStyleBrief: "x".repeat(2001) }),
    (error) => error?.details?.contractCode === "SUITE_STYLE_TEXT_TOO_LONG",
    "而 2001 字会被契约直接拒掉 —— 这正是要在这里封顶的原因：被拒之后 L1 会降级成中性默认风格，"
      + "等于把用户写的风格丢掉"
  );

  // 拼好的风格输入确实交给了 L1：过一遍 L1 的 task 构造器，它仍然逐字保留。
  const l1Task = buildStyleContractTask({ userStyleBrief: composed });
  eq(l1Task.userStyleBrief, composed, "拼好的风格输入原样进入 L1 的 task，也就是模型实际收到的文本");
  ok(l1Task.userStyleBrief.includes(EXTRA), "补充提示词确实到了 L1 的输入里");

  return cases;
}

/**
 * The input-side extractor, driven entirely by fake model responses.
 *
 * The point of this block is that the *policy* is testable even though the model is not: every rule that
 * the extraction promises (brief verbatim, claims never invented, empty stays empty) is enforced by what
 * this module does with the answer, and by what it tells the model in the first place. So both halves are
 * pinned here — the instructions that go out, and the transformation that comes back.
 */
async function verifyInputExtraction() {
  let cases = 0;
  const ok = (condition, message) => { cases += 1; assert.ok(condition, message); };
  const eq = (actual, expected, message) => { cases += 1; assert.equal(actual, expected, message); };
  const deep = (actual, expected, message) => { cases += 1; assert.deepEqual(actual, expected, message); };
  const rejects = async (fn, check, message) => { cases += 1; await assert.rejects(fn, check, message); };

  /** A model that answers `payload` (or throws) and records every message it was sent. */
  function fakeModel(payload, { throwOn } = {}) {
    const sent = [];
    const request = async (messages) => {
      sent.push(messages);
      const index = sent.length;
      if (typeof throwOn === "function" && throwOn(index, messages)) throw new Error("model unavailable");
      const content = typeof payload === "function" ? payload(index, messages) : payload;
      return { rawContent: content, data: { model: "mock-extractor" } };
    };
    return { request, sent };
  }

  const config = { provider: "mock" };
  const call = (freeText, payload, options = {}) => {
    const model = fakeModel(payload);
    return { model, promise: extractSuiteInputs({ input: { freeText }, options: { config, requestCompletion: model.request, ...options } }) };
  };

  // --- the contract itself ---------------------------------------------------------------------
  eq(SUITE_INPUT_MIN_CHARS, 8, "The free input has the same eight-character floor the style brief always had");
  deep([...SUITE_INPUT_FIELDS],
    ["productName", "brand", "volume", "brief", "claims", "preserve", "forbid"],
    "The extractor returns exactly the seven agreed fields, in the order the UI echoes them");
  ok(/brief/.test(SUITE_INPUT_POLICY) && /逐字保留/.test(SUITE_INPUT_POLICY),
    "The system prompt states the verbatim rule for the style brief");
  ok(/风格简报/.test(SUITE_INPUT_POLICY) && /不改写/.test(SUITE_INPUT_POLICY) && /不翻译/.test(SUITE_INPUT_POLICY),
    "and names rewriting and translating as the two things it must not do — the failure the 76-char run proves is fatal");
  ok(/claims/.test(SUITE_INPUT_POLICY) && /绝不允许发明/.test(SUITE_INPUT_POLICY),
    "The system prompt forbids inventing a selling point");
  ok(/合规/.test(SUITE_INPUT_POLICY),
    "and says why: the claim is the footing of the platform compliance floor, so an invented one is an unproven claim");
  ok(/留空/.test(SUITE_INPUT_POLICY) && /不要猜/.test(SUITE_INPUT_POLICY),
    "Missing fields are instructed to stay empty rather than being guessed or defaulted");
  ok(/中英文混写/.test(SUITE_INPUT_POLICY),
    "The prompt tells the model to expect long, mixed-language, multi-line input");

  const task = buildSuiteInputTask("原文");
  ok(task.fieldNotes.brief.includes("逐字"), "The task repeats the verbatim rule next to the field it applies to");
  ok(task.fieldNotes.claims.includes("绝不发明"), "and the no-invention rule next to claims");

  // --- verbatim: the brief survives exactly, including its newlines and punctuation ---------------
  const styleParagraph = "要大胆、丰富，不要保守。\n场景不要真人，但要有道具和丰富的光影层次；背景用暖调配色。\nBold, saturated, editorial — not a timid white studio.";
  const richModel = () => JSON.stringify({
    productName: "丝绒雾面唇釉",
    brand: "heci BEAUTY",
    volume: "3.5g",
    brief: styleParagraph,
    claims: ["12 小时持妆不脱色", "添加保湿成分不拔干"],
    preserve: ["包装上的品牌 logo", "色号名"],
    forbid: ["真人模特", "促销角标"]
  });
  const rich = await call("豆沙色唇釉，品牌 heci BEAUTY，规格 3.5g，卖点是 12 小时持妆不脱色、添加保湿成分不拔干。风格：要大胆、丰富，不要保守。", richModel);
  const richResult = await rich.promise;
  eq(rich.model.sent.length, 1, "A good answer costs exactly one model call");
  eq(richResult.fields.brief, styleParagraph,
    "The style brief comes back byte-for-byte, newlines and dashes included — the extractor never rewrites it");
  deep(richResult.fields.claims, ["12 小时持妆不脱色", "添加保湿成分不拔干"],
    "Selling points come back verbatim, in the user's own words");
  eq(richResult.fields.productName, "丝绒雾面唇釉", "The product name is carried through");
  eq(richResult.fields.brand, "heci BEAUTY", "The brand is carried through");
  eq(richResult.fields.volume, "3.5g", "The specification is carried through");
  deep(richResult.fields.preserve, ["包装上的品牌 logo", "色号名"], "Keep-list entries are carried through");
  deep(richResult.fields.forbid, ["真人模特", "促销角标"], "Forbid-list entries are carried through");
  deep(richResult.warnings, [], "A complete extraction has nothing to warn about");
  eq(richResult.repaired, false, "No repair pass ran for a valid answer");
  eq(richResult.provenance.model, "mock-extractor", "The answer records which model produced it");

  const systemPrompt = rich.model.sent[0][0].content;
  ok(/suite_input_extraction/.test(systemPrompt), "The system message carries the output contract");
  ok(/productName, brand, volume, brief, claims, preserve, forbid/.test(systemPrompt),
    "The contract names every key so the model cannot silently drop one");
  ok(/逐字保留/.test(systemPrompt), "and the verbatim rule is in the message that actually goes out");
  const userPayload = JSON.parse(rich.model.sent[0][1].content);
  eq(userPayload.kind, "suite_input_extraction", "The user message declares which task this is");

  // --- nothing is invented when the model does not have it ---------------------------------------
  const sparse = await call("就写了这么多，只有风格",
    JSON.stringify({ productName: "", brand: "", volume: "", brief: "干净的白底棚拍，雾面质感", claims: [], preserve: [], forbid: [] }));
  const sparseResult = await sparse.promise;
  eq(sparseResult.fields.productName, "", "A product name the user never wrote stays empty");
  eq(sparseResult.fields.brand, "", "A brand the user never wrote stays empty");
  eq(sparseResult.fields.volume, "", "A specification the user never wrote stays empty");
  deep(sparseResult.fields.claims, [],
    "With no selling point in the text, claims stays empty — the brief is never mined for a claim");
  eq(sparseResult.fields.brief, "干净的白底棚拍，雾面质感", "The one field that was present is still taken verbatim");
  const sparseCodes = sparseResult.warnings.map((warning) => warning.code);
  deep(sparseCodes, ["SUITE_INPUT_CLAIMS_EMPTY", "SUITE_INPUT_PRODUCT_NAME_EMPTY", "SUITE_INPUT_BRAND_EMPTY"],
    "Every absent field is reported, not silently swallowed");
  ok(sparseResult.warnings.every((warning) => /[\u4e00-\u9fff]/.test(warning.message)),
    "The warnings are written for a designer, in Chinese");

  const missingClaims = await call("豆沙色唇釉，要大胆丰富的风格",
    JSON.stringify({ productName: "豆沙色唇釉", brand: "x", volume: "", brief: "要大胆丰富", claims: [], preserve: [], forbid: [] }));
  const missingClaimsResult = await missingClaims.promise;
  const claimWarning = missingClaimsResult.warnings.find((warning) => warning.code === "SUITE_INPUT_CLAIMS_EMPTY");
  ok(Boolean(claimWarning), "An empty claim list is reported");
  ok(/图位|少几张/.test(claimWarning.message),
    "The warning says images will be skipped — the reason a missing claim is not a cosmetic problem");
  ok(!/L1|suite_ontology_v1|jobId/.test(missingClaimsResult.warnings.map((warning) => warning.message).join(" ")),
    "No internal vocabulary reaches the designer-facing warning text");

  // --- long, messy input ---------------------------------------------------------------------------
  const longText = [
    "产品：双头唇釉 3.5g，品牌 heci BEAUTY，内料颜色是豆沙玫瑰色，外壳磨砂。",
    "",
    "卖点：",
    "1. 12 小时持妆不脱色",
    "2. 添加保湿成分不拔干",
    "3. 双头设计，一头唇釉一头唇线", // intentionally not returned by the model below
    "",
    "风格：要大胆、丰富，不要保守；saturated and editorial, not a timid white studio。",
    "场景不要真人模特，但要有道具；背景用暖调配色；必须保留包装上的品牌 logo 和色号名。",
    "另外请注意：不要出现促销角标、不要出现竞品元素。".repeat(8)
  ].join("\n");
  const long = await call(longText, JSON.stringify({
    productName: "双头唇釉",
    brand: "heci BEAUTY",
    volume: "3.5g",
    brief: "要大胆、丰富，不要保守；saturated and editorial, not a timid white studio。\n场景不要真人模特，但要有道具；背景用暖调配色",
    claims: ["12 小时持妆不脱色", "添加保湿成分不拔干"],
    preserve: ["包装上的品牌 logo", "色号名"],
    forbid: ["促销角标", "竞品元素"]
  }));
  const longResult = await long.promise;
  eq(long.model.sent.length, 1, "A several-hundred-character input is still one call");
  const longPayload = JSON.parse(long.model.sent[0][1].content);
  eq(longPayload.freeText, longText.trim(),
    "The long text is sent through as written — no truncation, no re-wrapping, no summarising on the way in");
  ok(longPayload.freeText.includes("\n"), "Line breaks in the input survive the trip to the model");
  eq(longResult.fields.brief.includes("\n"), true, "A multi-line style brief stays multi-line on the way back");
  deep(longResult.fields.claims, ["12 小时持妆不脱色", "添加保湿成分不拔干"],
    "The extractor returns what the model extracted and adds nothing of its own");

  // --- shapes the model actually produces in the wild ---------------------------------------------
  const asNewlines = normalizeExtractedSuiteInputs({
    productName: " 唇釉 ", volume: " 3.5g ",
    brief: "\n  要大胆、丰富  \n",
    claims: "12 小时持妆不脱色\n\n12 小时持妆不脱色\n添加保湿成分不拔干",
    preserve: ["包装上的品牌 logo", "  ", "包装上的品牌 logo"],
    forbid: null
  });
  eq(asNewlines.productName, "唇釉", "Scalar fields are trimmed");
  eq(asNewlines.brief, "要大胆、丰富",
    "Only the brief's outer whitespace is removed — no other edit is made to it");
  deep(asNewlines.claims, ["12 小时持妆不脱色", "添加保湿成分不拔干"],
    "A newline-separated string is accepted, de-duplicated and blank-free");
  deep(asNewlines.preserve, ["包装上的品牌 logo"], "Blanks and repeats are dropped from the keep list");
  deep(asNewlines.forbid, [], "A null list becomes an empty list, not a placeholder");
  const wrapped = normalizeExtractedSuiteInputs({ fields: { brief: "包了一层 fields" } });
  eq(wrapped.brief, "包了一层 fields", "An answer wrapped in a `fields` key is unwrapped the same way");
  eq(wrapped.productName, "", "and the keys it does not carry stay empty");

  // --- a bad answer gets exactly one repair, never a retry loop -------------------------------------
  const repairedModel = fakeModel((index) => (index === 1
    ? "here you go: not json at all"
    : JSON.stringify({ productName: "唇釉", brand: "heci", volume: "", brief: "要大胆", claims: [], preserve: [], forbid: [] })));
  const repaired = await extractSuiteInputs({
    input: { freeText: "豆沙色唇釉，要大胆的风格" },
    options: { config, requestCompletion: repairedModel.request }
  });
  eq(repairedModel.sent.length, 2, "Invalid JSON triggers exactly one repair attempt");
  eq(repaired.repaired, true, "and the result says it came from the repair pass");
  eq(repaired.fields.brief, "要大胆", "The repaired answer is the one used");
  ok(/Repair the JSON/.test(repairedModel.sent[1][0].content), "The repair pass is told what the failure was");
  deep(JSON.parse(repairedModel.sent[1][1].content).issues, [{ field: "response", issueType: "invalid_json" }],
    "and is handed the issue list, like `runPromptContract` does");

  const shapeModel = fakeModel((index) => (index === 1 ? "[]" : JSON.stringify({ brief: "修好了" })));
  const shapeRepaired = await extractSuiteInputs({
    input: { freeText: "豆沙色唇釉，要大胆的风格" },
    options: { config, requestCompletion: shapeModel.request }
  });
  eq(shapeModel.sent.length, 2, "A JSON array (not an object) is a repairable failure too");
  eq(shapeRepaired.fields.brief, "修好了", "The repaired object is used");
  eq(shapeRepaired.fields.claims.length, 0, "and it is read with the same no-invention rules");

  // --- the two cases where there is nothing to show the user --------------------------------------
  const hopelessModel = fakeModel("still not json");
  await rejects(
    () => extractSuiteInputs({
      input: { freeText: "豆沙色唇釉，要大胆的风格" },
      options: { config, requestCompletion: hopelessModel.request }
    }),
    (error) => error?.status === 400 && error?.code === "SUITE_INPUT_EXTRACTION_FAILED",
    "Two unusable answers fail the request rather than returning seven empty fields"
  );
  eq(hopelessModel.sent.length, 2, "and the failure is reached after exactly one repair, never a loop");

  const strictModel = fakeModel("not json");
  await rejects(
    () => extractSuiteInputs({
      input: { freeText: "豆沙色唇釉，要大胆的风格" },
      options: { config, requestCompletion: strictModel.request, repairOnFailure: false }
    }),
    (error) => error?.code === "SUITE_INPUT_EXTRACTION_FAILED",
    "Repair can be switched off for a caller that wants the failure immediately"
  );
  eq(strictModel.sent.length, 1, "and then the model is called once");

  const shortModel = fakeModel(JSON.stringify({ brief: "不该被调用" }));
  await rejects(
    () => extractSuiteInputs({ input: { freeText: "太短" }, options: { config, requestCompletion: shortModel.request } }),
    (error) => error?.status === 400 && error?.code === "VALIDATION_ERROR",
    `An input shorter than ${SUITE_INPUT_MIN_CHARS} characters is rejected before any model call`
  );
  eq(shortModel.sent.length, 0, "so a too-short input never costs a round-trip");
  const exactlyEight = fakeModel(JSON.stringify({ brief: "", claims: [], preserve: [], forbid: [], productName: "", brand: "", volume: "" }));
  await extractSuiteInputs({ input: { freeText: "正好八个字啦哈哈" }, options: { config, requestCompletion: exactlyEight.request } });
  eq(exactlyEight.sent.length, 1, "An input of exactly the minimum length is accepted");

  // --- the warnings helper is pure and drives the wizard's "why are images missing" copy -----------
  const allEmpty = suiteInputWarnings({ productName: "", brand: "", volume: "", brief: "", claims: [], preserve: [], forbid: [] });
  eq(allEmpty.length, 4, "Four fields being absent produces four warnings");
  const complete = suiteInputWarnings({ productName: "p", brand: "b", volume: "v", brief: "b", claims: ["c"], preserve: [], forbid: [] });
  deep(complete, [], "A complete extraction warns about nothing");
  ok(suiteInputWarnings({ productName: "p", brand: "b", volume: "v", brief: "b", claims: [], preserve: [], forbid: [] })
    .some((warning) => warning.code === "SUITE_INPUT_CLAIMS_EMPTY"),
  "The claim warning is emitted on its own when only claims is missing");

  return cases;
}

/** The measured hex is embedded in the fact's prose; pull it back out so the assertion is exact. */
function productHexesString(facts) {
  return facts.facts.filter((fact) => fact.type === "product_colour").map((fact) => fact.value).join(" ");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
