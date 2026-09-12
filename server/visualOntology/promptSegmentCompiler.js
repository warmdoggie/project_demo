const { applyConstraintBudget, isUsablePack, SECTION_KEYS } = require("./constraintBudget");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { describeSlotCopy } = require("./slotCopy");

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

const PROMPT_SEGMENT_VERSION = "prompt-segment-v1";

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
    `配色：主色 ${contract.palette.roles.primary}；辅助色 ${contract.palette.roles.secondary}；中性色 ${contract.palette.roles.neutral}；点缀色 ${contract.palette.roles.accent}；整体明度 ${contract.palette.brightness}`,
    `光线：主光 ${contract.lighting.keyLight}；补光 ${contract.lighting.fillLight}；阴影 ${contract.lighting.shadowStyle}；反差 ${contract.lighting.contrast}`,
    `材质表现：${contract.materialRendering.join("；")}`,
    `字体：${contract.typography.voice}；层级 ${contract.typography.scaleRatio}；对齐 ${contract.typography.alignment}`,
    `图形语言：${contract.graphicLanguage}`,
    `画面密度：${contract.density}`,
    `情绪基调：${contract.mood.join("、")}`
  ];
}

function productLines(productFacts) {
  if (!productFacts || typeof productFacts !== "object") return [];
  const lines = [];
  if (Array.isArray(productFacts.identityLocks) && productFacts.identityLocks.length) {
    lines.push(`必须保真的产品身份：${productFacts.identityLocks.join("、")}`);
  }
  if (Array.isArray(productFacts.facts)) {
    productFacts.facts
      .filter((fact) => fact && fact.lockLevel === "exact" && fact.value)
      .slice(0, 8)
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
function renderImagePrompt({ facts, styleEn, card, plan, contract, platformNegatives, backgroundMember, productFactLines, copy }) {
  const paragraphs = [];
  const languageName = { en: "English", zh: "Chinese" }[contract.copyLanguage] || "English";
  const unit = contract.copyLanguage === "en" ? "words" : "characters";

  const subject = [`A 1:1 square ecommerce product image for the ${String(contract.targetMarket).replace(/_/g, " ")} market.`];
  if (productFactLines.length) subject.push(productFactLines.join("; ") + ".");
  paragraphs.push(subject.join(" "));

  // The contract's own lines are already descriptive sentences, so they are reused rather than
  // re-authored: one source of truth, two renderings.
  paragraphs.push(styleEn.join(" "));
  if (backgroundMember) paragraphs.push(`Background for this frame: ${backgroundMember}.`);

  const jobs = [`What this frame has to achieve: ${card.job}.`, `Evidence it has to show: ${card.evidenceForm}.`];
  if (card.readingOrder.length) jobs.push(`Reading order: ${card.readingOrder.join(" then ")}.`);
  if (card.mustHave.length) jobs.push(`Non-negotiable: ${card.mustHave.join("; ")}.`);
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
  }
  if (craft.length) paragraphs.push(craft.join(" "));

  // The actual words, not just the space where words could go. Compiling only the text area is what
  // produced a suite of structurally correct but empty images.
  const copyLine = describeSlotCopy(copy, contract.copyLanguage);
  const copySentence = copyLine
    ? `${copyLine} Place it in ${card.textSlot.zone}, across ${card.textSlot.levels} type levels.`
    : `Set no text at all in this frame. Space would be available in ${card.textSlot.zone}, but no approved copy was produced, so the frame stays wordless rather than inventing any.`;
  // The language constraint holds either way: a wordless frame still has to stay wordless, and the
  // generator is the one most likely to add text of its own.
  paragraphs.push(`${copySentence} Every word that appears in the image must be in ${languageName}.`);

  // The suite's own negatives live on the contract; the slot contributes its own mustNot list.
  const avoid = [...card.mustNot, ...contract.negatives];
  if (avoid.length) paragraphs.push(`Do not include: ${avoid.join("; ")}.`);
  if (platformNegatives.length) paragraphs.push(`Compliance: ${platformNegatives.join("; ")}.`);

  return paragraphs.filter((paragraph) => paragraph.trim()).join("\n\n");
}

/** English rendering of the shared style, for the image prompt. */
function styleLinesEn(contract) {
  return [
    `Palette: primary ${contract.palette.roles.primary}; secondary ${contract.palette.roles.secondary}; neutral ${contract.palette.roles.neutral}; accent ${contract.palette.roles.accent}; overall brightness ${contract.palette.brightness}.`,
    `Lighting: key light ${contract.lighting.keyLight}; fill ${contract.lighting.fillLight}; shadows ${contract.lighting.shadowStyle}; contrast ${contract.lighting.contrast}.`,
    `Material rendering: ${contract.materialRendering.join("; ")}.`,
    `Typography: ${contract.typography.voice}; hierarchy ${contract.typography.scaleRatio}; alignment ${contract.typography.alignment}.`,
    `Graphic language: ${contract.graphicLanguage}.`,
    `Density: ${contract.density}.`,
    `Mood: ${contract.mood.join(", ")}.`
  ];
}

/** English rendering of the product facts that the image has to preserve. */
function productLinesEn(productFacts) {
  if (!productFacts || typeof productFacts !== "object") return [];
  const lines = [];
  if (Array.isArray(productFacts.identityLocks) && productFacts.identityLocks.length) {
    lines.push(`Preserve exactly: ${productFacts.identityLocks.join(", ")}`);
  }
  if (Array.isArray(productFacts.facts)) {
    productFacts.facts
      .filter((fact) => fact && fact.lockLevel === "exact" && fact.value)
      .slice(0, 8)
      // Fact values come from the product registry and may still be in the source language; the value is
      // passed through rather than translated, because translating a shade name would be a guess.
      .forEach((fact) => lines.push(`${fact.type || "fact"}: ${fact.value}`));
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
          `图形处理：${plan.expressions.graphicTreatment}`
        ]
        : ["（无创意提案，仅按图位义务与共享风格编译）"]
    },
    {
      id: "copy_slot",
      title: "文案位（实际要上的字）",
      lines: copy && copy.headline
        ? [
          `标题（最大字号）：${copy.headline}`,
          ...(copy.supporting.length ? [`辅助行：${copy.supporting.join(" / ")}`] : []),
          ...(copy.badge ? [`角标：${copy.badge}`] : []),
          `位置：${card.textSlot.zone}；共 ${copy.units} ${unit}，上限 ${copy.budget} ${unit}；层次 ${card.textSlot.levels} 级`
        ]
        : [`这个图位不写字。位置本可放在 ${card.textSlot.zone}，但没有生成获批文案，宁可不写也不编造。`]
    },
    {
      id: "negatives",
      title: "禁止项",
      lines: [...contract.negatives.map((item) => `禁止：${item}`), ...platformNegatives.map((item) => `平台合规：${item}`)]
    }
  ];
  // Slot-specific background member, so six images share a family but not one backdrop.
  const backgroundMember = plan.backgroundMember || null;
  if (backgroundMember) {
    segments.find((segment) => segment.id === "style").lines.push(`本张背景（家族成员）：${backgroundMember}`);
  }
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
    strength: "hard",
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
      copy: input.copy?.[card.slotId] || null,
      card,
      plan,
      contract,
      platformNegatives,
      backgroundMember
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
    plan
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
