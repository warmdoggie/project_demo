const assert = require("node:assert/strict");
const sharp = require("sharp");
const { buildDefaultSuiteStyleContract } = require("../visualOntology/suiteStyleContract");
const { buildSlotRoleCards } = require("../visualOntology/slotRoleCards");
const { assembleSlotCreativePlans, buildSlotCreativeBriefs } = require("../visualOntology/slotCreativePlan");
const { compileSuitePrompts } = require("../visualOntology/promptSegmentCompiler");
const { describeSlotCopy, assembleSlotCopy, validateRawSlotCopy } = require("../visualOntology/slotCopy");

async function main() {
  const studio = require("../../suiteStudio");
  assert.doesNotThrow(() => studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: "万圣节", productAssetIds: ["p1"] }),
    "A recognisable theme keyword must be a valid style brief");
  const contract = buildDefaultSuiteStyleContract({ userStyleBrief: "万圣节，精致高级，不要改变商品颜色" });
  const cards = buildSlotRoleCards();
  const { findSuiteCopyRepetition } = require("../services/suiteDesignReview");
  const { lockExplicitWhiteBackground } = require("../visualOntology/suiteStyleContract");
  const whiteLocked = lockExplicitWhiteBackground(contract, "简约电商风，白色背景，纯白棚拍");
  assert.equal(whiteLocked.backgroundFamily.members.length, 3);
  assert.equal(new Set(whiteLocked.backgroundFamily.members).size, 3, "The contract schema keeps three distinct member descriptions");
  assert.equal(whiteLocked.backgroundFamily.members.every((member) => /#FFFFFF/.test(member) && /no gradient/i.test(member)), true,
    "Every assigned member must retain the same literal white field without gradients or surfaces");
  assert.equal(lockExplicitWhiteBackground(contract, "warm beige studio").backgroundFamily, contract.backgroundFamily, "An unspecified background must retain its art direction");
  assert.equal(lockExplicitWhiteBackground(contract, "不要白底，暖米色背景").backgroundFamily, contract.backgroundFamily, "A negative white-background request must not activate the white lock");
  assert.equal(lockExplicitWhiteBackground(contract, "纯白包装，暖棕色背景").backgroundFamily, contract.backgroundFamily, "A white product/package description is not a white-background request");
  const repeatedParts = { slots: {
    core_selling_point: { headline: "Dual-Sided Brow Shaping", supporting: ["Dual-sided brow comb and brush", "Spoolie applicator for eyebrow styling"] },
    product_detail: { headline: "Dual Shaping Brush", supporting: ["Spoolie applicator for eyebrow styling", "Dual-sided brow comb and brush"] }
  } };
  assert.equal(findSuiteCopyRepetition(repeatedParts).length, 1, "Changing titles or list order must not disguise the same component message in two slots");
  assert.deepEqual(findSuiteCopyRepetition({ slots: { ...repeatedParts.slots, core_selling_point: { headline: "Neatly Shaped Brows", supporting: ["Comb hairs into shape"] } } }), []);
  assert.deepEqual(findSuiteCopyRepetition({ slots: { product_detail: repeatedParts.slots.product_detail } }), [], "A missing benefit slot is not a repetition");
  assert.equal(findSuiteCopyRepetition({ slots: {
    hero: { headline: "Brow Gel", supporting: ["Brush hairs into a neat shape"] },
    usage_scene: { headline: "Style Your Brows", supporting: ["Brush hairs into a neat shape"] }
  } }).length, 1, "A repeated benefit line across any two roles must be redistributed even when the role names differ");
  const instructionalCopy = assembleSlotCopy({ slots: [{ slotId: "usage_scene", headline: "Shape Your Brows",
    supporting: ["Apply a little gel with the spoolie", "Comb brow hairs into your desired direction", "Smooth the shape with the brush side"], badge: "", labels: [] }] }, { usage_scene: cards.usage_scene });
  assert.equal(instructionalCopy.slots.usage_scene.overBudget, false, "A useful three-action demonstration must fit without being reduced to an occasion slogan");
  const briefs = buildSlotCreativeBriefs({ cards, contract, slotTypes: ["core_selling_point"], slotInstanceIds: ["slot-1"] });
  const plans = assembleSlotCreativePlans({ plans: [{ slotId: "core_selling_point", rationale: "a single approved benefit", variations: [], expressions: {
    layoutGrammar: "product left, benefit and detail right", productPlacement: "one product at the left", productBase: "standing on its real base",
    props: [], graphicTreatment: "engraved pumpkin silhouette in the background", themeExpression: "Halloween pumpkin silhouette, kept away from the product"
  } }] }, briefs).plans;
  const copy = { slotId: "core_selling_point", headline: "Portable Design", supporting: ["Fits Small Bags"], labels: [], badge: "", units: 6 };
  const structuredBenefits = validateRawSlotCopy({ slots: [{ slotId: "core_selling_point", headline: "Dual-Sided Brow Tool", supporting: [], badge: "", labels: [], sellingPoints: [
    { approvedClaim: "Dual-sided brow comb and brush", icon: "comb and brush", title: "Dual-Sided Tool", explanation: "Comb and brush sides shape brow hairs." },
    { approvedClaim: "Spoolie applicator for eyebrow styling", icon: "spoolie brush", title: "Spoolie Applicator", explanation: "Style brow hairs with the spiral brush." }
  ] }] });
  const approvedBenefits = assembleSlotCopy(structuredBenefits, { core_selling_point: cards.core_selling_point }, { approvedClaims: ["Dual-sided brow comb and brush", "Spoolie applicator for eyebrow styling"] });
  assert.equal(approvedBenefits.slots.core_selling_point.sellingPoints.length, 2);
  const filteredBenefits = assembleSlotCopy(validateRawSlotCopy({ slots: [{ slotId: "core_selling_point", headline: "Brow Styling", sellingPoints: [
    { approvedClaim: "Waterproof all day", icon: "water drop", title: "Waterproof", explanation: "Stays all day." }
  ] }] }), { core_selling_point: cards.core_selling_point }, { approvedClaims: ["Dual-sided brow comb and brush"] });
  assert.equal(filteredBenefits.slots.core_selling_point.sellingPoints.length, 0, "Benefit copy without an exact approved claim is discarded");
  assert.match(filteredBenefits.warnings[0].code, /UNAPPROVED/);
  const repeatedBenefit = assembleSlotCopy(validateRawSlotCopy({ slots: [{ slotId: "core_selling_point", headline: "Brow Styling", sellingPoints: [
    { approvedClaim: "Dual-sided brow comb and brush", icon: "comb", title: "Dual-Sided Tool", explanation: "Comb and brush sides shape brow hairs." },
    { approvedClaim: "Dual-sided brow comb and brush", icon: "brush", title: "Two Useful Sides", explanation: "Use either side to shape brow hairs." }
  ] }] }), { core_selling_point: cards.core_selling_point }, { approvedClaims: ["Dual-sided brow comb and brush"] });
  assert.equal(repeatedBenefit.slots.core_selling_point.sellingPoints.length, 1, "The same approved claim cannot be padded into multiple groups");
  assert.equal(repeatedBenefit.warnings[0].code, "SLOT_COPY_DUPLICATE_BENEFIT");
  const benefitCopyPrompt = compileSuitePrompts({ cards, contract, plans, copy: { core_selling_point: approvedBenefits.slots.core_selling_point } }).prompts[0].imagePrompt;
  assert.match(benefitCopyPrompt, /simple matching line icon.*bold short title.*smaller lighter explanation/i);
  assert.match(benefitCopyPrompt, /Dual-Sided Tool/);
  assert.match(benefitCopyPrompt, /Spoolie Applicator/);
  assert.match(describeSlotCopy(approvedBenefits.slots.core_selling_point), /separate aligned benefit groups.*icon.*bold title.*lighter explanation/i);
  const prompt = compileSuitePrompts({ cards, contract, plans, copy: { core_selling_point: copy }, productFacts: {
    productName: "Travel brush", identityLocks: ["shape", "colour"], productImageCount: 2, styleReferenceImageCount: 1, facts: []
  } }).prompts[0].imagePrompt;
  assert.doesNotMatch(prompt, /at least three/i, "One genuine selling point must not force the generator to invent three");
  assert.match(prompt, /images 1[–-]2.*product identity/i, "The generator must know the exact boundary between product and style references");
  assert.match(prompt, /image 3.*style reference/i);
  assert.match(prompt, /scene.*only.*product/i, "The scene palette must not recolour the product");
  assert.match(prompt, /Background family guidance:/, "The selected background family must reach the generator");
  assert.match(prompt, /packaging.*brand.*separate graphic mark/i, "A tool-only benefit or macro must still carry readable branding without forcing the full tube into every crop");
  const whitePrompt = compileSuitePrompts({ cards, contract: { ...whiteLocked, userStyleBrief: "简约电商，白色背景" }, plans, copy: { core_selling_point: copy } }).prompts[0].imagePrompt;
  assert.match(whitePrompt, /BACKGROUND LOCK: uniform solid pure #FFFFFF from edge to edge/i, "An explicit white background must become a hard image-prompt constraint");
  assert.match(whitePrompt, /Do not include:.*unrequested makeup mirrors/i, "The prompt must actively exclude unrelated beauty props by default");
  const requestedMirrorPrompt = compileSuitePrompts({ cards, contract: { ...contract, userStyleBrief: "include a makeup mirror" }, plans, copy: { core_selling_point: copy } }).prompts[0].imagePrompt;
  assert.doesNotMatch(requestedMirrorPrompt, /Do not include:.*unrequested makeup mirrors/i, "An explicitly requested physical prop stays available");
  const pairedPrompts = compileSuitePrompts({ cards: { core_selling_point: cards.core_selling_point, product_detail: cards.product_detail }, contract,
    plans: [plans[0], { ...plans[0], slotId: "product_detail" }], copy: { core_selling_point: copy, product_detail: copy } }).prompts;
  assert.match(pairedPrompts.find((item) => item.slotId === "core_selling_point").imagePrompt, /Do not use magnified crops, circles, inset panels/i,
    "The core benefit frame must be explicitly separated from component close-ups when product_detail is also present");
  const { composeSuiteStyleInput } = require("../services/suiteOntologyPipelineService");
  const fullBrief = composeSuiteStyleInput({ brief: "a".repeat(1000), supplement: `${"b".repeat(990)}不要出现蜘蛛网` });
  assert.match(fullBrief, /不要出现蜘蛛网$/, "Late prohibitions must never be silently truncated");
  const lines = describeSlotCopy({ ...copy, supporting: ["Fits Small Bags", "Slim Handle"] });
  assert.doesNotMatch(lines, /Fits Small Bags \/ Slim Handle/, "Independent selling points must remain separately renderable lines");
  const portrait = compileSuitePrompts({ cards, contract, plans, aspectRatio: "4:5", copy: { core_selling_point: copy } }).prompts[0].imagePrompt;
  assert.match(portrait, /4:5 portrait/, "The generated prompt must use the requested canvas shape");
  assert.doesNotMatch(portrait, /1:1 square/, "A portrait job must not be planned as square");
  const capacityPrompt = compileSuitePrompts({ cards, contract, plans, productFacts: { facts: [{ type: "dimensions", value: "6ml", lockLevel: "exact" }] } }).prompts[0].imagePrompt;
  assert.match(capacityPrompt, /capacity.*not.*length/i, "A capacity fact must not turn into a physical height or ruler");

  const { buildSuiteVisualContext, suiteUserMessage, requestSuiteCompletion } = require("../agents/suiteVisualContext");
  const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#aa3355" } }).png().toBuffer();
  const context = await buildSuiteVisualContext({ productAssets: [{ id: "p1" }, { id: "p2" }], styleAssets: [{ id: "r1" }], readImage: async () => ({ body: image, mimeType: "image/png" }) });
  assert.deepEqual(context.references.map((entry) => entry.role), ["product_identity", "product_identity", "style_reference"]);
  const message = suiteUserMessage({ brief: "Halloween" }, context);
  assert.equal(message.content.filter((entry) => entry.type === "image_url").length, 3);
  assert.match(message.content[1].text, /Image 1.*product_identity/);
  await assert.rejects(buildSuiteVisualContext({ productAssets: [{ id: "p1" }], readImage: async () => { throw Error("missing"); } }), /参考图/);

  let body;
  const response = await requestSuiteCompletion([message], { apiStyle: "responses", model: "gpt-5.6-sol", baseUrl: "https://provider.invalid/v1", proxyPreflight: async () => {}, fetchImpl: async (_url, options) => {
    body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ status: "completed", output: [{ content: [{ type: "output_text", text: '{"ok":true}' }] }] }) };
  } });
  assert.equal(response.rawContent, '{"ok":true}');
  assert.equal(body.input[0].content.filter((entry) => entry.type === "input_image").length, 3);
  assert.equal(body.messages, undefined, "Responses routes must receive native input, not a Chat payload");
  await assert.rejects(requestSuiteCompletion([message], {
    provider: "test", model: "qwen3.7-plus", baseUrl: "https://provider.invalid/v1",
    fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ finish_reason: "length" }] }) })
  }), (error) => error.status === 503 && error.code === "INCOMPLETE_RESPONSE"
    && error.finishReason === "length" && /提示词.*不完整/.test(error.message),
  "Chat truncation must reach the UI as an actionable error instead of Unexpected server error");
  const { reviewSuiteDesign } = require("../services/suiteDesignReview");
  const reviewInput = { slotIds: ["hero"], prompts: [{ slotId: "hero", imagePrompt: "Product on white" }] };
  const reviewBudgets = [];
  const reviewConfig = {
    provider: "test", model: "qwen3.7-plus", baseUrl: "https://provider.invalid/v1", maxTokens: 100,
    fetchImpl: async (_url, options) => {
      reviewBudgets.push(JSON.parse(options.body).max_tokens);
      return { ok: true, json: async () => ({ choices: [{
        finish_reason: reviewBudgets.length === 1 ? "length" : "stop",
        message: { content: JSON.stringify({ slots: [{ slotId: "hero", passed: true, issues: [] }] }) }
      }] }) };
    }
  };
  assert.equal((await reviewSuiteDesign(reviewInput, { config: reviewConfig })).slots[0].passed, true);
  assert.deepEqual(reviewBudgets, [100, 200], "Review truncation gets one repair with a larger budget");
  reviewBudgets.length = 0;
  await assert.rejects(reviewSuiteDesign(reviewInput, { config: { ...reviewConfig,
    fetchImpl: async () => {
      reviewBudgets.push(1);
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "length" }] }) };
    }
  } }), (error) => error.status === 503 && error.code === "INCOMPLETE_RESPONSE");
  assert.equal(reviewBudgets.length, 2, "Incomplete reviews cannot retry indefinitely or approve images");
  let deniedCalls = 0;
  await assert.rejects(reviewSuiteDesign(reviewInput, { config: reviewConfig, requestCompletion: async () => {
    deniedCalls += 1;
    throw Object.assign(new Error("denied"), { code: "INVALID_API_KEY" });
  } }), (error) => error.code === "INVALID_API_KEY");
  assert.equal(deniedCalls, 1, "Authentication errors must not enter review repair");
  await assert.rejects(requestSuiteCompletion([message], { apiStyle: "responses", model: "gpt-5.6-sol", baseUrl: "https://provider.invalid/v1", proxyPreflight: async () => {},
    fetchImpl: async () => ({ ok: true, json: async () => ({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }) })
  }), (error) => error.code === "INCOMPLETE_RESPONSE" && error.finishReason === "length", "Responses truncation must preserve the planner's token-budget recovery signal");

  const { extractSuiteStyleContract, buildStyleContractTask } = require("../agents/suiteStyleContractAgent");
  const scopedTask = buildStyleContractTask({ userStyleBrief: "万圣节", userNegatives: ["不要蜘蛛网"], slotTypes: ["hero", "core_selling_point"] });
  assert.deepEqual(scopedTask.userNegatives, ["不要蜘蛛网"]);
  assert.equal(scopedTask.slots.length, 2, "The style planner must see the actual selected slots");
  const { planSlotCreatives } = require("../visualOntology/slotCreativePlan");
  const { generateSlotCopy } = require("../visualOntology/slotCopy");
  const plannerRequests = [];
  await extractSuiteStyleContract({ userStyleBrief: contract.userStyleBrief, visualContext: context, correctionFeedback: ["add visible theme cues"] }, {
    config: { provider: "mock" }, requestCompletion: async (messages) => { plannerRequests.push(messages); return { rawContent: JSON.stringify(contract), data: {} }; }
  });
  await planSlotCreatives({ cards, contract, visualContext: context, correctionFeedback: ["add visible theme cues"], slotTypes: ["core_selling_point"], slotInstanceIds: ["slot-1"] }, {
    config: { provider: "mock" }, requestCompletion: async (messages) => { plannerRequests.push(messages); return { rawContent: JSON.stringify({ plans }), data: {} }; }
  });
  assert.match(plannerRequests.at(-1)[0].content, /Physical props are opt-in.*makeup mirrors/i, "The planner must not invent unrelated beauty props");
  assert.match(plannerRequests.at(-1)[0].content, /visibly different subject emphasis and evidence carrier/i, "The planner must distinguish actual slot evidence rather than only copy");
  assert.match(plannerRequests.at(-1)[0].content, /Do not use magnified crops, circles, inset panels or leader-line part callouts in core/i,
    "The planner must reserve component macro layouts for product detail when both roles are selected");
  const tokenBudgets = [];
  const recovered = await planSlotCreatives({ cards, contract, slotTypes: ["core_selling_point"], slotInstanceIds: ["slot-1"] }, {
    config: { provider: "test", apiStyle: "responses", model: "gpt-5.6-sol", baseUrl: "https://provider.invalid/v1", maxTokens: 100, proxyPreflight: async () => {},
      fetchImpl: async (_url, options) => {
        tokenBudgets.push(JSON.parse(options.body).max_output_tokens);
        return { ok: true, json: async () => tokenBudgets.length === 1
          ? { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }
          : { status: "completed", output_text: JSON.stringify({ plans }) } };
      }
    }
  });
  assert.deepEqual(tokenBudgets, [100, 200], "The real L3 transport must recover token exhaustion with a larger budget");
  assert.equal(recovered.degraded, false);
  for (const messages of plannerRequests) {
    assert.equal(Array.isArray(messages[1].content), true, "Both art-direction planners must see the supplied photos");
    assert.match(messages[1].content[0].text, /add visible theme cues/, "Automatic review corrections must reach the planner");
  }
  let copyTask;
  await generateSlotCopy({ cards: { core_selling_point: cards.core_selling_point }, contract, approvedClaims: ["Portable Design"], correctionFeedback: ["one real benefit only"] }, {
    config: { provider: "mock" }, requestCompletion: async (messages) => { copyTask = JSON.parse(messages[1].content); return { rawContent: JSON.stringify({ slots: [copy] }), data: {} }; }
  });
  assert.match(copyTask.userStyleBrief, /万圣节/);
  assert.deepEqual(copyTask.correctionFeedback, ["one real benefit only"]);

  const { validateSuiteDesignReview, prepareSuiteDesign, findUnapprovedPlanCopy, sanitizeSlotPlanCopy } = require("../services/suiteDesignReview");
  const originalPlan = { slotId: "comparison", expressions: { graphicTreatment: "Labels 'Untreated' and 'Treated' sit below each state. The wordmark 'heci BEAUTY' sits above." } };
  const projected = sanitizeSlotPlanCopy({ plans: [originalPlan], productFacts: { facts: [{ type: "brand", value: "heci BEAUTY" }] } });
  assert.doesNotMatch(projected.plans[0].expressions.graphicTreatment, /'Untreated'|'Treated'/, "Layout must delegate state-label text to official copy");
  assert.match(projected.plans[0].expressions.graphicTreatment, /heci BEAUTY/);
  assert.match(originalPlan.expressions.graphicTreatment, /Untreated/, "Projection must preserve the raw plan for audit");
  assert.equal(projected.warnings.length, 2);
  const propPlan = { slotId: "hero", expressions: { props: ["A small placard with text 'Invented Prop Claim'.", "a black rose"] } };
  assert.equal(findUnapprovedPlanCopy({ plans: [propPlan], copy: {}, productFacts: {} }).length, 1, "Prop captions are image copy too");
  const projectedProps = sanitizeSlotPlanCopy({ plans: [propPlan], productFacts: {} });
  assert.doesNotMatch(projectedProps.plans[0].expressions.props[0], /Invented Prop Claim/);
  assert.equal(projectedProps.plans[0].expressions.props[1], "a black rose");
  assert.match(propPlan.expressions.props[0], /Invented Prop Claim/);
  const copyConflicts = findUnapprovedPlanCopy({ plans: [{ slotId: "product_detail", expressions: {
    graphicTreatment: "Small text 'Velvet Matte Finish' sits below the crop.", themeExpression: "Use 'chiaroscuro' lighting."
  } }], copy: { slots: { product_detail: { headline: "Gloss Applicator", supporting: [], labels: [], badge: "" } } }, productFacts: { facts: [] } });
  assert.equal(copyConflicts.length, 1, "Layout planning must not invent competing on-image copy");
  assert.match(copyConflicts[0], /Velvet Matte Finish/);
  assert.deepEqual(findUnapprovedPlanCopy({ plans: [{ slotId: "product_detail", expressions: { graphicTreatment: "A headline sits above the product; use 'chiaroscuro' lighting for depth." } }],
    copy: {}, productFacts: {} }), [], "A quoted art technique must not be mistaken for caption copy");
  assert.equal(findUnapprovedPlanCopy({ plans: [{ slotId: "product_detail", expressions: { graphicTreatment: "The product's label reads 'Velvet Matte Finish'." } }],
    copy: {}, productFacts: {} }).length, 1, "Possessive apostrophes must not hide an invented caption");
  assert.equal(findUnapprovedPlanCopy({ plans: [{ slotId: "hero", expressions: { graphicTreatment: `The headline reads '${"Unapproved ".repeat(10)}'.` } }],
    copy: {}, productFacts: {} }).length, 1, "Long invented captions must not bypass copy validation");
  assert.deepEqual(findUnapprovedPlanCopy({ plans: [{ slotId: "hero", expressions: { graphicTreatment: "The headline reads 'It's Hydrating'." } }],
    copy: { slots: { hero: { headline: "It's Hydrating", supporting: [], labels: [] } } }, productFacts: {} }), [], "Apostrophes inside approved copy remain intact");
  assert.deepEqual(findUnapprovedPlanCopy({ plans: [{ slotId: "hero", expressions: { graphicTreatment: "The wordmark 'heci BEAUTY' and headline 'Lip Glaze' share an aligned margin." } }],
    copy: { slots: { hero: { headline: "Lip Glaze", supporting: [], labels: [], badge: "" } } }, productFacts: { facts: [{ type: "brand", value: "heci BEAUTY" }] } }), []);
  assert.throws(() => validateSuiteDesignReview({ slots: [] }, ["hero"]), /完整/);
  assert.throws(() => validateSuiteDesignReview({ slots: [{ slotId: "hero", passed: "true", issues: [] }] }, ["hero"]), /格式/);
  assert.throws(() => validateSuiteDesignReview({ slots: [{ slotId: "hero", passed: true, issues: ["no theme cues"] }] }, ["hero"]), /矛盾/);
  let attempts = 0;
  const repaired = await prepareSuiteDesign({ slotIds: ["hero"] }, {
    build: async (feedback) => { attempts += 1; if (attempts === 2) assert.match(feedback.join(" "), /Halloween.*colour alone/); return { prompts: [{ slotId: "hero" }] }; },
    review: async () => ({ slots: [{ slotId: "hero", passed: attempts === 2, issues: attempts === 2 ? [] : ["Halloween needs visible cues; colour alone is insufficient"] }] })
  });
  assert.equal(attempts, 2);
  assert.equal(repaired.designReview.repaired, true);
  attempts = 0;
  await assert.rejects(prepareSuiteDesign({ slotIds: ["hero"] }, {
    build: async () => { attempts += 1; return {}; }, review: async () => ({ slots: [{ slotId: "hero", passed: false, issues: ["unsupported claim"] }] })
  }), (error) => error.code === "SUITE_DESIGN_REVIEW_FAILED");
  assert.equal(attempts, 2, "Bad designs get one automatic revision, then stop before paid image jobs");
  await assert.rejects(prepareSuiteDesign({ slotIds: ["hero"] }, {
    build: async () => ({ qualityIssues: ["L1 degraded to neutral default"] }),
    review: async () => ({ slots: [{ slotId: "hero", passed: true, issues: [] }] })
  }), (error) => error.code === "SUITE_DESIGN_REVIEW_FAILED", "A permissive review cannot approve a known fallback style");
  const { validateSuiteGenerationInput } = require("../services/suiteOntologyPipelineService");
  const validInput = { productAssetIds: ["p1"], referenceAssetIds: ["r1"], slotIds: ["hero"], claims: ["Portable"], brief: "Halloween", supplement: "" };
  assert.doesNotThrow(() => validateSuiteGenerationInput(validInput));
  for (const invalid of [
    { productAssetIds: ["p1", "p1"] }, { referenceAssetIds: ["p1"] }, { productAssetIds: Array.from({ length: 9 }, (_, index) => `p${index}`) },
    { slotIds: ["hero", "hero"] }, { slotIds: ["unknown"] }, { claims: "invented string" }, { brief: "x".repeat(4097) },
    { forbid: { text: "不要蜘蛛网" } }, { forbid: ["不要蜘蛛网", {}] },
    { productAssetIds: Array.from({ length: 8 }, (_, index) => `p${index}`), referenceAssetIds: ["r1", "r2", "r3"] }
  ]) assert.throws(() => validateSuiteGenerationInput({ ...validInput, ...invalid }), (error) => error.code === "VALIDATION_ERROR");
  console.log(JSON.stringify({ ok: true, suiteDesignQuality: true }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
