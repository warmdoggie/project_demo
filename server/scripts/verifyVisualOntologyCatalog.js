const { getOntologyCatalog, validateOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const { enumerateApplicabilityContexts, selectApplicableFields, validateApplicabilityEnvelope } = require("../visualOntology/annotationSchema");
const fixture = require("../fixtures/visual-ontology-v0.1.json");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}
function expectError(action, code) {
  try { action(); } catch (error) { expect(error.code === code, `Expected ${code}, received ${error.code}`); return; }
  throw new Error(`Expected ${code} to be thrown`);
}

const catalog = getOntologyCatalog();
const flagKeys = ["hasCopy", "hasPerson", "hasProps", "isSuite", "isComparison", "isSkuSeries"];
const context = (category, slotId, flags = {}) => Object.fromEntries([
  ["category", category],
  ["slotId", slotId],
  ...flagKeys.map((key) => [key, flags[key] === true])
]);
const contexts = enumerateApplicabilityContexts(catalog);
expect(validateApplicabilityEnvelope(catalog), "Exhaustive applicability envelope must validate");
const reachedFields = new Set();
const reachedTags = new Set();
let minimumCount = Infinity;
let maximumCount = -Infinity;
let maximumContext;
contexts.forEach((applicabilityContext) => {
  const applicable = selectApplicableFields(applicabilityContext);
  const count = applicable.length;
  applicable.forEach((field) => {
    reachedFields.add(field.fieldId);
    field.activationTags.forEach((tag) => reachedTags.add(tag));
  });
  minimumCount = Math.min(minimumCount, count);
  if (count > maximumCount) {
    maximumCount = count;
    maximumContext = applicabilityContext;
  }
  expect(count >= 35 && count <= 70, `Applicability context must activate 35-70 fields: ${JSON.stringify({ context: applicabilityContext, count })}`);
});
const count = (partial) => selectApplicableFields(context(partial.category, partial.slotId, partial)).length;
expect(count({ category: "cosmetics", slotId: "hero", hasCopy: true, hasPerson: true }) <= 70, "Copy+person must stay within the envelope");
expect(count({ category: "home", slotId: "product_detail", hasProps: true, isComparison: true }) <= 70, "Cross-category combined context must stay within the envelope");
expect(["has_copy", "has_person", "has_props", "is_suite", "is_comparison", "is_sku_series"].every((tag) => reachedTags.has(tag)), "Every activation tag must be reached by exhaustive contexts");
expect(catalog.fields.every((field) => reachedFields.has(field.fieldId) || field.researchOnly === true), "Only explicitly research-only fields may be unreachable");
expect(fixture.platform === "TEMU", "Raw ontology fixture must target TEMU");
expect(fixture.applicabilityModelVersion === "visual-applicability-v2", "Raw fixture must declare the applicability model version");
expect(fixture.supportedCategories.join(",") === "cosmetics,home,electronics,apparel,sports", "Raw fixture must declare supported categories");
expect(fixture.supportedSlots.join(",") === "hero,product_detail", "Raw fixture must declare supported slots");
expect(fixture.genericFallback.categories.join(",") === "*" && fixture.genericFallback.slots.join(",") === "*", "Raw fixture must declare generic wildcard fallback metadata");
const unsupportedCatalog = JSON.parse(JSON.stringify(fixture));
unsupportedCatalog.supportedCategories[0] = "toys";
expectError(() => validateOntologyCatalog(unsupportedCatalog), "VISUAL_ONTOLOGY_INVALID");
const belowEnvelopeCatalog = JSON.parse(JSON.stringify(fixture));
belowEnvelopeCatalog.fields.slice(0, 40).forEach((field) => { field.applicableCategories = ["home"]; });
expectError(() => validateOntologyCatalog(belowEnvelopeCatalog), "VISUAL_ONTOLOGY_INVALID");
const missingActivationCatalog = JSON.parse(JSON.stringify(fixture));
missingActivationCatalog.fields.forEach((field) => { field.activationTags = field.activationTags.filter((tag) => tag !== "is_comparison"); });
expectError(() => validateOntologyCatalog(missingActivationCatalog), "VISUAL_ONTOLOGY_INVALID");
const invalidProfileScopeCatalog = JSON.parse(JSON.stringify(fixture));
invalidProfileScopeCatalog.applicabilityProfiles[0].categories = ["toys"];
expectError(() => validateOntologyCatalog(invalidProfileScopeCatalog), "VISUAL_ONTOLOGY_INVALID");
const unreachableFieldCatalog = JSON.parse(JSON.stringify(fixture));
unreachableFieldCatalog.fields.find((field) => field.fieldId === "D02.F015").activationTags = ["has_copy"];
expectError(() => validateOntologyCatalog(unreachableFieldCatalog), "VISUAL_ONTOLOGY_INVALID");
expect(fixture.missingValueStates?.join(",") === "not_applicable,not_observable,unknown", "Raw fixture must define missing-value states");
expect(fixture.fields.length === 120, "Raw ontology fixture must contain 120 fields");
expect(fixture.fields.every((field) => ["fieldId", "ordinal", "domainId", "nameZh", "definition", "evidenceType", "dataType", "allowedValues", "applicableCategories", "applicableSlots", "activationTags", "notApplicableTags", "generationMapping", "constraintStrength", "evaluationMethod", "errorSeverity", "researchOnly", "version"].every((key) => key in field)), "Raw fixture fields must include required metadata");
expect(catalog.version === "visual-ontology-v0.1", "Ontology version must be stable");
expect(catalog.domains.length === 15, "Ontology must contain 15 domains");
expect(catalog.fields.length === 120, "Ontology must contain 120 fields");
expect(new Set(catalog.fields.map((field) => field.fieldId)).size === 120, "Field ids must be unique");
expect(catalog.fields.every((field, index) => field.ordinal === index + 1), "Field ordinals must be continuous");
expect(catalog.fields.every((field) => field.definition && field.dataType && field.evaluationMethod), "Every field must be operationally defined");
console.log(JSON.stringify({ ok: true, domains: 15, fields: 120, contexts: contexts.length, minimumCount, maximumCount, maximumContext }, null, 2));
