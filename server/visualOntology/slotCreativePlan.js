const { createHttpError } = require("../utils/errors");
const { suiteUserMessage, requestSuiteCompletion } = require("../agents/suiteVisualContext");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { contractInstruction } = require("../agents/promptResponseContracts");
const { runPromptContract } = require("../agents/promptContractRunner");
const { cardSemanticFingerprint } = require("./slotRoleCards");
const { REPAIR_INSTRUCTION } = require("../agents/exampleGuard");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { validateAnnotationValuesForFields } = require("./annotationSchema");

/**
 * L3 — the per-slot creative plan.
 *
 * One call decides all six plans together, because the whole point is that the six differ from each
 * other: a per-slot call cannot see what the other five already chose.
 *
 * ## What the model decides, and what it does not
 *
 * The slot role card (L2) splits every axis into two kinds, and L3 respects that split rather than
 * re-deciding it:
 *
 * - **Locked axis** — the slot keeps one value across suites (measured, not authored). Filled by code
 *   from the card. The model is not asked, and any opinion it volunteers is dropped with a warning.
 * - **Variation axis** — retained only so older plans can still be read. New plans do not choose from
 *   this ontology menu; the model composes the whole frame in free text instead.
 * - **Expressive axis** (`layoutGrammar` / `productBase` / `props` / `graphicTreatment`) — free text.
 *   This is where creativity lives, and it is deliberately not a menu: describing the intended result
 *   in words beats selecting a token, exactly as it does for the style contract.
 *
 * ## Degradation, never failure
 *
 * A slot the model skipped still gets a plan built from the card alone, marked `degraded`. An axis the
 * model invented is dropped with a warning. Nothing here throws because a proposal was imperfect.
 */

const SLOT_CREATIVE_PLAN_VERSION = "slot-creative-plan-v2";
/**
 * `productPlacement` is required and separate from `layoutGrammar` on purpose.
 *
 * A general instruction to keep the product in frame was not enough: told that the comparison slot shows
 * "before and after", the planner produced two swatch crops and no product, and the compiled prompt
 * happily asked for a before/after pair with the product only mentioned in the copy. Making the planner
 * state where the product sits — for every slot, as its own field — is the same fix that stopped a shade
 * code from becoming the main-image headline: turn the requirement into something the plan must answer.
 */
const EXPRESSION_KEYS = Object.freeze(["layoutGrammar", "productPlacement", "productBase", "props", "graphicTreatment", "themeExpression"]);
const FREE_TEXT_KEYS = Object.freeze(["layoutGrammar", "productBase", "graphicTreatment", "themeExpression"]);
const MAX_CANDIDATES = 3;
const MAX_PROPS = 4;
/**
 * How many open axes one slot is asked to plan.
 *
 * The response scales with the number of nominations, and a measured slot can open a dozen axes at
 * once: offering all of them invited the model to answer fewer nominations than were asked for, and
 * buried the real signal under "unplanned axis" noise. The remainder is not lost — the shared style
 * contract and the expressive axes still cover it.
 */
const MAX_VARIATION_AXES_PER_SLOT = 6;

// This object teaches response shape only. A finished visual treatment here becomes an unintended art
// direction: the previous coffee-mug example was copied into unrelated suites, including its short rule,
// circular stamp and props. Placeholder values keep the structural contract without giving the model a
// composition it can reuse.
const SLOT_CREATIVE_PLANS_SCHEMA_EXAMPLE = Object.freeze({
  plans: [{
    slotId: "<one of the supplied slots[].slotType values>",
    rationale: "<one sentence explaining how this image fulfils that slot's job>",
    variations: [],
    expressions: {
      layoutGrammar: "<a concrete arrangement written for this slot and this brief>",
      productPlacement: "<where the product is, its scale, and what it is doing>",
      productBase: "<what supports or grounds the product; use none when appropriate>",
      props: ["<a prop justified by this slot and brief; otherwise return an empty array>"],
      graphicTreatment: "<the slot-specific use of the suite's graphic language>",
      themeExpression: "<the concrete theme cue in the hero, or the shared graphic/typographic treatment carrying that theme in a supporting frame; describe only what is visibly placed>"
    }
  }]
});

const REQUIRED_PLAN_KEYS = Object.freeze([
  "slotId", "rationale", "variations", "expressions", "degraded", "version"
]);

