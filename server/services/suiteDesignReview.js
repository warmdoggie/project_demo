const { createHttpError } = require("../utils/errors");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { parseJsonContent } = require("../agents/promptContractRunner");
const { suiteUserMessage, requestSuiteCompletion } = require("../agents/suiteVisualContext");
const { withTransientRetry } = require("../providers/providerTransport");

const REVIEW_POLICY = [
  "Review a planned ecommerce suite before images are generated. Evaluate the actual compiled prompts, not the author's promises. Return JSON only: {slots:[{slotId:string,passed:boolean,issues:string[],warnings:string[]}]}, exactly one entry per requested slot. issues contains only concrete blocking contradictions or missing explicit requirements, citing the offending instruction. Put speculative risks, readability reminders, aesthetic preferences and optional improvements in warnings; warnings never make passed false. Do not fail a prompt merely because a layout may obscure something or could benefit from clearer labels when no actual contradictory instruction is present.",
  "Check every explicit user request and prohibition against the prompt. Evaluate a named theme as a coherent suite: the hero must establish concrete, recognisable theme cues, while technical detail, comparison and specification frames may carry its shared visual language without repeating literal icons in every slot. Require literal cues in each frame only if the user explicitly asks for that. Naming the theme, darkening the palette or saying 'editorial tension' alone is insufficient for the hero. Halloween iconography is an example, not a mandatory prop checklist; respect exclusions and find other recognisable cues. Do not add a theme to an unrelated brief.",
  "The product photos outrank creative suggestions for product shape, proportions, labels, finish and colours. Inspect every product identity photo before declaring a state unsupported: a cap, wand or other component already shown separately in an identity photo may be displayed in that same supplied state, even without a step reference. Reject invented connections or new arrangements, not the photographed separation itself. Scene palettes and lighting must not recolour or redesign the product. Additional product views are evidence of identity, not extra objects. Style references are visual guidance only.",
  "Check instruction scope as well as content. If the user requests a model or a specific layout only in usage_scene, do not require it in other slots. Reject a shared contract or repeated layouts that spread a slot-specific requirement across the suite and undermine hero visibility or selling-point evidence.",
  "Specifications have types: ml/l are capacity and g/kg are mass, not height or width. If the only supplied specification is capacity or mass, require a clear specification label and reject length arrows, rulers or scale bars. Draw measurement arrows only for explicitly supplied linear dimensions; never infer length from capacity, mass or reference-photo pixels.",
  "Comparison means untreated and treated states of the same subject, never standard/ordinary/competitor product versus this product. Reject such invented comparisons even when both swatches have similar colour. An untreated state must visibly lack the applied product; do not label an already coated swatch Bare or Before. Accept an explicit untreated/bare baseline instruction; do not invent unmentioned soap, wax, tint or prior cosmetics on the subject as grounds for failure. This review evaluates what the prompt instructs, not hypothetical deviations in a future image. Also reject finish descriptions invented from the scene style, such as calling a visibly glossy product matte because the campaign uses velvet fabrics.",
  "Selling-point frames should present a product anchor plus readable, separate benefit groups tied to truthful detail or usage evidence. Each group must use one relevant simple line icon, one bold short benefit summary, and one smaller lighter-weight explanation of that same claim, consistently aligned as a clear list of groups. One relevant shared application/result scene may support several approved benefits; do not demand a separate product or image for each group. Use only supplied approved claims and observed physical facts. Do not invent tests, ingredients, badges, efficacy or before/after results. Never pad one benefit into three. Reject missing icon/title/explanation hierarchy, tiny text, a flat wall of slogans, unrelated texture smears, generic numbered lists, disconnected callouts or decorative props obscuring evidence.",
  "Check typography hierarchy, alignment, contrast, space for the actual copy, product visibility and distinct slot purposes. A headline in a top title band and state labels beneath their respective panels have different subjects and are compatible instructions. Do not treat them as competing placements. Assess layout feasibility from actual instructions; an application target can be a relevant body-area crop rather than a full face. A product column and several benefit rows are not intrinsically impossible. Missing application evidence is a concrete defect; speculation that evidence might not fit belongs in warnings. Require specific drawable instructions; generic 'premium' or 'beautiful' is insufficient. Theme decoration should support commerce, not cover the product or copy. Respect deliberate whitespace and a fixed background when requested.",
  "When the user explicitly requests a white background, verify every compiled slot keeps the backdrop pure #FFFFFF edge to edge; reject background gradients, cream or gray casts, colored background fields, visible horizon, countertops, reflective surfaces and wallpaper textures. Foreground subjects, requested models, approved text and separate thematic icons do not violate a white backdrop. A background watermark pattern is different from an isolated foreground icon. Unrequested physical props are forbidden by default: do not add makeup mirrors, vanity objects, flowers, cosmetic trays or unrelated decor. Add a physical prop only when the user requested it or it is part of the confirmed product/evidence.",
  "Distinct slots must differ in the actual subject emphasis and evidence carrier, not only in headline or palette. Hero identifies the full product; core selling point demonstrates a supported benefit with its own proof; dimensions communicates only supplied specifications; comparison shows two controlled states; product detail magnifies physical construction; usage demonstrates a real action. Check the dominant crop, camera distance, arrangement and graphic structure across every slot; repeated full product plus circular component macros is still a duplicate even when captions differ. Do not invent a selling point to make slots different.",
  "Judge commercial usefulness even for minimalist briefs. Reject a token product under an oversized title, multiple frames repeating title-plus-packshot without new purchase information, or whitespace replacing required evidence. A clean design can still contain organised detail panels, feature callouts, controlled comparison or clear application steps; do not prescribe one fixed layout or decoration density.",
  "When both core_selling_point and product_detail are requested, compare their actual evidence and messages. Reject a duplicated component overview with the same part macros and captions in both, even when the layout shifts from centred to diagonal. The benefit frame should explain a supported practical value, while the detail frame explains anatomy or construction; each must add information to the suite.",
  "When core_selling_point and product_detail are both present, the core frame must show the approved practical function or outcome on its real application target as the dominant evidence. Fail it if it replaces application evidence with isolated component inventories, component macros, circular component insets, boxed detail panels or leader-line part callouts; the detail frame owns close-up construction views. A single unobstructed close crop of the real application target is allowed and is not a component detail inset. The core must remain visibly different even when its copy is valid and its angle changes.",
  "Cross-check every actual headline and supporting caption against concrete reference evidence. Obey usageEvidence.policy before generic slot goals. Without user-designated step references, reject inferred procedures, action sequences, detached/recombined parts or unsupported states, even if copy and layout agree. A clear intact-product display is sufficient for usage_scene; never demand an action merely to fill it. With step references, verify every action and its order against the designated images and current-product structure. Another product's construction must not transfer. Missing evidence requires removing an action, not making it more detailed. For detail slots, show only parts and connections visible in product identity photos.",
  "Respect productFacts.showBrand and showProductName independently as controls for added overlay copy only. When showBrand is false, do not require or permit extra standalone brand names, logos or wordmark graphics outside the product. When showProductName is false, do not require or permit extra product-name headlines or overlays. Always preserve existing product and packaging print exactly, including printed brands, logos and product names wherever visible. That original print is required product fidelity, not a forbidden overlay; reject instructions to erase, cover, replace or translate it because a checkbox is off. A permitted crop or a slot that omits the product does not require adding packaging or a separate brand mark when showBrand is false. Approved selling points remain allowed. When branding is enabled and a wordmark is required, read the complete compiled prompt before reporting missing branding: an explicit instruction anywhere to render the required wordmark as a standalone graphic when packaging is absent or unreadable fulfils placement. Do not demand the same instruction again inside the Layout paragraph.",
  "This is a design/prompt review, not a certificate of generated-image fidelity. Fail a slot with a concrete issue and an actionable correction. A passing slot has an empty issues array. Review all slots even if the first fails."
].join(" ");

