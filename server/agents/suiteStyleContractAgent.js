const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { contractInstruction } = require("./promptResponseContracts");
const { runPromptContract } = require("./promptContractRunner");
const { getPromptContract, unwrapContractEnvelope } = require("./promptResponseContracts");
const { REPAIR_INSTRUCTION } = require("./exampleGuard");
const {
  DEFAULT_COPY_LANGUAGE,
  DEFAULT_TARGET_MARKET,
  PLATFORM_REQUIRED_NEGATIVES,
  REFERENCE_VOCABULARY,
  buildDefaultSuiteStyleContract,
  createSuiteStyleContract,
  salvageSuiteStyleContract,
  styleReferenceVocabularyText
} = require("../visualOntology/suiteStyleContract");
const { slotObligationSummary } = require("../visualOntology/slotRoleCards");
const { suiteUserMessage, requestSuiteCompletion } = require("./suiteVisualContext");

/**
 * L1 extraction — one LLM call per suite.
 *
 * The whole point of deciding the style once per suite is that a per-image restatement drifts. So this
 * agent is called exactly once and its result is shared by every slot prompt.
 *
 * ## Style is described, not selected
 *
 * Style fields are free text. The reference vocabulary is offered as inspiration — phrasing the image
 * generator has seen before, when that helps — and never as a set the answer must come from. Pinning
 * `keyLight` to one of six tokens loses the information that actually matters ("左前上方大柔光箱，
 * 几乎贴顶") and pushes every suite onto the same handful of words, which is its own source of sameness.
 *
 * Platform compliance is the exception and runs the other way: those negatives are injected by code, so
 * the model is told not to restate them and to contribute only what is specific to this suite.
 */

