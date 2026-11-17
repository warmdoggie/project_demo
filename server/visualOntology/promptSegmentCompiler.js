const { applyConstraintBudget, isUsablePack, SECTION_KEYS } = require("./constraintBudget");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { describeSlotCopy } = require("./slotCopy");
const { normalizeAspectRatio } = require("../providers/gptImageRequestCompiler");

/**
 * Field ids are precise but unreadable. A designer editing these prompts needs to know that
 * `D03.F016` is 画幅与方向, so the compiled text names the dimension and keeps the id for traceability.
 * The value stays the ontology token it is, because that is what the image pipeline consumes.
 */
const FIELD_NAME_BY_ID = new Map(getOntologyCatalog().fields.map((field) => [field.fieldId, field.nameZh]));

/**
 * English names for the fields that can appear in a compiled prompt.
 *
 * These belong in the ontology as a `nameEn` alongside `nameZh`; they live here only because the
 * ontology does not carry them yet and the image prompt has to be English. Add new entries when a new
 * field becomes lockable.
 */
const FIELD_NAME_EN = Object.freeze({
  "D03.F016": "frame format", "D03.F017": "first focal point", "D03.F018": "product anchor",
  "D03.F019": "product share of frame", "D03.F020": "visual balance", "D03.F021": "symmetry",
  "D03.F022": "composition grid", "D03.F023": "negative-space structure", "D03.F024": "depth layers",
  "D03.F025": "visual flow", "D03.F026": "frame density", "D04.F027": "product count",
  "D04.F029": "product arrangement", "D04.F030": "product angle", "D04.F031": "product completeness",
  "D04.F034": "support relationship", "D05.F035": "shot distance", "D05.F036": "horizontal camera angle",
  "D05.F037": "vertical camera height", "D05.F038": "camera tilt", "D05.F039": "perspective strength",
  "D05.F040": "lens character", "D05.F041": "depth of field", "D06.F042": "key light direction",
  "D06.F050": "highlight and reflection", "D08.F058": "background type", "D08.F060": "background complexity",
  "D08.F065": "subject separation", "D09.F066": "visible materials", "D09.F067": "surface finish"
});

/** Numeric axes are rendered as a phrase, never as a bare number: a generator ignores "0.45". */
const NUMERIC_PHRASE_EN = Object.freeze({
  "D03.F019": (value) => `the product occupies about ${Math.round(Number(value) * 100)}% of the canvas`
});

function fieldLabel(fieldId) {
  const name = FIELD_NAME_BY_ID.get(fieldId);
  return name ? `${name}（${fieldId}）` : String(fieldId);
}

/**
 * The readable pack keeps every source for auditability. The generator does not benefit from seeing
 * the same prohibition three times, though: repetition only makes that visual idea disproportionately
 * prominent. User wording wins when it overlaps an internal rule, so an explicit request stays intact.
 */
