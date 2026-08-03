const { compileVisualConstraintPack, validateVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { getPattern } = require("../visualOntology/patternCatalog");

function expect(condition, message) {
  if (!condition) throw new Error(message);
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

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function heroInput(overrides = {}) {
  return {
    factRegistry: {
      facts: [
        { factId: "product_name", type: "product_name", value: "NOVA Lip Gloss", sourceRole: "product_identity", sourceRef: "product_name" },
        { factId: "brand_name", type: "brand", value: "NOVA", sourceRole: "product_brand", sourceRef: "brand_name" },
        { factId: "package_text_001", type: "package_text", value: "NOVA", sourceRole: "product_copy", sourceRef: "package_text_001" },
        { factId: "color_001", type: "color", value: "silver", sourceRole: "product_identity", sourceRef: "color_001", fieldId: "D03.F019" },
        { factId: "sku_001", type: "registered_sku", value: "03 Rose", sourceRole: "product_sku", sourceRef: "sku_001" }
      ]
    },
    fabeEntries: [{
      claimId: "fabe_001", feature: "Silicone applicator", advantage: "precise lip edge", benefit: "controlled application",
      evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary", status: "approved", source: "user_verified"
    }],
    observations: [{ observationId: "obs_001", fieldId: "D03.F019", operator: "equals", value: "silver", confidence: 0.92, sourceRef: "observation:obs_001", affects: "identity" }],
    pattern: getPattern("cosmetics.hero.product_effect.v0"),
    slotId: "hero",
    ...overrides
  };
}

const pack = compileVisualConstraintPack(heroInput());
expect(validateVisualConstraintPack(pack) === true, "A compiled pack must validate");
const sections = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const ruleCount = sections.reduce((count, section) => count + pack[section].length, 0);
expect(ruleCount >= 15 && ruleCount <= 30, "Pack must retain 15-30 real rules");
expect(pack.identityLocks.some((rule) => rule.sourceRef === "brand_name"), "Brand identity lock must cite brand_name");
expect(pack.negativeConstraints.some((rule) => rule.code === "competitor_identity"), "Pattern competitor identity negative must compile");
expect(["competitor_identity", "unverified_claim", "incorrect_sku"].every((code) => pack.negativeConstraints.some((rule) => rule.code === code)), "All pattern forbidden negatives must compile");
expect(pack.compositionTargets.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("silver")), "High-confidence observation must compile");
expect(!pack.compositionTargets.some((rule) => rule.text.includes("gold")), "Product observation must outrank gold pattern target");

const silverOverGold = heroInput();
silverOverGold.factRegistry.facts = [silverOverGold.factRegistry.facts.find((fact) => fact.factId === "color_001")];
silverOverGold.pattern.stablePatterns.push({ fieldId: "D03.F019", operator: "equals", value: "gold" });
const overridePack = compileVisualConstraintPack(silverOverGold);
expect(overridePack.identityLocks.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("silver")), "Own-product silver fact must compile");
expect(!overridePack.compositionTargets.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("gold")), "Own-product silver fact must override gold pattern target");

const unapproved = compileVisualConstraintPack(heroInput({ fabeEntries: [{ ...heroInput().fabeEntries[0], status: "pending", source: "user_submitted" }] }));
expect(!unapproved.requiredVisuals.some((rule) => rule.sourceRef === "fabe_001"), "Unapproved FABE must not compile to visuals");
expect(!unapproved.copyRules.some((rule) => rule.sourceRef === "fabe_001"), "Unapproved FABE must not compile to copy");

const missingFabeSource = heroInput();
delete missingFabeSource.fabeEntries[0].source;
expectError(() => compileVisualConstraintPack(missingFabeSource), "VISUAL_CONSTRAINT_FABE_INVALID");
expectError(() => compileVisualConstraintPack(heroInput({ fabeEntries: [{ ...heroInput().fabeEntries[0], source: "user_submitted" }] })), "VISUAL_CONSTRAINT_FABE_INVALID");

const lowConfidencePack = compileVisualConstraintPack(heroInput({
  fabeEntries: [],
  observations: [{ observationId: "obs_low", fieldId: "D03.F019", operator: "equals", value: "silver", confidence: 0.4, sourceRef: "observation:obs_low", affects: "identity" }]
}));
expect(lowConfidencePack.manualReviewTriggers.some((rule) => rule.sourceRef === "observation:obs_low"), "Low-confidence identity observations must require manual review");

