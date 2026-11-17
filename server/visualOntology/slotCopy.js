const { createHttpError } = require("../utils/errors");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { contractInstruction } = require("../agents/promptResponseContracts");
const { runPromptContract } = require("../agents/promptContractRunner");
const { REPAIR_INSTRUCTION } = require("../agents/exampleGuard");
const { suiteUserMessage, requestSuiteCompletion } = require("../agents/suiteVisualContext");

/**
 * Copy layer — the words that actually appear inside each image.
 *
 * The pipeline used to specify only *where* copy goes and *how many words* it may use, and never wrote
 * any. The result was a suite of images with a reserved text area and nothing in it: structurally
 * correct, visibly empty. Gelly's note was exact — "信息量有点少，产品的主图也需要一些信息".
 *
 * ## Claims are the hard part
 *
 * Copy is generated from facts, and it is allowed to **assert a benefit only if that benefit is in the
 * approved claim list**. With no approved claims it writes descriptive copy — what the product is, what
 * it looks like — and asserts nothing. Inventing a benefit is a platform violation, and the compliance
 * floor already forbids unproven claims; the copy layer must not manufacture the violation upstream.
 *
 * The slot's own job decides what the words should do: a main image names and places the product, a
 * selling-point image carries the claim, a dimensions image labels the measurement. Six slots sharing
 * one slogan would defeat the point.
 */

const SLOT_COPY_VERSION = "slot-copy-v2";

// Shape-only on purpose. A completed copy example gives the model product claims and wording to borrow;
// placeholders describe the response contract without becoming content for an unrelated suite.
const SLOT_COPY_SCHEMA_EXAMPLE = Object.freeze({
  slots: [{
    slotId: "<one of the supplied slots[].slotId values>",
    headline: "<slot-specific headline written only from this product's facts and approved claims>",
    supporting: ["<optional supporting fact; return an empty array when none is justified>"],
    sellingPoints: [{
      approvedClaim: "<exact claim copied from approvedClaims>",
      icon: "<simple relevant line icon, described visually>",
      title: "<bold concise benefit summary>",
      explanation: "<short lighter-weight explanation supported by the same approved claim>"
    }],
    badge: "<optional short badge or an empty string>",
    labels: ["<state label required by this slot, otherwise return an empty array>"]
  }]
});