const SLOT_CREATIVE_POLICY = [
  "You plan six product images that belong to one suite and must not look like the same image six times.",
  "Each slot has a fixed job, obligations and a reading order. Honour those; they are not negotiable.",
  "productContext.mustAppear contains required visible elements and their exact rendering requirements. A required brand wordmark must be spelled exactly and clearly legible, not replaced by a faint, transparent or background watermark. If packaging is absent, cropped or too small to read, place the required wordmark as a separate readable graphic in a clear margin; this applies to every slot, including product_detail.",
  "When previousPlans and correctionFeedback are supplied, edit the actual offending expressions in those plans to resolve every reported conflict. Retain unaffected slot decisions and approved copy. Do not repeat the rejected treatment or merely add a contradictory promise elsewhere in the plan.",
  "Preserve instruction scope. A subject, pose, scene or layout requested specifically for one slot applies only to that slot. For example, a model holding the product requested for usage_scene must not turn hero and core_selling_point into duplicate lifestyle portraits. Their own product and evidence priorities still govern those frames.",
  "You arrange copy but do not write it: a separate copy layer supplies all headlines, captions and state labels. Do not invent or quote literal on-image text in any expression; describe its placement instead. The exact product brand wordmark is the only identity-text exception. A comparison shows untreated and treated states of the same subject, never an invented ordinary/standard product versus this product.",
  "slotCopy contains the actual copy already written for this round. Follow usageEvidence.policy before copy or general slot guidance: captions and claims never authorize unsupported actions, component assembly or new product states. Without user-designated step references, usage_scene is a supplied-state product display, not a tutorial; parts already shown separated in identity photos may retain that same static state. Flag conflicting action captions for correction rather than inventing demonstrations. With step references, use only evidenced actions and order while preserving the current product's actual connections. Do not quote or rewrite captions in expressions; refer to their role or index. Match each evidenced part accurately without inventing detached or recombined parts.",
  "For each supplied core_selling_point sellingPoints group, reserve one aligned row or clearly separated block with a small matching line icon, its exact bold title and its exact smaller lighter explanation. Keep groups distinct, readable and tied to the approved proof. Do not add a group, icon badge claim or literal text beyond the supplied copy.",
  "For each supplied core_selling_point sellingPoints group, reserve one aligned row or clearly separated block with a small matching line icon, its exact bold title and its exact smaller lighter explanation. Keep groups distinct, readable and tied to the approved proof. Do not add a group, icon badge claim or literal text beyond the supplied copy.",
  "For an ordered usage sequence, the number and order of panels must equal the supplied action captions. Two action captions mean two demonstrated actions, not a stock three-step tutorial. Do not add an uncaptioned preparation panel or duplicate an action merely to fill the layout. Only when productContext.showBrand is not false and a brand fact is supplied, place the exact brand wordmark legibly as a graphic mark whenever packaging is absent or cannot read, including tool-only details and action panels.",
  "Minimalism means disciplined commercial information, not an empty poster. Keep a strong product or evidence anchor, a clear purchase reason and useful supporting detail. Use grouped closeups, subtle leaders, clean comparison panels or action sequences when they explain this product; their use is a design choice, not a required template. Whitespace separates information rather than replacing it. Do not reduce the product to a small lower-corner object under a huge headline unless the user specifically requests that composition.",
  "The user's creativeBrief is the highest-priority visual specification. Every explicit request and prohibition in it overrides suite diversity, slot defaults, styleContract suggestions, props, backgrounds, graphics and typography. Add only what the brief leaves open.",
  "Physical props are opt-in: default to an empty props list unless the user requested the object or it is a confirmed part of the product or necessary evidence. Never add generic makeup mirrors, vanity decor, cosmetic trays, flowers, unrelated packaging or countertops just because the item is a beauty product. If the user locks a pure white background, use only #FFFFFF across the full frame; no environment or prop may introduce another surface or background colour.",
  "User negatives are boundaries written by the user, not visual presets. Respect their wording across every slot and invent an alternative visual method whenever a familiar method is excluded; never answer an exclusion by repeating the excluded element as a requirement.",
  "The suite style is already decided and shared. Do not restate it, and do not invent a different style.",
  "Read creativeBrief for meaning, not merely for colour and mood. When it names a theme, occasion, place, era or cultural atmosphere, translate that idea into unmistakable visible evidence through the existing layout, setting, props and graphic-treatment decisions. Palette and mood alone do not fulfil a named theme. Choose the visual cues yourself instead of following a stock checklist, distribute them across the suite, and do not repeat every cue in every frame.",
  "Use productContext to decide what truthful usage and comparison evidence looks like. When the product name, confirmed facts or approved claims make its normal application area clear, show the product on that area rather than substituting an easier generic arm or hand shot.",
  "A visible result may come only from productContext.facts or productContext.approvedClaims. If they do not support a colour, finish or efficacy change, do not invent one; plan an honest application, texture or product demonstration instead.",
  "Return exactly one plan for EVERY slot listed in the task, in the same order. Never skip a slot and never stop early.",
  "Each plan's slotId must repeat the slot's slotType verbatim (for example hero or usage_scene). The slotInstanceId is not a valid slotId.",
  "Plan the six frames as a set: do not reuse the same dominant composition, product staging or graphic device in two slots. Achieve variety through your own art direction, never by selecting from a closed menu.",
  "Give each requested role a visibly different subject emphasis and evidence carrier: hero is the full identifiable product and purchase reason; core_selling_point is the approved benefit with a distinct proof detail; dimensions is the actual supplied specification; comparison is two controlled states of one subject; product_detail is a close view of physical construction; usage_scene is the real application action. Change the dominant crop, camera distance, arrangement or graphic structure between slots, not just the headline. Do not make up claims or specification values to fill a role. If two roles would show the same evidence, reframe one around its own job rather than repeating it.",
  "Audit core_selling_point against product_detail before returning: they must not both be a full tool plus the same component macros and captions. Core should visualise the supported user benefit or practical function; detail should locate and explain the actual construction. Shared colours or line weights are fine, repeated evidence and dominant arrangement are not. Apply this distinction only to slots present in the task.",
  "When both core_selling_point and product_detail are present, core must show its approved practical function or outcome on the product's real application target, not an isolated component catalogue. Do not use isolated component macros, circular component insets, boxed detail panels or leader-line part callouts in core; reserve that evidence style for product_detail. A single unobstructed close crop of the real application target is allowed. The target/action/result is the dominant visual, with the product identified at realistic scale. One relevant shared evidence scene may support several approved benefit groups; do not repeat the product for each group. Product_detail owns the close-up views of construction.",
  "Treat styleContract.graphicLanguage as a vocabulary to reinterpret, not a literal overlay to copy six times. Give every slot its own graphicTreatment; vary form, scale, path and placement while preserving the shared visual character. Respect productContext.showBrand and showProductName independently as added-copy controls. When showBrand is false, add no separate brand names, logos or wordmarks outside the product. When showProductName is false, add no product-name headline or overlay. Always preserve existing product and packaging print exactly, including printed brands, logos and product names wherever visible. Never erase, cover, replace or translate it because a checkbox is off. These choices override conflicting requests for added copy, not product fidelity; keep approved selling points and physical product evidence.",
  "variations is a legacy compatibility field. Return it as an empty array for every plan.",
  "For the expressive axes write your own concrete wording: the layout grammar, what the product rests on, which props appear (if any), and how graphics are layered. Describe the intended result precisely enough to draw it.",
  "When the user names a theme, establish concrete recognisable cues in the hero and carry a coherent visual language through the suite. Technical detail, comparison and specification frames may use shared graphics or typography without repeating literal icons, unless the user explicitly requests cues in every frame. Place graphics without covering product evidence or copy, and describe the actual treatment in themeExpression. A white background restricts the backdrop, not requested foreground models, approved copy or separate theme graphics; never replace pure white with festive wallpaper, watermarks, gradients or coloured background panels. When the brief only requests an aesthetic such as minimalism, do not invent a seasonal theme.",
  "A concrete hero cue must identify the named theme rather than merely its season: for Halloween, a bat silhouette or carved-pumpkin graphic can be recognisable, whereas an autumn leaf or dark gradient alone cannot. These illustrate the recognition test, not a menu to copy. Any supporting theme graphic in a technical comparison belongs in a clear margin while both compared states stay equally lit and undisturbed.",
  "Prefer specific over tidy: '产品压在右下角，标题沿左上角斜向排开' beats '非对称构图'.",
  "**The example in the contract shows structure only.** It belongs to a different product and an unrelated brief. Do not reuse its props, its layout wording, its support surface or its graphic treatment — choose what fits THIS suite's brief, and choose nothing where nothing fits. An empty props list is a valid answer; a borrowed prop is not.",
  "Give a one-sentence rationale per slot saying how that image achieves its job.",
  "Compose the frame according to the user's brief, not a preset density or decoration rule. A restrained brief may intentionally use whitespace, modest typography and no graphic device; do not fill it with props or graphics. Never leave approved copy with nowhere to sit.",
  "**productPlacement is mandatory for every slot and must be concrete**: where the product sits in the frame, how large it is relative to the canvas, and what it is doing. Most slots show the product because it is the thing being sold, and where a slot's subject occupies only part of the canvas the product takes its place as the anchor rather than a footnote. **Some slots are allowed to omit it** — the slot's brief says so, and comparison is one when its controlled evidence reads more clearly without the product. When the brief allows it to be absent, say so plainly in productPlacement (for example that it is deliberately absent) rather than inventing a placement that is not there. Writing a placement for a frame that has no product is a failure.",
  "Use the canvas in the way the user's brief requests. Decide where the product and approved copy belong, and preserve intentional whitespace when the brief calls for it. Do not invent a prop, colour field, crop or graphic device merely to fill empty space.",
  "Write the rationale and every expression in English. These words go straight into the prompt the image generator receives, and it follows English far more reliably than Chinese."
].join(" ");