// Layout descriptions must not compete with the dedicated copy layer. Inspect literal
// captions without confusing quoted art-direction terms with text meant to be rendered.
function captionLiterals(value) {
  const quotedLiteral = /["“]([^"”\n]+)["”]|(?<![\p{L}\p{N}])'((?:[^'\n]|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}]))+)'(?![\p{L}\p{N}])/gu;
  return [...value.matchAll(quotedLiteral)].filter((match) => {
    const prefix = value.slice(Math.max(0, match.index - 120), match.index).split(/[.;!?]/).at(-1).replace(quotedLiteral, " ");
    return /\b(?:text|labels?|captions?|headlines?|wordmarks?|wording|reads?|says?)\s*(?:(?:reads?|says?|reading|saying|containing|named|and|or|:)\s*)*$/i.test(prefix);
  }).map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[1] || match[2] }));
}

function sanitizeSlotPlanCopy({ plans = [], productFacts = {} }) {
  const brands = new Set((productFacts.facts || []).filter((fact) => fact.type === "brand").map((fact) => String(fact.value).trim().toLowerCase()));
  const warnings = [];
  const projectText = (plan, field, value) => {
    let result = value;
    for (const literal of captionLiterals(value).reverse()) {
      if (brands.has(literal.text.trim().toLowerCase())) continue;
      result = `${result.slice(0, literal.start)}the approved text supplied by the copy layer${result.slice(literal.end)}`;
      warnings.push({ code: "SUITE_LAYOUT_COPY_REMOVED", slotId: plan.slotId, field, message: `已移除版式模型额外写入的文字「${literal.text}」，该位置使用正式文案。` });
    }
    return result;
  };
  const projected = plans.map((plan) => ({ ...plan, expressions: plan.expressions ? Object.fromEntries(Object.entries(plan.expressions).map(([field, value]) => [field,
    Array.isArray(value) ? value.map((entry, index) => projectText(plan, `${field}[${index}]`, entry))
      : typeof value === "string" ? projectText(plan, field, value) : value
  ])) : null }));
  return { plans: projected, warnings };
}

