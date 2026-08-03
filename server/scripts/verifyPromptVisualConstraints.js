const { compilePromptItem } = require("../services/promptCompiler");
const { renderVisualConstraintSections } = require("../visualOntology/promptConstraintAdapter");
const expectedBaselineV2 = require("./fixtures/promptVisualConstraintBaselineV2.json");
const { createPromptVisualConstraintInputs } = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function withoutPack(input) {
  const normalized = copy(input);
  delete normalized.constraints.visualConstraintPack;
  return normalized;
}

function withoutFingerprint(value) {
  const normalized = copy(value);
  delete normalized.inputFingerprint;
  return normalized;
}

function expectError(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

function identityOnlyPack() {
  return {
    identityLocks: Array.from({ length: 15 }, (_, index) => ({
      code: `identity_${index + 1}`,
      text: `Preserve identity ${index + 1}`,
      strength: "hard",
      priority: 500,
      sourceRef: "platform:product_retouch_policy",
      fieldId: null
    })),
    requiredVisuals: [],
    compositionTargets: [],
    styleDirections: [],
    copyRules: [],
    negativeConstraints: [],
    evaluationRules: [],
    manualReviewTriggers: [],
    provenance: [{ sourceRef: "platform:product_retouch_policy", sourceType: "platform" }]
  };
}

function main() {
  const { baselineInput, optimizedInput } = createPromptVisualConstraintInputs();
  expect(JSON.stringify(withoutPack(baselineInput)) === JSON.stringify(withoutPack(optimizedInput)), "Baseline and optimized fixtures must differ only by the visual constraint pack");

  const baseline = compilePromptItem(baselineInput);
  const optimized = compilePromptItem(optimizedInput);
  expect(Buffer.from(baseline.renderedPromptText).equals(Buffer.from(expectedBaselineV2.renderedPromptText)), "No-pack rendered prompt must remain byte-for-byte compatible with the approved v2 baseline");
  const expectedBaselineV3 = copy(expectedBaselineV2);
  expectedBaselineV3.versions.compilerVersion = "prompt-compiler-v3";
  expect(JSON.stringify(withoutFingerprint(baseline)) === JSON.stringify(withoutFingerprint(expectedBaselineV3)), "No-pack execution package may differ from v2 only by compiler version and version-derived fingerprint");
  expect(baseline.inputFingerprint !== expectedBaselineV2.inputFingerprint, "Compiler version bump must derive a new no-pack fingerprint");
  expect(!baseline.renderedPromptText.includes("结构化视觉要求"), "Baseline prompt must not contain structured visual requirements");
  expect(optimized.renderedPromptText.includes("结构化视觉要求"), "Optimized prompt must include structured visual requirements");
  expect(optimized.renderedPromptText.includes("商品身份与事实优先。"), "Optimized prompt must prioritize product identity and facts");
  expect(optimized.renderedPromptText.includes("- Render color exactly as silver [color_001]"), "Rendered visual rules must retain source references");
  expect(optimized.renderedPromptText.indexOf("结构化视觉要求") > optimized.renderedPromptText.indexOf("产品保真要求"), "Visual requirements must follow product identity");
  expect(optimized.renderedPromptText.indexOf("结构化视觉要求") < optimized.renderedPromptText.indexOf("主体、人物、动作与场景"), "Visual requirements must precede subject direction");
  expect(optimized.renderedPromptText.indexOf("结构化视觉证据") < optimized.renderedPromptText.indexOf("本图专属禁止事项"), "Visual evidence must precede negatives");
  expect(optimized.renderedPromptText.indexOf("结构化视觉复核") < optimized.renderedPromptText.indexOf("全套统一视觉规则"), "Visual review must precede suite consistency");
  for (const section of ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"]) {
    for (const item of optimizedInput.constraints.visualConstraintPack[section]) {
      expect(optimized.renderedPromptText.includes(`- ${item.text} [${item.sourceRef}]`), `Rendered ${section} rule must retain its source reference`);
    }
  }
  expect(optimized.inputFingerprint !== baseline.inputFingerprint, "Visual constraint pack must change the input fingerprint");
  expect(JSON.stringify(compilePromptItem(baselineInput)) === JSON.stringify(baseline), "Baseline recompilation must remain deterministic");
  expect(JSON.stringify(compilePromptItem(optimizedInput)) === JSON.stringify(optimized), "Optimized recompilation must remain deterministic");

  const invalidInput = copy(optimizedInput);
  invalidInput.constraints.visualConstraintPack = { identityLocks: [] };
  expectError(() => compilePromptItem(invalidInput), "VISUAL_CONSTRAINT_PACK_INVALID");
  expect(renderVisualConstraintSections(null) === null, "No visual constraint pack must return null sections");
  const emptySections = renderVisualConstraintSections(identityOnlyPack());
  expect(emptySections.visualRequirements.includes("商品身份与事实优先。"), "Visual requirements must retain the priority sentence");
  expect(emptySections.visualEvidence === "" && emptySections.visualReview === "", "Empty visual sections must render as empty strings");

  console.log(JSON.stringify({ ok: true }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
