const assert = require("node:assert/strict");
const { contractInstruction, getPromptContract } = require("../agents/promptResponseContracts");
const { PLATFORM_REQUIRED_NEGATIVES, createSuiteStyleContract } = require("../visualOntology/suiteStyleContract");
const { SUPPORTED_SLOT_IDS, buildSlotRoleCards, validateSlotRoleCard } = require("../visualOntology/slotRoleCards");
const {
  EXPRESSION_KEYS,
  SLOT_CREATIVE_PLAN_VERSION,
  assembleSlotCreativePlans,
  buildSlotCreativeBriefs,
  buildSlotCreativeTask,
  chooseCandidate,
  planSlotCreatives,
  validateSlotCreativePlan,
  validateRawSlotCreativePlans
} = require("../visualOntology/slotCreativePlan");
const { DEMOTION_PRIORITY, compileSlotPrompt, compileSuitePrompts, styleLines, styleLinesEn, renderImagePrompt } = require("../visualOntology/promptSegmentCompiler");
const { CODE_LIKE_HEADLINE, COPY_POLICY, assembleSlotCopy, countUnits, describeSlotCopy, generateSlotCopy, validateRawSlotCopy } = require("../visualOntology/slotCopy");

const card0Job = (prompt) => prompt.segments.find((segment) => segment.id === "slot_job").lines[0].replace("任务：", "");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

const ontology = getOntologyCatalog();
const fieldById = new Map(ontology.fields.map((field) => [field.fieldId, field]));

/** Nominate values that are actually legal for a structural axis, the way the model is told to. */
function legalCandidates(fieldId) {
  const field = fieldById.get(fieldId);
  if (field.dataType === "number") {
    return field.allowedValues.includes("positive_integer") ? [1, 2] : [0.4, 0.7];
  }
  return field.allowedValues.slice(0, 2);
}

const SLOT_INSTANCES = ["suite_slot_01", "suite_slot_02", "suite_slot_03", "suite_slot_04", "suite_slot_05", "suite_slot_06"];

function contract() {
  return createSuiteStyleContract({
    creativeIntent: {
      thesis: "A premium Halloween beauty campaign with bold editorial typography.",
      recognitionGoal: "The image must read unmistakably as Halloween through visible art direction, not merely a dark palette."
    },
    userStyleBrief: "豆沙色系，温柔雾面",
    palette: {
      roles: { primary: "dusty rose #B57A7A", secondary: "warm cream #E8D5CE", neutral: "pale greige #C9BEB8", accent: "caramel rose #9E6B6B" },
      brightness: "bright overall, warmed slightly"
    },
    lighting: { keyLight: "a large softbox high and left, feathered", fillLight: "a weak frontal bounce", shadowStyle: "a soft contact shadow", contrast: "low contrast, shadows open" },
    materialRendering: ["the gloss reads as a fine matte powder"],
    typography: { voice: "a light editorial serif", scaleRatio: "headline three times the supporting line", alignment: "flush left" },
    graphicLanguage: "one hairline rule plus a small outlined badge",
    backgroundFamily: { description: "all studio sweeps in the same warm-white family", members: ["a seamless white sweep", "a pale rose radial gradient", "a warm off-white with a faint glow"] },
    density: "composed, with about half the canvas open",
    mood: ["soft", "premium"],
    negatives: ["no second product"]
  });
}

function expression(seed) {
  return {
    layoutGrammar: `the headline hangs from the upper left (${seed})`,
    productPlacement: `the product occupies the lower-right third (${seed})`,
    productBase: "no pedestal; the tube stands on its own base",
    props: [`prop ${seed}`],
    graphicTreatment: "one hairline rule and one small badge",
    themeExpression: `Halloween is expressed through ${seed}-specific editorial tension, not a repeated prop`
  };
}

/** Raw model payload covering every slot, honouring the given cards. */
function rawPlans(cards, { legacyVariations = false } = {}) {
  return {
    plans: SUPPORTED_SLOT_IDS.map((slotId, index) => ({
      slotId,
      rationale: `frame ${index + 1} is composed around its own job`,
      variations: legacyVariations ? cards[slotId].variationAxes.map((fieldId) => ({ fieldId, candidates: legalCandidates(fieldId) })) : [],
      expressions: expression(slotId)
    }))
  };
}

function expectContractCode(run, code) {
  assert.throws(run, (error) => error.code === "VALIDATION_ERROR" && error.details?.contractCode === code, `expected ${code}`);
}

