const { compilePromptItem } = require("../services/promptCompiler");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { compileVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { renderVisualConstraintSections, renderVerifiedConstraintRule } = require("../visualOntology/promptConstraintAdapter");
const expectedBaselineV2 = require("./fixtures/promptVisualConstraintBaselineV2.json");
const { createPromptVisualConstraintInputs, createVisualConstraintFixture } = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) { if (!condition) throw new Error(message); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function withoutPack(input) { const normalized = copy(input); delete normalized.constraints.visualConstraintPack; return normalized; }
function withoutFingerprint(value) { const normalized = copy(value); delete normalized.inputFingerprint; return normalized; }
function expectError(action, code) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error && error.code === code, `Expected ${code}, received ${error?.code || error?.message}`);
}

function expectErrorCode(action, code) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error?.code === code, `Expected ${code}, received ${error?.code || error?.message}`);
}

const ruleContext = { allowedOriginals: ["FRAME", "SKU 03", "Rose Gold", "120 × 20 mm"] };
expect(renderVerifiedConstraintRule({ code: "annotation_D03.F020", fieldId: "D03.F020", operator: "equals", value: "balanced", text: "视觉平衡: balanced" }, ruleContext).includes("均衡"), "Annotation equals rules retain their exact localized value");
expect(renderVerifiedConstraintRule({ code: "pattern_cosmetics.hero.product_effect.v0_1", fieldId: "D02.F010", operator: "includes", value: ["hero", "detail"], text: "Pattern target" }, ruleContext).includes("主视觉、细节特写"), "Pattern includes rules retain every localized value");
expect(renderVerifiedConstraintRule({ code: "pattern_cosmetics.hero.product_effect.v0_2", fieldId: "D04.F027", operator: "range", value: [1, 2], text: "Pattern target" }, ruleContext).includes("1 至 2"), "Pattern range rules retain exact numeric bounds");
expect(renderVerifiedConstraintRule({ code: "pattern_cosmetics.hero.product_effect.v0_3", fieldId: "D02.F010", operator: "excludes", value: ["comparison"], text: "Pattern target" }, ruleContext).includes("效果对比"), "Pattern excludes rules retain their exact localized value");
expect(renderVerifiedConstraintRule({ code: "incorrect_sku", fieldId: null, strength: "negative", sourceKey: "pattern:cosmetics.hero.product_effect.v0", text: "Do not include incorrect_sku" }, ruleContext).includes("不得出现不正确的商品编号"), "Approved-pattern forbidden rules render in Chinese");
expect(renderVerifiedConstraintRule({ code: "pattern_style_cosmetics.hero.product_effect.v0", fieldId: null, operator: undefined, value: undefined, text: "Use the approved pattern direction while avoiding cosmetics-heavy" }, ruleContext).includes("采用已批准模式方向"), "Approved pattern style rules render without a field id");
expect(renderVerifiedConstraintRule({ code: "fabe_visual_test", fieldId: null, text: "Show 使用 FRAME SKU Logo TEMU 5 ml" }, ruleContext).includes("FRAME SKU Logo TEMU 5 ml"), "Permitted FABE originals remain exact");
expect(renderVerifiedConstraintRule({ code: "fabe_visual_test", fieldId: null, text: "Show 使用 FRAME" }, { allowedOriginals: [] }).includes("FRAME"), "Recognized FABE rules no longer require English originals to be allowlisted for language review");
expect(renderVerifiedConstraintRule({ code: "fabe_visual_test", fieldId: null, text: "Show 使用 NOVA" }, ruleContext).includes("NOVA"), "Recognized FABE rules accept mixed-language visual descriptions");
expect(renderVerifiedConstraintRule({ code: "fabe_visual_test", fieldId: null, text: "Show arbitrary English visual" }, ruleContext).includes("arbitrary English visual"), "Recognized FABE rules accept English visual descriptions");
expectErrorCode(() => renderVerifiedConstraintRule({ code: "unknown_rule", fieldId: null, text: "未知规则" }, ruleContext), "VISUAL_CONSTRAINT_REVIEW_LOCALIZATION_MISSING");

const { baselineInput, optimizedInput, artifact, dependencies, authority } = createPromptVisualConstraintInputs();
expect(JSON.stringify(withoutPack(baselineInput)) === JSON.stringify(withoutPack(optimizedInput)), "Baseline and optimized inputs must differ only by the verification context");
const localizedSections = renderVisualConstraintSections(artifact, dependencies, authority);
const localizedText = Object.values(localizedSections).join("\n");
expect(localizedText.includes("严格保持产品形状"), "Verified legacy platform rules render in deterministic Chinese");
expect(localizedText.includes("严格按原文呈现：NOVA"), "Verified product originals remain exact in localized fact rules");
expect(!localizedText.includes("Preserve product shape"), "Verified legacy English rule text does not leak into Chinese review sections");
expect(artifact.payload.identityLocks.some((item) => item.sourceKey === "fact:brand_name"), "Localized rules retain their canonical source keys in the signed artifact");
const unlocalizableFixture = createVisualConstraintFixture({ fabeText: { feature: "English applicator", advantage: "precise edge", benefit: "controlled application" } });
const unlocalizableArtifact = compileVisualConstraintPack(unlocalizableFixture.dependencies, unlocalizableFixture.authority);
const englishConstraintSections = renderVisualConstraintSections(unlocalizableArtifact, unlocalizableFixture.dependencies, unlocalizableFixture.authority);
expect(Object.values(englishConstraintSections).join("\n").includes("English applicator"), "Signed visual constraints accept English descriptions after signature and schema verification");
const baseline = compilePromptItem(baselineInput);
const optimized = compilePromptItem(optimizedInput);
const expectedUnrestrictedBaselineV2 = copy(expectedBaselineV2);
expectedUnrestrictedBaselineV2.renderedPromptText = expectedUnrestrictedBaselineV2.renderedPromptText
  .replace("柔和亚克力展台", "soft acrylic pedestal");