const lowConfidenceCopyPack = compileVisualConstraintPack(heroInput({
  fabeEntries: [],
  observations: [{ observationId: "obs_low_copy", fieldId: "D06.F042", operator: "equals", value: "soft focus", confidence: 0.4, sourceRef: "observation:obs_low_copy", affects: "copy" }]
}));
expect(lowConfidenceCopyPack.manualReviewTriggers.some((rule) => rule.sourceRef === "observation:obs_low_copy"), "Low-confidence copy observations must require manual review");
expect(sections.filter((section) => section !== "manualReviewTriggers").every((section) => !lowConfidenceCopyPack[section].some((rule) => rule.sourceRef === "observation:obs_low_copy")), "Low-confidence copy observations must stay out of hard and target sections");

expectError(() => compileVisualConstraintPack(heroInput({
  factRegistry: { facts: [{ factId: "ingredient_001", type: "ingredient", value: "Gold dust", sourceRole: "competitor_reference", sourceRef: "competitor:ingredient" }] }
})), "VISUAL_CONSTRAINT_REFERENCE_POLLUTION");

[
  ["product_identity", "product_name"], ["product_brand", "brand"], ["product_copy", "package_text"], ["product_ingredient", "ingredient"],
  ["product_claim", "claim"], ["product_certification", "certification"], ["product_sku", "registered_sku"], ["product_accessory", "accessory"]
].forEach(([sourceRole, type], index) => expectError(() => compileVisualConstraintPack(heroInput({
  factRegistry: { facts: [{ factId: `polluted_${index}`, type, value: "reference value", sourceRole: "style_reference", sourceRef: `reference:${index}` }] }
})), "VISUAL_CONSTRAINT_REFERENCE_POLLUTION"));

const contradictory = copy(heroInput());
contradictory.observations.push({ observationId: "obs_002", fieldId: "D03.F019", operator: "equals", value: "gold", confidence: 0.92, sourceRef: "observation:obs_002", affects: "identity" });
expectError(() => compileVisualConstraintPack(contradictory), "VISUAL_CONSTRAINT_CONFLICT");

const duplicateText = copy(pack);
duplicateText.styleDirections.push({ ...duplicateText.identityLocks[0], text: "different text" });
expectError(() => validateVisualConstraintPack(duplicateText), "VISUAL_CONSTRAINT_DUPLICATE_CODE");

const duplicateFill = copy(pack);
for (let index = 0; index < 15; index += 1) duplicateFill.identityLocks.push({ ...duplicateFill.identityLocks[0] });
expectError(() => validateVisualConstraintPack(duplicateFill), "VISUAL_CONSTRAINT_DUPLICATE_CODE");

function publicConflictPack(leftOperator, leftValue, rightOperator, rightValue) {
  const forged = copy(pack);
  forged.identityLocks[0] = { ...forged.identityLocks[0], code: "public_left", fieldId: "public.field", operator: leftOperator, value: leftValue };
  forged.identityLocks[1] = { ...forged.identityLocks[1], code: "public_right", fieldId: "public.field", operator: rightOperator, value: rightValue };
  return forged;
}

expectError(() => validateVisualConstraintPack(publicConflictPack("equals", "silver", "equals", "gold")), "VISUAL_CONSTRAINT_CONFLICT");
expectError(() => validateVisualConstraintPack(publicConflictPack("range", [1, 2], "range", [3, 4])), "VISUAL_CONSTRAINT_CONFLICT");
expectError(() => validateVisualConstraintPack(publicConflictPack("equals", 5, "range", [1, 4])), "VISUAL_CONSTRAINT_CONFLICT");

const pack14 = copy(pack);
let retained = 0;
sections.forEach((section) => {
  pack14[section] = pack14[section].filter(() => {
    retained += 1;
    return retained <= 14;
  });
});
expectError(() => validateVisualConstraintPack(pack14), "VISUAL_CONSTRAINT_RULE_COUNT_INVALID");
const pack31 = copy(pack);
pack31.styleDirections.push({ code: "unique_31", text: "extra real rule", strength: "direction", priority: 100, sourceRef: "brand_name", fieldId: null });
expectError(() => validateVisualConstraintPack(pack31), "VISUAL_CONSTRAINT_RULE_COUNT_INVALID");

const missingProvenance = copy(pack);
missingProvenance.provenance = missingProvenance.provenance.filter((record) => record.sourceRef !== "brand_name");
expectError(() => validateVisualConstraintPack(missingProvenance), "VISUAL_CONSTRAINT_PACK_INVALID");

const mandatoryOverflow = heroInput();
mandatoryOverflow.pattern.forbiddenElements = Array.from({ length: 31 }, (_, index) => `mandatory_negative_${index}`);
expectError(() => compileVisualConstraintPack(mandatoryOverflow), "VISUAL_CONSTRAINT_MANDATORY_OVERFLOW");

console.log(JSON.stringify({ ok: true, rules: ruleCount, negative: "competitor_identity" }, null, 2));
