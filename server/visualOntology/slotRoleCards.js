const { createHash } = require("node:crypto");
const { createHttpError } = require("../utils/errors");
// The suite vocabulary is the business truth: these are the slots a suite actually generates. The
// ontology's own `supportedSlots` currently covers only hero and product_detail, so measured templates
// exist for those two only — a card without a template is still a usable card, and a run never blocks
// on missing statistics.
const { DEFAULT_TEMU_SUITE_TYPES } = require("../services/temuSuiteTemplate");

const SUPPORTED_SLOT_IDS = DEFAULT_TEMU_SUITE_TYPES;

/**
 * L2 — the slot role card.
 *
 * One card per slot, fixed in the slot catalogue and **not** derived from any single suite. It answers
 * "what is this image for", never "what does it look like": the look comes from the L1 style contract,
 * and the values a slot keeps across suites come from measured statistics, not from this file.
 *
 * The card has two halves, and keeping them apart is the point:
 *
 * - **Semantic half** (authored here): `job`, `mustHave`, `mustNot`, `readingOrder`, `textSlot`.
 *   These are intent and obligation. They hold for every suite because they describe the slot's job in
 *   the detail page, not any particular art direction.
 * - **Measured half** (`locked` / `variationAxes` / `fixedRatio`): supplied by template extraction from
 *   the designer's own produced images. This file authors none of it, because a hard-coded whitelist is
 *   exactly the "唯一合法集" failure this design replaces.
 *
 * Precedence when the halves disagree: L0 product facts > L1 this-suite style > measured statistics >
 * creative proposals. Nothing here can override a product fact, and nothing here hard-fails a run.
 */

const SLOT_ROLE_CARD_VERSION = "slot-role-card-v2";

/**
 * Copy budgets were widened once the copy layer landed. The earlier 6–12 word slots were sized for "a
 * text area" rather than for copy that says anything: Gelly's note — "信息量有点少，产品的主图也需要一些信息"
 * — was about images that reserved a text area and filled it with nothing. A hero now has room for a
 * headline, a supporting line and a badge.
 */
const EXPRESSION_AXES = Object.freeze(["layoutGrammar", "productBase", "props", "graphicTreatment"]);

