const { styleLines } = require("./promptSegmentCompiler");
const { cardSemanticFingerprint } = require("./slotRoleCards");

/**
 * L5 — the suite consistency gate.
 *
 * The previous pipeline only constrained one direction: it forbade things. Nothing ever checked that
 * the six images actually came out looking like one suite, so "these six belong together" was an
 * intention rather than a requirement.
 *
 * This gate checks both directions and is deliberate about the difference:
 *
 * - **must_resemble** — the shared ground really is shared. Every prompt carries the whole style
 *   contract, the product identity, and the platform compliance floor; and the suite has exactly one
 *   background *family*.
 * - **must_differ** — the six slots really do differ, and differ in the ways that matter: distinct
 *   jobs, distinct rationales, distinct layout grammar, distinct graphic treatments, no two adjacent slots on the same backdrop,
 *   and, for legacy plans that do carry them, no two slots resolving a shared variation axis to the
 *   same value.
 *
 * ## It reports, it never blocks
 *
 * Verification is advisory by contract: it returns findings, it never throws and never withholds a
 * suite. A suite that fails a check is a suite someone should look at, not a request that should die.
 * The caller decides what to do with `passed`.
 *
 * ## What it cannot see
 *
 * This is structural verification, not visual. It cannot tell whether a *generated image* looks like
 * the prompt, because it never sees an image. Checking the rendered result needs a vision pass and
 * belongs after generation; what lives here is everything that can be settled from the compiled
 * decisions alone.
 */

const SUITE_GATE_VERSION = "suite-consistency-gate-v1";

const SEVERITY = Object.freeze({ CRITICAL: "critical", MAJOR: "major", MINOR: "minor" });

function normalize(text) {
  return String(text || "").replace(/\s+/g, "").trim();
}

function check(code, kind, severity, target, status, detail) {
  return { code, kind, severity, target, status, detail: String(detail || "") };
}

/**
 * Duplicated values across slots, with the slots that collided.
 * `not_applicable` when fewer than two slots carry the axis at all — an axis nobody varies on cannot
 * be said to differ or to repeat.
 */
function duplicationReport(entries) {
  const groups = new Map();
  entries.forEach(({ slotId, value }) => {
    const key = normalize(value);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(slotId);
  });
  return [...groups.entries()].filter(([, slots]) => slots.length > 1).map(([value, slots]) => ({ value, slots }));
}

function failedReport(code, message) {
  return {
    version: SUITE_GATE_VERSION,
    passed: false,
    score: 0,
    checks: [check(code, "must_resemble", SEVERITY.CRITICAL, "suite", "fail", message)],
    warnings: [{ code: code.toUpperCase(), message }],
    summary: { total: 1, passed: 0, failed: 1, notApplicable: 0 }
  };
}

/** A contract is only usable if the style fields the gate reads are actually there. */
function hasContractShape(contract) {
  return !!contract
    && typeof contract === "object"
    && !!contract.palette?.roles
    && !!contract.lighting
    && Array.isArray(contract.materialRendering)
    && !!contract.typography
    && Array.isArray(contract.mood)
    && !!contract.backgroundFamily
    && Array.isArray(contract.backgroundFamily.members);
}

/**
 * The gate's no-throw property is guaranteed by construction, not by making every branch defensive:
 * whatever happens inside, the caller receives a report.
 */
function verifySuiteConsistency(input = {}) {
  try {
    return runGate(input);
  } catch (error) {
    return failedReport("gate_internal_error", `校验过程异常，已降级为报告：${String(error?.message || error).slice(0, 120)}`);
  }
}