function findUnapprovedPlanCopy({ plans = [], copy = {}, productFacts = {} }) {
  const normalize = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  const brands = (productFacts.facts || []).filter((fact) => fact.type === "brand").map((fact) => normalize(fact.value));
  const issues = [];
  for (const plan of plans) {
    const approved = copy.slots?.[plan.slotId] || {};
    const allowed = new Set([approved.headline, ...(approved.supporting || []), ...(approved.labels || []), approved.badge, ...brands].filter(Boolean).map(normalize));
    for (const value of Object.values(plan.expressions || {}).flat()) {
      if (typeof value !== "string") continue;
      for (const { text: literal } of captionLiterals(value)) {
        if (!allowed.has(normalize(literal))) {
          issues.push(`${plan.slotId}: layout contains unapproved on-image text "${literal}"; remove it and arrange only the approved copy: ${[...allowed].join(" / ")}`);
        }
      }
    }
  }
  return issues;
}

function findSuiteCopyRepetition(copy = {}) {
  const slots = Object.entries(copy.slots || {}).map(([slotId, slot]) => [slotId, [...new Set((slot?.supporting || [])
    .map((line) => line.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean))].sort()]);
  const issues = [];
  for (let left = 0; left < slots.length; left += 1) {
    for (let right = left + 1; right < slots.length; right += 1) {
      const [leftId, leftLines] = slots[left];
      const [rightId, rightLines] = slots[right];
      if (!leftLines.length || !rightLines.length) continue;
      if (leftLines.length >= 2 && JSON.stringify(leftLines) === JSON.stringify(rightLines)) {
        issues.push(`${leftId} and ${rightId} repeat the same supporting messages; assign each slot distinct approved information for its role`);
        continue;
      }
      const repeated = leftLines.filter((line) => line.split(/\s+/).length >= 4 && rightLines.includes(line));
      if (repeated.length) issues.push(`${leftId} and ${rightId} repeat supporting copy (${repeated.join("; ")}); use different approved information or omit the redundant line`);
    }
  }
  return issues;
}

function validateSuiteDesignReview(payload, slotIds) {
  if (!payload || !Array.isArray(payload.slots) || payload.slots.length !== slotIds.length
    || new Set(payload.slots.map((slot) => slot?.slotId)).size !== slotIds.length
    || payload.slots.some((slot) => !slotIds.includes(slot?.slotId))) {
    throw createHttpError(503, "SUITE_DESIGN_REVIEW_INVALID", "套图设计检查返回的图位不完整。");
  }
  for (const slot of payload.slots) {
    if (typeof slot.passed !== "boolean" || !Array.isArray(slot.issues)
      || slot.issues.some((issue) => typeof issue !== "string" || !issue.trim() || issue.length > 1000)
      || (slot.warnings !== undefined && (!Array.isArray(slot.warnings)
        || slot.warnings.some((warning) => typeof warning !== "string" || !warning.trim() || warning.length > 1000)))) {
      throw createHttpError(503, "SUITE_DESIGN_REVIEW_INVALID", "套图设计检查格式无效。");
    }
    if (slot.passed !== (slot.issues.length === 0)) throw createHttpError(503, "SUITE_DESIGN_REVIEW_INVALID", "套图设计检查结论与问题列表矛盾。");
  }
  return { slots: payload.slots.map((slot) => ({ slotId: slot.slotId, passed: slot.passed, issues: slot.issues.map((issue) => issue.trim()),
    ...(slot.warnings?.length ? { warnings: slot.warnings.map((warning) => warning.trim()) } : {}) })) };
}