function fail(code, message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, {
    ...(details || {}), repairable: true, contractCode: code,
    issues: [{ field: typeof details?.path === "string" ? details.path : "slotCreativePlans", issueType: "invalid_value", contractCode: code }]
  });
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function requireText(value, path) {
  const trimmed = text(value);
  if (!trimmed) fail("SLOT_CREATIVE_TEXT_REQUIRED", `${path} 必须是非空文本`, { path });
  return trimmed;
}

/**
 * A nominated value is a scalar, not necessarily a string: a number field such as 商品面积占比 takes
 * a number, and forcing it into text would make the nomination illegal for its own field.
 */
function requireScalar(value, path) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  fail("SLOT_CREATIVE_CANDIDATES_INVALID", `${path} 必须是文本或有限数字`, { path });
}

/**
 * Build the per-slot briefs handed to the model. Locked values are deliberately **not** offered as
 * candidates: the model is told they are fixed so it plans around them instead of re-litigating them.
 */
function buildSlotCreativeBriefs(input = {}) {
  const cards = input.cards || {};
  const contract = input.contract;
  const slotInstanceIds = Array.isArray(input.slotInstanceIds) ? input.slotInstanceIds : [];
  const slotTypes = Array.isArray(input.slotTypes) ? input.slotTypes : [];
  const userNegatives = Array.isArray(input.userNegatives) ? [...input.userNegatives] : [];
  if (!contract || !slotTypes.length || slotTypes.length !== slotInstanceIds.length) {
    fail("SLOT_CREATIVE_INPUT_INVALID", "需要风格契约，且 slotTypes 与 slotInstanceIds 长度一致");
  }
  return slotTypes.map((slotType, index) => {
    const slotInstanceId = slotInstanceIds[index];
    const card = cards[slotType];
    if (!card) fail("SLOT_CREATIVE_CARD_MISSING", `缺少图位卡：${slotType}`, { slotId: slotType });
    const separateDetail = slotType === "core_selling_point" && slotTypes.includes("product_detail");
    return {
      slotInstanceId,
      slotType,
      job: card.job,
      evidenceForm: separateDetail ? "Proof evidence: the approved practical function or outcome on its real application target, with the product identified at realistic scale; construction closeups belong in product_detail" : card.evidenceForm,
      readingOrder: separateDetail ? ["the real application target and supported result", "the identifiable product", "the approved benefit groups"] : card.readingOrder,
      mustHave: separateDetail ? [...card.mustHave, "one relevant shared application/result evidence scene may support multiple approved benefit groups; do not require a separate product or image for each group"] : card.mustHave,
      mustNot: separateDetail ? [...card.mustNot, "isolated texture swatches or component inventories replacing application evidence"] : card.mustNot,
      userNegatives,
      textSlot: card.textSlot,
      locked: card.locked,
      backgroundMember: null,
      cardFingerprint: cardSemanticFingerprint(card)
    };
  });
}