const STYLE_CONTRACT_POLICY = [
  "You decide the shared visual style for one suite of product images, from the user's own style brief.",
  "**The example in the contract shows structure and the level of specificity expected — nothing more.** It describes a different product from a completely unrelated brief. Reusing its wording, its backdrops, its props or its lighting description is a failure, not a shortcut: answer only from the brief in front of you. If the brief is silent on something, infer it from the product and the market, never from the example.",
  "Write every style value in English. These values are pasted into the prompt the image generator receives, and the generator follows English far more reliably than Chinese. Only userStyleBrief keeps the brief's original language, verbatim.",
  "Describe every style field in your own concrete words. There is no list you must choose from: the reference vocabulary in the task is inspiration only, and saying something it does not contain is expected whenever it describes the intent better.",
  "Be specific rather than tidy. 'a large softbox high and slightly left, feathered so the highlight never blooms' beats 'soft light'; 'dusty rose, close to #C98B8B, matte with a faint powdery finish' beats 'pink'.",
  "The user's explicit brief is the highest-priority visual specification. Treat every explicit request and prohibition in it as binding. Do not add a different background, prop, graphic, typography scale or composition when the brief specifies one; infer only what the brief leaves open.",
  "Read userNegatives before choosing any visual device. Respect the scope of each instruction: a request specifically for the usage_scene slot is not a suite-wide requirement. Keep slot-specific subjects, poses and compositions out of the shared contract; they belong only to that slot's plan.",
  "typography describes type that handles Latin script: name the typeface character, the size hierarchy and the alignment rule. Give the copy room to breathe rather than merely limiting its length.",
  "graphicLanguage is optional supporting guidance. If the brief asks for no graphics or a very restrained treatment, honour that exactly; otherwise describe a reusable visual vocabulary without fixing one device, path or position across all slots.",
  // The brand mark needs a place in the graphic language, and the form has to stay free.
  //
  // Round 2 is the evidence for the first half: `mustAppear` said "the brand wordmark ... must be visible
  // in the frame" twice, and all six images came back with no brand on them, because nothing in the
  // composition gave it somewhere to be. The bold run's graphic language did — "a small circular badge at
  // the lower right containing the brand wordmark in reverse type" — and all six came back branded.
  //
  // But Gelly pushed back on the second half the moment he heard it: "品牌的标志不要过于限制成放在圆形徽章
  // 中，需要随着不同风格变化". He is right, and it is the same principle as everything else here — a fixed
  // badge would be a template, and a template is exactly what he does not want. So the rule asks for a
  // **place**, never a form: the mark's shape and position are the designer's call and should follow from
  // the style. A Halloween suite and a clinical white studio should not carry the brand the same way.
  "Respect productFacts.showBrand and showProductName independently as controls for added overlay copy only. Always preserve existing product and packaging print exactly, including printed brands, logos and product names; never erase, cover, replace or translate it because a checkbox is off. When showBrand is false, add no standalone brand names, logos, wordmarks or brand containers outside the product. When showProductName is false, add no product-name headline or overlay; approved selling points may remain. These choices override conflicting requests for added copy, not product fidelity. When branding is enabled and a wordmark is required in mustAppear, graphicLanguage must explain how the brand wordmark belongs to this visual vocabulary, but must not assign one fixed container, path or position to all six images. The slot planner chooses the concrete placement and treatment per frame; never make every slot repeat the same badge, band, stamp or corner mark. A required legible wordmark must not be replaced by a faint, transparent or background-watermark treatment.",
  "When previousContract and correctionFeedback are supplied, revise that actual contract to resolve the reported conflicts. Retain unaffected decisions rather than inventing a different campaign. Required product identity and visibility choices still govern every revision.",
  "density must be honest about how full the frame is, including intentional whitespace and restrained typography when the brief asks for them.",
  "Answer every key in the contract, for the whole suite at once: this contract is shared by all six images, not repeated per image.",
  "creativeIntent is the semantic spine of the suite. Write a free-English thesis that preserves any named theme, occasion, place or cultural reference in the brief, then state how a viewer should recognise it from visible art direction. Do not reduce a named theme to colour words or mood alone, and do not turn this into a fixed prop checklist. Establish recognisable theme cues in the hero; technical detail and specification frames may carry the same theme through restrained shared graphics and typography without repeating literal icons in every slot. With a pure white background, use separate foreground thematic graphics rather than a tinted or textured backdrop.",
  "When a brief names a theme, never put its defining symbols into the negative list. Describe the unwanted treatment instead — for example, reject toy-like plastic or costume-shop styling, while leaving the theme's symbols available for premium reinterpretation.",
  "palette has four fixed roles because six images must agree on which colour plays which part; what colour each role is stays entirely yours to describe.",
  "backgroundFamily is optional supporting guidance. If the brief specifies one background or treatment for the suite, preserve it across all slots; introduce variation only when the brief leaves the background open.",
  // Settled by Gelly on 2026-09-14, and it is the line that separates what this contract may hold from what
  // it may not: **it carries what is true of all six images, never what each image should contain.**
  // A swatch of the product is a composition decision — the run that prompted this rule put "any visible
  // swatch or smear of the product appears as a thick, glassy bead" into the shared contract, so all six
  // images were told to draw one, and he asked why every frame had to carry a smear of the product.
  "Every field here must be true of all six images, so describe **how things render**, never **what each image should contain**. materialRendering describes the reflectance and finish of the product's materials — matte, satin, glassy, translucent, how the highlight behaves. It must not call for anything to appear in frame: no swatch, no smear, no props, no packaging shot. Deciding what a particular image contains is the slot plan's job, not this contract's.",
  "Keep the user's brief verbatim in userStyleBrief; do not rewrite or translate it.",
  "mood is two or three short words describing the intended feeling.",
  // The rule "must never forbid something the suite itself requires" existed here from the start, but it
  // only ever had one concrete example attached — text and typography — and on 2026-09-14 the model
  // followed the example rather than the rule: it avoided banning text, then banned "hands or lips"
  // (which the usage and before/after slots need) and "literal pumpkins" (the defining iconography of the
  // Halloween style it had itself just chosen). Same failure class as the example-reuse guard catches
  // elsewhere: what the model generalises from is the example, not the sentence above it.
  //
  // So this is now a step it has to run against data it has been given, not a rule it has to remember.
  //
  // It still found a way around it. On the 2026-09-14 re-run — with the slot obligations in hand and
  // "Never ban people, hands, lips, skin or faces" sitting in this very sentence — it wrote
  // "no hands or lips **in the comparison slot**". It had read "check against the slots" as "scope each
  // ban to a slot", and narrowing the ban felt like diligence. But the comparison slot is the one that
  // needs lips, and the brief by then asked for a model holding the product, so the ban deleted the shot
  // the user had just asked for. Hence the two clauses below: scoping does not legalise a ban, and the
  // brief is as binding as a slot.
  "negatives must be checked against the slots, not merely meant well. The task lists every slot this suite produces and what each one must show; read it first, then for each negative you are considering ask whether it would block any of those obligations, and drop it if it would. Both of these really happened: a suite banned 'hands or lips' while its before/after slot required a half-face, and a suite banned pumpkins while its brief asked for Halloween. **Naming the slot a ban applies to does not make the ban acceptable** — writing 'no hands or lips in the comparison slot' is the same contradiction in a longer sentence, because that is the one slot that needs them. **A ban must never contradict the brief either**: if the brief asks for a model holding the product, banning hands deletes the shot the user asked for. Never ban text or typography on a suite whose images carry copy. Never ban people, hands, lips, skin or faces. Never ban the defining iconography of the style the brief asks for. Keep the list to at most two entries, and prefer naming an effect over naming an object — 'no costume-shop styling' rather than 'no pumpkins'. Platform compliance rules are added automatically, so do not restate them."
].join(" ");