function uniquePromptLines(...groups) {
  const seen = new Set();
  return groups.flat().filter((item) => {
    if (typeof item !== "string" || !item.trim()) return false;
    const value = item.trim();
    const key = value.replace(/\s+/g, " ").toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((item) => item.trim());
}

/**
 * L4 — compile one slot into a prompt.
 *
 * Deterministic: no model is called here. Everything this layer needs has already been decided by
 * L0 (facts), L1 (shared style), L2 (slot obligations and measured locks) and L3 (creative proposals).
 * Compilation only arranges them.
 *
 * ## Demotion order is not conflict precedence
 *
 * These are two different questions and conflating them is how a pipeline ends up over-constrained:
 *
 * - **Conflict precedence** — when two layers state the same thing, who wins: L0 facts > L1 this-suite
 *   style > L2 statistics > L3 proposals.
 * - **Demotion order** — when there are too many hard constraints, which one do we drop first. Here a
 *   *declared obligation* outranks a *measured tendency*, and both outrank an *AI proposal*, because a
 *   statistical tendency or a creative suggestion is exactly the thing we should be willing to trade.
 *
 * Output carries both the structured pack (for the constraint consumer) and the assembled text (for the
 * person reading and for the image model).
 */

const PROMPT_SEGMENT_VERSION = "prompt-segment-v3";

/** Demotion weights, highest kept longest. See the note above: this is not conflict precedence. */
const DEMOTION_PRIORITY = Object.freeze({
  product_fact: 600,
  platform: 500,
  slot_obligation: 400,
  style: 300,
  measured_lock: 200,
  proposal: 100
});

const SEGMENT_ORDER = Object.freeze([
  "product", "style", "slot_job", "obligations", "composition", "expression", "copy_slot", "negatives"
]);

function candidate(section, sourceRef, rule) {
  return { section, sourceRef, ...rule };
}

function styleLines(contract) {
  return [
    `创意主旨：${contract.creativeIntent.thesis}`,
    `主题识别标准：${contract.creativeIntent.recognitionGoal}`,
    `配色：主色 ${contract.palette.roles.primary}；辅助色 ${contract.palette.roles.secondary}；中性色 ${contract.palette.roles.neutral}；点缀色 ${contract.palette.roles.accent}；整体明度 ${contract.palette.brightness}`,
    `光线：主光 ${contract.lighting.keyLight}；补光 ${contract.lighting.fillLight}；阴影 ${contract.lighting.shadowStyle}；反差 ${contract.lighting.contrast}`,
    `材质表现：${contract.materialRendering.join("；")}`,
    `字体：${contract.typography.voice}；层级 ${contract.typography.scaleRatio}；对齐 ${contract.typography.alignment}`,
    `图形语言：${contract.graphicLanguage}`,
    `画面密度：${contract.density}`,
    `情绪基调：${contract.mood.join("、")}`
  ];
}

/**
 * The line that makes the attached photo authoritative.
 *
 * Without it the compiler passed the product photo to the image model and never mentioned it: on the
 * 2026-09-14 run the reference went out as `image_urls` while the prompt's entire product-identity
 * block was 258 characters of *names* (`brand_name, packaging_text, volume_marking`) against 5,262
 * characters of style, composition and copy. The model redrew the product, which is the predictable
 * result of asking for a product picture and describing everything except the product.
 *
 * Every reference implementation this project has looked at states this explicitly — MxPage ("Image 1
 * is the exact product reference and must remain visually identical"), 1click ("The uploaded main
 * product image is the source of truth for product identity"), and the suite design note. This compiler
 * was the one that did not.
 *
 * It is written as an authority claim rather than a preservation list on purpose: `identityLocks` names
 * which *facts* are frozen, and that reads as a checklist of tokens. What was missing is the statement
 * that the pixels of the attached photo outrank the model's idea of what the product looks like.
 */
const REFERENCE_AUTHORITY_EN = "The attached product photo is the single source of truth for the product's own appearance — its shape and proportions, its cap and applicator, its label and printed details, its own colours, and its finish. Reproduce the product exactly as photographed; do not redesign, recolour, restyle or substitute it";
const REFERENCE_AUTHORITY_ZH = "附上的产品照是该产品外观的唯一真值源——形状与比例、盖子与涂抹头、标签与印刷细节、它自己的颜色、以及表面质感。必须原样还原照片里的产品，不得重新设计、重新上色、改换造型或替换成相似的东西";

/**
 * How many exact facts reach the prompt.
 *
 * Was 8, raised because the identity block now also carries the product's measured colours: a profile
 * contributes one fact, and at 8 an existing fact would have been dropped silently — the same class of
 * quiet loss as the `target` facts that never rendered at all.
 */
const MAX_PROMPT_FACTS = 12;

/**
 * Elements that have to be **visible in the frame**, as opposed to facts that must be preserved if present.
 *
 * `identityLocks` means "when this appears, reproduce it faithfully" — it is a preservation rule, and on
 * every run so far the brand wordmark simply never appeared, so there was nothing to preserve. Gelly
 * decided on 2026-09-12 that the brand name has to be on the image ("要，图上要出品牌名 heci BEAUTY"),
 * the test case records that decision, and no layer ever consumed it: nothing in this repository had a
 * concept of "must appear". An image that cannot be told apart from an unbranded one is not just missing
 * decoration — it is the difference between a listing and a picture.
 *
 * The list is data, supplied by L0, so what must appear is decided with the product rather than guessed
 * by the compiler. Text is still rendered by the image model here; when the programmatic text layer
 * lands, a wordmark is one of the first things that should move onto it, because a model that renders
 * "heci BEAUTY" is one bad generation away from rendering "Leci BEAUTY".
 */
function productLines(productFacts) {
  if (!productFacts || typeof productFacts !== "object") return [];
  const lines = [REFERENCE_AUTHORITY_ZH];
  lines.push("产品及包装上的原有印刷、品牌标识、产品名称和文字必须按产品图完整保留，不得擦除、遮盖、替换或翻译；品牌和品名开关仅控制画面额外添加的文字");
  if (productFacts.showBrand === false) lines.push("不额外添加产品之外的品牌名、Logo 或品牌标识；产品及包装上已有的品牌印刷保持不变");
  if (productFacts.showProductName === false) lines.push("不额外添加产品之外的产品名称或品名标题；产品及包装上已有的品名印刷保持不变，卖点与规格可继续展示");
  const mustAppear = (Array.isArray(productFacts.mustAppear) ? productFacts.mustAppear : [])
    .filter((item) => typeof item === "string" && item.trim());
  if (mustAppear.length) lines.push(`画面上必须可见：${mustAppear.join("；")}`);
  if (Array.isArray(productFacts.identityLocks) && productFacts.identityLocks.length) {
    lines.push(`必须保真的产品身份：${productFacts.identityLocks.join("、")}`);
  }
  if (Array.isArray(productFacts.facts)) {
    productFacts.facts
      .filter((fact) => fact && fact.lockLevel === "exact" && fact.value)
      .slice(0, MAX_PROMPT_FACTS)
      .forEach((fact) => lines.push(`${fact.type || "事实"}：${fact.value}`));
  }
  if (productFacts.description) lines.push(String(productFacts.description));
  return lines;
}

function describeRule(rule) {
  const value = Array.isArray(rule.value) ? rule.value.join("–") : String(rule.value);
  return `${fieldLabel(rule.fieldId)} = ${value}`;
}

/**
 * Render the same decisions as prose for the image model.
 *
 * The structured text is built for a person: it has section headers and per-field bookkeeping so a
 * designer can see and edit each decision. An image model wants none of that — a literal "【产品事实】"
 * is at best ignored and at worst drawn into the picture. So the same decisions get a second rendering:
 * flowing description, no headers, no field ids.
 *
 * Ontology values stay as their tokens (`square`, `softbox_left`, `product_focus`). They are standard
 * photographic vocabulary and the generator knows them; the catalogue has no Chinese label for enum
 * values yet, and inventing one here would be a guess.
 */
function renderImagePrompt({ facts, styleEn, card, plan, contract, platformNegatives, userNegatives = [], productFactLines, copy, aspectRatio = "1:1", suiteSlotIds = [], usageEvidence, showBrand = true }) {
  const paragraphs = [];
  const languageName = { en: "English", zh: "Chinese" }[contract.copyLanguage] || "English";
  const unit = contract.copyLanguage === "en" ? "words" : "characters";

  const ratio = normalizeAspectRatio(aspectRatio);
  const [width, height] = ratio.split(":").map(Number);
  const format = ratio === "auto" ? "an aspect ratio that best fits the composition" : `${ratio} ${width === height ? "square" : width < height ? "portrait" : "landscape"}`;
  const subject = [`An ecommerce product image in ${format} format for the ${String(contract.targetMarket).replace(/_/g, " ")} market.`];
  if (productFactLines.length) subject.push(productFactLines.join("; ") + ".");
  paragraphs.push(subject.join(" "));

  const userStyleBrief = String(contract.userStyleBrief || "").trim();

  // The contract's own lines are already descriptive sentences, so they are reused rather than
  // re-authored: one source of truth, two renderings.
  paragraphs.push(styleEn.join(" "));
  paragraphs.push("Apply the scene palette and thematic styling only to the environment and graphics; preserve the product's own colours, reflectance, shape and printed details from its identity photos. Keep the product sharply legible with believable contact shadows. Use a coherent alignment grid, generous separation between copy and product, readable contrast and clear hierarchy at mobile thumbnail size. Decoration must never obscure product evidence or text.");

  const jobs = [`What this frame has to achieve: ${card.job}.`, `Evidence it has to show: ${card.evidenceForm}.`];
  if (card.readingOrder.length) jobs.push(`Reading order: ${card.readingOrder.join(" then ")}.`);
  // A slot card fixes the evidence the frame needs to communicate, not the method used to stage it.
  // Calling these items "Non-negotiable" turned every useful intent into a compositional wall and made
  // otherwise different suites converge on the same literal answer.
  if (card.mustHave.length) jobs.push(`Key elements to make clear: ${card.mustHave.join("; ")}.`);
  if (card.slotId === "core_selling_point" && suiteSlotIds.includes("product_detail")) {
    jobs.push("This suite also has a separate product-detail frame, so this core benefit frame must show the approved practical function on its real application target as the dominant evidence. Do not use isolated component macros, circular component insets, boxed detail panels or leader-line part callouts here. A single unobstructed close crop of the real application target is allowed; it is not a component detail inset. Keep one clear application/result scene with the tool identified at realistic scale; this shared evidence may support several approved benefit groups without repeating the product. The separate product-detail frame owns close-up construction views.");
  }
  if (showBrand) {
    if (card.productRequired === false) jobs.push("If the product is deliberately absent, still place any required brand wordmark as a separate graphic mark in a clear margin; the mark does not require adding the product or packaging to this frame.");
    jobs.push("When the packaging is absent, cropped or too small for its brand to read, place any required brand wordmark as a separate graphic mark in a clear margin. A tool-only detail or action demonstration does not require the full tube merely to carry the brand.");
  }
  paragraphs.push(jobs.join(" "));

  const craft = [];
  if (plan.locked.length) {
    // The measured locks are the suite's evidence-backed treatment, so they are stated as such.
    // The wording states what is actually known and nothing more. It used to say "measured from the
    // brand's own images", which was an assertion the compiler cannot make: the eighteen values in that
    // hero prompt came from four images with no relation to the product, and the prompt said otherwise.
    const sampleCount = Array.isArray(card.templateSamples) ? card.templateSamples.length : 0;
    const provenance = sampleCount
      ? `drawn from ${sampleCount} earlier image${sampleCount === 1 ? "" : "s"}`
      : "inherited from the slot template";
    craft.push(`Fixed across this suite, ${provenance} — ${plan.locked.map((rule) => describeAxisEn(rule.fieldId, rule.value)).join("; ")}.`);
  }
  if (plan.variations.length) {
    craft.push(`For this frame — ${plan.variations.map((entry) => describeAxisEn(entry.fieldId, entry.value)).join("; ")}.`);
  }
  if (plan.expressions) {
    craft.push(`Layout: ${plan.expressions.layoutGrammar}.`);
    craft.push(`Where the product sits: ${plan.expressions.productPlacement}.`);
    craft.push(`How the product is supported: ${plan.expressions.productBase}.`);
    if (plan.expressions.props.length) craft.push(`Props: ${plan.expressions.props.join(", ")}.`);
    craft.push(`Graphics: ${plan.expressions.graphicTreatment}.`);
    craft.push(`Theme treatment for this frame: ${plan.expressions.themeExpression}.`);
  }
  if (craft.length) paragraphs.push(craft.join(" "));

  // The actual words, not just the space where words could go. Compiling only the text area is what
  // produced a suite of structurally correct but empty images.
  const copyLine = describeSlotCopy(copy, contract.copyLanguage);
  const copySentence = copyLine
    ? `${copyLine} Place it in ${card.textSlot.zone}, across ${card.textSlot.levels} type levels.`
    : `Set no added text in this frame. No approved overlay copy was produced for ${card.textSlot.zone}; preserve the product's existing printed text rather than inventing new copy.`;
  paragraphs.push(`${copySentence} Added overlay copy must be in ${languageName}; existing product and packaging print retains its original wording and language.`);

  // The suite's own negatives live on the contract; the slot contributes its own mustNot list.
  const mirrorRequestSource = `${userStyleBrief} ${userNegatives.join(" ")}`;
  const explicitlyRequestsMirror = [...mirrorRequestSource.matchAll(/(?:加入|添加|带上|摆放|展示|使用).{0,8}(?:化妆镜|镜子)|(?:add|include|show|place|use).{0,24}(?:makeup\s+)?mirror/gi)]
    .some((match) => !/(?:不要|不加|禁止|别|avoid|without|no\s*)\s*$/i.test(mirrorRequestSource.slice(Math.max(0, match.index - 12), match.index)));
  const defaultPropBoundary = explicitlyRequestsMirror ? [] : ["unrequested makeup mirrors, vanity fixtures, cosmetic trays, decorative props, countertops and unrelated scenery"];
  const avoid = uniquePromptLines(userNegatives, card.mustNot, contract.negatives, defaultPropBoundary);
  if (avoid.length) paragraphs.push(`Do not include: ${avoid.join("; ")}.`);
  if (platformNegatives.length) paragraphs.push(`Compliance: ${platformNegatives.join("; ")}.`);
  if (userStyleBrief) {
    paragraphs.push(`Highest-priority visual specification: follow the user's style brief exactly within the product-identity and factual-compliance boundaries above. If any generated style, background, typography, prop, graphic or slot suggestion conflicts with the brief, discard the conflicting suggestion. A named theme needs visible, recognisable theme cues, not just a matching palette; keep those cues in the scene or graphics without changing the product. This brief is direction, not additional on-image copy. User style brief: ${userStyleBrief}`);
  }

  if (usageEvidence?.policy) paragraphs.push(`Product fidelity and usage evidence boundary (overrides creative directions): ${usageEvidence.policy}`);
  return paragraphs.filter((paragraph) => paragraph.trim()).join("\n\n");
}

/** English rendering of the shared style, for the image prompt. */
function styleLinesEn(contract) {
  return [
    `Creative intent: ${contract.creativeIntent.thesis}`,
    `Theme recognition goal: ${contract.creativeIntent.recognitionGoal}`,
    `Background family guidance: ${contract.backgroundFamily.description}. Keep the slot-specific scene consistent with this family unless the user's brief specifies otherwise.`,
    `Palette: primary ${contract.palette.roles.primary}; secondary ${contract.palette.roles.secondary}; neutral ${contract.palette.roles.neutral}; accent ${contract.palette.roles.accent}; overall brightness ${contract.palette.brightness}.`,
    `Lighting: key light ${contract.lighting.keyLight}; fill ${contract.lighting.fillLight}; shadows ${contract.lighting.shadowStyle}; contrast ${contract.lighting.contrast}.`,
    `Material rendering: ${contract.materialRendering.join("; ")}.`,
    `Typography: ${contract.typography.voice}; hierarchy ${contract.typography.scaleRatio}; alignment ${contract.typography.alignment}.`,
    `Density: ${contract.density}.`,
    `Mood: ${contract.mood.join(", ")}.`,
    ...(contract.backgroundFamily?.members?.length && contract.backgroundFamily.members.every((member) => /#FFFFFF/i.test(member))
      ? ["BACKGROUND LOCK: uniform solid pure #FFFFFF from edge to edge across the full frame and every slot. No background gradient, off-white cast, colored background panel, visible horizon, reflective counter or textured tabletop. Foreground product evidence, requested models, approved copy, typography/diagram graphics and thematic graphics are permitted over the white field, with natural contact shadows. Do not turn thematic graphics into background tint, texture or a wallpaper pattern."]
      : [])
  ];
}

/**
 * Render the verified dimension value for an English image-model prompt without changing L0 itself.
 * The source fact stays verbatim for audit; only the generator-facing representation changes.
 */
function dimensionValueEn(value) {
  return String(value)
    .trim()
    .replace(/(?:\s*[\/,，;；]\s*|\s+)(?:高度|高)\s*(?=\d)/g, "; height ")
    .replace(/^(?:高度|高)\s*(?=\d)/, "height ");
}

/** English rendering of the product facts that the image has to preserve. */
function productLinesEn(productFacts) {
  if (!productFacts || typeof productFacts !== "object") return [];
  const lines = [REFERENCE_AUTHORITY_EN];
  lines.push("Preserve all existing product and packaging print exactly as photographed, including brand names, logos, product names and labels. Never erase, cover, replace or translate that print. Name visibility choices control added overlay copy only");
  if (productFacts.showBrand === false) lines.push("Do not add extra brand names, logos or wordmarks outside the product as standalone graphics or overlay copy. Preserve the brand print already present on the product and packaging unchanged");
  if (productFacts.showProductName === false) lines.push("Do not add an extra product name outside the product as a headline or overlay copy. Preserve the product-name print already present on the product and packaging unchanged; approved selling points and specifications may still appear");
  if (productFacts.productName) lines.push(`Product: ${productFacts.productName}`);
  const productCount = productFacts.productImageCount;
  const styleCount = productFacts.styleReferenceImageCount;
  if (Number.isInteger(productCount) && productCount > 0) {
    lines.push(`Reference images 1-${productCount} are product identity images of the supplied product, not a request to show ${productCount} products`);
    if (Number.isInteger(styleCount) && styleCount > 0) {
      if (productFacts.usageEvidence?.allowSteps) {
        for (let index = productCount + 1; index <= productCount + styleCount; index += 1) {
          lines.push(productFacts.usageEvidence.referenceImageNumbers.includes(index)
            ? `Reference image ${index} is user-designated step evidence only; preserve the current product's structure from identity photos`
            : `Reference image ${index} is style reference only; never copy its product, claims or operating sequence`);
        }
      } else lines.push(`Reference image ${productCount + 1}${styleCount > 1 ? ` through ${productCount + styleCount}` : ""} is style reference only; do not copy its product, logo or claims`);
    }
  }
  lines.push("Product identity images define the product. Style reference images may influence art direction only and must never replace, redesign or alter the product.");
  lines.push("Reference image roles follow upload order: product identity images are uploaded first, and style reference images follow them. Never use a style reference to redefine the product.");
  const mustAppear = (Array.isArray(productFacts.mustAppear) ? productFacts.mustAppear : [])
    .filter((item) => typeof item === "string" && item.trim());
  if (mustAppear.length) lines.push(`Must be visible in the frame: ${mustAppear.join("; ")}`);
  if (Array.isArray(productFacts.identityLocks) && productFacts.identityLocks.length) {
    lines.push(`Preserve exactly: ${productFacts.identityLocks.join(", ")}`);
  }
  if (Array.isArray(productFacts.facts)) {
    productFacts.facts
      .filter((fact) => fact && fact.lockLevel === "exact" && fact.value)
      .slice(0, MAX_PROMPT_FACTS)
      // Fact values come from the product registry and may still be in the source language; the value is
      // passed through rather than translated, because translating a shade name would be a guess.
      .forEach((fact) => {
        const value = fact.type === "dimensions" ? dimensionValueEn(fact.value) : fact.value;
        lines.push(`${fact.type || "fact"}: ${value}`);
        if (["dimensions", "volume", "capacity", "mass"].includes(fact.type)) {
          const capacityOnly = /^\d+(?:\.\d+)?\s*(?:ml|l|毫升|升|fl\.?\s*oz)$/i.test(String(value).trim());
          const massOnly = /^\d+(?:\.\d+)?\s*(?:g|kg|oz|lb|克|千克)$/i.test(String(value).trim());
          if (capacityOnly || massOnly) lines.push(`This specification is ${capacityOnly ? "capacity" : "mass"}, not physical length. Show it as a capacity or weight label only. No height or width measurement arrows, rulers or scale bars are supported by this fact; do not infer physical dimensions from it`);
        }
      });
  }
  if (productFacts.description) lines.push(String(productFacts.description));
  return lines;
}

/**
 * The image prompt names a dimension but never an id: `D03.F016` means nothing to an image model, while
 * 画幅与方向 is at least readable. The structured text keeps both for traceability.
 */
function stripPrefix(fieldId) {
  const name = FIELD_NAME_BY_ID.get(fieldId);
  return name || String(fieldId);
}

function axisLabelEn(fieldId) {
  return FIELD_NAME_EN[fieldId] || String(fieldId);
}

/** Prefer a phrase over a bare token when the axis is a number. */
function describeAxisEn(fieldId, value, language) {
  const phrase = NUMERIC_PHRASE_EN[fieldId];
  if (typeof value === "number" && phrase) return phrase(value);
  return `${axisLabelEn(fieldId)}: ${value}`;
}

/**
 * Compile one slot.
 *
 * @param {object} input.card             L2 role card for this slot type
 * @param {object} input.plan             L3 creative plan for this slot instance
 * @param {object} input.contract         L1 suite style contract
 * @param {object} [input.productFacts]   L0 facts: `{identityLocks[], facts[], description}`
 * @param {Array}  [input.platformNegatives] compliance floor, injected by code
 */
function compileSlotPrompt(input = {}) {
  const { card, plan, contract } = input;
  if (!card || !plan || !contract) {
    throw Object.assign(new Error("编译需要图位卡、创意计划与风格契约"), { code: "PROMPT_COMPILE_INPUT_INVALID" });
  }
  const platformNegatives = Array.isArray(input.platformNegatives) ? input.platformNegatives : [];
  const userNegatives = Array.isArray(input.userNegatives) ? input.userNegatives : [];
  const facts = productLines(input.productFacts);
  const style = styleLines(contract);
  // The words for this frame, keyed by slot id. Absent means the copy layer did not run or had nothing
  // approved — the frame then says so explicitly rather than inventing words.
  const copy = input.copy && typeof input.copy === "object" ? input.copy[card.slotId] || null : null;
  const unit = contract.copyLanguage === "en" ? "words" : "characters";
  const warnings = [];
  if (plan.degraded) {
    warnings.push({ code: "PROMPT_SLOT_DEGRADED", slotId: card.slotId, message: `${card.slotId} 使用兜底路径编译，缺少创意提案` });
  }

  // ---- segments: what a person reads, and what the image model receives ----
  const segments = [
    { id: "product", title: "产品事实", lines: facts },
    // A copy, not the array itself: the background member line is appended to the segment below, and
    // the image-prompt rendering must not inherit that push.
    { id: "style", title: "共享风格（这套图六张一致）", lines: [...style] },
    {
      id: "slot_job",
      title: `这张图的使命（${card.slotId}）`,
      lines: [`任务：${card.job}`, `证据形态：${card.evidenceForm}`, `读序：${card.readingOrder.join(" → ")}`]
    },
    {
      id: "obligations",
      title: "必须与不许",
      lines: [
        ...card.mustHave.map((item) => `必须：${item}`),
        ...card.mustNot.map((item) => `禁止：${item}`)
      ]
    },
    {
      id: "composition",
      title: "构图与手法",
      lines: [
        ...(plan.locked.length ? ["这套图固定（来自美工成图统计）：", ...plan.locked.map((rule) => `  ${describeRule(rule)}`)] : []),
        ...(plan.variations.length ? ["本张在这些维度上取：", ...plan.variations.map((entry) => `  ${fieldLabel(entry.fieldId)} = ${entry.value}`)] : []),
        ...(plan.locked.length || plan.variations.length ? [] : ["（该图位尚无实测锁定项，构图完全由下方自由表达决定）"])
      ]
    },
    {
      id: "expression",
      title: "自由表达",
      lines: plan.expressions
        ? [
          `版式：${plan.expressions.layoutGrammar}`,
          `产品在画面里的位置：${plan.expressions.productPlacement}`,
          `产品承托：${plan.expressions.productBase}`,
          ...(plan.expressions.props.length ? [`道具：${plan.expressions.props.join("、")}`] : []),
          `图形处理：${plan.expressions.graphicTreatment}`,
          `主题表达：${plan.expressions.themeExpression}`
        ]
        : ["（无创意提案，仅按图位义务与共享风格编译）"]
    },
    {
      id: "copy_slot",
      title: "文案位（实际要上的字）",
      lines: copy && copy.headline
        ? [
          `标题（最大字号）：${copy.headline}`,
          ...(copy.supporting.length ? [`辅助行：${copy.supporting.join("；")}`] : []),
          ...(copy.sellingPoints?.length ? [
            "卖点版式：每条独立成组，配一个小型匹配线性图标、粗体短概括、较小字号的细体简短阐释；统一对齐并保持组间距，不加编号、不合并、不增加文案。",
            ...copy.sellingPoints.map((point) => `卖点组：图标（仅视觉线索）${point.icon}；粗体概括“${point.title}”；细体阐释“${point.explanation}”`)
          ] : []),
          ...(copy.badge ? [`角标：${copy.badge}`] : []),
          `位置：${card.textSlot.zone}；共 ${copy.units} ${unit}，上限 ${copy.budget} ${unit}；层次 ${card.textSlot.levels} 级`
        ]
        : [`这个图位不写字。位置本可放在 ${card.textSlot.zone}，但没有生成获批文案，宁可不写也不编造。`]
    },
    {
      id: "negatives",
      title: "禁止项",
      lines: [
        ...userNegatives.map((item) => `用户禁止：${item}`),
        ...contract.negatives.map((item) => `禁止：${item}`),
        ...platformNegatives.map((item) => `平台合规：${item}`)
      ]
    }
  ];
  segments.forEach((segment) => { segment.lines = segment.lines.filter((line) => typeof line === "string" && line.trim()); });
  const text = segments
    .filter((segment) => segment.lines.length)
    .map((segment) => `【${segment.title}】\n${segment.lines.map((line) => `· ${line}`).join("\n")}`)
    .join("\n\n");

  // ---- structured pack: same shape the existing constraint consumer reads ----
  const pack = Object.fromEntries(SECTION_KEYS.map((section) => [section, []]));
  facts.forEach((line, index) => pack.identityLocks.push(candidate("identityLocks", `l0:${index}`, {
    code: `product_fact_${index + 1}`,
    text: line,
    strength: "hard",
    priority: DEMOTION_PRIORITY.product_fact,
    sourceRef: "l0:product_facts",
    fieldId: null
  })));
  card.mustHave.forEach((item, index) => pack.requiredVisuals.push(candidate("requiredVisuals", `l2:${card.slotId}:mustHave:${index}`, {
    code: `slot_must_${card.slotId}_${index + 1}`,
    text: item,
    // L2 fixes the commercial purpose and required evidence, while L3 remains free to decide its
    // visual execution. Product identity, platform compliance and explicit prohibitions are the
    // hard boundaries; a slot obligation is a target within them.
    strength: "target",
    priority: DEMOTION_PRIORITY.slot_obligation,
    sourceRef: `slot:${card.slotId}`,
    fieldId: null
  })));
  plan.locked.forEach((rule, index) => pack.compositionTargets.push(candidate("compositionTargets", `l2:${rule.fieldId}`, {
    code: `measured_lock_${index + 1}`,
    text: describeRule(rule),
    // A measured tendency is the kind of thing we should be willing to trade, so it starts at target
    // rather than hard — the budget then has something to work with instead of a wall of musts.
    strength: "target",
    priority: DEMOTION_PRIORITY.measured_lock,
    sourceRef: `template:${card.slotId}`,
    fieldId: rule.fieldId,
    operator: rule.operator,
    value: rule.value
  })));
  plan.variations.forEach((entry, index) => pack.compositionTargets.push(candidate("compositionTargets", `l3:${entry.fieldId}`, {
    code: `creative_${card.slotId}_${index + 1}`,
    text: `本张取：${describeRule(entry)}`,
    strength: "target",
    priority: DEMOTION_PRIORITY.proposal,
    sourceRef: `plan:${card.slotId}`,
    fieldId: entry.fieldId,
    operator: "equals",
    value: entry.value
  })));
  style.forEach((line, index) => pack.styleDirections.push(candidate("styleDirections", `l1:${index}`, {
    code: `style_${index + 1}`,
    text: line,
    strength: "direction",
    priority: DEMOTION_PRIORITY.style,
    sourceRef: "l1:style_contract",
    fieldId: null
  })));
  pack.copyRules.push(candidate("copyRules", `l2:${card.slotId}:text`, {
    code: `copy_slot_${card.slotId}`,
    text: `文案区 ${card.textSlot.zone}，最多 ${card.textSlot.maxWords} 字，${card.textSlot.levels} 级层次`,
    strength: "copy",
    priority: DEMOTION_PRIORITY.slot_obligation,
    sourceRef: `slot:${card.slotId}`,
    fieldId: null
  }));
  contract.negatives.forEach((item, index) => pack.negativeConstraints.push(candidate("negativeConstraints", `l1:negatives:${index}`, {
    code: `style_negative_${index + 1}`,
    text: item,
    strength: "negative",
    priority: DEMOTION_PRIORITY.style,
    sourceRef: "l1:style_contract",
    fieldId: null
  })));
  userNegatives.forEach((item, index) => pack.negativeConstraints.push(candidate("negativeConstraints", `user:forbid:${index}`, {
    code: `user_forbid_${index + 1}`,
    text: item,
    strength: "negative",
    priority: DEMOTION_PRIORITY.slot_obligation,
    sourceRef: "user:forbid",
    fieldId: null
  })));
  card.mustNot.forEach((item, index) => pack.negativeConstraints.push(candidate("negativeConstraints", `l2:${card.slotId}:mustNot:${index}`, {
    code: `slot_must_not_${card.slotId}_${index + 1}`,
    text: item,
    strength: "negative",
    priority: DEMOTION_PRIORITY.slot_obligation,
    sourceRef: `slot:${card.slotId}`,
    fieldId: null
  })));
  platformNegatives.forEach((item, index) => pack.negativeConstraints.push(candidate("negativeConstraints", `l0:platform:${index}`, {
    code: `platform_negative_${index + 1}`,
    text: item,
    strength: "negative",
    priority: DEMOTION_PRIORITY.platform,
    sourceRef: "l0:platform_compliance",
    fieldId: null
  })));
  // Bidirectional verification: "must look alike" and "must not look alike" are both obligations.
  pack.evaluationRules.push(candidate("evaluationRules", `l5:${card.slotId}:identity`, {
    code: `evaluate_identity_preserved_${card.slotId}`,
    text: "核验产品身份与色彩未被改变",
    strength: "evaluation",
    priority: DEMOTION_PRIORITY.product_fact,
    sourceRef: `slot:${card.slotId}`,
    fieldId: null
  }));
  pack.evaluationRules.push(candidate("evaluationRules", `l5:${card.slotId}:job`, {
    code: `evaluate_slot_job_${card.slotId}`,
    text: `核验这张图达成了它的使命：${card.job}`,
    strength: "evaluation",
    priority: DEMOTION_PRIORITY.slot_obligation,
    sourceRef: `slot:${card.slotId}`,
    fieldId: null
  }));

  const budget = applyConstraintBudget(pack);
  warnings.push(...budget.warnings.map((warning) => ({ ...warning, slotId: card.slotId })));
  if (!isUsablePack(budget.pack)) {
    // Reported, never thrown: this layer never blocks a generation.
    warnings.push({ code: "PROMPT_PACK_UNUSABLE", slotId: card.slotId, message: "约束包结构异常，已回退到未预算版本" });
  }

  return {
    slotId: card.slotId,
    slotInstanceId: plan.slotInstanceId || null,
    version: PROMPT_SEGMENT_VERSION,
    segments,
    // Two renderings of one decision set: `text` for the person who reads and edits it, `imagePrompt`
    // for the generator, which must not receive section headers or field ids.
    text,
    imagePrompt: renderImagePrompt({
      facts,
      styleEn: styleLinesEn(contract),
      productFactLines: productLinesEn(input.productFacts),
      usageEvidence: input.productFacts?.usageEvidence,
      showBrand: input.productFacts?.showBrand !== false,
      copy: input.copy?.[card.slotId] || null,
      card,
      plan,
      contract,
      platformNegatives,
      userNegatives,
      aspectRatio: input.aspectRatio,
      suiteSlotIds: input.suiteSlotIds || []
    }),
    pack: isUsablePack(budget.pack) ? budget.pack : pack,
    budget: {
      discretionaryHardCount: budget.discretionaryHardCount,
      protectedHardCount: budget.protectedHardCount,
      demotedCount: budget.demotedCount,
      protectedOverBudget: budget.protectedOverBudget
    },
    warnings
  };
}

/** Compile the whole suite. Every slot always yields a prompt. */
function compileSuitePrompts(input = {}) {
  const { cards, plans, contract } = input;
  if (!cards || !Array.isArray(plans) || !contract) {
    throw Object.assign(new Error("编译整套提示词需要图位卡、创意计划列表与风格契约"), { code: "PROMPT_COMPILE_INPUT_INVALID" });
  }
  const prompts = plans.map((plan) => compileSlotPrompt({
    ...input,
    card: cards[plan.slotId],
    plan,
    suiteSlotIds: plans.map((entry) => entry.slotId)
  }));
  return {
    prompts,
    warnings: prompts.flatMap((prompt) => prompt.warnings),
    version: PROMPT_SEGMENT_VERSION
  };
}

module.exports = {
  DEMOTION_PRIORITY,
  PROMPT_SEGMENT_VERSION,
  SEGMENT_ORDER,
  compileSlotPrompt,
  compileSuitePrompts,
  describeRule,
  productLinesEn,
  renderImagePrompt,
  styleLinesEn,
  fieldLabel,
  styleLines
};