/**
 * A nominated value must be legal for its field.
 *
 * Structural axes are not style: the downstream contract compares them per field, so a value that the
 * ontology does not recognise is noise rather than creativity. An illegal nomination is dropped with a
 * warning — the axis simply stays unplanned — and never fails the run.
 */
function isLegalAxisValue(field, value) {
  if (!field || value === undefined || value === null) return false;
  try {
    validateAnnotationValuesForFields(
      [{ fieldId: field.fieldId, state: "observed", value, confidence: 0.9, evidenceRegions: [], note: "" }],
      [field]
    );
    return true;
  } catch {
    return false;
  }
}

function buildSlotCreativeTask(briefs, contract, input = {}) {
  const suppliedFacts = input.productFacts && typeof input.productFacts === "object"
    ? input.productFacts
    : {};
  return {
    kind: "slot_creative_plans",
    usageEvidence: input.productFacts?.usageEvidence,
    creativeBrief: text(contract?.userStyleBrief),
    aspectRatio: input.aspectRatio || "1:1",
    correctionFeedback: input.correctionFeedback || [],
    ...(input.previousPlans ? { previousPlans: input.previousPlans } : {}),
    slotCopy: input.slotCopy || {},
    styleContract: contract,
    productContext: {
      productName: text(suppliedFacts.productName),
      showBrand: suppliedFacts.showBrand !== false,
      showProductName: suppliedFacts.showProductName !== false,
      mustAppear: Array.isArray(suppliedFacts.mustAppear) ? [...suppliedFacts.mustAppear] : [],
      facts: Array.isArray(suppliedFacts.facts) ? suppliedFacts.facts.map((fact) => ({ ...fact })) : [],
      approvedClaims: [...new Set((Array.isArray(input.approvedClaims) ? input.approvedClaims : []).map(text).filter(Boolean))]
    },
    userNegatives: briefs[0]?.userNegatives || [],
    slotIdRule: "plan.slotId 必须逐字使用 slots[].slotType（如 hero、usage_scene），不要使用 slotInstanceId。",
    slots: briefs,
    expressionAxes: [...EXPRESSION_KEYS]
  };
}

