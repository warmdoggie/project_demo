const { contentDigest } = require("../visualOntology/artifactSchema");
const { compileVisualConstraintPack, validateVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { visualConstraintInput } = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) { if (!condition) throw new Error(message); }
function expectError(action, code) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error && error.code === code, `Expected ${code}, received ${error?.code}`);
}
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function resign(pack) {
  const { contentDigest: ignored, ...payload } = pack;
  return { ...payload, contentDigest: contentDigest(payload) };
}

const input = visualConstraintInput();
const pack = compileVisualConstraintPack(input);
expect(validateVisualConstraintPack(JSON.parse(JSON.stringify(pack))) === true, "Serialized compiled packs must revalidate");
const sections = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const ruleCount = sections.reduce((count, section) => count + pack[section].length, 0);
expect(ruleCount >= 15 && ruleCount <= 30, "Pack must retain 15-30 real rules");
expect(pack.schemaVersion === "visual-constraint-pack-v1" && pack.compilerVersion === "visual-constraint-compiler-v1", "Pack must carry schema and compiler versions");
expect(Object.values(pack.inputDigests).every((digest) => /^[a-f0-9]{64}$/.test(digest)), "Pack must bind all compiler inputs by digest");
expect(pack.identityLocks.some((rule) => rule.sourceRef === "brand_name"), "Canonical fact registry brand must compile");
expect(pack.requiredVisuals.some((rule) => rule.sourceRef === "fabe_001") && pack.copyRules.some((rule) => rule.sourceRef === "fabe_001"), "Digest-approved FABE must compile to visual and copy rules");
expect(pack.compositionTargets.some((rule) => rule.fieldId === "D03.F019"), "Validated annotation observations must compile");
expect(pack.negativeConstraints.some((rule) => rule.code === "competitor_identity"), "Approved pattern negatives must compile");

const tampered = copy(pack);
tampered.copyRules[0].text = "cures disease";
expectError(() => validateVisualConstraintPack(tampered), "VISUAL_CONSTRAINT_PACK_DIGEST_INVALID");

const forgedFabe = copy(input);
forgedFabe.fabeEntries[0].benefit = "cures disease";
expectError(() => compileVisualConstraintPack(forgedFabe), "FABE_APPROVAL_DIGEST_INVALID");
const damagedFacts = copy(input);
damagedFacts.factRegistry.byId.brand_name.value = "FORGED";
expectError(() => compileVisualConstraintPack(damagedFacts), "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID");

const noPatternInput = visualConstraintInput({ category: "home", pattern: false });
const noPatternPack = compileVisualConstraintPack(noPatternInput);
expect(noPatternPack.evaluationRules.some((rule) => rule.code === "evaluate_no_pattern_control"), "Unsupported categories must compile an explicit no-pattern control");
expect(noPatternPack.evaluationRules.some((rule) => rule.text.includes("no-approved-home-pattern")), "No-pattern control bias must remain explicit");

const wrongCategory = copy(input);
wrongCategory.category = "home";
wrongCategory.annotationContext.category = "home";
expectError(() => compileVisualConstraintPack(wrongCategory), "VISUAL_PATTERN_SCOPE_INVALID");
const unresolvedPattern = copy(input);
unresolvedPattern.preparedManifest.provenanceRecords = [];
unresolvedPattern.preparedManifest = resign(unresolvedPattern.preparedManifest);
expectError(() => compileVisualConstraintPack(unresolvedPattern), "VISUAL_PATTERN_SAMPLE_UNRESOLVED");

const conflict = copy(pack);
conflict.compositionTargets[0] = { ...conflict.compositionTargets[0], fieldId: "conflict.field", operator: "equals", value: "left", priority: 300 };
conflict.compositionTargets[1] = { ...conflict.compositionTargets[1], fieldId: "conflict.field", operator: "equals", value: "right", priority: 300 };
expectError(() => validateVisualConstraintPack(resign(conflict)), "VISUAL_CONSTRAINT_CONFLICT");

const pack14 = copy(pack);
let retained = 0;
sections.forEach((section) => { pack14[section] = pack14[section].filter(() => { retained += 1; return retained <= 14; }); });
expectError(() => validateVisualConstraintPack(resign(pack14)), "VISUAL_CONSTRAINT_RULE_COUNT_INVALID");

console.log(JSON.stringify({ ok: true, rules: ruleCount, noPattern: "home/hero" }, null, 2));