/** The authored semantic half, keyed by slot id. No art direction, no parameter values. */
const SLOT_SEMANTICS = Object.freeze({
  hero: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "The headline is the product TITLE — what the product is and what it feels like, in three to five words. Give it clear hierarchy without making it oversized or dominant when the user's brief asks for restrained typography. A shade code, SKU, size or measurement is NOT a headline here; the shade name may appear as a word, but the code and the numbers belong in the supporting line or the badge.",
      headlineAllowsCode: false
    }),
    productRequired: true,
    expectedLabelCount: null,
    job: "Say what this is and what it feels like within three seconds, and make the viewer want to try it",
    evidenceForm: "Purchase evidence: a prominent recognisable product plus a concise supported reason to choose it, with relevant physical detail or result when useful",
    readingOrder: Object.freeze(["product", "shade or key claim", "atmosphere"]),
    mustHave: Object.freeze(["the product itself is visible and identifiable in frame", "the whole product silhouette reads and is a dominant visual anchor, not a small object beneath an oversized headline", "the defining physical feature or supplied purchase reason is understandable", "exactly one product is shown"]),
    mustNot: Object.freeze(["a second product", "the product in use", "competitor elements"]),
    textSlot: Object.freeze({ zone: "a clear headline and supporting purchase information balanced against the product", maxWords: 24, levels: 3 })
  }),
  core_selling_point: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "The headline carries the claim. Use an approved claim when one is given; with none approved, name the attribute the claim rests on, descriptively. The headline states a benefit or a property, never the shade code or a measurement.",
      headlineAllowsCode: false
    }),
    productRequired: true,
    expectedLabelCount: null,
    job: "Make the claim believable rather than merely stated",
    evidenceForm: "Proof evidence: a truthful product detail, construction feature or usage demonstration that directly supports the approved benefit",
    readingOrder: Object.freeze(["product detail", "the visible trace behind the claim", "the claim itself"]),
    // Keep each supported benefit separate and readable. A fixed three-line minimum
    // makes sparse product briefs invent claims; decorative smears are not universal proof.
    mustHave: Object.freeze([
      "the product itself is visible and identifiable in frame",
      "the detail supporting the claim is sharp",
      "the product is still recognisable",
      "each available approved selling point appears as its own unnumbered group with a small relevant line icon, a short bold summary and a concise lighter-weight explanation; use only distinct benefits supported by supplied facts, never pad a preset count",
      "each benefit group is paired with relevant visible product detail or usage evidence; align the groups consistently beside a clear product anchor, with no decorative texture unrelated to the claim",
      "those lines are set large enough to read at thumbnail size; they are the information this frame carries, so they are not the smallest type in it"
    ]),
    mustNot: Object.freeze(["a claim the image cannot support", "a second product"]),
    textSlot: Object.freeze({ zone: "aligned benefit groups linked to their own evidence beside the product anchor", maxWords: 36, levels: 3 })
  }),
  usage_scene: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "The headline introduces how to use the product or a meaningful use occasion. Supporting captions explain distinct visible actions in order when the application has multiple actions. Use concise action language tied to the real tool or part; an occasion slogan alone does not explain use.",
      headlineAllowsCode: false
    }),
    productRequired: true,
    expectedLabelCount: null,
    job: "Make the product's use understandable through an actual interaction or a useful action sequence",
    evidenceForm: "Application evidence: the correct part performing its normal intended action; use ordered closeups when distinct actions need explanation",
    readingOrder: Object.freeze(["the action or sequence", "the correct component and its application target or output", "the matching concise action captions"]),
    mustHave: Object.freeze([
      "the product itself is visible and identifiable in frame",
      "visible evidence of the product's normal intended action, including contact for contact tools or the appropriate spray, output or operational state for other products; holding the product nearby alone is insufficient unless the user specifically requests that pose",
      "the product reads at its true real-world scale relative to its surroundings",
      "the product plausibly belongs in the scene",
      "each supplied action caption has a corresponding visible interaction, in order; use a single demonstrative interaction or multiple panels according to the product and brief"
    ]),
    mustNot: Object.freeze(["an environment off-key with the product", "a scene with no evidence of use", "surroundings out of proportion with the product"]),
    textSlot: Object.freeze({ zone: "a headline plus readable action captions directly beside their demonstrations", maxWords: 40, levels: 3 })
  }),
  product_detail: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "Name the actual part, material or construction being demonstrated. If multiple functional parts are described, provide separate short captions for each so the layout can show each matching closeup. Never call a single spoolie a dual-sided comb/brush.",
      headlineAllowsCode: false
    }),
    productRequired: true,
    expectedLabelCount: null,
    job: "Give certainty about the object itself: what it looks like and how it feels",
    evidenceForm: "Detail evidence: a magnified crop and the layers of its material",
    readingOrder: Object.freeze(["the product crop", "material and finish detail", "the specification line"]),
    mustHave: Object.freeze(["the product itself is visible and identifiable in frame", "each part named by the headline or supporting captions has its own matching sharp visible detail", "magnified views can be traced to the correct part on the product through placement, crop context or an unobtrusive leader line"]),
    mustNot: Object.freeze(["a structure that does not match the real product", "distortion from over-retouching"]),
    textSlot: Object.freeze({ zone: "readable part captions beside the corresponding detail views", maxWords: 30, levels: 3 })
  }),
  comparison: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "The headline names what is being demonstrated and where — the product or the effect, plus the area if it helps. Exactly two state labels are required, not optional: one short label per state, placed directly beneath its own state, in the manner of BEFORE and AFTER. This slot compares two states of the same subject, never two products.",
      headlineAllowsCode: false
    }),
    productRequired: false,
    expectedLabelCount: 2,
    job: "Make one meaningful difference immediately understandable through two controlled states of the same subject",
    evidenceForm: "Comparison evidence: two states of the same relevant subject held to equivalent framing, light and scale",
    readingOrder: Object.freeze(["the untreated state", "the treated state", "the label beneath each state"]),
    mustHave: Object.freeze([
      // Two states, and only two. Gelly's call: three-state comparisons exist in the references (one of
      // the nine) but are out of scope for now.
      "exactly two states of the same subject, untreated and treated",
      "the two states use the same subject, framing, light, distance and scale",
      "one clearly visible difference between the untreated and treated states, grounded in the product name, confirmed product facts or approved claims; when no outcome is supported, compare the product's honest physical presence, application or texture instead of inventing colour, efficacy or another result",
      // Derived from nine real before/after images Gelly supplied: the skin crop IS the frame, taking
      // 60–80% of it. The first attempt here shrank the states into two small panels and left the rest of
      // the canvas empty — the opposite of every reference.
      "the compared subject fills most of the frame rather than being reduced to small panels",
      // Added after round 2. Gelly: "两边照片人脸都需居中，限制两边人脸都往中间靠了显得很奇怪".
      //
      // The generated layout said "the face is split vertically down the centre, the untreated state on
      // the left and the treated state on the right" — which reads as *one* face bisected by the centre
      // line, so both faces were pushed toward the middle and the result looked wrong. What this slot
      // needs is two independent framings, each composed inside its own half.
      "each state's subject is centred within its own half, not pushed toward the shared centre line",
      "each state carries its own short label set directly beneath it"
    ]),
    // Two failure modes, both seen in practice: a pair that is not a controlled comparison, and a pair
    // shrunk into thumbnails with the canvas left blank.
    mustNot: Object.freeze([
      "a different subject, angle, framing or exposure between the states",
      "retouching that flatters only the treated state",
      "the states reduced to small panels with the rest of the frame left empty",
      "competitor branding or marks"
    ]),
    textSlot: Object.freeze({ zone: "a title band across the top, with a state label beneath each state", maxWords: 18, levels: 3 })
  }),
  dimensions: Object.freeze({
    copyBrief: Object.freeze({
      instruction: "Here the measurement IS the headline — the numeric specification is the entire point of this slot, so it takes the largest type. The supporting line carries the unit convention or a size reference.",
      headlineAllowsCode: true
    }),
    productRequired: true,
    expectedLabelCount: null,
    job: "State the supplied length, capacity or mass specification so nobody buys the wrong size or quantity",
    evidenceForm: "Specification evidence: the product and its supplied length, capacity or mass specification shown clearly; capacity and mass are labels, not linear measurements",
    readingOrder: Object.freeze(["the whole product", "the confirmed specification", "the unit label"]),
    mustHave: Object.freeze(["the product itself is visible and identifiable in frame", "the product is not stretched out of proportion", "the supplied specification and its unit are legible without inferring any missing measurement"]),
    mustNot: Object.freeze(["an incorrect measurement or callout", "height or width arrows, rulers or scale bars when only capacity or mass is supplied", "exaggerated perspective"]),
    textSlot: Object.freeze({ zone: "the specification band along the lower edge", maxWords: 16, levels: 3 })
  })
});

