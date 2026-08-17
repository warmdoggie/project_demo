const { compilePromptItem } = require("../services/promptCompiler");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { compileVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { renderVisualConstraintSections } = require("../visualOntology/promptConstraintAdapter");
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
expectError(() => renderVisualConstraintSections(unlocalizableArtifact, unlocalizableFixture.dependencies, unlocalizableFixture.authority), "VISUAL_CONSTRAINT_REVIEW_LOCALIZATION_MISSING");
const baseline = compilePromptItem(baselineInput);
const optimized = compilePromptItem(optimizedInput);
expect(Buffer.from(baseline.renderedPromptText).equals(Buffer.from(expectedBaselineV2.renderedPromptText)), "No-pack prompt text must remain byte-for-byte compatible");
const expectedBaselineV3 = copy(expectedBaselineV2);
expectedBaselineV3.versions.compilerVersion = "prompt-compiler-v3";
expect(JSON.stringify(withoutFingerprint(baseline)) === JSON.stringify(withoutFingerprint(expectedBaselineV3)), "No-pack execution package may differ only by compiler version");
expect(!baseline.renderedPromptText.includes("[platform:product_retouch_policy]"), "Baseline prompt must not contain optimized visual rules");
expect(optimized.renderedPromptText.includes("- 严格保持产品形状"), "Optimized prompt must contain localized verified visual rules");
expect(artifact.payload.identityLocks.some((item) => item.sourceKey === "fact:sku_001_color"), "Signed rules must retain canonical typed fact source identities");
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