function runGate(input = {}) {
  const prompts = Array.isArray(input?.prompts) ? input.prompts : [];
  const plans = Array.isArray(input?.plans) ? input.plans : [];
  const contract = input?.contract;
  const cards = input?.cards || {};
  const platformNegatives = Array.isArray(input?.platformNegatives) ? input.platformNegatives : [];
  const checks = [];

  if (!prompts.length || !hasContractShape(contract)) {
    return failedReport("gate_input_missing", "缺少提示词或风格契约（或契约结构不完整），无法校验");
  }

  // A suite is only checkable if it is complete: every prompt must have exactly one plan and vice
  // versa. Without this a truncated suite — six prompts and one plan — would pass every other check
  // simply because the missing values are absent rather than wrong.
  const promptIds = prompts.map((prompt) => prompt?.slotId).filter(Boolean);
  const planIds = plans.map((plan) => plan?.slotId).filter(Boolean);
  const unmatchedPrompts = promptIds.filter((slotId) => !planIds.includes(slotId));
  const unmatchedPlans = plans.filter((plan) => !plan?.slotId || !promptIds.includes(plan.slotId));
  const shapeBroken = prompts.some((prompt) => !prompt?.slotId)
    || plans.some((plan) => !plan?.slotId)
    || unmatchedPrompts.length > 0
    || unmatchedPlans.length > 0;
  checks.push(check(
    "suite_shape_complete", "must_resemble", SEVERITY.CRITICAL, "suite",
    shapeBroken ? "fail" : "pass",
    shapeBroken
      ? `提示词与创意计划不配对：缺计划的图位 ${unmatchedPrompts.join("、") || "无"}；无对应提示词的计划 ${unmatchedPlans.length} 个`
      : `${prompts.length} 段提示词与 ${plans.length} 份计划一一对应`
  ));

  // ---- must_resemble: the shared ground is actually shared ----
  const styleLinesExpected = styleLines(contract);
  const missingStyle = prompts.filter((prompt) => styleLinesExpected.some((line) => !String(prompt.text || "").includes(line)));
  checks.push(check(
    "shared_style_present_in_every_prompt", "must_resemble", SEVERITY.CRITICAL, "suite",
    missingStyle.length ? "fail" : "pass",
    missingStyle.length ? `${missingStyle.map((prompt) => prompt.slotId).join("、")} 缺少共享风格描述` : `6 段都完整携带了共享风格（${styleLinesExpected.length} 条）`
  ));

  const identityPrompts = prompts.filter((prompt) => (prompt.pack?.identityLocks || []).length > 0);
  checks.push(check(
    "product_identity_locked_in_every_prompt", "must_resemble", SEVERITY.CRITICAL, "suite",
    identityPrompts.length === prompts.length ? "pass" : identityPrompts.length ? "warn" : "not_applicable",
    identityPrompts.length === prompts.length
      ? "每段都带产品身份锁"
      : identityPrompts.length ? `${prompts.length - identityPrompts.length} 段没有产品身份锁，产品一致性无保障` : "没有提供产品事实，本项不适用"
  ));

  if (platformNegatives.length) {
    const missingCompliance = prompts.filter((prompt) => platformNegatives.some((item) => !String(prompt.text || "").includes(item)));
    checks.push(check(
      "platform_compliance_in_every_prompt", "must_resemble", SEVERITY.CRITICAL, "suite",
      missingCompliance.length ? "fail" : "pass",
      missingCompliance.length ? `${missingCompliance.map((prompt) => prompt.slotId).join("、")} 缺少平台合规禁令` : `${platformNegatives.length} 条平台合规禁令已注入每一段`
    ));
  }

  const members = (contract.backgroundFamily?.members || []).map(normalize);
  const strayMembers = plans.filter((plan) => plan?.backgroundMember && !members.includes(normalize(plan.backgroundMember)));
  checks.push(check(
    "background_members_within_one_family", "must_resemble", SEVERITY.CRITICAL, "suite",
    strayMembers.length ? "fail" : "pass",
    strayMembers.length
      ? `${strayMembers.map((plan) => plan.slotId).join("、")} 的背景不在这套图的背景家族内`
      : `全部背景都出自同一家族：${contract.backgroundFamily?.description || ""}`
  ));

  // A suite-level negative can contradict a slot obligation. The live run produced "不要出现任何文字排版"
  // while every slot reserves a text area, so an actual ban on copy remains worth reporting. Merely
  // mentioning typography is not enough, though: "no timid or small-scale typography" requires stronger
  // type and is compatible with — indeed depends on — a text slot.
  const TEXT_NOUN_EN = "(?:text|typography|typeface|lettering|headline|copy)(?!\\s+(?:overlapping|covering|obscuring|over|on|across)\\s+(?:the\\s+)?(?:product|label|packaging|subject)\\b)";
  const textBanEn = [
    new RegExp(`\\b(?:no|without)\\s+(?:(?:any|all|visible|readable|rendered|on[- ]image)\\s+)*${TEXT_NOUN_EN}\\b`, "i"),
    new RegExp(`\\b(?:avoid|forbid|ban)\\s+(?:(?:any|all|visible|readable|rendered|on[- ]image)\\s+)*${TEXT_NOUN_EN}\\b`, "i"),
    new RegExp(`\\b(?:never|do\\s+not)\\s+(?:include|use|add|show|render)\\s+(?:(?:any|all|visible|readable|rendered|on[- ]image)\\s+)*${TEXT_NOUN_EN}\\b`, "i")
  ];
  const textBanZh = /(?:不要|不得|禁止)(?:出现|使用|添加|包含|展示|渲染)?(?:任何|所有|全部|可见的?)?(?:文字排版|文字|排版|字样|字体|文案|标题|刻字)(?!\s*(?:过小|太小|过细|太细|过弱|太弱|遮挡|覆盖))/;
  const textNegatives = (contract.negatives || []).filter((item) => {
    const value = String(item);
    return textBanZh.test(value) || textBanEn.some((pattern) => pattern.test(value));
  });
  const reservedTextAreas = prompts.filter((prompt) => Object.prototype.hasOwnProperty.call(prompt, "text") && /文案区|文案位/.test(String(prompt.text)));
  checks.push(check(
    "negatives_allow_text_slots", "must_resemble", SEVERITY.MAJOR, "suite",
    textNegatives.length && reservedTextAreas.length ? "fail" : "pass",
    textNegatives.length && reservedTextAreas.length
      ? `风格契约的禁令与文案位义务冲突：${textNegatives.join("；")}——但每张图都留了文案区，两者不可能同时满足`
      : "禁令没有和文案位义务打架"
  ));

  // A suite-level negative can contradict a slot's obligation — the same class of bug as the text
  // contradiction below, and the second time it has appeared. A before/after slot needs lips or skin in
  // frame, so a suite that bans faces or hands makes that slot impossible; nothing in the schema notices,
  // because each half is individually valid.
  //
  // The subject list is deliberately short. It covers the parts a product demo plausibly needs to show.
  // `person`, `model`, `skin` and `product_in_hand` are here because a suite slot can legitimately require
  // a human holding the product, and a blanket "no hands" ban then makes that slot impossible.
  const SUBJECT_TERMS = ["lips", "mouth", "nose", "skin", "face", "hand", "hands", "finger", "eye", "eyes", "cheek", "brow", "chin", "wrist", "arm", "nail", "nails", "leg", "knee", "shoulder", "hair", "head", "body", "person", "model"];
  // A ban on a part bans the things that are part of it — and a ban on a part also removes whatever that
  // part belongs to. Both directions are required and only the first was implemented: `blockers` listed a
  // term plus its *parents*, so a suite requiring a "half-face" while banning "lips" matched nothing,
  // because `lips` is a *child* of `face`, not a parent of it.
  //
  // Not hypothetical. On the 2026-09-14 run the contract said "no hands or lips visible" while the
  // comparison card requires "the skin fills most of the frame — a local crop or a half-face", and this
  // check returned pass. The generated comparison image then had to satisfy both.
  const SUBJECT_CONTAINS = {
    head: ["face", "hair", "lips", "mouth", "nose", "eye", "eyes", "cheek", "brow", "chin"],
    face: ["lips", "mouth", "nose", "eye", "eyes", "cheek", "brow", "chin"],
    mouth: ["lips"],
    body: ["arm", "wrist", "shoulder", "hand", "hands", "finger", "leg", "knee", "nail", "nails"],
    arm: ["wrist", "hand", "hands", "finger", "nail", "nails"]
  };
  const NEGATION = /(?:\bno\b|\bwithout\b|\bavoid\b|\bnever\b|不得|不要|禁止)/i;
  // A term matches its own plural too: the ban said "faces" while the requirement said "lips", and a
  // strict word boundary rejected "faces" for the term "face" — which is exactly the case this check
  // exists to catch.
  const matchesTerm = (term, value) => new RegExp(`\\b${term}s?\\b`, "i").test(value);
  const requiredSubjects = new Set();
  Object.values(cards).forEach((card) => {
    (card?.mustHave || []).forEach((item) => {
      SUBJECT_TERMS.forEach((term) => {
        if (matchesTerm(term, String(item))) requiredSubjects.add(term);
      });
    });
  });
  const blockedSubjects = [];
  (contract.negatives || []).forEach((negative) => {
    const value = String(negative);
    if (!NEGATION.test(value)) return;
    requiredSubjects.forEach((term) => {
      // A term is blocked when the negative names it, names something it is a part of, or names one of
      // its own parts — requiring a face and banning lips is the same contradiction.
      const blockers = [
        term,
        ...Object.keys(SUBJECT_CONTAINS).filter((parent) => SUBJECT_CONTAINS[parent].includes(term)),
        ...(SUBJECT_CONTAINS[term] || [])
      ];
      const hit = blockers.find((name) => matchesTerm(name, value));
      if (hit && !blockedSubjects.some((row) => row.term === term && row.blockedBy === hit)) {
        blockedSubjects.push({ term, blockedBy: hit, negative: value });
      }
    });
  });
  checks.push(check(
    "negatives_allow_required_subjects", "must_resemble", SEVERITY.CRITICAL, "suite",
    blockedSubjects.length ? "fail" : "pass",
    blockedSubjects.length
      ? `套图禁令与图位义务冲突：图位需要「${[...new Set(blockedSubjects.map((row) => row.term))].join("、")}」，但禁令把相关主体挡掉了 —— ${blockedSubjects.map((row) => `「${row.negative}」禁止了 ${row.blockedBy}`).join("；")}`
      : requiredSubjects.size
        ? `图位需要的可见主体（${[...requiredSubjects].join("、")}）没有被套图禁令挡住`
        : "没有图位要求特定可见主体，本项无事可做"
  ));

  // A plan written against a card whose meaning has since changed is stale, and a stale plan produces a
  // prompt that contradicts itself — the card says before/after while the plan still says two variants.
  const stale = plans
    .map((plan) => {
      const card = cards[plan?.slotId];
      if (!card || !plan.cardFingerprint) return null;
      const current = cardSemanticFingerprint(card);
      return current === plan.cardFingerprint ? null : { slotId: plan.slotId, planned: plan.cardFingerprint, current };
    })
    .filter(Boolean);
  checks.push(check(
    "plans_match_current_cards", "must_resemble", SEVERITY.CRITICAL, "suite",
    stale.length ? "fail" : "pass",
    stale.length
      ? `创意计划是按旧图位卡写的：${stale.map((row) => `${row.slotId}（计划 ${row.planned} / 当前 ${row.current}）`).join("、")}——图位含义改了但计划没重生成，提示词会自相矛盾`
      : "每个创意计划都对应当前的图位卡"
  ));

  // Every slot is a listing image, so the product has to be in every frame. The comparison slot once
  // required only that the two states matched and that the shade came from the product — nothing required
  // the product to be *visible*, so the plan legitimately produced two bare swatch crops with no product
  // anywhere in the frame. A card set that omits this is a structural gap, not a weak prompt.
  // The flag is authoritative, and the prose has to agree with it. Both halves matter: a regex cannot
  // express an exception (Gelly's brows comparison has no product in frame), and a flag alone would let
  // the card claim the requirement while its mustHave never states it.
  const PRODUCT_VISIBILITY = /\bproduct\b[^.]*(visible|identifiable|in frame|recognis|shown|silhouette|in the scene|reads)/i;
  const cardsMissingProduct = Object.values(cards)
    .filter((card) => {
      if (!card) return true;
      const proseSays = (card.mustHave || []).some((item) => PRODUCT_VISIBILITY.test(String(item)));
      if (card.productRequired === false) return proseSays;
      return !proseSays;
    })
    .map((card) => card?.slotId || "unknown");
  checks.push(check(
    "every_slot_requires_the_product", "must_resemble", SEVERITY.CRITICAL, "suite",
    cardsMissingProduct.length ? "fail" : "pass",
    cardsMissingProduct.length
      ? `${cardsMissingProduct.join("、")} 的产品出镜声明与必须项不一致（要么声明必须有但没写，要么声明可无却写了）`
      : "产品出镜声明与必须项一致"
  ));

  // ---- must_differ: the six slots are actually distinct ----
  const jobCollisions = duplicationReport(plans.map((plan) => ({ slotId: plan.slotId, value: cards[plan.slotId]?.job })));
  checks.push(check(
    "slot_jobs_distinct", "must_differ", SEVERITY.CRITICAL, "suite",
    jobCollisions.length ? "fail" : "pass",
    jobCollisions.length ? `有图位使命重复：${jobCollisions.map((row) => row.slots.join("=")).join("，")}` : "6 个图位的使命互不相同"
  ));

  const rationaleCollisions = duplicationReport(plans.map((plan) => ({ slotId: plan.slotId, value: plan.rationale })));
  checks.push(check(
    "rationales_distinct", "must_differ", SEVERITY.MINOR, "suite",
    rationaleCollisions.length ? "warn" : "pass",
    rationaleCollisions.length ? `有图位的理由雷同：${rationaleCollisions.map((row) => row.slots.join("=")).join("，")}` : "6 段的理由各不相同"
  ));

  const layoutEntries = plans.map((plan) => ({ slotId: plan.slotId, value: plan.expressions?.layoutGrammar }));
  const plannedLayouts = layoutEntries.filter((entry) => entry.value);
  const layoutCollisions = duplicationReport(layoutEntries);
  checks.push(check(
    "layout_grammar_distinct", "must_differ", SEVERITY.MAJOR, "suite",
    plannedLayouts.length < 2 ? "not_applicable" : layoutCollisions.length ? "fail" : "pass",
    plannedLayouts.length < 2
      ? "只有不到两个图位给出了版式，本项不适用"
      : layoutCollisions.length ? `版式雷同：${layoutCollisions.map((row) => row.slots.join("=")).join("，")}` : `${plannedLayouts.length} 个图位的版式互不相同`
  ));

  const graphicEntries = plans.map((plan) => ({ slotId: plan.slotId, value: plan.expressions?.graphicTreatment }));
  const plannedGraphics = graphicEntries.filter((entry) => entry.value);
  const graphicCollisions = duplicationReport(graphicEntries);
  checks.push(check(
    "graphic_treatments_distinct", "must_differ", SEVERITY.MAJOR, "suite",
    plannedGraphics.length < 2 ? "not_applicable" : graphicCollisions.length ? "fail" : "pass",
    plannedGraphics.length < 2
      ? "少于两个图位给出了图形处理，本项不适用"
      : graphicCollisions.length
        ? `图形装置雷同：${graphicCollisions.map((row) => row.slots.join("=")).join("；")}`
        : `${plannedGraphics.length} 个图位各自重新解释了共享图形语言`
  ));

  const evidenceCollisions = duplicationReport(plans.map((plan) => ({ slotId: plan.slotId, value: cards[plan.slotId]?.evidenceForm })));
  checks.push(check(
    "evidence_forms_distinct", "must_differ", SEVERITY.MAJOR, "suite",
    evidenceCollisions.length ? "warn" : "pass",
    evidenceCollisions.length ? `有图位的证据形态相同：${evidenceCollisions.map((row) => row.slots.join("=")).join("，")}` : "各图位的证据形态互不相同"
  ));

  // Adjacent slots sharing a backdrop is the failure the background family exists to prevent.
  const adjacentClashes = plans.slice(1)
    .map((plan, index) => ({ previous: plans[index], current: plan }))
    .filter((pair) => pair.current.backgroundMember && normalize(pair.current.backgroundMember) === normalize(pair.previous.backgroundMember))
    .map((pair) => `${pair.previous.slotId}→${pair.current.slotId}`);
  checks.push(check(
    "adjacent_backgrounds_distinct", "must_differ", SEVERITY.MAJOR, "suite",
    adjacentClashes.length ? "fail" : "pass",
    adjacentClashes.length ? `相邻图位撞了同一背景：${adjacentClashes.join("，")}` : "相邻图位没有撞同一背景"
  ));

  // A variation axis that two slots both resolved must not land on the same value.
  const byAxis = new Map();
  plans.forEach((plan) => (plan.variations || []).forEach((entry) => {
    if (!byAxis.has(entry.fieldId)) byAxis.set(entry.fieldId, []);
    byAxis.get(entry.fieldId).push({ slotId: plan.slotId, value: String(entry.value) });
  }));
  const sharedAxes = [...byAxis.entries()].filter(([, entries]) => entries.length > 1);
  const axisCollisions = sharedAxes
    .map(([fieldId, entries]) => ({ fieldId, collisions: duplicationReport(entries) }))
    .filter((row) => row.collisions.length);
  checks.push(check(
    "shared_variation_axes_differ", "must_differ", SEVERITY.MAJOR, "suite",
    sharedAxes.length === 0 ? "not_applicable" : axisCollisions.length ? "warn" : "pass",
    sharedAxes.length === 0
      ? "没有两个图位共享同一条开放轴，本项不适用"
      : axisCollisions.length
        ? `开放轴取值撞车：${axisCollisions.map((row) => `${row.fieldId} ${row.collisions.map((c) => c.slots.join("=")).join("/")}`).join("；")}`
        : `${sharedAxes.length} 条共享开放轴的取值在两两之间都不相同`
  ));

  // ---- verdict ---------------------------------------------------------------
  const counted = checks.filter((item) => item.status !== "not_applicable");
  const failed = counted.filter((item) => item.status === "fail");
  const criticalFailed = failed.filter((item) => item.severity === SEVERITY.CRITICAL);
  const passed = criticalFailed.length === 0;
  const warnings = [
    ...criticalFailed.map((item) => ({ code: "SUITE_GATE_CRITICAL", target: item.target, message: item.detail })),
    ...counted.filter((item) => item.status === "warn").map((item) => ({ code: "SUITE_GATE_WARNING", target: item.target, message: item.detail }))
  ];
  return {
    version: SUITE_GATE_VERSION,
    passed,
    // Only counted checks contribute, so a not-applicable check never inflates or deflates the score.
    score: counted.length ? Math.round((counted.filter((item) => item.status === "pass").length / counted.length) * 100) : 0,
    checks,
    warnings,
    summary: {
      total: counted.length,
      passed: counted.filter((item) => item.status === "pass").length,
      failed: failed.length,
      notApplicable: checks.length - counted.length
    }
  };
}

module.exports = {
  SEVERITY,
  SUITE_GATE_VERSION,
  duplicationReport,
  verifySuiteConsistency
};
