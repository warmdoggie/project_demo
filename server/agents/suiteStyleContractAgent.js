const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { contractInstruction } = require("./promptResponseContracts");
const { runPromptContract } = require("./promptContractRunner");
const { getPromptContract } = require("./promptResponseContracts");
const { assertNoExampleReuse } = require("./exampleGuard");
const { requestStructuredChatCompletionWithConfig } = require("./openaiCompatibleTemuPromptAgent");
const {
  DEFAULT_COPY_LANGUAGE,
  DEFAULT_TARGET_MARKET,
  PLATFORM_REQUIRED_NEGATIVES,
  REFERENCE_VOCABULARY,
  createSuiteStyleContract
} = require("../visualOntology/suiteStyleContract");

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
  "**Clean does not mean empty.** A market-ready ecommerce main image still needs a real typographic hierarchy and at least one deliberate graphic device, even when the brief asks for something clean and minimal. Never read 'clean', 'simple', 'minimal' or 'lots of white space' as permission to put almost nothing on the page. Aim for a composed, editorially art-directed frame, not a blank backdrop with a product floating in it.",
  "typography describes type that handles Latin script: name the typeface character, the size hierarchy and the alignment rule. Give the copy room to breathe rather than merely limiting its length.",
  "graphicLanguage names a concrete device that is actually drawn — a rule, a block, a badge, a frame, a texture overlay, a colour band. 'none' is only acceptable when the brief explicitly asks for no graphics at all.",
  "density must be honest about how full the frame is. A main image that carries a headline, a supporting line and a product should not be described as sparse.",
  "Answer every key in the contract, for the whole suite at once: this contract is shared by all six images, not repeated per image.",
  "palette has four fixed roles because six images must agree on which colour plays which part; what colour each role is stays entirely yours to describe.",
  "backgroundFamily is one shared description plus several distinct members: the description keeps the suite recognisably related, and each member is a concrete backdrop inside it. Give at least three members and make them genuinely different from each other.",
  "Keep the user's brief verbatim in userStyleBrief; do not rewrite or translate it.",
  "mood is two or three short words describing the intended feeling.",
  "negatives lists only what is specific to this suite, and must never forbid something the suite itself requires — never ban text or typography on a suite whose images carry copy. Platform compliance rules are added automatically, so do not restate them."
].join(" ");

/** Every style value the model writes, so the example-reuse guard can compare field by field. */
const STYLE_CONTRACT_PATHS = Object.freeze([
  "palette.roles.primary", "palette.roles.secondary", "palette.roles.neutral", "palette.roles.accent",
  "palette.brightness", "lighting.keyLight", "lighting.fillLight", "lighting.shadowStyle",
  "lighting.contrast", "materialRendering", "typography.voice", "typography.scaleRatio",
  "typography.alignment", "graphicLanguage", "backgroundFamily.description",
  "backgroundFamily.members", "density", "negatives"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function styleReferenceVocabularies() {
  return REFERENCE_VOCABULARY;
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
    copyLanguageNote: "Every word that appears inside the image must be in this language. The style values you write are also in English, because the image generator receives them directly.",
    userStyleBrief,
    referenceVocabulary: styleReferenceVocabularies(),
    referenceVocabularyNote: "仅作灵感参考，不必从其中选择；鼓励用更准确的自己的说法。",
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
  const request = options.requestCompletion || ((messages) => requestStructuredChatCompletionWithConfig(messages, config));
  const task = buildStyleContractTask(input);
  const first = await request([
    { role: "system", content: `${STYLE_CONTRACT_POLICY} ${contractInstruction("suite_style_contract")}` },
    { role: "user", content: JSON.stringify(task) }
  ]);
  const contracted = await runPromptContract({
    contractName: "suite_style_contract",
    rawContent: first.rawContent,
    validate: (payload) => {
      const contract = createSuiteStyleContract({ ...payload, targetMarket: task.targetMarket, copyLanguage: task.copyLanguage });
      // A contract that is mostly the example is not a contract; it is a copy with the brief's name on it.
      assertNoExampleReuse({
        output: contract,
        example: getPromptContract("suite_style_contract").example,
        paths: [...STYLE_CONTRACT_PATHS],
        fail: (code, message, details) => { throw Object.assign(new Error(message), { status: 400, code: "VALIDATION_ERROR", details: { ...details, repairable: true, contractCode: code } }); },
        label: "风格契约"
      });
      return contract;
    },
    repair: async ({ rawResponse, issues, contractInstruction: instruction }) => {
      const repaired = await request([
        { role: "system", content: `${STYLE_CONTRACT_POLICY} Repair the JSON structure and fill only what failed validation; keep the same style and keep the wording you already chose. ${instruction}` },
        { role: "user", content: JSON.stringify({ task, rawResponse, issues }) }
      ]);
      return repaired.rawContent;
    }
  });
  return {
    contract: contracted.data,
    repaired: contracted.attempts.length > 1,
    contractVersion: contracted.contractVersion,
    provenance: safeProvenance(first.data, config)
  };
}

module.exports = {
  STYLE_CONTRACT_PATHS,
  STYLE_CONTRACT_POLICY,
  buildStyleContractTask,
  extractSuiteStyleContract,
  styleReferenceVocabularies
};