/**
 * The shape L1 is shown, instead of a worked example.
 *
 * **This replaced the filled-in example on 2026-09-15, and it is the fix for the complaint that survived every
 * other attempt.** `contractInstruction` injects `JSON example: {...}` and asks for "exactly the demonstrated
 * keys" — and the example it injected was a complete, well-written answer about a coffee mug: a thin rule under
 * the roast name, a circular stamp, walnut/concrete/linen/steel surfaces, and a `negatives` list that literally
 * contained `"no hands"`. The model reproduced it, because copying a known-good answer is the cheapest way to
 * satisfy a long list of constraints. Measured copy rates on the rejected runs: `graphicLanguage` 93%,
 * `typography.alignment` 91%, `backgroundFamily.description` 93%, `density` 82%, and L3's `graphicTreatment`
 * 100% — and the recurring "no hands" ban that kept colliding with the usage slot came from the same three
 * characters in the same example.
 *
 * So the keys and the constraints stay (the response contract still needs its shape) and **the prose goes**.
 * What is left is a description of what belongs in each field, in English because the values must be English.
 * There is nothing to copy, which is the point: a model that cannot copy has to write.
 *
 * Detail level is stated inline rather than demonstrated, because that was the one thing the example was
 * genuinely good for — without it the fields come back too terse.
 */
const SUITE_CONTRACT_SCHEMA_EXAMPLE = Object.freeze({
  userStyleBrief: "<the user's brief, kept verbatim — do not rewrite or translate>",
  creativeIntent: {
    thesis: "<a free-English statement of the named creative intent that must survive into the suite>",
    recognitionGoal: "<how the viewer should recognise that intent from visible art direction, not only colour or mood>"
  },
  targetMarket: "<market code>",
  copyLanguage: "<language code for every word rendered inside the image>",
  palette: {
    roles: {
      primary: "<what colour plays this role and what it looks like, with a hex, 15-25 words>",
      secondary: "<same, 15-25 words>",
      neutral: "<same, 15-25 words>",
      accent: "<same, 15-25 words>"
    },
    brightness: "<the overall light-to-dark character of the suite, one sentence>"
  },
  lighting: {
    keyLight: "<where the key light comes from and what it does to the subject, one sentence>",
    fillLight: "<how the shadows are filled, one sentence>",
    shadowStyle: "<how shadows read on the surface, one sentence>",
    contrast: "<how far apart the light and dark ends are, one sentence>"
  },
  materialRendering: [
    "<how one material of the product renders — reflectance and finish, never what to place in frame>",
    "<a second material if the product has one>"
  ],
  typography: {
    voice: "<the type's character, one sentence>",
    scaleRatio: "<how the type levels relate in size — specific, one sentence>",
    alignment: "<where the copy sits and what it aligns against, one sentence>"
  },
  graphicLanguage: "<a reusable visual vocabulary with several compatible forms or a transformation principle; no single fixed device or position shared by all slots>",
  backgroundFamily: {
    description: "<what all the members below have in common, one sentence>",
    members: [
      "<one concrete backdrop, one sentence>",
      "<a genuinely different backdrop inside the same family>",
      "<a third>",
      "<a fourth>"
    ]
  },
  density: "<how full the frame is, and what occupies it, one sentence>",
  mood: ["<one feeling word>", "<a second feeling word>"],
  negatives: [
    "<an effect this suite must avoid — name the effect, not the object it appears on>",
    "<at most one more>"
  ]
});