const COPY_POLICY = [
  "Respect productFacts.showBrand and showProductName independently as controls for the added overlay copy you write. When showBrand is false, write no extra brand names or logos. When showProductName is false, write no extra product name or product-name headline; use approved selling points or factual descriptive copy instead. Always preserve existing product and packaging print exactly, including printed brands, logos and product names; this copy layer must never request erasing or changing it. These choices override conflicting requests for added copy, not product fidelity; selling-point copy remains allowed.",
  "You write the copy that appears inside the images of one product suite for the North American market. Every word is English.",
  "**Write copy for THIS product and THIS brief.** The example in the contract belongs to a different product and an unrelated brief; its wording is not a suggestion and reusing it is a failure.",
  "Each slot's copy has to do that slot's job. A main image establishes the product and a purchase reason; a selling-point image explains supported benefits; a usage image explains an actionable interaction or sequence; a detail image names the actual parts being demonstrated; a comparison image names the axis; a dimensions image labels the supplied specifications. Do not give six slots the same slogan.",
  "Allocate information across the suite before writing. core_selling_point and product_detail must answer different purchase questions: prefer the approved user benefit and its practical evidence for core_selling_point, and component anatomy or construction for product_detail. Do not duplicate the same component headline and supporting list across both. When only structural facts exist, core explains the supported practical purpose while detail identifies the physical parts, without inventing performance.",
  "Inspect the product photos to distinguish components and their functions. A dual-sided comb/brush is not the same component as a spoolie. Name only evidenced parts; captions must not imply new connections or assembly. When usageEvidence is supplied, obey its policy before general slot guidance. Only user-designated step references may support an ordered application sequence; product names, claims and ordinary product photos do not authorize steps. Without step references, usage_scene uses descriptive copy for a supplied-state product display, including parts already shown separated in identity photos, without action captions or inferred technique.",
  "**You may assert a benefit only if it appears in approvedClaims.** If approvedClaims is empty, write descriptive copy alone — shade, texture, finish, format, occasion — and assert no benefit, no efficacy, no certification.",
  "Read userStyleBrief and correctionFeedback. When previousCopy is supplied, correct the reported defects in that copy and retain unaffected approved messages; do not invent new claims during revision. Honour requested copy tone and restraint. For core_selling_point, return each distinct supported benefit as its own sellingPoints object: approvedClaim must exactly copy one item from approvedClaims; icon describes a small, simple, matching line icon; title is a short bold summary; explanation is one brief, lighter-weight clarifying line supported by that same claim. Keep groups separate and consistently aligned. Do not repeat a claim across groups, invent benefits to reach a count, or turn the icon into a new efficacy badge. Never add NEW or BESTSELLER unless explicitly supported by a supplied fact or approved claim.",
  "Never infer a product material or finish from the campaign's mood or backdrop. A velvet scene does not make a gloss matte. If productFacts and approvedClaims do not confirm a material or finish, use a neutral product-name or construction label for the detail slot instead of inventing velvet, matte, metallic, waterproof or other properties. Comparison labels identify untreated and treated states, not competing products.",
  "Headline is the largest type: short, specific, and worth reading at thumbnail size. Supporting is a smaller line that adds a fact rather than repeating the headline. Badge is an optional two-word tag such as NEW, BESTSELLER or a format marker; omit it when nothing deserves one.",
  "**The headline has to read as a headline, not as a label.** A shade code, SKU, article number or bare measurement is a label: it never takes the largest type except in the slot whose own brief says the measurement is the point. Each slot's brief in the task states what its headline is for — follow that slot's brief, not a single rule applied to all six.",
  // The budget is a technical ceiling, not a quota, and the wording now says so.
  //
  // This line has been through two wrong versions. It first read "Respect each slot's word budget
  // exactly", which the copy writer took as a cap and answered with the minimum. It then read "the
  // budget is the target, not a ceiling", which was Gelly's objection on 2026-09-14: "限制到字数了是不是
  // 太复杂 …… 这不还是我最开始最不喜欢的那种吗". He is right, and the second version was the worse one —
  // it turned a design task into arithmetic and priced filling a frame in words.
  //
  // A ceiling survives because it has a technical reason: every word here is rendered *inside the image*,
  // and text that is not readable at thumbnail size is wasted canvas. The floor is gone because it has
  // none — six dense words can carry more than fourteen padded ones, and "文字少" was never about volume.
  // What a frame has to carry is stated by the slot's obligations, not by a number.
  "Each slot states a word budget, and it is a **ceiling for legibility**, not a target to reach. Whatever the slot's obligations require, say it in as few words as it takes; a shorter line that carries the fact beats a longer one that fills space. Never pad toward the number, and never drop a required element to stay under it.",
  // "so a reader can count them" was read as "number them": round 2 came back with the selling points as
  // "1. Dual-ended design / 2. Portable slim tube / 3. High-shine glaze finish" although nothing in the copy
  // data contained a digit. Gelly: "卖点其实不需要写这种序号1.2.3.". Say what is wanted, not what is not.
  "Give each selling point or comparison state label its own plain line, with no numbering and no bullets. Do not compress a set into a single merged line. Ordered action captions in usage_scene may include step numbers when they clarify the real application sequence; keep each number attached to its actual caption rather than inventing extra steps.",
  // When branding is enabled, its wordmark is an identity mark rather than a copy line.
  //
  // It did, the first time `productFacts.mustAppear` reached here: hero came back as
  // `supporting line "Two finishes, one slim tube / heci BEAUTY"`, while the compiler separately stated
  // "Must be visible in the frame: the brand wordmark ...". The wordmark then appeared three times in one
  // prompt — once as an instruction, once as a product fact, once as copy — and a model told three times is
  // free to render it twice. Placement belongs to the frame, not to the copy block.
  "**Do not write the brand name or wordmark as copy.** When branding is enabled, its mark is handled separately in the image prompt; when disabled, it must not appear. Your lines are the message, not the identity.",
  "Concrete beats clever. 'Dusty Rose, Matte Finish' beats 'Discover Your Perfect Pout'."
].join(" ");

function fail(code, message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, {
    ...(details || {}), repairable: true, contractCode: code,
    issues: [{ field: typeof details?.path === "string" ? details.path : "slotCopy", issueType: "invalid_value", contractCode: code }]
  });
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** Words for a Latin script, characters for Chinese — the same unit rule the text slot uses. */
function countUnits(value, copyLanguage) {
  const raw = text(value);
  if (!raw) return 0;
  return copyLanguage === "en" ? raw.split(/\s+/).length : raw.length;
}

function requireText(value, path, maximum = 120) {
  const trimmed = text(value);
  if (!trimmed) fail("SLOT_COPY_TEXT_REQUIRED", `${path} 必须是非空文本`, { path });
  if (trimmed.length > maximum) fail("SLOT_COPY_TEXT_TOO_LONG", `${path} 最长 ${maximum} 字符`, { path, length: trimmed.length });
  return trimmed;
}

