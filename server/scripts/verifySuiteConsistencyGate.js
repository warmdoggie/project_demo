const assert = require("node:assert/strict");
const { createSuiteStyleContract, PLATFORM_REQUIRED_NEGATIVES, assignBackgroundMembers } = require("../visualOntology/suiteStyleContract");
const { SUPPORTED_SLOT_IDS, buildSlotRoleCards } = require("../visualOntology/slotRoleCards");
const { assembleSlotCreativePlans, validateRawSlotCreativePlans } = require("../visualOntology/slotCreativePlan");
const { compileSuitePrompts } = require("../visualOntology/promptSegmentCompiler");
const { SEVERITY, SUITE_GATE_VERSION, duplicationReport, verifySuiteConsistency } = require("../visualOntology/suiteConsistencyGate");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

const SLOT_INSTANCES = SUPPORTED_SLOT_IDS.map((_, index) => `suite_slot_${String(index + 1).padStart(2, "0")}`);
const ontology = getOntologyCatalog();
const fieldById = new Map(ontology.fields.map((field) => [field.fieldId, field]));

function legalCandidates(fieldId) {
  const field = fieldById.get(fieldId);
  return field.dataType === "number" ? [0.4, 0.7] : field.allowedValues.slice(0, 2);
}

function contract() {
  return createSuiteStyleContract({
    userStyleBrief: "豆沙色系，温柔雾面",
    palette: { roles: { primary: "豆沙玫瑰 #B57A7A", secondary: "裸粉米 #E8D5CE", neutral: "浅灰褐 #C9BEB8", accent: "焦糖豆沙 #9E6B6B" }, brightness: "整体偏亮" },
    lighting: { keyLight: "左前上方大柔光箱", fillLight: "正面很弱的补光", shadowStyle: "柔和落地浅影", contrast: "低反差" },
    materialRendering: ["膏体细腻雾面"],
    typography: { voice: "纤细编辑感衬线", scaleRatio: "标题明显大于说明文字", alignment: "统一左对齐" },
    graphicLanguage: "只加一条极细分隔线",
    backgroundFamily: { description: "都是白底棚拍", members: ["纯白无缝背景", "米白到浅豆沙极浅渐变", "暖白微光晕背景"] },
    density: "疏朗",
    mood: ["温柔", "高级"],
    negatives: ["不要出现第二件产品"]
  });
}

function layoutFor(slotId) {
  return `产品压在偏右下角，标题从左上斜向展开，留出右上呼吸区（${slotId}）`;
}

function rawPlans(cards) {
  return {
    plans: SUPPORTED_SLOT_IDS.map((slotId) => ({
      slotId,
      rationale: `${slotId} 按它自己的使命组织画面`,
      variations: cards[slotId].variationAxes.map((fieldId) => ({ fieldId, candidates: legalCandidates(fieldId) })),
      expressions: { layoutGrammar: layoutFor(slotId), productPlacement: "the product occupies the lower-right third", productBase: `承托方式（${slotId}）`, props: [], graphicTreatment: `图形处理（${slotId}）`, themeExpression: `theme expression（${slotId}）` }
    }))
  };
}