/**
 * Pick one candidate for a variation axis.
 *
 * Deterministic and diversity-seeking: a candidate this suite has not used yet wins, then the one used
 * least historically, then the earliest nomination. The candidate order is the model's preference
 * order, so ties follow its judgement.
 */
function chooseCandidate(candidates, { used = new Set(), history = {} } = {}) {
  const scored = candidates.map((candidate, index) => ({
    candidate,
    index,
    usedHere: used.has(candidate) ? 1 : 0,
    usedBefore: Number(history[candidate]) || 0
  }));
  scored.sort((left, right) => left.usedHere - right.usedHere
    || left.usedBefore - right.usedBefore
    || left.index - right.index);
  return { value: scored[0].candidate, reason: scored[0].usedHere ? "reused_after_exhaustion" : "distinct_in_suite" };
}

function validateRawVariation(entry, path) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail("SLOT_CREATIVE_SCHEMA_INVALID", `${path} 必须是对象`, { path });
  const fieldId = requireText(entry.fieldId, `${path}.fieldId`);
  if (!Array.isArray(entry.candidates) || entry.candidates.length < 1 || entry.candidates.length > MAX_CANDIDATES) {
    fail("SLOT_CREATIVE_CANDIDATES_INVALID", `${path}.candidates 需要 1–${MAX_CANDIDATES} 个候选`, { path, fieldId });
  }
  const candidates = entry.candidates.map((candidate, index) => requireScalar(candidate, `${path}.candidates[${index}]`));
  if (new Set(candidates).size !== candidates.length) fail("SLOT_CREATIVE_CANDIDATES_INVALID", `${path}.candidates 不能重复`, { path, fieldId });
  return { fieldId, candidates };
}

function validateRawExpressions(value, path) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== EXPRESSION_KEYS.length
    || !EXPRESSION_KEYS.every((key) => Object.prototype.hasOwnProperty.call(value, key))) {
    fail("SLOT_CREATIVE_SCHEMA_INVALID", `${path} 必须恰好包含 ${EXPRESSION_KEYS.join("、")}`, { path });
  }
  const expressions = {
    layoutGrammar: requireText(value.layoutGrammar, `${path}.layoutGrammar`),
    productPlacement: requireText(value.productPlacement, `${path}.productPlacement`),
    productBase: requireText(value.productBase, `${path}.productBase`),
    graphicTreatment: requireText(value.graphicTreatment, `${path}.graphicTreatment`),
    themeExpression: requireText(value.themeExpression, `${path}.themeExpression`)
  };
  const props = value.props;
  if (!Array.isArray(props) || props.length > MAX_PROPS) {
    fail("SLOT_CREATIVE_PROPS_INVALID", `${path}.props 需要 0–${MAX_PROPS} 条`, { path });
  }
  expressions.props = props.map((prop, index) => requireText(prop, `${path}.props[${index}]`));
  return expressions;
}

/** Validate the model's raw payload. Shape only: semantic surprises degrade at assembly time. */
function validateRawSlotCreativePlans(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("SLOT_CREATIVE_SCHEMA_INVALID", "返回必须是对象");
  if (!Array.isArray(payload.plans)) fail("SLOT_CREATIVE_SCHEMA_INVALID", "plans 必须是数组");
  return {
    plans: payload.plans.map((plan, index) => {
      const path = `plans[${index}]`;
      if (!plan || typeof plan !== "object" || Array.isArray(plan)) fail("SLOT_CREATIVE_SCHEMA_INVALID", `${path} 必须是对象`, { path });
      const slotId = requireText(plan.slotId, `${path}.slotId`);
      if (!Array.isArray(plan.variations)) fail("SLOT_CREATIVE_SCHEMA_INVALID", `${path}.variations 必须是数组`, { path });
      return {
        slotId,
        rationale: requireText(plan.rationale, `${path}.rationale`),
        variations: plan.variations.map((entry, entryIndex) => validateRawVariation(entry, `${path}.variations[${entryIndex}]`)),
        expressions: validateRawExpressions(plan.expressions, `${path}.expressions`)
      };
    })
  };
}