expect(Buffer.from(baseline.renderedPromptText).equals(Buffer.from(expectedUnrestrictedBaselineV2.renderedPromptText)),
  "No-pack prompt text changes only by preserving the model-provided prop name");
expect(expectedBaselineV2.versions.compilerVersion === "prompt-compiler-v3" && expectedBaselineV2.versions.creativeSchemaVersion === "creative-ir-v2", "Stored baseline intentionally represents the pre-deploy semantic contracts");
const expectedBaselineV5 = copy(expectedUnrestrictedBaselineV2);
expectedBaselineV5.versions.compilerVersion = "prompt-compiler-v5";
expectedBaselineV5.versions.creativeSchemaVersion = "creative-ir-v3";
expect(JSON.stringify(withoutFingerprint(baseline)) === JSON.stringify(withoutFingerprint(expectedBaselineV5)), "No-pack execution package differs from the stored baseline only by the intentional current semantic versions");
expect(!baseline.renderedPromptText.includes("[platform:product_retouch_policy]"), "Baseline prompt must not contain optimized visual rules");
expect(optimized.renderedPromptText.includes("- 严格保持产品形状"), "Optimized prompt must contain localized verified visual rules");
expect(artifact.payload.identityLocks.some((item) => item.sourceKey === "fact:sku_001_color"), "Signed rules must retain canonical typed fact source identities");
expect(optimized.visualConstraintRuleSources.some((rule) => rule.sourceKey === "fact:brand_name" && rule.renderedText.includes("NOVA")), "Execution package retains per-rendered-rule source mappings");
expect(optimized.visualConstraintRuleSources.some((rule) => rule.code === "annotation_D03.F020" && rule.value === "balanced" && rule.renderedText.includes("均衡")), "Execution package retains structured rule values with their rendered Chinese meaning");
expect(!optimized.renderedPromptText.includes("fact:brand_name") && !optimized.renderedPromptText.includes("fabe:"), "Source mappings stay out of the review prompt body");
for (const section of ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"]) {
  for (const item of artifact.payload[section]) {
    expect(artifact.payload.sourceIndex.some((source) => source.sourceKey === item.sourceKey), `Signed ${section} rule must retain typed source identity`);
  }
}
const explicitSections = renderVisualConstraintSections(artifact, dependencies, authority);
expect(optimized.renderedPromptText.includes(explicitSections.visualRequirements), "Explicit three-argument verification must render the same requirements");
const collisionFixture = createVisualConstraintFixture({ claimId: "brand_name" });
const collisionArtifact = compileVisualConstraintPack(collisionFixture.dependencies, collisionFixture.authority);
const collisionSections = renderVisualConstraintSections(collisionArtifact, collisionFixture.dependencies, collisionFixture.authority);
const collisionText = Object.values(collisionSections).join("\n");
const collisionFabeSource = collisionArtifact.payload.sourceIndex.find((source) => source.sourceType === "fabe" && source.sourceRef === "brand_name");
expect(collisionArtifact.payload.identityLocks.some((item) => item.sourceKey === "fact:brand_name") && collisionFabeSource.sourceKey.startsWith("fabe:"), "Signed artifacts preserve colliding typed fact and FABE identities");
expect(!collisionText.includes("[fact:brand_name]"), "Review rendering keeps typed source identifiers out of the Chinese prompt body");
expect(optimized.inputFingerprint !== baseline.inputFingerprint, "Signed visual constraint context must change the input fingerprint");
expect(JSON.stringify(compilePromptItem(baselineInput)) === JSON.stringify(baseline), "Baseline recompilation must be deterministic");
expect(JSON.stringify(compilePromptItem(optimizedInput)) === JSON.stringify(optimized), "Optimized recompilation must be deterministic");

const tampered = copy(artifact);
tampered.payload.copyRules[0].text = "cures disease";
expectError(() => renderVisualConstraintSections(tampered, dependencies, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
const wrongAuthority = createHmacArtifactAuthority({ keyId: "wrong-prompt-key", secret: "wrong-prompt-secret" });
expectError(() => renderVisualConstraintSections(artifact, dependencies, wrongAuthority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
const wrongTask = { ...dependencies, taskId: "visual_task_002" };
expectError(() => renderVisualConstraintSections(artifact, wrongTask, authority), "VISUAL_CONSTRAINT_TASK_INVALID");
const wrongManifest = copy(dependencies);
wrongManifest.preparedManifestArtifact.payload.samples[0].normalizedCategory = "home";
expectError(() => renderVisualConstraintSections(artifact, wrongManifest, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
const invalidInput = copy(optimizedInput);
invalidInput.constraints.visualConstraintPack = { artifact: { identityLocks: [] }, dependencies, authority };
expectError(() => compilePromptItem(invalidInput), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expect(renderVisualConstraintSections(null) === null, "No visual pack must render no extra sections");

console.log(JSON.stringify({ ok: true, renderedRules: artifact.payload.sourceIndex.length, compilerVersion: baseline.versions.compilerVersion }, null, 2));