function buildSuite(overrides = {}) {
  const style = overrides.contract || contract();
  const cards = overrides.cards || buildSlotRoleCards(overrides.templates || {});
  const raw = overrides.raw || rawPlans(cards);
  const briefs = require("../visualOntology/slotCreativePlan").buildSlotCreativeBriefs({
    cards, contract: style, slotTypes: [...SUPPORTED_SLOT_IDS], slotInstanceIds: SLOT_INSTANCES
  });
  const assembled = assembleSlotCreativePlans(validateRawSlotCreativePlans(raw), briefs);
  const compiled = compileSuitePrompts({
    cards, plans: assembled.plans, contract: style,
    productFacts: overrides.productFacts,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  return { style, cards, plans: assembled.plans, prompts: compiled.prompts };
}

function findCheck(report, code) {
  return report.checks.find((item) => item.code === code);
}

function main() {
  // ---- a clean suite passes ------------------------------------------------------
  const suite = buildSuite();
  const clean = verifySuiteConsistency({
    prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: suite.cards,
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  assert.equal(clean.version, SUITE_GATE_VERSION, "The report carries its version");
  assert.equal(clean.passed, true, "A clean suite passes the gate");
  assert.equal(findCheck(clean, "shared_style_present_in_every_prompt").status, "pass", "Shared style reaches every prompt");
  assert.equal(findCheck(clean, "slot_jobs_distinct").status, "pass", "The six jobs are distinct");
  assert.equal(findCheck(clean, "layout_grammar_distinct").status, "pass", "The six layouts are distinct");
  assert.equal(findCheck(clean, "adjacent_backgrounds_distinct").status, "pass", "Adjacent slots differ in backdrop");
  assert.equal(findCheck(clean, "background_members_within_one_family").status, "pass", "Every backdrop belongs to the one family");
  assert.equal(clean.warnings.length, 0, "A clean suite raises no warnings");
  assert.equal(findCheck(clean, "product_identity_locked_in_every_prompt").status, "not_applicable",
    "Without product facts the identity check is not applicable rather than passed");
  assert.equal(clean.summary.passed + clean.summary.failed + clean.summary.notApplicable, clean.checks.length,
    "Every check is accounted for in the summary");

  const withFacts = buildSuite({ productFacts: { identityLocks: ["logo", "色号"], facts: [{ type: "色号", value: "#657", lockLevel: "exact" }] } });
  const withFactsReport = verifySuiteConsistency({
    prompts: withFacts.prompts, plans: withFacts.plans, contract: withFacts.style, cards: withFacts.cards, platformNegatives: []
  });
  assert.equal(findCheck(withFactsReport, "product_identity_locked_in_every_prompt").status, "pass",
    "With product facts every prompt carries the identity locks");
  assert.equal(withFactsReport.passed, true, "A suite with facts passes");

  // ---- must_resemble failures -----------------------------------------------------
  const stripped = suite.prompts.map((prompt, index) => (index === 2 ? { ...prompt, text: "只有一句话" } : prompt));
  const strippedReport = verifySuiteConsistency({ prompts: stripped, plans: suite.plans, contract: suite.style, cards: suite.cards });
  assert.equal(findCheck(strippedReport, "shared_style_present_in_every_prompt").status, "fail", "A prompt missing the shared style fails");
  assert.equal(findCheck(strippedReport, "shared_style_present_in_every_prompt").severity, SEVERITY.CRITICAL, "Losing the shared style is critical");
  assert.equal(strippedReport.passed, false, "A critical failure fails the suite");
  assert.equal(strippedReport.warnings.some((warning) => warning.code === "SUITE_GATE_CRITICAL"), true, "Critical failures are surfaced as warnings");
  assert.match(findCheck(strippedReport, "shared_style_present_in_every_prompt").detail, /usage_scene/, "The report names the offending slot");

  const noCompliance = suite.prompts.map((prompt) => ({ ...prompt, text: prompt.text.replace(/平台合规：.*$/gm, "") }));
  const noComplianceReport = verifySuiteConsistency({
    prompts: noCompliance, plans: suite.plans, contract: suite.style, cards: suite.cards, platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  assert.equal(findCheck(noComplianceReport, "platform_compliance_in_every_prompt").status, "fail", "Missing compliance fails");
  assert.equal(noComplianceReport.passed, false, "Missing compliance fails the suite");

  const strayBackground = suite.plans.map((plan, index) => (index === 1 ? { ...plan, backgroundMember: "赛博朋克霓虹街景" } : plan));
  const strayReport = verifySuiteConsistency({ prompts: suite.prompts, plans: strayBackground, contract: suite.style, cards: suite.cards });
  assert.equal(findCheck(strayReport, "background_members_within_one_family").status, "fail", "A backdrop outside the family fails");
  assert.equal(strayReport.passed, false, "A stray backdrop fails the suite");

  // ---- must_differ failures --------------------------------------------------------
  const sameLayout = buildSuite({
    raw: {
      plans: SUPPORTED_SLOT_IDS.map((slotId) => ({
        slotId,
        rationale: `${slotId} 的理由`,
        variations: [],
        expressions: { layoutGrammar: "所有图都用同一种居中版式", productPlacement: "产品都在正中央", productBase: "底座", props: [], graphicTreatment: "the same diagonal teal band behind the product", themeExpression: "the same theme treatment in every frame" }
      }))
    }
  });
  const sameLayoutReport = verifySuiteConsistency({ prompts: sameLayout.prompts, plans: sameLayout.plans, contract: sameLayout.style, cards: sameLayout.cards });
  const layoutCheck = findCheck(sameLayoutReport, "layout_grammar_distinct");
  assert.equal(layoutCheck.status, "fail", "Six identical layouts fail");
  assert.equal(layoutCheck.severity, SEVERITY.MAJOR, "Identical layouts are major rather than critical");
  assert.equal(sameLayoutReport.passed, true, "A major-only failure does not fail the suite outright");
  assert.equal(sameLayoutReport.score < 100, true, "A major failure still lowers the score");
  assert.match(layoutCheck.detail, /版式雷同/, "The report says what collided");
  const graphicCheck = findCheck(sameLayoutReport, "graphic_treatments_distinct");
  assert.equal(graphicCheck.status, "fail", "Six identical graphic devices are reported as a repeated template");
  assert.equal(graphicCheck.severity, SEVERITY.MAJOR, "A repeated suite device is major rather than critical");

  // Direct job collision: two slots claiming the same job is the "各司其职" failure.
  const twinJobCards = { ...suite.cards, comparison: { ...suite.cards.comparison, job: suite.cards.hero.job } };
  const twinJobReport = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: twinJobCards });
  assert.equal(findCheck(twinJobReport, "slot_jobs_distinct").status, "fail", "Two identical jobs fail");
  assert.equal(twinJobReport.passed, false, "A critical differ failure fails the suite");

  const twinEvidence = { ...suite.cards, dimensions: { ...suite.cards.dimensions, evidenceForm: suite.cards.hero.evidenceForm } };
  const twinEvidenceReport = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: twinEvidence });
  assert.equal(findCheck(twinEvidenceReport, "evidence_forms_distinct").status, "warn", "A shared evidence form warns");
  // Editing a card without regenerating its plan is a separate finding, and it is critical: the plan now
  // describes a slot that no longer exists. The two findings are independent, and the suite fails for the
  // stale plan rather than for the shared evidence form.
  assert.equal(findCheck(twinEvidenceReport, "plans_match_current_cards").status, "fail",
    "A card edited without re-planning is caught as a stale plan");
  assert.equal(twinEvidenceReport.passed, false, "A stale plan fails the suite even though a shared form alone would not");
  assert.equal(findCheck(clean, "plans_match_current_cards").status, "pass", "A freshly planned suite is not stale");
  assert.equal(clean.checks.find((item) => item.code === "plans_match_current_cards").severity, SEVERITY.CRITICAL,
    "A stale plan is critical — it produces a self-contradicting prompt");
  // A plan with no recorded fingerprint cannot be checked, and is not assumed fresh.
  const noFingerprint = suite.plans.map((plan) => ({ ...plan, cardFingerprint: undefined }));
  assert.equal(findCheck(verifySuiteConsistency({ prompts: suite.prompts, plans: noFingerprint, contract: suite.style, cards: suite.cards }), "plans_match_current_cards").status,
    "pass", "A plan that carries no fingerprint is skipped rather than failed");

  // Adjacent backdrop clash, built by forcing two adjacent slots onto one member.
  const adjacentClash = suite.plans.map((plan, index) => (index < 2
    ? { ...plan, backgroundMember: suite.style.backgroundFamily.members[0] }
    : plan));
  const adjacentReport = verifySuiteConsistency({ prompts: suite.prompts, plans: adjacentClash, contract: suite.style, cards: suite.cards });
  assert.equal(findCheck(adjacentReport, "adjacent_backgrounds_distinct").status, "fail", "Adjacent identical backdrops fail");
  assert.match(findCheck(adjacentReport, "adjacent_backgrounds_distinct").detail, /hero→core_selling_point/, "The clashing pair is named");

  // A suite negative that forbids text while every slot reserves a text area is unsatisfiable.
  const contradictoryNegatives = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["不要出现任何文字排版"]
  });
  const contradictorySuite = buildSuite({ contract: contradictoryNegatives });
  const contradictoryReport = verifySuiteConsistency({ prompts: contradictorySuite.prompts, plans: contradictorySuite.plans, contract: contradictoryNegatives, cards: contradictorySuite.cards });
  const textCheck = findCheck(contradictoryReport, "negatives_allow_text_slots");
  assert.equal(textCheck.status, "fail", "A text-forbidding style negative conflicts with the text slots");
  assert.equal(textCheck.severity, SEVERITY.MAJOR, "The conflict is major, not critical");
  assert.match(textCheck.detail, /文字排版/, "The conflicting negative is named");
  assert.equal(findCheck(clean, "negatives_allow_text_slots").status, "pass", "A suite without such a negative passes this check");
  const typographyQualityNegative = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["no timid or small-scale typography that recedes behind the product"]
  });
  const typographyQualitySuite = buildSuite({ contract: typographyQualityNegative });
  const typographyQualityReport = verifySuiteConsistency({
    prompts: typographyQualitySuite.prompts,
    plans: typographyQualitySuite.plans,
    contract: typographyQualityNegative,
    cards: typographyQualitySuite.cards
  });
  assert.equal(findCheck(typographyQualityReport, "negatives_allow_text_slots").status, "pass",
    "A ban on weak typography asks for stronger copy treatment; it does not ban the text slot itself");

  // Every slot is a listing image, so the product has to appear in every frame.
  assert.equal(findCheck(clean, "every_slot_requires_the_product").status, "pass", "The six cards all require the product in frame");
  assert.equal(findCheck(clean, "every_slot_requires_the_product").severity, SEVERITY.CRITICAL, "A missing product requirement is critical");
  // A card that declares the product optional and does not mention it is consistent — the comparison slot
  // is exactly that case, so it must not be flagged.
  const optionalWithoutProse = { ...suite.cards, comparison: { ...suite.cards.comparison, mustHave: ["both states match exactly"] } };
  assert.equal(findCheck(verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: optionalWithoutProse }), "every_slot_requires_the_product").status,
    "pass", "A slot that declares the product optional need not mention it");
  // A card that declares the product required but never says so is the gap worth catching.
  const requiredWithoutProse = { ...suite.cards, dimensions: { ...suite.cards.dimensions, mustHave: ["size relationships are readable"] } };
  const missingProse = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: requiredWithoutProse });
  assert.equal(findCheck(missingProse, "every_slot_requires_the_product").status, "fail",
    "A slot that requires the product but does not say so is caught");
  assert.match(findCheck(missingProse, "every_slot_requires_the_product").detail, /dimensions/, "The offending slot is named");
  // And the inverse: claiming the product is optional while the prose demands it is also a contradiction.
  const optionalWithProse = { ...suite.cards, comparison: { ...suite.cards.comparison, productRequired: false, mustHave: ["the product itself is visible and identifiable in frame"] } };
  assert.equal(findCheck(verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: optionalWithProse }), "every_slot_requires_the_product").status,
    "fail", "Declaring the product optional while the prose requires it is caught");
  // Mentioning the product without requiring it to be seen is not enough — "attributable to the product"
  // passed a naive word check while the frame contained no product at all.
  const mentionsWithoutVisibility = { ...suite.cards, dimensions: { ...suite.cards.dimensions, mustHave: ["the change is attributable to the product"] } };
  assert.equal(findCheck(verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: mentionsWithoutVisibility }), "every_slot_requires_the_product").status,
    "fail", "Mentioning the product is not the same as requiring it to be visible");

  // A before/after slot needs skin in frame, so a suite that bans faces makes it unsatisfiable.
  const skinCards = { ...suite.cards, comparison: { ...suite.cards.comparison, mustHave: [...suite.cards.comparison.mustHave, "the lips are visible in both states"] } };
  const skinContract = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["no faces or hands in frame"]
  });
  const blocked = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: skinContract, cards: skinCards });
  const subjectCheck = findCheck(blocked, "negatives_allow_required_subjects");
  assert.equal(subjectCheck.status, "fail", "A suite banning faces while a slot needs lips is unsatisfiable");
  assert.equal(subjectCheck.severity, SEVERITY.CRITICAL, "The contradiction is critical");
  assert.match(subjectCheck.detail, /lips/, "The blocked subject is named");
  // The generic comparison slot does not choose a human subject in L2. A face ban is therefore compatible
  // until this particular suite chooses a face-dependent comparison method.
  const faceBan = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: skinContract, cards: suite.cards });
  assert.equal(findCheck(faceBan, "negatives_allow_required_subjects").status, "pass",
    "A face ban does not conflict with a comparison whose subject is left open");
  // A ban on something no slot needs is fine. This used "no hands in frame" until 2026-09-14, when Gelly
  // made the usage_scene slot require a real person holding the product — at which point banning hands
  // became a genuine conflict, and this fixture's premise was the thing that had gone stale. Legs are used
  // instead: no card asks for them.
  const handBanContract = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["no legs in frame"]
  });
  const allowed = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: handBanContract, cards: suite.cards });
  assert.equal(findCheck(allowed, "negatives_allow_required_subjects").status, "pass",
    "A ban on something no slot needs is not a conflict");
  // Hands are also a possible method rather than an invariant; banning them leaves L3 free to show use
  // through a trace, prop or environmental interaction.
  const handsBanContract = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["no hands in frame"]
  });
  const handsAllowed = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: handsBanContract, cards: suite.cards });
  assert.equal(findCheck(handsAllowed, "negatives_allow_required_subjects").status, "pass",
    "Banning hands leaves non-human usage methods available");
  // A negative that merely mentions a subject without forbidding it is not a conflict.
  const mentionsOnly = createSuiteStyleContract({
    ...JSON.parse(JSON.stringify({ ...contract(), fingerprint: undefined })),
    negatives: ["keep the lips out of focus so the product stays dominant"]
  });
  const mentionReport = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: mentionsOnly, cards: skinCards });
  assert.equal(findCheck(mentionReport, "negatives_allow_required_subjects").status, "pass",
    "A negative that mentions a subject without banning it is not a conflict");

  // ---- shared variation axes ---------------------------------------------------------
  const templates = {
    hero: { variationAxes: ["D03.F022"], fixedRatio: 0.6, card: { stablePatterns: [] } },
    comparison: { variationAxes: ["D03.F022"], fixedRatio: 0.4, card: { stablePatterns: [] } }
  };
  const sharedAxis = buildSuite({ templates });
  const sharedAxisReport = verifySuiteConsistency({ prompts: sharedAxis.prompts, plans: sharedAxis.plans, contract: sharedAxis.style, cards: sharedAxis.cards });
  const axisCheck = findCheck(sharedAxisReport, "shared_variation_axes_differ");
  assert.equal(axisCheck.status, "not_applicable",
    "Measured open axes no longer force L3 to select from a closed candidate list");
  const noSharedAxis = verifySuiteConsistency({ prompts: suite.prompts, plans: suite.plans, contract: suite.style, cards: suite.cards });
  assert.equal(findCheck(noSharedAxis, "shared_variation_axes_differ").status, "not_applicable",
    "With no shared axis the check is not applicable");
  assert.equal(noSharedAxis.summary.notApplicable >= 1, true, "Not-applicable checks are counted separately");

  // ---- the gate never throws ---------------------------------------------------------
  const hostile = [
    undefined, null, {}, [], "not an input", 42,
    { prompts: [{}], contract: null },
    { prompts: [{ slotId: "hero" }], plans: null, contract: {} },
    { prompts: suite.prompts, plans: [{}], contract: suite.style },
    { prompts: null, plans: null, contract: suite.style }
  ];
  hostile.forEach((input) => {
    const report = verifySuiteConsistency(input);
    assert.equal(typeof report.passed, "boolean", "The gate always returns a verdict");
    assert.equal(Array.isArray(report.checks), true, "The gate always returns checks");
    assert.equal(Number.isFinite(report.score), true, "The gate always returns a numeric score");
  });
  const malformed = verifySuiteConsistency({ prompts: suite.prompts, plans: [{}], contract: suite.style });
  assert.equal(malformed.passed, false, "A malformed suite fails rather than throwing");

  // ---- helper ---------------------------------------------------------------------------
  assert.deepEqual(duplicationReport([{ slotId: "a", value: "x" }, { slotId: "b", value: " x " }]), [{ value: "x", slots: ["a", "b"] }],
    "Duplication normalises whitespace so a reworded repeat still counts as a repeat");
  assert.deepEqual(duplicationReport([{ slotId: "a", value: "x" }, { slotId: "b", value: "y" }]), [], "Distinct values report no duplication");
  assert.equal(typeof duplicationReport, "function", "The duplication helper is exported for reuse");
  console.log(JSON.stringify({ ok: true, cases: 82, score: clean.score, checks: clean.checks.length }, null, 2));
}

main();
