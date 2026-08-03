const { compilePromptItem } = require("../services/promptCompiler");
const { renderVisualConstraintSections } = require("../visualOntology/promptConstraintAdapter");
const expectedBaselineV2 = require("./fixtures/promptVisualConstraintBaselineV2.json");
const { createPromptVisualConstraintInputs } = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) { if (!condition) throw new Error(message); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function withoutPack(input) { const normalized = copy(input); delete normalized.constraints.visualConstraintPack; return normalized; }
function withoutFingerprint(value) { const normalized = copy(value); delete normalized.inputFingerprint; return normalized; }
function expectError(action, code) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error && error.code === code, `Expected ${code}, received ${error?.code}`);
}

const { baselineInput, optimizedInput } = createPromptVisualConstraintInputs();
expect(JSON.stringify(withoutPack(baselineInput)) === JSON.stringify(withoutPack(optimizedInput)), "Baseline and optimized inputs must differ only by visualConstraintPack");
const baseline = compilePromptItem(baselineInput);
const optimized = compilePromptItem(optimizedInput);
expect(Buffer.from(baseline.renderedPromptText).equals(Buffer.from(expectedBaselineV2.renderedPromptText)), "No-pack prompt text must remain byte-for-byte compatible");
const expectedBaselineV3 = copy(expectedBaselineV2);
expectedBaselineV3.versions.compilerVersion = "prompt-compiler-v3";
expect(JSON.stringify(withoutFingerprint(baseline)) === JSON.stringify(withoutFingerprint(expectedBaselineV3)), "No-pack execution package may differ only by compiler version");
expect(!baseline.renderedPromptText.includes("结构化视觉要求"), "Baseline prompt must not contain optimized visual sections");
expect(optimized.renderedPromptText.includes("结构化视觉要求") && optimized.renderedPromptText.includes("商品身份与事实优先"), "Optimized prompt must contain validated visual sections and priority policy");
expect(optimized.renderedPromptText.includes("- Render sku_color exactly as silver [sku_001_color]"), "Rendered rules must retain canonical fact source references");
for (const section of ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"]) {
  for (const item of optimizedInput.constraints.visualConstraintPack[section]) {
    expect(optimized.renderedPromptText.includes(`- ${item.text} [${item.sourceRef}]`), `Rendered ${section} rule must retain source reference`);
  }
}
expect(optimized.inputFingerprint !== baseline.inputFingerprint, "Visual constraint pack must change the input fingerprint");
expect(JSON.stringify(compilePromptItem(baselineInput)) === JSON.stringify(baseline), "Baseline recompilation must be deterministic");
expect(JSON.stringify(compilePromptItem(optimizedInput)) === JSON.stringify(optimized), "Optimized recompilation must be deterministic");
const invalidInput = copy(optimizedInput);
invalidInput.constraints.visualConstraintPack = { identityLocks: [] };
expectError(() => compilePromptItem(invalidInput), "VISUAL_CONSTRAINT_PACK_INVALID");
expect(renderVisualConstraintSections(null) === null, "No visual pack must render no extra sections");

console.log(JSON.stringify({ ok: true }, null, 2));