function requireOptionalText(value, path, maximum = 48) {
  if (value === undefined || value === null || text(value) === "") return "";
  return requireText(value, path, maximum);
}

/**
 * A headline that is really a label.
 *
 * Deliberately narrow: it catches a shade code or a unit-suffixed measurement, which is the shape that
 * actually went wrong (a shade code took the largest type on the main image). It does not flag a number
 * used as a word — "3 Ways to Wear" is a headline — because being noisy here would train people to
 * ignore the warning.
 */
const CODE_LIKE_HEADLINE = /#\s*\d|\b\d+(?:\.\d+)?\s*(?:oz|g|ml|kg|lb|mm|cm|in)\b|^[#\d][\w.#-]*$/i;

function validateRawSlotCopy(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("SLOT_COPY_SCHEMA_INVALID", "返回必须是对象");
  if (!Array.isArray(payload.slots)) fail("SLOT_COPY_SCHEMA_INVALID", "slots 必须是数组");
  return {
    slots: payload.slots.map((entry, index) => {
      const path = `slots[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail("SLOT_COPY_SCHEMA_INVALID", `${path} 必须是对象`, { path });
      const headline = requireText(entry.headline, `${path}.headline`);
      const supporting = Array.isArray(entry.supporting)
        ? entry.supporting.map((line, lineIndex) => requireText(line, `${path}.supporting[${lineIndex}]`))
        : [];
      // Short tags that sit against individual parts of the frame rather than in the copy block — in
      // practice the BEFORE / AFTER tags under each state of a comparison, which six of the nine real
      // reference images carry and this contract previously had nowhere to put.
      const labels = Array.isArray(entry.labels)
        ? entry.labels.map((label, labelIndex) => requireText(label, `${path}.labels[${labelIndex}]`, 24))
        : [];
      if (labels.length > 4) fail("SLOT_COPY_LABELS_INVALID", `${path}.labels 最多 4 个`, { path });
      const sellingPoints = Array.isArray(entry.sellingPoints)
        ? entry.sellingPoints.map((point, pointIndex) => {
          const pointPath = `${path}.sellingPoints[${pointIndex}]`;
          if (!point || typeof point !== "object" || Array.isArray(point)) fail("SLOT_COPY_SELLING_POINT_INVALID", `${pointPath} 必须是对象`, { path: pointPath });
          return {
            approvedClaim: requireText(point.approvedClaim, `${pointPath}.approvedClaim`, 160),
            icon: requireText(point.icon, `${pointPath}.icon`, 80),
            title: requireText(point.title, `${pointPath}.title`, 64),
            explanation: requireText(point.explanation, `${pointPath}.explanation`, 120)
          };
        })
        : [];
      if (sellingPoints.length > 6) fail("SLOT_COPY_SELLING_POINTS_INVALID", `${path}.sellingPoints 最多 6 条`, { path });
      return {
        slotId: requireText(entry.slotId, `${path}.slotId`),
        headline,
        supporting,
        badge: requireOptionalText(entry.badge, `${path}.badge`),
        labels,
        sellingPoints
      };
    })
  };
}

/** The word budget is the slot card's, not the copy layer's. */
function budgetFor(card, copyLanguage) {
  return card?.textSlot?.maxWords ?? 0;
}

/**
 * Attach copy to each slot, enforcing that slot's word budget.
 *
 * A slot with no copy is marked `degraded` and simply carries no words: an image without copy is a worse
 * image, not a failed request. The same holds when the whole call fails.
 */
function assembleSlotCopy(raw, cards, options = {}) {
  const copyLanguage = options.copyLanguage || "en";
  const proposals = new Map((raw?.slots || []).map((entry) => [entry.slotId, entry]));
  const warnings = [];
  const slots = {};

  Object.keys(cards).forEach((slotId) => {
    const card = cards[slotId];
    const proposal = proposals.get(slotId);
    if (!proposal) {
      warnings.push({ code: "SLOT_COPY_MISSING", slotId, message: `${slotId} 没有文案，该图位将不含文字` });
      slots[slotId] = { slotId, headline: "", supporting: [], badge: "", labels: [], sellingPoints: [], units: 0, budget: budgetFor(card, copyLanguage), degraded: true, version: SLOT_COPY_VERSION };
      return;
    }
    const supporting = proposal.supporting.filter(Boolean);
    const labels = (proposal.labels || []).filter(Boolean);
    const approvedClaims = Array.isArray(options.approvedClaims) ? options.approvedClaims : [];
    const seenBenefitClaims = new Set();
    const sellingPoints = (proposal.sellingPoints || []).filter((point) => {
      const approved = approvedClaims.includes(point.approvedClaim);
      if (!approved) warnings.push({ code: "SLOT_COPY_UNAPPROVED_BENEFIT", slotId, message: `${slotId} 的卖点「${point.title}」没有精确对应已批准卖点，已移除` });
      const claimKey = point.approvedClaim.toLocaleLowerCase();
      if (approved && seenBenefitClaims.has(claimKey)) {
        warnings.push({ code: "SLOT_COPY_DUPLICATE_BENEFIT", slotId, message: `${slotId} 重复展示已批准卖点「${point.approvedClaim}」，重复组已移除` });
        return false;
      }
      if (approved) seenBenefitClaims.add(claimKey);
      return approved;
    });
    const units = countUnits(proposal.headline, copyLanguage)
      + supporting.reduce((sum, line) => sum + countUnits(line, copyLanguage), 0)
      + sellingPoints.reduce((sum, point) => sum + countUnits(point.title, copyLanguage) + countUnits(point.explanation, copyLanguage), 0)
      + countUnits(proposal.badge, copyLanguage)
      + labels.reduce((sum, label) => sum + countUnits(label, copyLanguage), 0);
    const budget = budgetFor(card, copyLanguage);
    if (budget && units > budget) {
      // Over budget is reported, not repaired by guessing which words to drop: the copy writer is told
      // the budget in the task, and silently trimming someone else's headline is worse than flagging it.
      warnings.push({
        code: "SLOT_COPY_OVER_BUDGET",
        slotId,
        message: `${slotId} 文案 ${units} 词超出上限 ${budget} 词，已原样保留并标记，需人工删减`
      });
    }
    // There is deliberately no under-fill warning. One was added on 2026-09-14 and removed the same hour:
    // it priced a design decision in words, and its only effect on the copy writer would have been to
    // encourage padding toward a number that was itself hand-authored and unmeasured. Gelly's objection
    // was the right one — "限制到字数了是不是太复杂 …… 这是我们的目的吗". A frame that is too empty is a
    // missing-element problem, and the slot's `mustHave` is where that is stated.
    // The card can state how many labels it expects. A before/after needs exactly two, and a missing one
    // is the difference between a labelled comparison and an unlabelled pair of pictures.
    const expectedLabels = card.expectedLabelCount;
    if (Number.isInteger(expectedLabels) && labels.length !== expectedLabels) {
      warnings.push({
        code: "SLOT_COPY_LABEL_COUNT_MISMATCH",
        slotId,
        message: `${slotId} 需要 ${expectedLabels} 个状态标注，实际给了 ${labels.length} 个`
      });
    }
    if (card.copyBrief && card.copyBrief.headlineAllowsCode === false && CODE_LIKE_HEADLINE.test(proposal.headline)) {
      warnings.push({
        code: "SLOT_COPY_HEADLINE_LOOKS_LIKE_CODE",
        slotId,
        message: `${slotId} 的标题「${proposal.headline}」看起来是编码或测量值，而这个图位的标题应当是标题——编码更适合放辅助行或角标`
      });
    }
    slots[slotId] = {
      slotId,
      headline: proposal.headline,
      supporting,
      badge: proposal.badge,
      labels,
      sellingPoints,
      units,
      budget,
      overBudget: Boolean(budget && units > budget),
      degraded: false,
      version: SLOT_COPY_VERSION
    };
  });

  return { slots, warnings };
}

/**
 * Ask for the suite's copy in one call.
 *
 * One call, not six: the six slots must not converge on the same slogan, and a per-slot call cannot see
 * what the others already said.
 */
async function generateSlotCopy(input = {}, options = {}) {
  const cards = input.cards || {};
  const contract = input.contract;
  if (!contract || !Object.keys(cards).length) fail("SLOT_COPY_INPUT_INVALID", "需要风格契约与图位卡");
  const copyLanguage = contract.copyLanguage || "en";
  const approvedClaims = Array.isArray(input.approvedClaims) ? input.approvedClaims.filter(Boolean) : [];
  const task = {
    kind: "slot_copy",
    usageEvidence: input.productFacts?.usageEvidence,
    targetMarket: contract.targetMarket,
    copyLanguage,
    unit: copyLanguage === "en" ? "words" : "characters",
    aspectRatio: input.aspectRatio || "1:1",
    approvedClaims,
    userStyleBrief: contract.userStyleBrief,
    correctionFeedback: input.correctionFeedback || [],
    ...(input.previousCopy ? { previousCopy: input.previousCopy } : {}),
    claimRule: approvedClaims.length
      ? "Assert a benefit only if it appears in approvedClaims. Anything else must stay descriptive."
      : "approvedClaims is empty, so write descriptive copy only and assert no benefit.",
    productFacts: input.productFacts || null,
    styleMood: contract.mood,
    slots: Object.values(cards).map((card) => ({
      slotId: card.slotId,
      job: card.job,
      evidenceForm: card.evidenceForm,
      readingOrder: card.readingOrder,
      // `mustHave` was missing here, and that is why the selling-point image listed no selling points:
      // the obligation "the suite's selling points appear as a short enumerated set of short lines" was
      // added to the card, propagated into L1's typography and L3's layout — and never reached the one
      // layer that actually writes the words. The obligation has to travel with the job description.
      mustHave: card.mustHave,
      expectedLabelCount: card.expectedLabelCount,
      textSlot: card.textSlot,
      copyBrief: card.slotId === "hero" && input.productFacts?.showProductName === false
        ? { ...card.copyBrief, instruction: "Write a concise approved purchase benefit as the headline; with no approved benefit, use factual descriptive copy. Do not write a product title, product name or a paraphrase of the hidden product name." }
        : card.copyBrief
    }))
  };

  const config = options.config || assertPromptRoleReady("copy_agent");
  const request = options.requestCompletion || ((messages) => requestSuiteCompletion(messages, config));
  let raw = null;
  let failure = null;
  try {
    const first = await request([
      { role: "system", content: `${COPY_POLICY} ${contractInstruction("slot_copy", SLOT_COPY_SCHEMA_EXAMPLE)}` },
      suiteUserMessage(task, input.visualContext)
    ]);
    const contracted = await runPromptContract({
      contractName: "slot_copy",
      rawContent: first.rawContent,
      validate: validateRawSlotCopy,
      repair: async ({ rawResponse, issues }) => {
        const repaired = await request([
          { role: "system", content: `${COPY_POLICY} ${REPAIR_INSTRUCTION} ${contractInstruction("slot_copy", SLOT_COPY_SCHEMA_EXAMPLE)}` },
          suiteUserMessage({ task, rawResponse, issues }, input.visualContext)
        ]);
        return repaired.rawContent;
      }
    });
    raw = contracted.data;
  } catch (error) {
    failure = { code: error?.code || "SLOT_COPY_REQUEST_FAILED", message: String(error?.message || error).slice(0, 200) };
  }

  const assembled = assembleSlotCopy(raw, cards, { copyLanguage, approvedClaims });
  return {
    slots: assembled.slots,
    approvedClaims,
    warnings: failure
      ? [{ code: "SLOT_COPY_CALL_FAILED", message: `文案生成失败，六个图位全部不含文字：${failure.message}` }, ...assembled.warnings]
      : assembled.warnings,
    degraded: Object.values(assembled.slots).some((slot) => slot.degraded)
  };
}

/** One line summarising a slot's copy, for the compiled image prompt. */
function describeSlotCopy(copy, copyLanguage = "en") {
  const unit = copyLanguage === "en" ? "words" : "characters";
  if (!copy || !copy.headline) return "";
  const parts = [`headline "${copy.headline}" (largest type)`];
  if (copy.supporting.length) parts.push(`separate supporting lines: ${copy.supporting.map((line) => `"${line}"`).join("; ")}; set each as its own readable line, never merged with slash separators`);
  if (copy.sellingPoints?.length) parts.push(`separate aligned benefit groups, each with its own small simple matching line icon, bold short title, and smaller lighter explanation: ${copy.sellingPoints.map((point) => `icon ${point.icon}; bold title "${point.title}"; lighter explanation "${point.explanation}"`).join("; ")}; preserve each as a distinct group and do not add text`);
  if (copy.badge) parts.push(`badge "${copy.badge}"`);
  if (copy.labels && copy.labels.length) {
    const rendered = copy.labels.map((label) => `"${label}"`).join(" and ");
    parts.push(`state labels ${rendered}, each set directly beneath the state it names`);
  }
  return `Set exactly this copy: ${parts.join("; ")}. Do not invent additional words. Total ${copy.units} ${unit}.`;
}

module.exports = {
  CODE_LIKE_HEADLINE,
  COPY_POLICY,
  SLOT_COPY_VERSION,
  assembleSlotCopy,
  countUnits,
  describeSlotCopy,
  generateSlotCopy,
  validateRawSlotCopy
};
