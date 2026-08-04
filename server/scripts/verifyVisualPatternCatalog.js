const { NO_PATTERN_CONTROL_VERSION, PATTERN_SELECTION_SCHEMA_VERSION, createNoPatternControl, getPattern, listPatterns, validatePatternCard } = require("../visualOntology/patternCatalog");
const fixture = require("../fixtures/visual-patterns-cosmetics-v0.1.json");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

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
  throw new Error(`Expected ${code} to be rejected`);
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

const expectedIds = [
  "cosmetics.hero.product_effect.v0",
  "cosmetics.product_detail.lip_texture.v0",
  "cosmetics.sku_series.swatch_grid.v0",
  "cosmetics.comparison.foundation_before_after.v0",
  "cosmetics.product_detail.highlighter_shimmer.v0",
  "cosmetics.ingredients.ingredient_evidence.v0",
  "cosmetics.usage_advice.steps.v0",
  "cosmetics.sku_series.product_lineup.v0"
].sort();
const expectedScopes = {
  "cosmetics.hero.product_effect.v0": "hero",
  "cosmetics.product_detail.lip_texture.v0": "product_detail",
  "cosmetics.sku_series.swatch_grid.v0": "sku_series",
  "cosmetics.comparison.foundation_before_after.v0": "comparison",
  "cosmetics.product_detail.highlighter_shimmer.v0": "product_detail",
  "cosmetics.ingredients.ingredient_evidence.v0": "ingredients",
  "cosmetics.usage_advice.steps.v0": "usage_advice",
  "cosmetics.sku_series.product_lineup.v0": "sku_series"
};
const fixtureBefore = JSON.stringify(fixture);
const allPatterns = fixture.patterns.slice().sort((left, right) => left.patternId.localeCompare(right.patternId));
const heroPatterns = listPatterns({ category: "cosmetics", slotId: "hero" });
const skuSeriesPatterns = listPatterns({ category: "cosmetics", slotId: "sku_series" });

expect(fixture.sourceRoot === "reviewed_ppt_curated_reference", "Pattern source root must identify the curated reference set");
expect(fixture.version === "visual-patterns-cosmetics-v0.1", "Pattern version must be stable");
expect(fixture.patterns.length === 8, "Catalog must contain exactly eight seed cards");
expect(new Set(fixture.patterns.map((pattern) => pattern.patternId)).size === 8, "Pattern ids must be unique");
expect(allPatterns.map((pattern) => pattern.patternId).join(",") === expectedIds.join(","), "Catalog must expose the eight exact seed ids in deterministic order");
expect(fixture.patterns.every((pattern) => pattern.categoryScope.join(",") === "cosmetics" && pattern.slotScope.join(",") === expectedScopes[pattern.patternId]), "Seed cards must retain the required category and slot scopes");
expect(heroPatterns.length >= 1, "Cosmetics hero requires at least one seed pattern");
expect(skuSeriesPatterns.map((pattern) => pattern.patternId).join(",") === "cosmetics.sku_series.product_lineup.v0,cosmetics.sku_series.swatch_grid.v0", "Slot queries must be deterministic and exact");
expect(heroPatterns.every((pattern) => pattern.sampleRefs.length >= 1), "Patterns require sample evidence");
expect(heroPatterns.every((pattern) => pattern.stablePatterns.every((rule) => rule.fieldId && rule.operator)), "Stable rules require ontology mappings");
expect(allPatterns.every((pattern) => pattern.forbiddenElements.includes("competitor_identity") && pattern.forbiddenElements.includes("unverified_claim") && pattern.forbiddenElements.includes("incorrect_sku")), "Patterns must retain required forbidden elements");
expect(JSON.stringify(fixture) === fixtureBefore, "Catalog queries must not mutate the fixture");
const changed = getPattern(expectedIds[0]);
changed.categoryScope[0] = "changed";
expect(getPattern(expectedIds[0]).categoryScope[0] === "cosmetics", "Caller mutations cannot change catalog authority");
expect(NO_PATTERN_CONTROL_VERSION === "no-pattern-control-v2", "Unsupported category-slot controls must use the v2 control schema");
expect(PATTERN_SELECTION_SCHEMA_VERSION === "signed-pattern-selection-v2", "Pattern selections must use the signed v2 payload schema");
const homeControl = createNoPatternControl({ category: "home", slotId: "hero", provenanceRef: "pilot:no-pattern:home:hero", knownBiases: ["cosmetics-only catalog"] });
expect(homeControl.mode === "no_pattern_control" && homeControl.version === "no-pattern-control-v2", "Unsupported home hero must use an explicit v2 no-pattern control");
expectError(() => createNoPatternControl({ category: "cosmetics", slotId: "hero", provenanceRef: "invalid", knownBiases: ["invalid"] }), "VISUAL_PATTERN_CONTROL_INVALID");

expectError(() => listPatterns(), "VISUAL_PATTERN_QUERY_INVALID");
expectError(() => listPatterns({ category: "cosmetics" }), "VISUAL_PATTERN_QUERY_INVALID");
expectError(() => listPatterns({ category: "cosmetics", slotId: " " }), "VISUAL_PATTERN_QUERY_INVALID");
expectError(() => getPattern("missing.pattern.v0"), "VISUAL_PATTERN_NOT_FOUND");

const unknownField = copy(fixture.patterns[0]);
unknownField.stablePatterns[0].fieldId = "D99.F999";
expectError(() => validatePatternCard(unknownField, getOntologyCatalog(), fixture), "VISUAL_PATTERN_RULE_INVALID");
const unknownOperator = copy(fixture.patterns[0]);
unknownOperator.stablePatterns[0].operator = "contains";
expectError(() => validatePatternCard(unknownOperator, getOntologyCatalog(), fixture), "VISUAL_PATTERN_RULE_INVALID");
const invalidRange = copy(fixture.patterns[0]);
invalidRange.stablePatterns[1].value = [2, 1];
expectError(() => validatePatternCard(invalidRange, getOntologyCatalog(), fixture), "VISUAL_PATTERN_RULE_INVALID");
const noEvidence = copy(fixture.patterns[0]);
noEvidence.sampleRefs = [];
expectError(() => validatePatternCard(noEvidence, getOntologyCatalog(), fixture), "VISUAL_PATTERN_SCHEMA_INVALID");
const noBias = copy(fixture.patterns[0]);
noBias.knownBiases = [];
expectError(() => validatePatternCard(noBias, getOntologyCatalog(), fixture), "VISUAL_PATTERN_SCHEMA_INVALID");
const unresolvedRef = copy(fixture.patterns[0]);
unresolvedRef.sampleRefs = ["missing_provenance"];
expectError(() => validatePatternCard(unresolvedRef, getOntologyCatalog(), fixture), "VISUAL_PATTERN_PROVENANCE_INVALID");
const verifiedWithoutBusinessRef = copy(fixture.patterns[0]);
verifiedWithoutBusinessRef.evidenceStrength = "verified_performance";
expectError(() => validatePatternCard(verifiedWithoutBusinessRef, getOntologyCatalog(), fixture), "VISUAL_PATTERN_BUSINESS_EVIDENCE_REQUIRED");
const duplicateIds = copy(fixture);
duplicateIds.patterns[1].patternId = duplicateIds.patterns[0].patternId;
expectError(() => validatePatternCard(duplicateIds.patterns[0], getOntologyCatalog(), duplicateIds), "VISUAL_PATTERN_CATALOG_INVALID");

console.log(JSON.stringify({ ok: true, patterns: allPatterns.length, heroPatterns: heroPatterns.length }, null, 2));