async function main() {
  // ---- L2: cards exist for every suite slot, with or without statistics ----------------
  assert.equal(SUPPORTED_SLOT_IDS.length, 6, "The suite generates six slots");
  const cards = buildSlotRoleCards();
  assert.deepEqual(Object.keys(cards), [...SUPPORTED_SLOT_IDS], "Every suite slot gets a card");
  SUPPORTED_SLOT_IDS.forEach((slotId) => assert.doesNotThrow(() => validateSlotRoleCard(cards[slotId]), `${slotId} card must validate`));
  assert.equal(cards.hero.templateSource, "none", "Without samples a slot reports no measured template");
  assert.equal(cards.hero.fixedRatio, null, "An absent measurement is null, not a guessed ratio");
  assert.equal(cards.hero.locked.length, 0, "Nothing is locked without measurement");
  assert.equal(cards.hero.mustHave.length > 0 && cards.hero.mustNot.length > 0, true, "Obligations are authored and always present");
  assert.equal(new Set(SUPPORTED_SLOT_IDS.map((slotId) => cards[slotId].job)).size, 6, "Every slot has a distinct job");
  assert.equal(cards.hero.textSlot.maxWords > 0, true, "The text slot is bounded");
  assert.equal(cards.usage_scene.mustHave.some((item) => /real person|holds or applies/i.test(item)), false,
    "A usage slot fixes evidence of use, not the method of showing a person");
  assert.equal([cards.comparison.job, cards.comparison.evidenceForm, ...cards.comparison.mustHave]
    .some((item) => /same person|skin|face|body area/i.test(item)), false,
  "A comparison slot fixes a controlled comparison, not a human subject");

  // A card built from measured statistics carries them, and rejects a contradictory card.
  const measured = buildSlotRoleCards({
    hero: {
      variationAxes: ["D03.F018", "D03.F019", "D03.F022", "D03.F023", "D03.F025", "D04.F027", "D04.F029", "D03.F026"],
      fixedRatio: 0.6,
      samples: ["sample-a.jpg", "sample-b.jpg", "sample-c.jpg", "sample-d.jpg"],
      card: { stablePatterns: [{ fieldId: "D03.F016", operator: "equals", value: "square" }] }
    }
  });
  assert.equal(measured.hero.templateSource, "measured", "A measured template is marked as such");
  assert.equal(measured.hero.fixedRatio, 0.6, "The measured fixed ratio is carried through");
  assert.equal(measured.hero.locked[0].fieldId, "D03.F016", "Measured locks are carried through");
  const { buildSlotRoleCard } = require("../visualOntology/slotRoleCards");
  expectContractCode(() => validateSlotRoleCard({ ...measured.hero, variationAxes: ["D03.F016"] }), "SLOT_ROLE_CARD_AXIS_CONFLICT");
  expectContractCode(() => buildSlotRoleCard("not_a_slot"), "SLOT_ROLE_CARD_UNKNOWN_SLOT");

  // ---- L3: briefs and six-image art direction --------------------------------------------
  const style = contract();
  const briefs = buildSlotCreativeBriefs({ cards: measured, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES });
  assert.equal(briefs.length, 6, "One brief per slot");
  assert.equal(briefs[0].backgroundMember, style.backgroundFamily.members[0], "Each slot is assigned a family member");
  assert.equal(new Set(briefs.map((brief) => brief.backgroundMember)).size, 3, "The suite cycles through the members");
  assert.equal(briefs[0].locked.length, 1, "The brief carries the measured locks so the model can plan around them");
  assert.equal(Object.hasOwn(briefs[0], "variationAxes"), false,
    "The live creative brief does not hand the model a closed list of visual options");
  assert.equal(Object.hasOwn(briefs[0], "variationAxesOmitted"), false,
    "No visual axis is silently replaced by a capped candidate list");
  const userNegatives = ["不要真人模特", "不要圆形徽章"];
  const directedBriefs = buildSlotCreativeBriefs({
    cards: measured,
    contract: style,
    slotTypes: [...SUPPORTED_SLOT_IDS],
    slotInstanceIds: SLOT_INSTANCES,
    userNegatives
  });
  assert.deepEqual(directedBriefs[2].userNegatives, userNegatives,
    "Every slot planner sees the user's own exclusions before choosing a visual method");
  assert.deepEqual(buildSlotCreativeTask(directedBriefs, style).userNegatives, userNegatives,
    "The creative model receives the user's exclusions once at suite level");
  assert.equal(buildSlotCreativeTask(directedBriefs, style).slots.every((brief) => !Object.hasOwn(brief, "variationAxes")), true,
    "The model plans six complete compositions instead of selecting ontology candidates");
  const halloweenBrief = "暗黑万圣节，但保持高级美妆广告质感";
  const themedTask = buildSlotCreativeTask(directedBriefs, { ...style, userStyleBrief: halloweenBrief });
  assert.equal(themedTask.creativeBrief, halloweenBrief,
    "L3 receives the user's named theme as an explicit creative brief instead of finding it only inside the style contract");
  expectContractCode(() => buildSlotCreativeBriefs({ cards, contract: style, slotTypes: ["hero"], slotInstanceIds: [] }), "SLOT_CREATIVE_INPUT_INVALID");

  const raw = validateRawSlotCreativePlans(rawPlans(measured));
  assert.equal(raw.plans.length, 6, "Every slot came back");
  assert.equal(raw.plans.every((plan) => plan.variations.length === 0), true,
    "The normal L3 contract keeps legacy variations empty and spends its attention on full compositions");
  expectContractCode(() => validateRawSlotCreativePlans({ plans: [{ slotId: "hero", rationale: "x", variations: [], expressions: { layoutGrammar: "a" } }] }),
    "SLOT_CREATIVE_SCHEMA_INVALID");
  expectContractCode(() => validateRawSlotCreativePlans({ plans: [{ slotId: "hero", rationale: "x", variations: [{ fieldId: "D03.F022", candidates: [] }], expressions: expression("x") }] }),
    "SLOT_CREATIVE_CANDIDATES_INVALID");
  expectContractCode(() => validateRawSlotCreativePlans({ plans: [{ slotId: "hero", rationale: "x", variations: [{ fieldId: "D03.F022", candidates: ["同", "同"] }], expressions: expression("x") }] }),
    "SLOT_CREATIVE_CANDIDATES_INVALID");

  assert.deepEqual(chooseCandidate(["a", "b"], { used: new Set(["a"]) }), { value: "b", reason: "distinct_in_suite" },
    "A candidate not yet used in this suite wins");
  assert.deepEqual(chooseCandidate(["a", "b"], { used: new Set(["a", "b"]) }), { value: "a", reason: "reused_after_exhaustion" },
    "When every candidate is used the earliest nomination wins, so the choice stays reproducible");
  assert.equal(chooseCandidate(["a", "b"], { used: new Set(), history: { a: 3 } }).value, "b",
    "Across suites the least-used candidate wins so rotation keeps working");
  assert.equal(chooseCandidate(["a", "b"], { used: new Set(), history: {} }).value, "a", "Ties follow the model's preference order");

  // A locked axis the model re-proposed is dropped, not honoured — and nothing throws.
  const legacyBriefs = briefs.map((brief) => ({
    ...brief,
    variationAxes: measured[brief.slotType].variationAxes.map((fieldId) => ({ fieldId }))
  }));
  const withLockedReproposal = {
    plans: rawPlans(measured, { legacyVariations: true }).plans.map((plan, index) => (index === 0
      ? { ...plan, variations: [{ fieldId: "D03.F016", candidates: legalCandidates("D03.F016") }, ...plan.variations] }
      : plan))
  };
  const assembled = assembleSlotCreativePlans(validateRawSlotCreativePlans(withLockedReproposal), legacyBriefs);
  assert.equal(assembled.plans[0].variations.some((entry) => entry.fieldId === "D03.F016"), false,
    "A locked axis is never taken from the model");
  const firstVariation = assembled.plans[0].variations[0];
  assert.equal(fieldById.get(firstVariation.fieldId).allowedValues.includes(firstVariation.value), true,
    "A chosen variation value is legal for its ontology field");
  assert.equal(assembled.plans[0].locked[0].value, "square", "The locked value comes from the measurement");
  assert.equal(assembled.warnings.some((warning) => warning.code === "SLOT_CREATIVE_LOCKED_AXIS_DROPPED"), true,
    "The dropped proposal is reported");

  // An invented axis is dropped with a warning rather than failing the run.
  const invented = {
    plans: rawPlans(measured, { legacyVariations: true }).plans.map((plan, index) => (index === 0
      ? { ...plan, variations: [{ fieldId: "D99.F999", candidates: ["x"] }, ...plan.variations] }
      : plan))
  };
  const inventedResult = assembleSlotCreativePlans(validateRawSlotCreativePlans(invented), legacyBriefs);
  assert.equal(inventedResult.plans[0].variations.some((entry) => entry.fieldId === "D99.F999"), false, "An unknown axis is dropped");
  assert.equal(inventedResult.warnings.some((warning) => warning.code === "SLOT_CREATIVE_UNKNOWN_AXIS_DROPPED"), true, "The drop is reported");

  // A nomination that is not a legal value for its field is dropped rather than written into the pack.
  const illegal = {
    plans: rawPlans(measured, { legacyVariations: true }).plans.map((plan, index) => (index === 0
      ? { ...plan, variations: [{ fieldId: "D03.F022", candidates: ["产品压在右下角"] }] }
      : plan))
  };
  const illegalResult = assembleSlotCreativePlans(validateRawSlotCreativePlans(illegal), legacyBriefs);
  assert.equal(illegalResult.plans[0].variations.some((entry) => entry.fieldId === "D03.F022"), false,
    "An illegal axis value is never written into the plan");
  assert.equal(illegalResult.warnings.some((warning) => warning.code === "SLOT_CREATIVE_ILLEGAL_AXIS_VALUE_DROPPED"), true,
    "The illegal nomination is reported");
  assert.equal(illegalResult.plans.length, 6, "An illegal nomination never fails the run");

  // A missing slot degrades instead of failing.
  const partial = { plans: rawPlans(measured).plans.filter((plan) => plan.slotId !== "dimensions") };
  const partialResult = assembleSlotCreativePlans(validateRawSlotCreativePlans(partial), briefs);
  assert.equal(partialResult.plans.length, 6, "Every slot still receives a plan");
  assert.equal(partialResult.plans[5].degraded, true, "The missing slot is marked degraded");
  assert.equal(partialResult.warnings.some((warning) => warning.code === "SLOT_CREATIVE_SLOT_MISSING"), true, "The degradation is reported");
  assert.equal(partialResult.plans[5].backgroundMember, style.backgroundFamily.members[2], "Even a degraded plan keeps its background member");

  // ---- L3: the call itself degrades rather than throwing ---------------------------------
  let productAwareCreativeTask = null;
  const called = await planSlotCreatives({
    cards: measured,
    contract: style,
    slotTypes: [...SUPPORTED_SLOT_IDS],
    slotInstanceIds: SLOT_INSTANCES,
    productFacts: {
      productName: "Dual-ended lip gloss",
      facts: [{ type: "product_colour", value: "the formula is a deep berry gloss", lockLevel: "exact" }]
    },
    approvedClaims: ["designed for application on the lips"]
  }, {
    config: { provider: "mock" },
    requestCompletion: async (sent) => {
      productAwareCreativeTask = JSON.parse(sent[1].content);
      return { rawContent: JSON.stringify(rawPlans(measured)), data: { model: "mock-resolved" } };
    }
  });
  assert.equal(called.plans.length, 6, "A successful call yields six plans");
  assert.equal(called.degraded, false, "A successful call is not degraded");
  assert.equal(called.provenance.model, "mock-resolved", "Provenance records the resolved model");
  assert.equal(called.plans.every((plan) => EXPRESSION_KEYS.every((key) => Object.prototype.hasOwnProperty.call(plan.expressions, key))), true,
    "Every plan carries all expressive axes as free text");
  assert.equal(productAwareCreativeTask.productContext.productName, "Dual-ended lip gloss",
    "The creative planner receives the product identity before choosing usage and comparison evidence");
  assert.deepEqual(productAwareCreativeTask.productContext.approvedClaims, ["designed for application on the lips"],
    "The creative planner receives only approved product evidence for deciding what visible change is supportable");
  assert.deepEqual(productAwareCreativeTask.productContext.facts, [
    { type: "product_colour", value: "the formula is a deep berry gloss", lockLevel: "exact" }
  ], "The creative planner receives confirmed product facts without a closed application-area classifier");

  // A response contract may demonstrate JSON shape, but it must not hand the model a finished art
  // direction to copy. This catches the concrete contamination that produced the repeated short rule,
  // circular stamp and coffee props in unrelated suites. Both attempts matter: runPromptContract used to
  // remove an example from the first request and silently put it back during repair.
  const forbiddenWorkedExampleText = /coffee|espresso|mug|roast name|short rule|circular stamp|brass spoon/i;
  const creativeRequestPrompts = [];
  let creativeRequestCount = 0;
  const schemaOnlyCreative = await planSlotCreatives({ cards: measured, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES }, {
    config: { provider: "mock" },
    requestCompletion: async (sent) => {
      creativeRequestPrompts.push(sent[0].content);
      creativeRequestCount += 1;
      return creativeRequestCount === 1
        ? { rawContent: "not json", data: {} }
        : { rawContent: JSON.stringify(rawPlans(measured)), data: {} };
    }
  });
  assert.equal(schemaOnlyCreative.degraded, false, "A valid repair still yields usable creative plans");
  assert.equal(creativeRequestPrompts.length, 2, "The creative-plan contract is exercised on the initial and repair requests");
  creativeRequestPrompts.forEach((prompt) => assert.doesNotMatch(prompt, forbiddenWorkedExampleText,
    "Neither creative-plan request exposes a finished coffee art direction to the model"));
  creativeRequestPrompts.forEach((prompt) => {
    assert.doesNotMatch(prompt, /variation axis|allowedValues|nominate one to three|candidates must/i,
      "The live L3 instruction does not turn creative direction into ontology candidate selection");
    assert.doesNotMatch(prompt, /comparison slot is one: a before\/after pair built on skin/i,
      "The live L3 instruction does not force a generic comparison to use skin");
  });

  const truncatedRequestConfigs = [];
  let truncatedRequestCount = 0;
  const retriedTruncation = await planSlotCreatives({ cards: measured, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES }, {
    config: { provider: "mock", model: "mock-layout", maxTokens: 100 },
    requestCompletion: async (_messages, requestConfig) => {
      truncatedRequestConfigs.push(requestConfig);
      truncatedRequestCount += 1;
      if (truncatedRequestCount === 1) {
        throw Object.assign(new Error("Prompt agent response was incomplete"), {
          code: "INCOMPLETE_RESPONSE",
          finishReason: "length"
        });
      }
      return { rawContent: JSON.stringify(rawPlans(measured)), data: { model: "mock-layout" } };
    }
  });
  assert.equal(retriedTruncation.degraded, false,
    "A truncated creative-plan response retries once instead of degrading all six slots");
  assert.equal(truncatedRequestCount, 2, "Only the recoverable truncated request is repeated");
  assert.equal(truncatedRequestConfigs[1].maxTokens, 200,
    "The retry doubles the layout planner output budget");

  const failed = await planSlotCreatives({ cards: measured, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES }, {
    config: { provider: "mock" },
    requestCompletion: async () => { throw Object.assign(new Error("provider down"), { code: "PROVIDER_UNAVAILABLE" }); }
  });
  assert.equal(failed.plans.length, 6, "A failed proposal call still yields six plans");
  assert.equal(failed.degraded, true, "A failed call is marked degraded");
  assert.equal(failed.warnings.some((warning) => warning.code === "SLOT_CREATIVE_CALL_FAILED"), true, "The failure is reported, not thrown");
  assert.equal(failed.plans.every((plan) => plan.degraded === true), true, "Every slot falls back");

  // ---- L4: compilation is deterministic and always produces a prompt ------------------------
  const prompts = compileSuitePrompts({
    cards: measured,
    plans: assembled.plans,
    contract: style,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  assert.equal(prompts.prompts.length, 6, "The suite compiles to six prompts");
  prompts.prompts.forEach((prompt) => {
    assert.equal(prompt.segments.length >= 6, true, `${prompt.slotId} must produce populated segments`);
    // With no product facts supplied the product section is empty and correctly omitted, so the facts
    // section is asserted on the run that does supply them.
    assert.equal(prompt.text.includes("【产品事实】"), false, "An empty section is omitted rather than rendered blank");
    assert.equal(prompt.text.includes("【共享风格"), true, "The prompt states the shared style");
    assert.equal(prompt.text.includes("【这张图的使命"), true, "The prompt states the slot job");
    assert.equal(prompt.text.includes("平台合规"), true, "Platform compliance is injected into every prompt");
    assert.equal(typeof prompt.budget.demotedCount, "number", "Every prompt reports its constraint budget outcome");
  });
  assert.equal(new Set(prompts.prompts.map((prompt) => prompt.text)).size, 6, "No two slot prompts are identical");

  // Two renderings from one decision set: the readable one and the one the generator receives.
  prompts.prompts.forEach((prompt) => {
    assert.equal(typeof prompt.imagePrompt, "string", `${prompt.slotId} must also render an image prompt`);
    assert.equal(prompt.imagePrompt.length > 0, true, "The image prompt is not empty");
    assert.equal(prompt.imagePrompt.includes("【"), false, "The image prompt carries no section headers");
    assert.equal(prompt.imagePrompt.includes("（D0"), false, "The image prompt carries no field ids");
    assert.equal(/Palette:|Lighting:/.test(prompt.imagePrompt), true, "The image prompt states the shared style in English");
    assert.equal(prompt.imagePrompt.includes(style.userStyleBrief), true,
      "The image prompt preserves the exact user style brief");
    assert.equal(/[\u4e00-\u9fff]/.test(prompt.imagePrompt.replace(style.userStyleBrief, "")), false,
      "Only the exact user style brief may contribute Chinese to the image prompt");
    assert.equal(prompt.imagePrompt.includes("must be in English"), true, "The image prompt pins the on-image copy language");
    assert.match(prompt.imagePrompt, /Halloween/i,
      "The final image prompt retains the named creative theme");
    assert.match(prompt.imagePrompt, /unmistakably as Halloween/i,
      "The final image prompt retains the theme recognition goal");
    assert.equal(prompt.imagePrompt.includes("Set no text at all in this frame"), true,
      "Without copy the frame is told to stay wordless");
    assert.equal(prompt.imagePrompt.includes(card0Job(prompt)), true, "The image prompt states the slot job");
    assert.equal(prompt.imagePrompt.split("\n\n").length >= 4, true, "The image prompt is laid out as paragraphs");
  });
  assert.equal(new Set(prompts.prompts.map((prompt) => prompt.imagePrompt)).size, 6, "No two image prompts are identical");
  assert.equal(prompts.prompts[0].imagePrompt.includes(styleLinesEn(style)[0]), true, "The image prompt reuses the contract's own wording");
  assert.equal(prompts.prompts.every((prompt) => !prompt.imagePrompt.includes(style.graphicLanguage)), true,
    "The generator receives the slot-specific graphic treatment instead of one suite-level device repeated six times");
  prompts.prompts.forEach((prompt, index) => {
    assert.equal(prompt.imagePrompt.includes(assembled.plans[index].expressions.graphicTreatment), true,
      `${prompt.slotId} receives its own graphic treatment`);
    assert.equal(prompt.imagePrompt.includes("Theme treatment for this frame:"), true,
      `${prompt.slotId} receives a dedicated theme treatment instruction`);
    assert.equal(prompt.imagePrompt.includes(assembled.plans[index].expressions.themeExpression), true,
      `${prompt.slotId} receives its own theme expression`);
  });
  const comparisonImagePrompt = prompts.prompts.find((prompt) => prompt.slotId === "comparison").imagePrompt;
  assert.match(comparisonImagePrompt, /one clearly visible difference between the untreated and treated states/i,
    "The generator is required to show a truthful visible delta instead of two nominally labelled but identical states");
  assert.equal(typeof renderImagePrompt, "function", "The image-prompt renderer is exported for reuse");

  const userForbids = ["不要真人模特", "No coupon badges"];
  const withUserForbids = compileSuitePrompts({
    cards: measured,
    plans: assembled.plans,
    contract: style,
    platformNegatives: [],
    userNegatives: userForbids
  });
  withUserForbids.prompts.forEach((prompt) => {
    userForbids.forEach((item) => {
      assert.equal(prompt.imagePrompt.includes(item), true,
        `${prompt.slotId} carries the user's forbid wording verbatim`);
      assert.equal(prompt.pack.negativeConstraints.some((entry) => entry.sourceRef === "user:forbid" && entry.text === item), true,
        `${prompt.slotId} keeps the user's forbid as a structured negative`);
    });
  });
  const dedupedAvoidPrompt = renderImagePrompt({
    facts: [],
    styleEn: [],
    card: { ...measured.hero, mustNot: ["No coupon badges"] },
    plan: assembled.plans[0],
    contract: { ...style, negatives: ["no coupon badges"] },
    platformNegatives: [],
    userNegatives: ["  No Coupon Badges  "],
    backgroundMember: "",
    productFactLines: [],
    copy: null
  });
  assert.equal((dedupedAvoidPrompt.match(/coupon badges/gi) || []).length, 1,
    "A prohibition repeated by multiple layers is stated once to the generator");
  assert.equal(dedupedAvoidPrompt.includes("No Coupon Badges"), true,
    "When a user prohibition overlaps an internal rule, its wording wins in the image prompt");
  // The locked values must not be asserted as the brand's own when their provenance is unknown. Eighteen
  // values measured from four unrelated images were carried into every hero prompt as "measured from the
  // brand's own images"; the wording now states only what is known.
  assert.equal(prompts.prompts[0].imagePrompt.includes("measured from the brand"), false,
    "The prompt never claims the locked values came from the brand's own images");
  assert.equal(/Fixed across this suite, drawn from \d+ earlier images/.test(prompts.prompts[0].imagePrompt), true,
    "The prompt states how many images the locked values came from");
  assert.deepEqual([...measured.hero.templateSamples], ["sample-a.jpg", "sample-b.jpg", "sample-c.jpg", "sample-d.jpg"],
    "Provenance travels with the card");
  assert.deepEqual([...measured.dimensions.templateSamples], [], "An unmeasured slot carries an empty sample list");
  assert.equal(Array.isArray(measured.dimensions.templateSamples), true, "Every card carries a sample list, empty when unmeasured");
  // Numeric axes are the ones a generator silently drops, so they are rendered as a phrase.
  assert.equal(/the product occupies about \d+% of the canvas/.test(prompts.prompts[0].imagePrompt), true,
    "A numeric axis becomes a phrase rather than a bare number");
  assert.equal(/product share of frame: 0\./.test(prompts.prompts[0].imagePrompt), false,
    "The raw numeric axis name and value never reach the generator");
  assert.equal((prompts.prompts[0].imagePrompt.match(/Background for this frame/g) || []).length, 1,
    "The background member appears once, not aliased into the style block as well");
  assert.equal(prompts.prompts[0].text.includes("本张背景（家族成员）"), true, "Each prompt names its own background member");
  assert.equal(prompts.prompts[0].text.includes(style.backgroundFamily.members[0]), true, "The first slot uses the first member");
  assert.equal(prompts.prompts[3].text.includes(style.backgroundFamily.members[0]), true, "The fourth slot reuses the first member, as assigned");

  // Product fact *values* still come from the product registry in the source language, so a Chinese
  // shade name would reach the generator untranslated. That gap is recorded rather than papered over:
  // the registry needs an English value alongside the local one before an all-English prompt is
  // guaranteed. The identity-lock keys, by contrast, are already an English closed set.
  const withFacts = compileSuitePrompts({
    cards: measured,
    plans: assembled.plans,
    contract: style,
    productFacts: { identityLocks: ["logo", "packaging_text", "sku"], facts: [{ type: "shade", value: "#657 dusty rose", lockLevel: "exact" }] },
    platformNegatives: []
  });
  assert.equal(withFacts.prompts[0].text.includes("【产品事实】"), true, "A supplied fact section is rendered");
  assert.equal(withFacts.prompts[0].imagePrompt.includes("Preserve exactly: logo, packaging_text, sku"), true,
    "Product identity locks are stated in English");
  assert.equal(withFacts.prompts[0].imagePrompt.includes("shade: #657 dusty rose"), true,
    "Fact values are passed through verbatim");
  assert.equal(/[\u4e00-\u9fff]/.test(withFacts.prompts[0].imagePrompt.replace(style.userStyleBrief, "")), false,
    "An English registry adds no Chinese outside the preserved user style brief");

  const withChineseDimensionLabel = compileSuitePrompts({
    cards: measured,
    plans: assembled.plans,
    contract: style,
    productFacts: { facts: [{ type: "dimensions", value: "5ml 高7cm", lockLevel: "exact" }] },
    platformNegatives: []
  });
  assert.equal(withChineseDimensionLabel.prompts[0].text.includes("5ml 高7cm"), true,
    "The auditable structured prompt preserves the user's original dimension fact");
  assert.equal(withChineseDimensionLabel.prompts[0].imagePrompt.includes("dimensions: 5ml; height 7cm"), true,
    "The English image prompt renders Chinese dimension notation as measurement semantics, not drawable Chinese text");
  assert.equal(/[\u4e00-\u9fff]/.test(withChineseDimensionLabel.prompts[0].imagePrompt.replace(style.userStyleBrief, "")), false,
    "A Chinese dimension label does not leak outside the preserved user style brief");

  // ---- copy layer: the words that actually appear in the image --------------------------------
  assert.equal(countUnits("Dusty Rose, Matte Finish", "en"), 4, "Words are counted for a Latin script");
  assert.equal(countUnits("豆沙玫瑰", "zh"), 4, "Characters are counted for Chinese");
  assert.equal(countUnits("   ", "en"), 0, "Whitespace is not copy");

  const copyPayload = {
    slots: SUPPORTED_SLOT_IDS.map((slotId) => ({
      slotId,
      headline: `headline for ${slotId}`,
      supporting: [`supporting line for ${slotId}`],
      badge: ""
    }))
  };
  const validatedCopy = validateRawSlotCopy(copyPayload);
  assert.equal(validatedCopy.slots.length, 6, "Every slot's copy is parsed");
  assert.throws(() => validateRawSlotCopy({ slots: [{ slotId: "hero", headline: "  " }] }), /headline/, "A whitespace headline is rejected as empty");

  const copyRequestPrompts = [];
  let copyRequestCount = 0;
  const schemaOnlyCopy = await generateSlotCopy({ cards: measured, contract: style, approvedClaims: [] }, {
    config: { provider: "mock" },
    requestCompletion: async (sent) => {
      copyRequestPrompts.push(sent[0].content);
      copyRequestCount += 1;
      return copyRequestCount === 1
        ? { rawContent: "not json", data: {} }
        : { rawContent: JSON.stringify(copyPayload), data: {} };
    }
  });
  assert.equal(schemaOnlyCopy.degraded, false, "A valid repair still yields usable slot copy");
  assert.equal(copyRequestPrompts.length, 2, "The copy contract is exercised on the initial and repair requests");
  copyRequestPrompts.forEach((prompt) => assert.doesNotMatch(prompt, forbiddenWorkedExampleText,
    "Neither copy request exposes finished coffee copy to the model"));

  const attached = assembleSlotCopy(validatedCopy, measured, { copyLanguage: "en" });
  assert.equal(attached.slots.hero.units, countUnits("headline for hero", "en") + countUnits("supporting line for hero", "en"), "Units sum headline and supporting");
  assert.equal(attached.slots.hero.budget, measured.hero.textSlot.maxWords, "The budget comes from the slot card, not the copy layer");
  assert.equal(attached.slots.hero.overBudget, false, "Copy inside the budget is not flagged");

  // Over budget is reported rather than silently trimmed.
  const longCopy = assembleSlotCopy({
    slots: [{ slotId: "hero", headline: Array.from({ length: 40 }, (_, index) => `word${index}`).join(" "), supporting: [], badge: "" }]
  }, measured, { copyLanguage: "en" });
  assert.equal(longCopy.slots.hero.overBudget, true, "Copy over the budget is flagged");
  assert.equal(longCopy.warnings.some((warning) => warning.code === "SLOT_COPY_OVER_BUDGET"), true, "The overflow is reported");
  assert.equal(longCopy.slots.hero.headline.split(" ").length, 40, "The copy is kept intact for a human to trim, not silently cut");

  // A slot with no copy says so instead of inventing words.
  const partialCopy = assembleSlotCopy({ slots: [{ slotId: "hero", headline: "Only the hero", supporting: [], badge: "" }] }, measured, { copyLanguage: "en" });
  assert.equal(partialCopy.slots.dimensions.degraded, true, "A slot without copy is marked degraded");
  assert.equal(partialCopy.slots.dimensions.headline, "", "A slot without copy carries no words");
  assert.equal(partialCopy.warnings.some((warning) => warning.code === "SLOT_COPY_MISSING"), true, "The missing copy is reported");

  // Each slot states what its own headline is for. The main image's headline is a title; a shade code is
  // a label, and it took the largest type until this was made explicit.
  // Whether a slot shows the product is a stated flag, not something inferred from its prose. Gelly's call:
  // a comparison built on skin may run with no product in frame, and one of the nine references does.
  assert.equal(measured.comparison.productRequired, false, "The comparison slot may omit the product");
  assert.equal(SUPPORTED_SLOT_IDS.filter((slotId) => measured[slotId].productRequired === false).length, 1,
    "Exactly one slot may omit the product, and it is the comparison");
  assert.equal(measured.comparison.expectedLabelCount, 2, "A comparison needs exactly two state labels");
  assert.equal(SUPPORTED_SLOT_IDS.every((slotId) => measured[slotId].expectedLabelCount === null || Number.isInteger(measured[slotId].expectedLabelCount)), true,
    "The other slots do not constrain their label count");
  expectContractCode(() => validateSlotRoleCard({ ...measured.hero, productRequired: "yes" }), "SLOT_ROLE_CARD_SCHEMA_INVALID");
  expectContractCode(() => validateSlotRoleCard({ ...measured.hero, expectedLabelCount: 9 }), "SLOT_ROLE_CARD_SCHEMA_INVALID");

  assert.equal(measured.hero.copyBrief.headlineAllowsCode, false, "A main-image headline is a title, not a code");
  assert.equal(measured.dimensions.copyBrief.headlineAllowsCode, true, "A dimensions headline IS the measurement");
  assert.equal(/TITLE/.test(measured.hero.copyBrief.instruction) || /title/i.test(measured.hero.copyBrief.instruction), true,
    "The main-image brief says in words what its headline is");
  SUPPORTED_SLOT_IDS.forEach((slotId) => {
    assert.equal(typeof measured[slotId].copyBrief.instruction, "string", `${slotId} states its copy brief`);
    assert.equal(measured[slotId].copyBrief.instruction.length > 20, true, `${slotId}'s copy brief is substantive`);
  });
  const copyBriefs = SUPPORTED_SLOT_IDS.map((slotId) => measured[slotId].copyBrief.instruction);
  assert.equal(new Set(copyBriefs).size, 6, "The six copy briefs differ — one rule for all six is what went wrong");
  expectContractCode(() => validateSlotRoleCard({ ...measured.hero, copyBrief: undefined }), "SLOT_ROLE_CARD_SCHEMA_INVALID");
  expectContractCode(() => validateSlotRoleCard({ ...measured.hero, copyBrief: { instruction: "x" } }), "SLOT_ROLE_CARD_SCHEMA_INVALID");

  assert.equal(CODE_LIKE_HEADLINE.test("#657 Dusty Rose"), true, "A shade code reads as a label");
  assert.equal(CODE_LIKE_HEADLINE.test("Net Wt. 0.12 oz / 3.4 g"), true, "A measurement reads as a label");
  assert.equal(CODE_LIKE_HEADLINE.test("3 Ways to Wear"), false, "A number used as a word is a headline, not a label");
  assert.equal(CODE_LIKE_HEADLINE.test("Dusty Rose, Matte Finish"), false, "Ordinary copy is not flagged");
  const codeHeadline = assembleSlotCopy({
    slots: SUPPORTED_SLOT_IDS.map((slotId) => ({
      slotId,
      headline: slotId === "hero" ? "#657 Dusty Rose" : slotId === "dimensions" ? "Net Wt. 0.12 oz" : "A Real Title",
      supporting: [],
      badge: ""
    }))
  }, measured, { copyLanguage: "en" });
  assert.equal(codeHeadline.warnings.some((warning) => warning.code === "SLOT_COPY_HEADLINE_LOOKS_LIKE_CODE" && warning.slotId === "hero"), true,
    "A shade code in the main-image headline is reported");
  // Scoped to the code this case is about, rather than "no warning at all": the broad version only held
  // while unrelated warnings happened not to fire, and it failed for the wrong reason the moment one did.
  assert.equal(codeHeadline.warnings.some((warning) => warning.code === "SLOT_COPY_HEADLINE_LOOKS_LIKE_CODE" && warning.slotId === "dimensions"), false,
    "The dimensions slot is not warned for using its own measurement");
  // The budget is a ceiling, and the two framings that made it more than that are pinned as removed.
  //
  // "Respect each slot's word budget exactly" read as a cap and the copy answered with the minimum. The
  // replacement — "the budget is the target, not a ceiling" — was worse, and Gelly rejected it the same
  // hour: "限制到字数了是不是太复杂 …… 这不还是我最开始最不喜欢的那种吗 …… 这是我们的目的吗". An
  // under-fill warning and a word-count target both price a design decision in words, and both were
  // removed. These assertions exist so a later session does not helpfully add them back.
  assert.equal(COPY_POLICY.includes("Respect each slot's word budget exactly"), false,
    "The phrasing that made the budget read as a cap is gone");
  assert.equal(COPY_POLICY.includes("budget is the target, not a ceiling"), false,
    "The budget is not framed as a target to reach");
  assert.equal(COPY_POLICY.includes("ceiling for legibility"), true,
    "The budget is framed as a legibility ceiling, which is the only reason it still exists");
  assert.equal(codeHeadline.warnings.some((warning) => warning.code === "SLOT_COPY_UNDER_BUDGET"), false,
    "There is no under-fill warning — a frame that is too empty is a missing-element problem, not a word count");

  // State labels sit against individual parts of the frame, not in the copy block. Six of the nine real
  // before/after references carry a tag under each state, and the contract had nowhere to put them.
  const labelled = assembleSlotCopy({
    slots: [{ slotId: "comparison", headline: "Before and After", supporting: ["Same light, same angle"], badge: "", labels: ["BEFORE", "AFTER"] }]
  }, measured, { copyLanguage: "en" });
  assert.deepEqual(labelled.slots.comparison.labels, ["BEFORE", "AFTER"], "State labels are carried");
  assert.equal(labelled.slots.comparison.units, 9, "Labels count towards the word budget");
  const labelLine = describeSlotCopy(labelled.slots.comparison, "en");
  assert.equal(labelLine.includes('state labels "BEFORE" and "AFTER"'), true, "The image prompt names the state labels");
  assert.equal(labelLine.includes("beneath the state it names"), true, "The image prompt says where each label goes");
  const noLabels = assembleSlotCopy({ slots: [{ slotId: "comparison", headline: "Only a headline", supporting: [], badge: "" }] }, measured, { copyLanguage: "en" });
  assert.deepEqual(noLabels.slots.comparison.labels, [], "A proposal without labels yields an empty list");
  assert.equal(describeSlotCopy(noLabels.slots.comparison, "en").includes("state labels"), false, "No labels means no label instruction");
  assert.throws(() => validateRawSlotCopy({ slots: [{ slotId: "hero", headline: "x", labels: ["a", "b", "c", "d", "e"] }] }), /labels/, "More than four labels is rejected");
  assert.throws(() => validateRawSlotCopy({ slots: [{ slotId: "hero", headline: "x", labels: ["  "] }] }), /labels/, "A blank label is rejected");
  // A comparison that arrives with the wrong number of labels is reported, not silently accepted.
  const wrongLabels = assembleSlotCopy({ slots: [{ slotId: "comparison", headline: "One label only", supporting: [], badge: "", labels: ["BEFORE"] }] }, measured, { copyLanguage: "en" });
  assert.equal(wrongLabels.warnings.some((warning) => warning.code === "SLOT_COPY_LABEL_COUNT_MISMATCH" && warning.slotId === "comparison"), true,
    "One label where two are expected is reported");
  assert.equal(labelled.warnings.some((warning) => warning.code === "SLOT_COPY_LABEL_COUNT_MISMATCH"), false,
    "Two labels where two are expected is not");
  assert.equal(noLabels.warnings.some((warning) => warning.code === "SLOT_COPY_LABEL_COUNT_MISMATCH" && warning.slotId === "comparison"), true,
    "A comparison with no labels at all is reported");

  assert.equal(describeSlotCopy(partialCopy.slots.hero, "en").includes('headline "Only the hero"'), true, "The image prompt names the exact headline");
  assert.equal(describeSlotCopy(partialCopy.slots.dimensions, "en"), "", "A slot without copy renders no copy instruction");

  // The compiled prompt carries the words, not just a place to put them.
  const withCopyPrompts = compileSuitePrompts({
    cards: measured, plans: assembled.plans, contract: style, copy: attached.slots, platformNegatives: []
  });
  assert.equal(withCopyPrompts.prompts[0].imagePrompt.includes('Set exactly this copy: headline "headline for hero"'), true,
    "The image prompt carries the actual copy");
  assert.equal(/at most \d+ words/.test(withCopyPrompts.prompts[0].imagePrompt), false,
    "The image prompt no longer just describes a text area");
  assert.equal(withCopyPrompts.prompts[0].imagePrompt.includes("Do not invent additional words"), true,
    "The generator is told not to add words of its own");
  const withoutCopy = compileSuitePrompts({ cards: measured, plans: assembled.plans, contract: style, platformNegatives: [] });
  assert.equal(withoutCopy.prompts[0].imagePrompt.includes("Set no text at all in this frame"), true,
    "Without copy the frame is explicitly wordless rather than open to invention");

  // --- the brand has to be visible, not merely preserved ---------------------------------------
  //
  // `identityLocks` means "when this appears, reproduce it faithfully" — a preservation rule. The brand
  // wordmark never appeared, so all six images were unbranded and there was nothing to preserve. Gelly
  // decided on 2026-09-12 that the brand name has to be on the image ("要，图上要出品牌名 heci BEAUTY"),
  // the decision was recorded, and nothing consumed it: no layer in this repository had a concept of
  // "must appear". His complaint on 2026-09-14 was "现在也没有品牌 logo".
  const brandFacts = {
    identityLocks: ["brand_name"],
    mustAppear: ['the brand wordmark "heci BEAUTY", spelled exactly and legible'],
    facts: []
  };
  const withBrand = compileSuitePrompts({ cards: measured, plans: assembled.plans, contract: style, productFacts: brandFacts, platformNegatives: [] });
  assert.equal(withBrand.prompts.length, 6, "Six prompts compile with a must-appear element");
  assert.equal(
    withBrand.prompts.every((prompt) => prompt.imagePrompt.includes('Must be visible in the frame: the brand wordmark "heci BEAUTY", spelled exactly and legible')),
    true,
    "Every prompt states that the brand wordmark has to be visible"
  );
  const withoutBrand = compileSuitePrompts({
    cards: measured, plans: assembled.plans, contract: style,
    productFacts: { identityLocks: ["brand_name"], facts: [] }, platformNegatives: []
  });
  assert.equal(withoutBrand.prompts.some((prompt) => prompt.imagePrompt.includes("Must be visible in the frame")), false,
    "A product that declares nothing as must-appear claims nothing");

  // The selling-point slot carries a count of ELEMENTS; no other slot carries any quantity.
  //
  // The distinction is the whole point: "at least three separate lines" says what has to be present, while
  // "18 words" says how much space to fill. Gelly rejected the second on 2026-09-14 and it was removed.
  assert.match(measured.core_selling_point.mustHave.join(" "), /at least three/,
    "The enumeration obligation is quantified as a number of elements");
  assert.equal(
    SUPPORTED_SLOT_IDS.filter((slotId) => /at least (?:three|\d)/.test(measured[slotId].mustHave.join(" "))).join(","),
    "core_selling_point",
    "Only the slot whose job is enumeration carries a quantity requirement"
  );

  // --- presentation, after Gelly saw round 2 ------------------------------------------------
  //
  // "卖点其实不需要写这种序号1.2.3.，卖点写的有点小，但都排列出了" and "两边照片人脸都需居中，限制两边人脸
  // 都往中间靠了显得很奇怪". Both were predictable from the wording that produced them.
  assert.match(measured.core_selling_point.mustHave.join(" "), /unnumbered/,
    "The selling-point lines are stated to be unnumbered");
  assert.match(measured.core_selling_point.mustHave.join(" "), /read at thumbnail/,
    "The selling-point lines are required to be legible, not demoted below the headline");
  assert.match(measured.comparison.mustHave.join(" "), /centred within its own half/,
    "Each comparison state is composed inside its own half rather than pushed to the shared centre");
  assert.equal(COPY_POLICY.includes("no numbering and no bullets"), true,
    "The copy policy asks for plain lines — the numbered list came from the earlier wording");

  // Degraded plans still compile.
  const degradedPrompts = compileSuitePrompts({ cards, plans: partialResult.plans, contract: style });
  assert.equal(degradedPrompts.prompts.length, 6, "Degraded plans still compile");
  assert.equal(degradedPrompts.prompts[5].text.includes("（无创意提案"), true, "A degraded prompt says so instead of inventing content");
  assert.equal(degradedPrompts.prompts[5].warnings.some((warning) => warning.code === "PROMPT_SLOT_DEGRADED"), true, "The degradation is reported");

  // Measured locks start at target, not hard, so the budget has room to work.
  const lockedPrompt = compileSlotPrompt({
    card: measured.hero,
    plan: assembled.plans[0],
    contract: style,
    productFacts: null,
    platformNegatives: []
  });
  assert.equal(lockedPrompt.pack.compositionTargets.find((rule) => rule.code.startsWith("measured_lock")).strength, "target",
    "A measured tendency is a target, not a wall");
  assert.equal(lockedPrompt.pack.requiredVisuals.every((rule) => rule.strength === "target"), true,
    "Slot evidence fixes the purpose of a frame without becoming a hard compositional wall");
  assert.equal(lockedPrompt.imagePrompt.includes("Non-negotiable:"), false,
    "The generator receives slot evidence as direction rather than an absolute command");
  assert.equal(lockedPrompt.imagePrompt.includes("Key elements to make clear:"), true,
    "The generator still receives the evidence each slot must communicate");
  assert.equal(lockedPrompt.pack.identityLocks.length, 0, "Without product facts there are no identity locks");
  assert.equal(lockedPrompt.budget.protectedHardCount, 0, "An empty fact set produces no protected core");
  assert.equal(lockedPrompt.warnings.some((warning) => warning.code === "CONSTRAINT_PROTECTED_CORE_LARGE"), false, "No spurious warning");
  // Demotion weights order the layers we are willing to trade.
  assert.equal(DEMOTION_PRIORITY.product_fact > DEMOTION_PRIORITY.platform, true, "Facts outrank compliance during demotion");
  assert.equal(DEMOTION_PRIORITY.platform > DEMOTION_PRIORITY.slot_obligation, true, "Compliance outranks an obligation");
  assert.equal(DEMOTION_PRIORITY.slot_obligation > DEMOTION_PRIORITY.style, true, "A declared obligation outranks style detail");
  assert.equal(DEMOTION_PRIORITY.style > DEMOTION_PRIORITY.measured_lock, true, "Style outranks a statistical tendency");
  assert.equal(DEMOTION_PRIORITY.measured_lock > DEMOTION_PRIORITY.proposal, true, "A measurement outranks an AI proposal");

  // ---- compiler input guards --------------------------------------------------------------
  assert.throws(() => compileSlotPrompt({ card: null, plan: assembled.plans[0], contract: style }), /图位卡/, "Compilation requires a card");
  assert.throws(() => compileSuitePrompts({ cards, plans: null, contract: style }), /创意计划/, "Suite compilation requires plans");
  expectContractCode(() => validateSlotCreativePlan({ ...assembled.plans[0], version: "slot-creative-plan-v2" }), "SLOT_CREATIVE_VERSION_INVALID");
  expectContractCode(() => validateSlotCreativePlan({ ...assembled.plans[0], locked: [{ fieldId: "D03.F016" }] }), "SLOT_CREATIVE_SCHEMA_INVALID");
  expectContractCode(() => validateSlotCreativePlan({
    ...assembled.plans[0],
    locked: [{ fieldId: "D03.F022", operator: "equals", value: "x" }],
    variations: [{ fieldId: "D03.F022", value: "y" }]
  }), "SLOT_CREATIVE_AXIS_CONFLICT");
  // The planner must state where the product sits. A general "keep the product in frame" instruction did
  // not survive contact with the comparison slot, which produced two swatch crops and no product at all.
  assert.equal(EXPRESSION_KEYS.includes("productPlacement"), true, "Placement is a first-class expression axis");
  assert.equal(assembled.plans.every((plan) => plan.degraded || (plan.expressions && plan.expressions.productPlacement)), true,
    "Every non-degraded plan answers where the product sits");
  expectContractCode(() => validateRawSlotCreativePlans({
    plans: rawPlans(measured).plans.map((plan) => ({
      slotId: plan.slotId,
      rationale: "x",
      variations: [],
      expressions: { layoutGrammar: "a", productBase: "b", props: [], graphicTreatment: "c" }
    }))
  }), "SLOT_CREATIVE_SCHEMA_INVALID");
  const supplementary = rawPlans(measured).plans;
  const missingPlacement = assembled.plans.map((plan) => (plan.degraded ? plan : { ...plan, expressions: { ...plan.expressions, productPlacement: "  " } }));
  expectContractCode(() => validateSlotCreativePlan(missingPlacement[0]), "SLOT_CREATIVE_PRODUCT_PLACEMENT_REQUIRED");
  assert.equal(assembled.plans.every((plan) => plan.version === SLOT_CREATIVE_PLAN_VERSION), true, "Plans carry their version");
  assert.deepEqual(getPromptContract("slot_creative_plans").example.plans[0].variations, [],
    "The shared plan contract demonstrates structure without prescribing visual candidates");
  ["suite_style_contract", "slot_creative_plans", "slot_copy"].forEach((contractName) => {
    assert.equal(/coffee|mug|ethiopia|circular stamp|roast name/i.test(contractInstruction(contractName)), false,
      `${contractName} default instruction contains no unrelated finished-product answer`);
  });
  console.log(JSON.stringify({ ok: true, cases: 185 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
