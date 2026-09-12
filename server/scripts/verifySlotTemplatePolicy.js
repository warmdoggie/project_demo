const assert = require("node:assert/strict");
const { getOntologyCatalog, enumerateApplicabilityContexts } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const {
  SUITE_OWNED_FIELD_IDS,
  TEMPLATE_DOMAINS,
  isTemplateEligibleField,
  selectSuiteOwnedFields,
  selectTemplateFields
} = require("../visualOntology/slotTemplatePolicy");

const catalog = getOntologyCatalog();
const context = { category: "face", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const applicableFields = selectApplicableFields(context);
const templateFields = selectTemplateFields(context);
const suiteOwnedFields = selectSuiteOwnedFields(context);
const fieldById = new Map(catalog.fields.map((field) => [field.fieldId, field]));

function main() {
  assert.equal(templateFields.length + suiteOwnedFields.length, applicableFields.length,
    "Template-eligible and suite-owned fields must partition the applicable set");
  assert.equal(templateFields.length > 0 && suiteOwnedFields.length > 0, true,
    "Both sides of the partition must be non-empty");
  assert.equal(templateFields.every((field) => TEMPLATE_DOMAINS.includes(field.domainId)), true,
    "Only look-and-craft domains may be locked into a template");
  assert.equal(templateFields.some((field) => SUITE_OWNED_FIELD_IDS.includes(field.fieldId)), false,
    "No suite-owned field may appear on the template side");

  // The regression that motivated this policy: a brand name is a per-suite input. If it were locked,
  // every later suite would be forced onto whichever brand the samples happened to share.
  for (const fieldId of ["D01.F001", "D01.F002", "D01.F003", "D01.F004", "D01.F005", "D01.F007"]) {
    assert.equal(isTemplateEligibleField(fieldById.get(fieldId)), false,
      `${fieldId} identifies the product and must never be locked into a template`);
  }
  assert.equal(isTemplateEligibleField(fieldById.get("D01.F002")), false, "品牌与 Logo must never enter a template");

  // Concrete colour values and look values belong to the L1 style contract of the current suite.
  for (const fieldId of ["D07.F051", "D07.F052", "D07.F053", "D08.F059", "D12.F089", "D12.F090", "D12.F093"]) {
    assert.equal(fieldById.has(fieldId), true, `${fieldId} must exist in the ontology for this regression to be meaningful`);
    assert.equal(isTemplateEligibleField(fieldById.get(fieldId)), false,
      `${fieldId} is a look value and belongs to L1, not to a locked template`);
  }
  assert.equal(isTemplateEligibleField(fieldById.get("D06.F044")), false, "光线软硬 is suite texture, owned by L1");
  assert.equal(isTemplateEligibleField(fieldById.get("D06.F042")), true, "主光方向 is a craft choice and may be locked");

  // Quality gates grade output instead of describing a shot, so they are never template content.
  assert.equal(templateFields.some((field) => field.domainId === "D14"), false, "Technical-quality fields must not be locked");
  assert.equal(isTemplateEligibleField(fieldById.get("D14.F106")), false, "AI 伪影与结构错误 must not be locked");
  assert.equal(isTemplateEligibleField(fieldById.get("D02.F010")), false, "图片角色 is the slot itself and carries no template signal");

  // Composition and craft fields stay lockable: that is the entire point of the extraction.
  for (const fieldId of ["D03.F016", "D03.F018", "D03.F019", "D03.F022", "D04.F027", "D05.F035", "D08.F058", "D09.F067"]) {
    assert.equal(isTemplateEligibleField(fieldById.get(fieldId)), true, `${fieldId} describes slot composition and must stay lockable`);
  }
  assert.equal(isTemplateEligibleField(null), false, "A missing field is never template eligible");
  assert.equal(isTemplateEligibleField({ fieldId: "D99.F999", domainId: "D99", generationMapping: "composition_target" }), false,
    "An unknown domain must default to not lockable");

  // Identity and evaluation mappings are excluded by mapping as well, so a field moved between
  // domains cannot slip into a template on domain membership alone.
  assert.equal(isTemplateEligibleField({ fieldId: "D03.F016", domainId: "D03", generationMapping: "identity_lock" }), false,
    "identity_lock must be excluded by mapping even inside a lockable domain");
  assert.equal(isTemplateEligibleField({ fieldId: "D03.F016", domainId: "D03", generationMapping: "evaluation_rule" }), false,
    "evaluation_rule must be excluded by mapping even inside a lockable domain");

  const byDomain = templateFields.reduce((groups, field) => {
    groups[field.domainId] = (groups[field.domainId] || 0) + 1;
    return groups;
  }, {});
  assert.equal(templateFields.every((field) => field.generationMapping !== "identity_lock" && field.generationMapping !== "evaluation_rule"), true,
    "No template field may carry a non-template generation mapping");
  assert.deepEqual(Object.keys(byDomain).sort(), ["D03", "D04", "D05", "D06", "D08", "D09"],
    "Exactly the look-and-craft domains must contribute template fields");
  assert.equal(templateFields.length, 30, `The hero template field count is pinned, got ${templateFields.length}`);
  console.log(JSON.stringify({ ok: true, cases: 45 }, null, 2));
}

main();