const CARD_KEYS = Object.freeze([
  "slotId", "job", "evidenceForm", "readingOrder", "mustHave", "mustNot", "textSlot", "copyBrief",
  "productRequired", "expectedLabelCount", "templateSamples",
  "locked", "variationAxes", "fixedRatio", "templateSource", "version"
]);

function fail(code, message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, { ...(details || {}), repairable: true, contractCode: code });
}

function requireText(value, path) {
  if (typeof value !== "string" || !value.trim()) fail("SLOT_ROLE_CARD_TEXT_REQUIRED", `${path} 必须是非空文本`, { path });
  return value.trim();
}

function requireTextList(value, path, { minimum = 0, maximum = 8 } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail("SLOT_ROLE_CARD_LIST_INVALID", `${path} 需要 ${minimum}–${maximum} 条`, { path });
  }
  return value.map((item, index) => requireText(item, `${path}[${index}]`));
}

/**
 * Build one slot's card by merging the authored semantics with a measured template.
 *
 * @param {string} slotId
 * @param {object|null} template  output of `extractSlotTemplate` for this slot, or null when the slot
 *                                has no measured samples yet. A slot without a template still gets a
 *                                usable card: obligations are authored, so a run never blocks on
 *                                missing statistics.
 */
function buildSlotRoleCard(slotId, template = null) {
  if (!SUPPORTED_SLOT_IDS.includes(slotId)) {
    fail("SLOT_ROLE_CARD_UNKNOWN_SLOT", `未知图位：${slotId}`, { slotId });
  }
  const semantics = SLOT_SEMANTICS[slotId];
  const locked = Array.isArray(template?.card?.stablePatterns) ? template.card.stablePatterns.map((rule) => ({ ...rule })) : [];
  const variationAxes = Array.isArray(template?.variationAxes) ? [...template.variationAxes] : [];
  return Object.freeze({
    slotId,
    job: semantics.job,
    evidenceForm: semantics.evidenceForm,
    readingOrder: Object.freeze([...semantics.readingOrder]),
    mustHave: Object.freeze([...semantics.mustHave]),
    mustNot: Object.freeze([...semantics.mustNot]),
    textSlot: Object.freeze({ ...semantics.textSlot }),
    // Each slot owns what its own headline is for. A single "the headline names the product" rule across
    // all six produced a shade code as the hero title, which is a label rather than a headline.
    copyBrief: Object.freeze({ ...semantics.copyBrief }),
    // Stated as a flag rather than left to the prose. "Every slot needs the product" was enforced by
    // grepping mustHave for the word product plus a visibility verb, which cannot express an exception:
    // Gelly confirmed the comparison slot may run without the product, because one of her own references
    // shows a brows comparison with no product in frame at all.
    productRequired: semantics.productRequired,
    expectedLabelCount: semantics.expectedLabelCount,
    locked: Object.freeze(locked),
    variationAxes: Object.freeze(variationAxes),
    // Absent statistics are reported as unknown rather than guessed as a ratio.
    fixedRatio: typeof template?.fixedRatio === "number" ? template.fixedRatio : null,
    templateSource: template ? "measured" : "none",
    // Provenance travels with the card so nothing downstream has to assert it. A caller that has not
    // vouched for these samples can still see exactly which images produced the locked values.
    templateSamples: Object.freeze(Array.isArray(template?.samples) ? [...template.samples] : []),
    version: SLOT_ROLE_CARD_VERSION
  });
}