/** A plan built without any model input, used when a slot is missing or the whole call degraded. */
function fallbackPlan(brief, reason) {
  return {
    slotId: brief.slotType,
    slotInstanceId: brief.slotInstanceId,
    rationale: `未取得创意提案，按图位义务与共享风格直接编译（${reason}）`,
    variations: [],
    locked: (brief.locked || []).map((rule) => ({ fieldId: rule.fieldId, operator: rule.operator, value: rule.value, source: "locked" })),
    // The background member is the slot's share of the shared family: assigned by the contract, never
    // chosen by the model, so six images share a family without sharing one backdrop.
    backgroundMember: brief.backgroundMember,
    cardFingerprint: brief.cardFingerprint,
    expressions: null,
    degraded: true,
    degradationReason: reason,
    version: SLOT_CREATIVE_PLAN_VERSION
  };
}

/**
 * Merge the model's proposals with the card's structure.
 *
 * @param {object} raw        validated model payload
 * @param {Array}  briefs     output of `buildSlotCreativeBriefs`
 * @param {object} [options]  `usedValues` seeds the diversity scorer with values used by earlier
 *                            suites, so rotation keeps working across suites.
 */
function assembleSlotCreativePlans(raw, briefs, options = {}) {
  // Resolve a proposal by either identifier. A model that echoes the instance id instead of the slot
  // type has made a naming slip, not a creative mistake, and dropping all six plans over it would be
  // exactly the brittle behaviour this pipeline is built to avoid.
  const proposals = new Map();
  (raw?.plans || []).forEach((plan) => {
    proposals.set(plan.slotId, plan);
    const brief = briefs.find((candidate) => candidate.slotType === plan.slotId || candidate.slotInstanceId === plan.slotId);
    if (brief) {
      proposals.set(brief.slotType, plan);
      proposals.set(brief.slotInstanceId, plan);
    }
  });
  const usedValues = new Set(Object.keys(options.usedValues || {}));
  const history = options.usedValues || {};
  const catalog = getOntologyCatalog();
  const fieldByAxis = new Map(catalog.fields.map((field) => [field.fieldId, field]));
  const warnings = [];
  const plans = [];

  briefs.forEach((brief) => {
    const proposal = proposals.get(brief.slotType);
    if (!proposal) {
      warnings.push({ code: "SLOT_CREATIVE_SLOT_MISSING", slotId: brief.slotType, message: `${brief.slotType} 没有收到提案，已按兜底路径编译` });
      plans.push(fallbackPlan(brief, "no_proposal"));
      return;
    }
    // The brief publishes axes as described objects; membership is by field id.
    const allowed = new Set((brief.variationAxes || []).map((axis) => axis.fieldId).filter(Boolean));
    const lockedIds = new Set((brief.locked || []).map((rule) => rule.fieldId));
    const variations = [];
    proposal.variations.forEach((entry) => {
      if (lockedIds.has(entry.fieldId)) {
        // The card says this value is fixed; the model's opinion is dropped rather than honoured.
        warnings.push({ code: "SLOT_CREATIVE_LOCKED_AXIS_DROPPED", slotId: brief.slotType, fieldId: entry.fieldId, message: `${entry.fieldId} 已由实测锁定，模型提名被忽略` });
        return;
      }
      if (!allowed.has(entry.fieldId)) {
        warnings.push({ code: "SLOT_CREATIVE_UNKNOWN_AXIS_DROPPED", slotId: brief.slotType, fieldId: entry.fieldId, message: `${entry.fieldId} 不在该图位的开放轴内，提名被忽略` });
        return;
      }
      const legal = entry.candidates.filter((candidate) => isLegalAxisValue(fieldByAxis.get(entry.fieldId), candidate));
      if (!legal.length) {
        warnings.push({
          code: "SLOT_CREATIVE_ILLEGAL_AXIS_VALUE_DROPPED",
          slotId: brief.slotType,
          fieldId: entry.fieldId,
          message: `${entry.fieldId} 的提名都不符合该字段的取值规则，已丢弃：${entry.candidates.join(" / ")}`
        });
        return;
      }
      if (legal.length !== entry.candidates.length) {
        warnings.push({
          code: "SLOT_CREATIVE_PARTIAL_AXIS_VALUE_DROPPED",
          slotId: brief.slotType,
          fieldId: entry.fieldId,
          message: `${entry.fieldId} 有 ${entry.candidates.length - legal.length} 个提名不符合字段规则，已剔除`
        });
      }
      const choice = chooseCandidate(legal, { used: usedValues, history });
      usedValues.add(choice.value);
      variations.push({
        fieldId: entry.fieldId,
        value: choice.value,
        candidates: [...legal],
        source: "variation",
        selectionReason: choice.reason
      });
    });
    const coveredAxes = new Set(variations.map((entry) => entry.fieldId));
    (brief.variationAxes || []).map((axis) => axis.fieldId).filter((fieldId) => fieldId && !coveredAxes.has(fieldId)).forEach((fieldId) => {
      warnings.push({ code: "SLOT_CREATIVE_AXIS_UNPLANNED", slotId: brief.slotType, fieldId, message: `${fieldId} 未收到提名，留由风格契约与自由表达覆盖` });
    });
    plans.push({
      slotId: brief.slotType,
      slotInstanceId: brief.slotInstanceId,
      rationale: proposal.rationale,
      variations,
      locked: (brief.locked || []).map((rule) => ({ fieldId: rule.fieldId, operator: rule.operator, value: rule.value, source: "locked" })),
      backgroundMember: brief.backgroundMember,
      cardFingerprint: brief.cardFingerprint,
      expressions: proposal.expressions,
      degraded: false,
      degradationReason: null,
      version: SLOT_CREATIVE_PLAN_VERSION
    });
  });

  plans.forEach(validateSlotCreativePlan);
  return { plans, warnings };
}

function validateSlotCreativePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) fail("SLOT_CREATIVE_SCHEMA_INVALID", "创意计划必须是对象");
  const missing = REQUIRED_PLAN_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(plan, key));
  if (missing.length) fail("SLOT_CREATIVE_SCHEMA_INVALID", "创意计划缺少字段", { missing });
  requireText(plan.slotId, "slotId");
  requireText(plan.rationale, "rationale");
  if (plan.version !== SLOT_CREATIVE_PLAN_VERSION) fail("SLOT_CREATIVE_VERSION_INVALID", "创意计划版本不匹配", { actual: plan.version });
  if (!Array.isArray(plan.variations) || !Array.isArray(plan.locked)) fail("SLOT_CREATIVE_SCHEMA_INVALID", "variations 与 locked 必须是数组");
  if (plan.expressions && !text(plan.expressions.productPlacement)) {
    fail("SLOT_CREATIVE_PRODUCT_PLACEMENT_REQUIRED", `${plan.slotId} 的自由表达缺少 productPlacement——每个图位都必须说明产品在画面里的位置`);
  }
  plan.locked.forEach((rule, index) => {
    if (!text(rule.fieldId) || !text(rule.operator) || rule.value === undefined) {
      fail("SLOT_CREATIVE_SCHEMA_INVALID", `locked[${index}] 必须是 {fieldId, operator, value}`, { index });
    }
  });
  plan.variations.forEach((entry, index) => {
    // A variation value is a scalar: a number field takes a number, so `text()` would wrongly reject it.
    const valueOk = (typeof entry.value === "string" && entry.value.trim()) || (typeof entry.value === "number" && Number.isFinite(entry.value));
    if (!text(entry.fieldId) || !valueOk) fail("SLOT_CREATIVE_SCHEMA_INVALID", `variations[${index}] 需要 fieldId 与标量 value`, { index });
  });
  if (plan.degraded === false && !plan.expressions) fail("SLOT_CREATIVE_SCHEMA_INVALID", "非降级计划必须带自由表达");
  if (plan.degraded !== true && plan.degraded !== false) fail("SLOT_CREATIVE_SCHEMA_INVALID", "degraded 必须是布尔值");
  // A plan must never contradict itself: an axis is locked or free, never both.
  const overlap = plan.variations.filter((entry) => plan.locked.some((rule) => rule.fieldId === entry.fieldId));
  if (overlap.length) fail("SLOT_CREATIVE_AXIS_CONFLICT", "同一字段不能同时被锁定和被提名", { overlap: overlap.map((entry) => entry.fieldId) });
  return plan;
}

function safeProvenance(data, config) {
  const usage = data?.usage && typeof data.usage === "object" && !Array.isArray(data.usage)
    ? Object.fromEntries(["prompt_tokens", "completion_tokens", "total_tokens"]
      .filter((key) => Object.prototype.hasOwnProperty.call(data.usage, key))
      .map((key) => [key, data.usage[key]]))
    : undefined;
  // Usage is kept because the first live run silently returned two plans out of six, and the token
  // counts are what identify an output-budget problem rather than a model problem.
  return {
    provider: text(config?.provider),
    model: text(data?.model || config?.model),
    ...(usage && Object.keys(usage).length ? { usage } : {})
  };
}