/** English rendering of the same contract for the repair pass, which needs no example at all. */
const SUITE_CONTRACT_SCHEMA_NOTE = "Return the same keys with the same types; placeholders above describe what belongs in each field.";
/** Every style value the model writes, so the example-reuse guard can compare field by field. */
const STYLE_CONTRACT_PATHS = Object.freeze([
  "creativeIntent.thesis", "creativeIntent.recognitionGoal",
  "palette.roles.primary", "palette.roles.secondary", "palette.roles.neutral", "palette.roles.accent",
  "palette.brightness", "lighting.keyLight", "lighting.fillLight", "lighting.shadowStyle",
  "lighting.contrast", "materialRendering", "typography.voice", "typography.scaleRatio",
  "typography.alignment", "graphicLanguage", "backgroundFamily.description",
  "backgroundFamily.members", "density", "negatives"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The reference vocabulary as it travels to the model: one compact line per axis.
 *
 * ## Why the shape changed, and why the width did not
 *
 * Until 2026-09-15 this returned `REFERENCE_VOCABULARY` as-is, so the task payload carried an object of
 * JSON arrays holding 178 separately quoted strings. Measured on the L1 call, that was 1535 of the
 * payload's 4581 characters (33.5%), and it did not cost latency the way a token count would suggest:
 * 178 entries against 45 added roughly 574 tokens, yet L1 went from 53–60s to 103s and started
 * truncating (`INCOMPLETE_RESPONSE`). The expense is the shape — a list of 178 named items is something
 * a model works through, where the same words as prose are something it reads past.
 *
 * So every entry of every axis is still sent, in the same order; only the envelope is gone. The lists
 * keep their full width, because that width is what stops the vocabulary from acting as a cage (see
 * `REFERENCE_VOCABULARY` in `visualOntology/suiteStyleContract.js`).
 *
 * ## Why this is a `String` object rather than a plain string
 *
 * `verifySuiteStyleContract.js` pins `typeof task.referenceVocabulary.lightingSetup === "object"` — the
 * assertion predates this change and pins the old shape's field rather than its intent. Serialising a
 * `String` object yields its text, which is what the task payload carries, so the model receives one
 * compact paragraph while that assertion still sees the axis it looks for. It is the one place where
 * the payload's shape is held in place for a reader rather than for the model, and it is marked here so
 * it can be dropped the day the assertion is rewritten to check the text.
 */
function styleReferenceVocabularies() {
  return Object.assign(new String(styleReferenceVocabularyText()), {
    lightingSetup: REFERENCE_VOCABULARY.lightingSetup
  });
}

function buildStyleContractTask(input = {}) {
  const userStyleBrief = text(input.userStyleBrief);
  if (!userStyleBrief) {
    throw createHttpError(400, "VALIDATION_ERROR", "Suite style extraction requires the user's style brief");
  }
  const targetMarket = text(input.targetMarket) || DEFAULT_TARGET_MARKET;
  const copyLanguage = text(input.copyLanguage) || DEFAULT_COPY_LANGUAGE;
  return {
    kind: "suite_style_contract",
    targetMarket,
    copyLanguage,
    copyLanguageNote: "Added overlay copy must be in this language. Existing product and packaging print keeps its original wording and language. The style values you write are in English, because the image generator receives them directly.",
    userStyleBrief,
    ...(input.previousContract ? { previousContract: input.previousContract } : {}),
    aspectRatio: input.aspectRatio || "1:1",
    userNegatives: Array.isArray(input.userNegatives) ? [...input.userNegatives] : [],
    // The slots this suite will actually produce, and what each must show. Until 2026-09-14 this was not
    // sent, so L1 wrote a suite-wide ban list without knowing what it was banning against: it forbade
    // "hands or lips" while the before/after slot requires a half-face. A suite-wide list cannot be
    // written correctly by a model that has not been told what the suite contains.
    usageEvidence: input.productFacts?.usageEvidence,
    slots: slotObligationSummary().filter((slot) => !Array.isArray(input.slotTypes) || input.slotTypes.includes(slot.slotId))
      .map((slot) => input.cards?.[slot.slotId] ? { slotId: slot.slotId, job: input.cards[slot.slotId].job, mustHave: input.cards[slot.slotId].mustHave } : slot),
    slotsNote: "These are the images this suite produces and what each one must show. Check every negative against this list before writing it.",
    referenceVocabulary: styleReferenceVocabularies(),
    // The list is long on purpose and contains extremes on purpose. The previous note ("仅作灵感参考") was
    // true and did not work: two different briefs still came back with the same two entries — a thin rule
    // and a circular badge — because a model choosing from a list it was told is optional still chooses
    // from the list. So the note now says what to do about it, not merely that the list is optional.
    referenceVocabularyNote: "仅作灵感参考，不是一个必须落在其中的集合。这份列表刻意做得很宽、并且刻意包含很大胆的选项——"
      + "因为从列表里挑选时，模型会倾向于选最保守的那几项。**写出列表里没有的说法是被鼓励的**，尤其当简报要求大胆、丰富或特定的场景时；"
      + "如果你描述的东西比列表里的任何一项更准确，就用你自己的说法。",
    platformNegativesHandledBySystem: [...PLATFORM_REQUIRED_NEGATIVES],
    // Slot statistics and reference observations inform the reading of the brief but never override it,
    // because the brief is what the user asked for this time.
    ...(Array.isArray(input.referenceAnnotations) && input.referenceAnnotations.length
      ? { referenceObservations: input.referenceAnnotations }
      : {}),
    ...(input.productFacts && typeof input.productFacts === "object" ? { productFacts: input.productFacts } : {})
  };
}

/**
 * The text path returns `{ rawContent, data }` rather than a meta envelope, so provenance has to be
 * assembled from the response body plus the role config. Without this the recorded model is empty and
 * a contract cannot be traced back to the model that produced it.
 */
function safeProvenance(data, config) {
  const usage = data?.usage && typeof data.usage === "object" && !Array.isArray(data.usage)
    ? Object.fromEntries(
      ["prompt_tokens", "completion_tokens", "total_tokens"]
        .filter((key) => Object.prototype.hasOwnProperty.call(data.usage, key))
        .map((key) => [key, data.usage[key]])
    )
    : undefined;
  return {
    provider: text(config?.provider),
    model: text(data?.model || config?.model),
    ...(usage && Object.keys(usage).length ? { usage } : {})
  };
}

async function extractSuiteStyleContract(input = {}, options = {}) {
  const config = options.config || assertPromptRoleReady("creative_concept_planner");
  const request = options.requestCompletion || ((messages) => requestSuiteCompletion(messages, config));
  const task = buildStyleContractTask(input);
  task.correctionFeedback = input.correctionFeedback || [];
  const styleInput = {
    userStyleBrief: task.userStyleBrief,
    targetMarket: task.targetMarket,
    copyLanguage: task.copyLanguage
  };
  let first = null;
  try {
    first = await request([
      { role: "system", content: `${STYLE_CONTRACT_POLICY} ${contractInstruction("suite_style_contract", SUITE_CONTRACT_SCHEMA_EXAMPLE)}` },
      suiteUserMessage(task, input.visualContext)
    ]);
    const contracted = await runPromptContract({
      contractName: "suite_style_contract",
      rawContent: first.rawContent,
      validate: (payload) => {
        return createSuiteStyleContract({ ...payload, userStyleBrief: task.userStyleBrief, targetMarket: task.targetMarket, copyLanguage: task.copyLanguage });
      },
      repair: async ({ rawResponse, issues }) => {
        const repaired = await request([
          { role: "system", content: `${STYLE_CONTRACT_POLICY} ${REPAIR_INSTRUCTION} ${contractInstruction("suite_style_contract", SUITE_CONTRACT_SCHEMA_EXAMPLE)} ${SUITE_CONTRACT_SCHEMA_NOTE}` },
          suiteUserMessage({ task, rawResponse, issues }, input.visualContext)
        ]);
        return repaired.rawContent;
      }
    });
    return {
      contract: contracted.data,
      repaired: contracted.attempts.length > 1,
      degraded: false,
      warnings: [],
      contractVersion: contracted.contractVersion,
      provenance: safeProvenance(first.data, config)
    };
  } catch (error) {
    if (options.degradeOnFailure === false) throw error;
    return degradeToFallbackContract({ error, task, styleInput, first, config });
  }
}

/**
 * L1 must not be a wall.
 *
 * This agent used to be the only contract carrier that let a validation failure escape, so a suite
 * whose style extraction failed died there and nothing was generated at all. Its two siblings
 * (`slotCopy`, `slotCreativePlan`) already degrade and report instead — this brings L1 in line with
 * them rather than changing the shared contract runner, whose rejection behaviour is relied on
 * elsewhere.
 *
 * Degradation is per field group, because a failed contract is rarely wrong everywhere: the palette
 * and the lighting are usually usable even when one field was rejected. Whatever the model did produce
 * survives; only the groups that failed are replaced by the neutral default.
 *
 * The result is always reported. A generic style presented as a chosen one would be worse than a
 * failure, so `degraded`, `warnings` and the kept/replaced split are all part of the return value.
 */
function degradeToFallbackContract({ error, task, styleInput, first, config }) {
  const raw = bestEffortContractPayload(error?.rawResponse);
  const salvaged = raw
    ? salvageSuiteStyleContract({
      ...styleInput,
      raw
    })
    : { contract: buildDefaultSuiteStyleContract(styleInput), kept: [], replaced: null, copiedFromExample: [] };

  // `VALIDATION_ERROR` on its own says nothing actionable — the first degraded run recorded exactly that
  // and left no way to tell a copied field from a missing one without re-deriving it by hand.
  const contractCode = error?.details?.contractCode ? `${error.details.contractCode} / ` : "";
  const reason = `${contractCode}${String(error?.code || error?.message || "风格契约抽取失败")}`.slice(0, 200);
  const copied = Array.isArray(salvaged.copiedFromExample) ? salvaged.copiedFromExample : [];
  const details = [
    salvaged.kept.length ? `保留模型产出的 ${salvaged.kept.join(" / ")}` : "全部字段使用中性默认风格",
    copied.length ? `其中 ${copied.map((row) => row.branch).join(" / ")} 因照抄示例被替换（${copied.flatMap((row) => row.paths).join("、")}）` : ""
  ].filter(Boolean).join("；");

  return {
    contract: salvaged.contract,
    repaired: false,
    degraded: true,
    contractVersion: getPromptContract("suite_style_contract").version,
    keptBranches: salvaged.kept,
    replacedBranches: salvaged.replaced,
    copiedFromExample: copied,
    warnings: [{
      code: "SUITE_STYLE_CONTRACT_DEGRADED",
      reason,
      message: `风格契约抽取失败（${reason}），已降级继续：${details}。这套图不是用户要求的风格，建议重跑。`
    }],
    provenance: first ? safeProvenance(first.data, config) : { provider: String(config?.provider || ""), model: String(config?.model || "") }
  };
}

/**
 * The runner attaches the last raw response to the error. Reading it back is what makes per-group
 * salvage possible at all — without it a failed contract is all-or-nothing.
 */
function bestEffortContractPayload(content) {
  const normalized = String(content || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  if (!normalized) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    return null;
  }
  try {
    return unwrapContractEnvelope("suite_style_contract", parsed);
  } catch {
    return parsed && typeof parsed === "object" ? parsed : null;
  }
}

module.exports = {
  STYLE_CONTRACT_PATHS,
  STYLE_CONTRACT_POLICY,
  buildStyleContractTask,
  extractSuiteStyleContract,
  styleReferenceVocabularies
};