/**
 * A fingerprint over the card's semantic half.
 *
 * A creative plan is written against a specific card. Change the card's meaning and the plan silently
 * becomes wrong — which is exactly what happened when the comparison slot was redefined from "two
 * product variants" to "before and after use": the plan still said "the two tubes sit side by side", and
 * the compiled prompt ended up contradicting itself. Recording the fingerprint lets the gate catch a
 * stale plan instead of shipping a self-contradicting prompt.
 */
function cardSemanticFingerprint(card) {
  const semantic = [
    card.job, card.evidenceForm, card.readingOrder, card.mustHave, card.mustNot,
    card.textSlot, card.copyBrief, card.productRequired, card.expectedLabelCount
  ];
  return createHash("sha256").update(JSON.stringify(semantic)).digest("hex").slice(0, 12);
}

function validateSlotRoleCard(card) {
  if (!card || typeof card !== "object" || Array.isArray(card)) fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "图位卡必须是对象");
  const missing = CARD_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(card, key));
  if (missing.length) fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "图位卡缺少字段", { missing });
  requireText(card.job, "job");
  requireText(card.evidenceForm, "evidenceForm");
  requireTextList(card.readingOrder, "readingOrder", { minimum: 2, maximum: 5 });
  requireTextList(card.mustHave, "mustHave", { minimum: 1, maximum: 6 });
  requireTextList(card.mustNot, "mustNot", { minimum: 0, maximum: 6 });
  if (!card.textSlot || typeof card.textSlot !== "object") fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "textSlot 必须是对象");
  requireText(card.textSlot.zone, "textSlot.zone");
  if (!Number.isInteger(card.textSlot.maxWords) || card.textSlot.maxWords < 1 || card.textSlot.maxWords > 40) {
    fail("SLOT_ROLE_CARD_TEXT_SLOT_INVALID", "textSlot.maxWords 必须是 1–40 的整数", { actual: card.textSlot.maxWords });
  }
  if (typeof card.productRequired !== "boolean") fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "productRequired 必须是布尔值");
  if (card.expectedLabelCount !== null && (!Number.isInteger(card.expectedLabelCount) || card.expectedLabelCount < 0 || card.expectedLabelCount > 4)) {
    fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "expectedLabelCount 必须是 0–4 的整数或 null", { actual: card.expectedLabelCount });
  }
  if (!card.copyBrief || typeof card.copyBrief !== "object") fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "图位卡必须说明该图位的文案职责 copyBrief");
  requireText(card.copyBrief.instruction, "copyBrief.instruction");
  if (typeof card.copyBrief.headlineAllowsCode !== "boolean") fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "copyBrief.headlineAllowsCode 必须是布尔值");
  if (!Array.isArray(card.locked) || !Array.isArray(card.variationAxes)) fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "locked 与 variationAxes 必须是数组");
  card.locked.forEach((rule, index) => {
    if (!rule || typeof rule.fieldId !== "string" || typeof rule.operator !== "string" || rule.value === undefined) {
      fail("SLOT_ROLE_CARD_LOCK_INVALID", `locked[${index}] 必须是 {fieldId, operator, value}`, { index });
    }
  });
  if (card.variationAxes.some((fieldId) => typeof fieldId !== "string" || !fieldId.trim())) {
    fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "variationAxes 必须是字段 id 列表");
  }
  // A field cannot be both welded down and declared free.
  const overlap = card.variationAxes.filter((fieldId) => card.locked.some((rule) => rule.fieldId === fieldId));
  if (overlap.length) fail("SLOT_ROLE_CARD_AXIS_CONFLICT", "同一字段不能同时被锁定和放开", { overlap });
  if (card.fixedRatio !== null && (!Number.isFinite(card.fixedRatio) || card.fixedRatio < 0 || card.fixedRatio > 1)) {
    fail("SLOT_ROLE_CARD_SCHEMA_INVALID", "fixedRatio 必须是 0–1 或 null", { actual: card.fixedRatio });
  }
  if (card.version !== SLOT_ROLE_CARD_VERSION) fail("SLOT_ROLE_CARD_VERSION_INVALID", "图位卡版本不匹配", { actual: card.version });
  return card;
}

