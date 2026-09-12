const assert = require("node:assert/strict");
const { getPromptContract } = require("../agents/promptResponseContracts");
const { STYLE_CONTRACT_PATHS, STYLE_CONTRACT_POLICY, buildStyleContractTask, extractSuiteStyleContract, styleReferenceVocabularies } = require("../agents/suiteStyleContractAgent");
const { CONTAMINATION_THRESHOLD, assertNoExampleReuse, findExampleReuse, overlapRatio } = require("../agents/exampleGuard");
const {
  CONTRACT_KEYS,
  PALETTE_ROLE_KEYS,
  PLATFORM_REQUIRED_NEGATIVES,
  REFERENCE_VOCABULARY,
  SUITE_STYLE_CONTRACT_VERSION,
  assertFingerprintMatches,
  assignBackgroundMembers,
  createSuiteStyleContract,
  normalizeText,
  suiteStyleFingerprint,
  validateSuiteStyleContract
} = require("../visualOntology/suiteStyleContract");

const SLOTS = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"];

function draft(overrides = {}) {
  return {
    userStyleBrief: "豆沙色系，温柔雾面，高级但不高冷",
    palette: {
      roles: {
        primary: "豆沙粉，接近 #C98B8B，雾面质感",
        secondary: "奶白偏暖，用作大面积底色",
        neutral: "浅米灰，用来压住画面不飘",
        accent: "焦糖棕，只在细节处点缀"
      },
      brightness: "整体偏亮，接近纯白底但带一点暖调"
    },
    lighting: {
      keyLight: "左前上方大柔光箱，几乎贴顶",
      fillLight: "正面很弱的补光，只为提亮暗部",
      shadowStyle: "柔和的落地浅影，边缘几乎化开",
      contrast: "低反差，暗部保留细节"
    },
    materialRendering: ["膏体呈细腻雾面，高光很软", "外包装哑光纸盒，微微吸光"],
    typography: { voice: "纤细的编辑感衬线，字距略宽", scaleRatio: "标题明显大于说明文字", alignment: "统一左对齐，贴着留白边" },
    graphicLanguage: "只用一条极细的分隔线，不加任何图形块",
    backgroundFamily: {
      description: "都是白底棚拍，差别只在渐变方向和光晕强弱",
      members: ["纯白无缝背景，只有柔和落地浅影", "米白到浅豆沙的极浅径向渐变", "暖白微光晕背景，大面积留白"]
    },
    density: "疏朗，留白占画面一半以上",
    mood: ["温柔", "高级"],
    negatives: ["不要出现第二件产品", "不要出现模特面部"],
    ...overrides
  };
}

function expectCode(run, code) {
  assert.throws(run, (error) => error.code === "VALIDATION_ERROR" && error.details?.contractCode === code && error.details.repairable === true,
    `expected contract code ${code}`);
}

function expectErrorCode(run, code) {
  assert.throws(run, (error) => error.code === code, `expected error code ${code}`);
}

