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
      evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary", status: "approved"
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
expect(pack.compositionTargets.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("silver")), "High-confidence observation must compile");
expect(!pack.compositionTargets.some((rule) => rule.text.includes("gold")), "Product observation must outrank gold pattern target");

const silverOverGold = heroInput();
silverOverGold.factRegistry.facts = [silverOverGold.factRegistry.facts.find((fact) => fact.factId === "color_001")];
silverOverGold.pattern.stablePatterns.push({ fieldId: "D03.F019", operator: "equals", value: "gold" });
const overridePack = compileVisualConstraintPack(silverOverGold);
expect(overridePack.identityLocks.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("silver")), "Own-product silver fact must compile");
expect(!overridePack.compositionTargets.some((rule) => rule.fieldId === "D03.F019" && rule.text.includes("gold")), "Own-product silver fact must override gold pattern target");

const unapproved = compileVisualConstraintPack(heroInput({ fabeEntries: [{ ...heroInput().fabeEntries[0], status: "pending" }] }));
expect(!unapproved.requiredVisuals.some((rule) => rule.sourceRef === "fabe_001"), "Unapproved FABE must not compile to visuals");
expect(!unapproved.copyRules.some((rule) => rule.sourceRef === "fabe_001"), "Unapproved FABE must not compile to copy");

expectError(() => compileVisualConstraintPack(heroInput({
  factRegistry: { facts: [{ factId: "ingredient_001", type: "ingredient", value: "Gold dust", sourceRole: "competitor_reference", sourceRef: "competitor:ingredient" }] }
})), "VISUAL_CONSTRAINT_REFERENCE_POLLUTION");

const contradictory = copy(heroInput());
contradictory.observations.push({ observationId: "obs_002", fieldId: "D03.F019", operator: "equals", value: "gold", confidence: 0.92, sourceRef: "observation:obs_002", affects: "identity" });
expectError(() => compileVisualConstraintPack(contradictory), "VISUAL_CONSTRAINT_CONFLICT");

const duplicateText = copy(pack);
duplicateText.styleDirections.push({ ...duplicateText.identityLocks[0], text: "different text" });
expectError(() => validateVisualConstraintPack(duplicateText), "VISUAL_CONSTRAINT_DUPLICATE_CODE");

console.log(JSON.stringify({ ok: true, rules: ruleCount, negative: "competitor_identity" }, null, 2));