/** Every supported slot always yields a usable card, with or without measured statistics. */
function buildSlotRoleCards(templatesBySlot = {}) {
  return Object.freeze(Object.fromEntries(
    SUPPORTED_SLOT_IDS.map((slotId) => [slotId, validateSlotRoleCard(buildSlotRoleCard(slotId, templatesBySlot[slotId] || null))])
  ));
}

/**
 * What each slot has to show, in the form L1 needs to read it.
 *
 * L1 writes the suite's `negatives`, and those apply to all six images. Until 2026-09-14 L1 was never
 * told what the six images are, so it could not help colliding with them: it wrote "no hands or lips
 * visible" while the before/after slot requires a half-face and the usage slot now requires a person
 * holding the product. That is not a mistake L1 can avoid by trying harder — it is a mistake it had no
 * information to avoid.
 *
 * So the obligations travel with the task. `mustHave` is the part that matters here: a negative must
 * never forbid one of these. `job` is included so the bans can be reasoned about rather than pattern
 * matched against a list.
 */
function slotObligationSummary() {
  return SUPPORTED_SLOT_IDS.map((slotId) => {
    const semantics = SLOT_SEMANTICS[slotId];
    return Object.freeze({
      slotId,
      job: semantics.job,
      mustHave: Object.freeze([...semantics.mustHave])
    });
  });
}

module.exports = {
  CARD_KEYS,
  EXPRESSION_AXES,
  SLOT_ROLE_CARD_VERSION,
  SLOT_SEMANTICS,
  SUPPORTED_SLOT_IDS,
  buildSlotRoleCard,
  buildSlotRoleCards,
  cardSemanticFingerprint,
  slotObligationSummary,
  validateSlotRoleCard
};