async function reviewSuiteDesign(input, options = {}) {
  const config = options.config || { ...assertPromptRoleReady("creative_concept_planner"), disableThinking: false };
  const request = options.requestCompletion || requestSuiteCompletion;
  let transportRetryUsed = false;
  const complete = (messages, requestConfig) => withTransientRetry(() => request(messages, requestConfig), {
    maxAttempts: 2, delaysMs: [500], sleep: options.sleep,
    shouldRetry: (_error, diagnostic) => {
      if (transportRetryUsed || !["network", "timeout"].includes(diagnostic.failureCategory)) return false;
      transportRetryUsed = true;
      return true;
    }
  }).catch(error => {
    if (!["network", "timeout", "pre_tls_network", "proxy_unavailable"].includes(error?.failureCategory)) throw error;
    throw Object.assign(createHttpError(503, "SUITE_DESIGN_REVIEW_UNAVAILABLE", "套图方案检查时连接中断或超时，尚未提交图片生成。请检查网络或代理后重试。"), {
      failureCategory: error.failureCategory, provider: error.provider, model: error.model,
      transportCode: error.transportCode, requestStage: "suite_design_review", cause: error
    });
  });
  const task = { usageEvidence: input.usageEvidence || input.productFacts?.usageEvidence, userStyleBrief: input.userStyleBrief, userNegatives: input.userNegatives, productFacts: input.productFacts, aspectRatio: input.aspectRatio || "1:1",
    approvedClaims: input.approvedClaims, prompts: input.prompts.map((prompt) => ({ slotId: prompt.slotId, imagePrompt: prompt.imagePrompt })) };
  const messages = [{ role: "system", content: REVIEW_POLICY }, suiteUserMessage(task, input.visualContext)];
  let first;
  try {
    first = await complete(messages, config);
    return validateSuiteDesignReview(parseJsonContent(first.rawContent), input.slotIds);
  } catch (error) {
    if (!first && error?.code !== "INCOMPLETE_RESPONSE") throw error;
    const budget = Number(config.maxTokens || 8000);
    const repairConfig = error?.finishReason === "length" && Number.isFinite(budget) && budget >= 1
      ? { ...config, maxTokens: budget * 2 } : config;
    const repair = await complete([...messages, { role: "user", content: "Your review response was invalid or incomplete. Return the complete JSON slots array with boolean verdicts and consistent issues arrays. Do not omit any requested slot." }], repairConfig);
    return validateSuiteDesignReview(parseJsonContent(repair.rawContent), input.slotIds);
  }
}

// One bounded automatic design revision. Nothing is queued until a full review passes.
async function prepareSuiteDesign(input, { build, review = reviewSuiteDesign }) {
  let feedback = [];
  let previousDesign;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const design = await build(feedback, previousDesign);
    const verdict = validateSuiteDesignReview(await review({ ...input, ...design }), input.slotIds);
    feedback = [...(design.qualityIssues || []), ...verdict.slots.flatMap((slot) => slot.issues.map((issue) => `${slot.slotId}: ${issue}`))];
    if (!feedback.length) return { ...design, designReview: { ...verdict, passed: true, repaired: attempt > 0 } };
    previousDesign = design;
  }
  throw createHttpError(422, "SUITE_DESIGN_REVIEW_FAILED", `套图设计自动修正后仍未达标，尚未提交图片生成：${feedback.join("；")}`, { issues: feedback });
}

module.exports = { validateSuiteDesignReview, reviewSuiteDesign, prepareSuiteDesign, findUnapprovedPlanCopy, findSuiteCopyRepetition, sanitizeSlotPlanCopy };