async function main() {
  // --- style values are free text, not a selection from a list ------------------------
  assert.equal(Object.keys(REFERENCE_VOCABULARY).length > 0, true, "A reference vocabulary is offered to the model");
  assert.equal(Array.isArray(REFERENCE_VOCABULARY.lightingSetup) && REFERENCE_VOCABULARY.lightingSetup.length > 0, true,
    "The reference vocabulary lists phrasing the image generator already understands");
  const contract = createSuiteStyleContract(draft());
  assert.equal(contract.lighting.keyLight, "左前上方大柔光箱，几乎贴顶",
    "A descriptive style value is kept verbatim instead of being forced into a token");
  assert.equal(contract.palette.roles.primary.includes("#C98B8B"), true, "A colour value may carry a hex code");
  assert.equal(Object.isFrozen(contract) && Object.isFrozen(contract.palette.roles) && Object.isFrozen(contract.backgroundFamily.members), true,
    "A contract and its nested collections must be frozen");
  assert.deepEqual(Object.keys(contract), [...CONTRACT_KEYS], "The contract uses exactly the contract keys");

  // Anything is accepted as long as it is a usable description — no membership check exists.
  const unusual = createSuiteStyleContract(draft({
    lighting: {
      keyLight: "逆光轮廓，只给一道边缘光，正面几乎全暗",
      fillLight: "完全不加补光，让轮廓线更利",
      shadowStyle: "深色背景里不落可见阴影",
      contrast: "高反差，主体与背景几乎分离成两个色区"
    },
    graphicLanguage: "整幅叠加轻微胶片颗粒和暗角，不做任何几何元素"
  }));
  assert.equal(unusual.lighting.fillLight, "完全不加补光，让轮廓线更利",
    "A value outside every reference vocabulary is accepted — the vocabulary is inspiration, not a whitelist");

  // --- structural rules still apply ----------------------------------------------------
  expectCode(() => validateSuiteStyleContract({ ...contract, lighting: { ...contract.lighting, keyLight: "   " } }), "SUITE_STYLE_TEXT_REQUIRED");
  expectCode(() => validateSuiteStyleContract({ ...contract, density: "x".repeat(801) }), "SUITE_STYLE_TEXT_TOO_LONG");
  expectCode(() => validateSuiteStyleContract({ ...contract, palette: { ...contract.palette, roles: { ...contract.palette.roles, accent: "" } } }),
    "SUITE_STYLE_TEXT_REQUIRED");
  expectCode(() => validateSuiteStyleContract({ ...contract, palette: { roles: { primary: "只有一个角色" }, brightness: "亮" } }),
    "SUITE_STYLE_SCHEMA_INVALID");
  assert.deepEqual(Object.keys(contract.palette.roles), [...PALETTE_ROLE_KEYS],
    "The four palette roles stay structural so six images can agree on which colour plays which part");
  expectCode(() => validateSuiteStyleContract({ ...contract, mood: ["只有一个"] }), "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, mood: ["温柔", "温柔"] }), "SUITE_STYLE_LIST_DUPLICATE");
  expectCode(() => validateSuiteStyleContract({ ...contract, mood: ["一", "二", "三", "四"] }), "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, negatives: [] }), "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, materialRendering: [] }), "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, backgroundFamily: { ...contract.backgroundFamily, members: ["只有一条"] } }),
    "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, backgroundFamily: { ...contract.backgroundFamily, members: ["同", "同", "异"] } }),
    "SUITE_STYLE_LIST_DUPLICATE");
  expectCode(() => validateSuiteStyleContract({ ...contract, backgroundFamily: { ...contract.backgroundFamily, members: ["甲", "乙", "丙", "丁", "戊", "己"] } }),
    "SUITE_STYLE_LIST_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, extraKey: true }), "SUITE_STYLE_SCHEMA_INVALID");
  expectCode(() => validateSuiteStyleContract({ ...contract, contractVersion: "suite-style-contract-v1" }), "SUITE_STYLE_VERSION_INVALID");

  // Market and language are configuration the caller states, not creative decisions the model makes.
  assert.equal(contract.targetMarket, "north_america", "The contract records the target market");
  assert.equal(contract.copyLanguage, "en", "The contract records the on-image copy language");
  assert.equal(createSuiteStyleContract({ ...draft(), targetMarket: "south_east_asia", copyLanguage: "zh" }).copyLanguage, "zh",
    "A caller may state a different copy language");
  expectCode(() => validateSuiteStyleContract({ ...contract, copyLanguage: "ja" }), "SUITE_STYLE_COPY_LANGUAGE_UNSUPPORTED");
  assert.equal(suiteStyleFingerprint(createSuiteStyleContract({ ...draft(), copyLanguage: "zh" })), contract.fingerprint,
    "The fingerprint covers the style, not the market configuration");
  expectCode(() => validateSuiteStyleContract({ ...contract, userStyleBrief: "  " }), "SUITE_STYLE_TEXT_REQUIRED");

  // --- platform compliance is injected, not requested ----------------------------------
  assert.equal(PLATFORM_REQUIRED_NEGATIVES.length >= 3, true, "A platform compliance floor exists");
  assert.equal(PLATFORM_REQUIRED_NEGATIVES.some((negative) => /competitor/i.test(negative)), true,
    "The compliance floor covers competitor identity");
  assert.equal(Object.prototype.hasOwnProperty.call(contract, "platformNegatives"), false,
    "Platform negatives are injected at compile time and are not part of the contract the model returns");
  // Suite-specific negatives are free text: the model is not restricted to a negative vocabulary.
  const suiteSpecific = createSuiteStyleContract(draft({ negatives: ["不要在画面里出现手写便签", "不要出现镜面反射里的摄影灯"] }));
  assert.equal(suiteSpecific.negatives.length, 2, "Suite-specific negatives may be written freely");

  // --- fingerprint: reproducible exact match, honestly not a similarity measure ---------
  const rebuilt = createSuiteStyleContract(draft());
  assert.equal(rebuilt.fingerprint, contract.fingerprint, "The same style re-created produces the same fingerprint");
  assert.equal(/^[a-f0-9]{16}$/.test(contract.fingerprint), true, "Fingerprints are 16 hex characters");
  assert.equal(assertFingerprintMatches(contract), true, "A contract validates against its own fingerprint");
  expectCode(() => assertFingerprintMatches({ ...contract, density: "画面饱满" }), "SUITE_STYLE_FINGERPRINT_MISMATCH");

  const respaced = createSuiteStyleContract(draft({
    lighting: { ...draft().lighting, keyLight: "  左前上方大柔光箱，几乎贴顶  " }
  }));
  assert.equal(respaced.fingerprint, contract.fingerprint, "Surrounding whitespace must not change the fingerprint");
  const repunctuated = createSuiteStyleContract(draft({ density: "疏朗 留白占画面一半以上" }));
  assert.equal(repunctuated.fingerprint, contract.fingerprint,
    "Punctuation and spacing inside a value are normalised away before hashing");

  // Documented limitation: free text means wording changes do change the fingerprint, so this is an
  // exact-match detector. Semantic "these two suites look alike" comparison belongs elsewhere.
  const reworded = createSuiteStyleContract(draft({
    lighting: { ...draft().lighting, keyLight: "左前上方一盏大柔光箱，位置几乎贴顶" }
  }));
  assert.notEqual(reworded.fingerprint, contract.fingerprint,
    "Rewording a style value changes the fingerprint: it is an exact-match detector, not a similarity measure");
  assert.equal(normalizeText("豆沙粉，接近 #C98B8B。"), normalizeText("豆沙粉接近#C98B8B"),
    "Text normalisation removes punctuation, spacing and case before hashing");

  const briefsDiffer = createSuiteStyleContract(draft({ userStyleBrief: "换个说法：柔雾豆沙、轻奢质感" }));
  assert.equal(briefsDiffer.fingerprint, contract.fingerprint,
    "The brief is excluded from the fingerprint so the same style from differently worded briefs still collides");

  // --- the example is structure, not content -------------------------------------------
  const example = getPromptContract("suite_style_contract").example;
  assert.equal(/lip |gloss|makeup|blush|acrylic|tray/i.test(JSON.stringify(example)), false,
    "The example belongs to a different product category, so any reuse stands out as wrong content");
  assert.equal(typeof CONTAMINATION_THRESHOLD, "number", "A contamination threshold is declared");
  assert.equal(CONTAMINATION_THRESHOLD > 0.5, true, "The threshold is strict enough to catch copying");
  assert.equal(overlapRatio("alpha beta gamma delta", "alpha beta gamma delta") > 0.99, true, "An identical string is a full overlap");
  assert.equal(overlapRatio("alpha beta gamma delta", "wholly unrelated wording here") < 0.2, true, "Unrelated wording barely overlaps");
  assert.deepEqual(findExampleReuse(draft(), example, ["palette.roles.primary"]), [],
    "A brief-derived value is not reported as reuse");
  assert.equal(findExampleReuse(example, example, ["palette.roles.primary", "lighting.keyLight"]).length, 2,
    "An answer copied from the example is reported field by field");

  const guardFail = (code, message, details) => {
    const error = new Error(message);
    error.details = { ...details, repairable: true, contractCode: code };
    throw error;
  };
  assert.throws(
    () => assertNoExampleReuse({ output: example, example, paths: [...STYLE_CONTRACT_PATHS], fail: guardFail, label: "风格契约" }),
    (error) => error.details.contractCode === "CONTRACT_EXAMPLE_REUSED" && error.details.repairable === true,
    "Copying the example must be a repairable failure, not a silent success"
  );
  assert.doesNotThrow(
    () => assertNoExampleReuse({ output: draft(), example, paths: [...STYLE_CONTRACT_PATHS], fail: guardFail, label: "风格契约" }),
    "A contract answering the brief passes the guard"
  );

  // The live failure this guard exists for: every field equal to the example, while every schema check
  // passed. Without the guard the copy is invisible.
  assert.throws(
    () => assertNoExampleReuse({ output: example, example, paths: ["density"], fail: guardFail, label: "风格契约" }),
    /CONTRACT_EXAMPLE_REUSED|示例/,
    "Even a single copied field is caught"
  );

  // --- reference vocabulary is advisory ------------------------------
  assert.equal(STYLE_CONTRACT_POLICY.includes("inspiration only"), true, "The policy states the vocabulary is inspiration");
  assert.equal(STYLE_CONTRACT_POLICY.includes("no list you must choose from"), true,
    "The policy explicitly denies that the answer must come from a list");
  assert.equal(STYLE_CONTRACT_POLICY.includes("Be specific rather than tidy"), true,
    "The policy asks for specific wording over tidy tokens");
  assert.equal(STYLE_CONTRACT_POLICY.includes("do not restate them"), true,
    "The policy tells the model not to restate platform negatives");

  // --- background assignment across a suite -----------------------------------------------
  const assignment = assignBackgroundMembers(contract, SLOTS);
  assert.deepEqual(Object.keys(assignment), SLOTS, "Every slot receives a background member");
  assert.equal(assignment.hero === assignment.core_selling_point, false, "Adjacent slots must not share a backdrop");
  assert.deepEqual(assignBackgroundMembers(contract, SLOTS), assignment, "Assignment must be deterministic for a contract");
  assert.equal(new Set(SLOTS.map((slot) => assignment[slot])).size, 3, "Only declared members may be assigned");

  // --- agent: task payload ----------------------------------------------------------------
  const task = buildStyleContractTask({ userStyleBrief: "  豆沙色，温柔雾面  " });
  assert.equal(task.userStyleBrief, "豆沙色，温柔雾面", "The brief is trimmed and kept verbatim");
  assert.equal(typeof task.referenceVocabulary.lightingSetup, "object", "The model receives the reference vocabulary");
  assert.equal(task.referenceVocabularyNote.includes("不必"), true, "The task marks the vocabulary as optional");
  assert.deepEqual(task.platformNegativesHandledBySystem, [...PLATFORM_REQUIRED_NEGATIVES],
    "The task tells the model which negatives the system already handles");
  expectErrorCode(() => buildStyleContractTask({ userStyleBrief: "   " }), "VALIDATION_ERROR");
  expectErrorCode(() => buildStyleContractTask({}), "VALIDATION_ERROR");
  assert.equal(buildStyleContractTask({ userStyleBrief: "x", referenceAnnotations: [{ fieldId: "D08.F058", value: "白底棚拍" }] }).referenceObservations.length, 1,
    "Reference observations may inform the reading of the brief");

  // --- agent: happy path, envelope and repair ------------------------------------------------
  const messages = [];
  const ok = await extractSuiteStyleContract({ userStyleBrief: "豆沙色系，温柔雾面" }, {
    config: { provider: "mock" },
    requestCompletion: async (sent) => {
      messages.push(sent);
      return { rawContent: JSON.stringify(draft()), data: { model: "mock-resolved", usage: { prompt_tokens: 10, completion_tokens: 20 } } };
    }
  });
  assert.equal(ok.repaired, false, "A first-attempt contract must not be marked repaired");
  assert.equal(ok.contract.fingerprint, contract.fingerprint, "The agent returns a validated contract");
  assert.equal(ok.contractVersion, "suite_style_contract.v2", "The agent reports the prompt-contract version it enforced");
  assert.equal(ok.contract.contractVersion, SUITE_STYLE_CONTRACT_VERSION, "The validated contract carries its own structure version");
  assert.equal(ok.provenance.provider, "mock", "Provenance records the provider that produced the contract");
  assert.equal(ok.provenance.model, "mock-resolved", "Provenance records the resolved model from the response body");
  assert.deepEqual(ok.provenance.usage, { prompt_tokens: 10, completion_tokens: 20 }, "Provenance records token usage when the provider reports it");
  assert.match(messages[0][0].content, /suite_style_contract\.v2/, "The system prompt carries the contract instruction");

  const enveloped = await extractSuiteStyleContract({ userStyleBrief: "豆沙色系" }, {
    config: { provider: "mock" },
    requestCompletion: async () => ({ rawContent: JSON.stringify({ suiteStyleContract: draft() }), data: {} })
  });
  assert.equal(enveloped.contract.fingerprint, contract.fingerprint, "An enveloped response is unwrapped");

  let repairCalls = 0;
  const repaired = await extractSuiteStyleContract({ userStyleBrief: "豆沙色系" }, {
    config: { provider: "mock" },
    requestCompletion: async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return { rawContent: JSON.stringify(draft({ mood: ["只有一个"] })), data: {} };
      }
      return { rawContent: JSON.stringify(draft()), data: {} };
    }
  });
  assert.equal(repaired.repaired, true, "A repaired contract must be reported as repaired");
  assert.equal(repaired.contract.fingerprint, contract.fingerprint, "A repaired contract is fully validated");
  assert.equal(repairCalls, 2, "An invalid style response must trigger exactly one repair attempt");

  await assert.rejects(() => extractSuiteStyleContract({ userStyleBrief: "豆沙色系" }, {
    config: { provider: "mock" },
    requestCompletion: async () => ({ rawContent: "not json at all", data: {} })
  }), "An unparseable response must fail rather than silently default the style");

  assert.equal(getPromptContract("suite_style_contract").example.backgroundFamily.members.length >= 3, true,
    "The contract example demonstrates filled descriptive values, not a blank template");
  assert.equal(suiteStyleFingerprint(contract), contract.fingerprint, "The fingerprint function is stable and reusable");
  console.log(JSON.stringify({ ok: true, cases: 74 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