function doubledTokenBudget(config = {}) {
  const budget = Number(config.maxTokens);
  return Number.isFinite(budget) && budget >= 1 ? budget * 2 : null;
}

async function requestCreativeCompletion(messages, request, config) {
  try {
    return await request(messages, config);
  } catch (error) {
    if (error?.code !== "INCOMPLETE_RESPONSE" || error?.finishReason !== "length") throw error;
    const maxTokens = doubledTokenBudget(config);
    if (!maxTokens) throw error;
    return request(messages, { ...config, maxTokens });
  }
}

function safeFailure(error) {
  const finishReason = text(error?.finishReason);
  return {
    code: text(error?.code) || "SLOT_CREATIVE_REQUEST_FAILED",
    message: String(error?.message || error).slice(0, 200),
    ...(finishReason ? { finishReason } : {})
  };
}

/**
 * Ask the model for six plans, then merge them with the cards.
 *
 * If the provider call fails outright the caller still receives six degraded plans: a suite without
 * creative proposals is a worse suite, not a failed request.
 */
async function planSlotCreatives(input = {}, options = {}) {
  const briefs = buildSlotCreativeBriefs(input);
  const task = buildSlotCreativeTask(briefs, input.contract, input);
  const config = options.config || assertPromptRoleReady("layout_planner");
  const request = options.requestCompletion || ((messages, requestConfig = config) => requestSuiteCompletion(messages, requestConfig));
  const correctionMessage = input.correctionFeedback?.length ? [{ role: "user", content: JSON.stringify({
    instruction: "Revise the previous plans now. Replace the offending expressions to resolve every correction below; do not echo the rejected plans or merely promise compliance elsewhere. Preserve unaffected decisions and return the complete plans array in the required schema.",
    correctionFeedback: input.correctionFeedback
  }) }] : [];
  let raw = null;
  let provenance = { provider: text(config?.provider), model: text(config?.model) };
  let repaired = false;
  let failure = null;
  try {
    const first = await requestCreativeCompletion([
      { role: "system", content: `${SLOT_CREATIVE_POLICY} ${contractInstruction("slot_creative_plans", SLOT_CREATIVE_PLANS_SCHEMA_EXAMPLE)}` },
      suiteUserMessage(task, input.visualContext),
      ...correctionMessage
    ], request, config);
    provenance = safeProvenance(first.data, config);
    const contracted = await runPromptContract({
      contractName: "slot_creative_plans",
      rawContent: first.rawContent,
      validate: validateRawSlotCreativePlans,
      repair: async ({ rawResponse, issues }) => {
        const repairedCall = await requestCreativeCompletion([
          { role: "system", content: `${SLOT_CREATIVE_POLICY} ${REPAIR_INSTRUCTION} ${contractInstruction("slot_creative_plans", SLOT_CREATIVE_PLANS_SCHEMA_EXAMPLE)}` },
          suiteUserMessage({ task, rawResponse, issues }, input.visualContext),
          ...correctionMessage
        ], request, config);
        return repairedCall.rawContent;
      }
    });
    raw = contracted.data;
    repaired = contracted.attempts.length > 1;
  } catch (error) {
    failure = safeFailure(error);
  }
  const assembled = assembleSlotCreativePlans(raw, briefs, { usedValues: options.usedValues });
  const returnedSlotIds = (raw?.plans || []).map((plan) => plan.slotId);
  const warnings = failure
    ? [{ code: "SLOT_CREATIVE_CALL_FAILED", message: `创意提案调用失败，六个图位全部按兜底路径编译：${failure.message}${failure.finishReason ? `（结束原因：${failure.finishReason}）` : ""}` }, ...assembled.warnings]
    : assembled.warnings;
  return {
    plans: assembled.plans,
    warnings,
    repaired,
    degraded: assembled.plans.some((plan) => plan.degraded),
    // Kept so a mismatch between the requested and returned identifiers is visible instead of silent.
    returnedSlotIds,
    provenance,
    failure
  };
}

module.exports = {
  EXPRESSION_KEYS,
  MAX_CANDIDATES,
  MAX_VARIATION_AXES_PER_SLOT,
  REQUIRED_PLAN_KEYS,
  SLOT_CREATIVE_PLAN_VERSION,
  SLOT_CREATIVE_POLICY,
  assembleSlotCreativePlans,
  buildSlotCreativeBriefs,
  buildSlotCreativeTask,
  chooseCandidate,
  planSlotCreatives,
  validateRawSlotCreativePlans,
  validateSlotCreativePlan
};
