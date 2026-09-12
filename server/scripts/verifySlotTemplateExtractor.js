const assert = require("node:assert/strict");
const { getOntologyCatalog, enumerateApplicabilityContexts } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { selectTemplateFields } = require("../visualOntology/slotTemplatePolicy");
const {
  CARD_KEYS,
  FORBIDDEN_ELEMENTS,
  SLOT_TEMPLATE_VERSION,
  extractSlotTemplate,
  ruleViolation,
  summarizeField
} = require("../visualOntology/slotTemplateExtractor");

const ontology = getOntologyCatalog();
const context = { category: "face", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const applicableFields = selectApplicableFields(context);
const templateFields = selectTemplateFields(context);
const fieldById = new Map(ontology.fields.map((field) => [field.fieldId, field]));

/** Build a sample whose every template field carries `valueFor`, and whose absent fields are unknown. */
function sample(sampleId, valueFor) {
  return {
    sampleId,
    values: applicableFields.map((field) => {
      const chosen = valueFor(field);
      if (chosen === undefined) return { fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" };
      return { fieldId: field.fieldId, state: "observed", value: chosen, confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note: "" };
    })
  };
}

const firstValue = (field) => (field.dataType === "number" ? 1 : field.dataType === "array" ? [field.allowedValues[0]] : field.allowedValues[0]);

function consistentRecords(count = 8) {
  return Array.from({ length: count }, (_, index) => sample(`sample_${index + 1}`, firstValue));
}

const COMPOSITION_GRID = "D03.F022";
const PRODUCT_SCALE = "D03.F019";

function main() {
  // --- consistent samples lock the structural fields -------------------------------
  const consistent = extractSlotTemplate({ context, records: consistentRecords() });
  assert.equal(consistent.card.version, SLOT_TEMPLATE_VERSION, "The card must carry the slot-template version");
  assert.deepEqual(Object.keys(consistent.card), [...CARD_KEYS], "The card must use exactly the pattern-catalog keys");
  assert.equal(consistent.card.slotScope[0], "hero", "The card must be scoped to its slot");
  assert.equal(consistent.card.sampleRefs.length, 8, "Every sample must be referenced for traceability");
  assert.equal(consistent.card.evidenceStrength, "own_product", "Designer samples are the brand's own product images");
  assert.deepEqual(consistent.card.forbiddenElements, [...FORBIDDEN_ELEMENTS], "A template must always forbid competitor identity and unverified claims");
  assert.equal(consistent.card.stablePatterns.every((rule) => !ruleViolation(rule, new Set(ontology.fields.map((field) => field.fieldId)))),
    true, "Every emitted rule must satisfy the pattern-catalog rule contract");
  assert.equal(consistent.card.stablePatterns.length, templateFields.length, "Fully consistent samples must lock every template field");
  assert.equal(consistent.card.variationAxes.length, 0, "Fully consistent samples must leave no variation axis");
  assert.equal(consistent.fixedRatio, 1, "A fully consistent sample set has a fixed ratio of 1");
  assert.equal(consistent.card.stablePatterns.some((rule) => rule.fieldId === COMPOSITION_GRID), true, "构图网格 is lockable");
  assert.equal(consistent.unobserved.length, 0, "Every template field was observable");
  assert.deepEqual(consistent.warnings, [], "Eight consistent samples need no warning");

  // --- a scattered enum becomes a variation axis, not a locked value ----------------
  const scattered = extractSlotTemplate({
    context,
    records: consistentRecords().map((record, index) => {
      const values = record.values.map((entry) => {
        if (entry.fieldId !== COMPOSITION_GRID) return entry;
        const field = fieldById.get(COMPOSITION_GRID);
        return { ...entry, value: field.allowedValues[index % field.allowedValues.length] };
      });
      return { ...record, values };
    })
  });
  assert.equal(scattered.card.variationAxes.includes(COMPOSITION_GRID), true, "A scattered enum must become a variation axis");
  assert.equal(scattered.card.stablePatterns.some((rule) => rule.fieldId === COMPOSITION_GRID), false, "A scattered enum must never be locked");
  assert.equal(scattered.fixedRatio < 1, true, "Scatter must lower the fixed ratio");

  // --- numbers: identical lock as equals, close lock as a range, wide spread varies --
  const identicalNumbers = extractSlotTemplate({ context, records: consistentRecords() });
  const scaleRule = identicalNumbers.card.stablePatterns.find((rule) => rule.fieldId === PRODUCT_SCALE);
  assert.equal(scaleRule.operator, "equals", "An identical numeric value locks as equals");
  assert.equal(scaleRule.value, 1, "An identical numeric value locks to that value");

  const closeNumbers = extractSlotTemplate({
    context,
    records: consistentRecords().map((record, index) => ({
      ...record,
      values: record.values.map((entry) => (entry.fieldId === PRODUCT_SCALE ? { ...entry, value: index < 4 ? 0.6 : 0.65 } : entry))
    }))
  });
  const rangeRule = closeNumbers.card.stablePatterns.find((rule) => rule.fieldId === PRODUCT_SCALE);
  assert.equal(rangeRule.operator, "range", "A narrow numeric spread locks as a range");
  assert.deepEqual(rangeRule.value, [0.6, 0.65], "The range must be the observed minimum and maximum");
  assert.equal(ruleViolation(rangeRule, new Set(ontology.fields.map((field) => field.fieldId))), null, "A range rule needs two ascending numbers");

  const wideNumbers = extractSlotTemplate({
    context,
    records: consistentRecords().map((record, index) => ({
      ...record,
      values: record.values.map((entry) => (entry.fieldId === PRODUCT_SCALE ? { ...entry, value: index < 4 ? 0.2 : 0.75 } : entry))
    }))
  });
  assert.equal(wideNumbers.card.variationAxes.includes(PRODUCT_SCALE), true, "A wide numeric spread must become a variation axis");
  assert.equal(wideNumbers.card.stablePatterns.some((rule) => rule.fieldId === PRODUCT_SCALE), false, "A wide numeric spread must not be locked");

  // --- low coverage is left undecided rather than guessed ---------------------------
  const halfUnknown = extractSlotTemplate({
    context,
    records: consistentRecords().map((record, index) => (index % 2
      ? { ...record, values: record.values.map((entry) => (entry.fieldId === COMPOSITION_GRID ? { ...entry, state: "not_observable", value: null, confidence: 0 } : entry)) }
      : record))
  });
  assert.equal(halfUnknown.unobserved.includes(COMPOSITION_GRID), true, "A field observed in only half the samples must stay undecided");
  assert.equal(halfUnknown.card.stablePatterns.some((rule) => rule.fieldId === COMPOSITION_GRID), false,
    "An undecided field must not be locked");
  assert.equal(halfUnknown.card.variationAxes.includes(COMPOSITION_GRID), false,
    "An undecided field is not a variation axis either — it was never measured");
  assert.equal(halfUnknown.warnings.some((warning) => warning.code === "SLOT_TEMPLATE_UNMEASURED_FIELDS"), true,
    "Unmeasured fields must be reported");

  // --- suite-owned fields can never appear in a template ---------------------------
  const suiteOwned = ["D01.F002", "D01.F004", "D01.F007", "D07.F051", "D12.F089", "D14.F106"];
  const emitted = new Set([
    ...consistent.card.stablePatterns.map((rule) => rule.fieldId),
    ...consistent.card.variationAxes,
    ...consistent.unobserved
  ]);
  suiteOwned.forEach((fieldId) => assert.equal(emitted.has(fieldId), false,
    `${fieldId} is suite input or a quality gate and must never appear in a slot template`));
  assert.equal(consistent.card.slotScope.includes("*"), false, "A template must never be slot-agnostic");

  // --- brand consistency must not leak into a template even when every sample agrees
  const sameBrandEverywhere = consistentRecords().map((record) => ({
    ...record,
    values: record.values.map((entry) => (entry.fieldId === "D01.F002" ? { ...entry, value: "heci BEAUTY" } : entry))
  }));
  const brandTemplate = extractSlotTemplate({ context, records: sameBrandEverywhere });
  assert.equal(JSON.stringify(brandTemplate.card).includes("heci BEAUTY"), false,
    "A brand shared by every sample must still never be locked into a template");

  // --- guards ----------------------------------------------------------------------
  assert.throws(() => extractSlotTemplate({ context, records: consistentRecords(2) }), /at least 3 samples/i,
    "Two samples cannot support a statistic");
  assert.throws(() => extractSlotTemplate({ records: consistentRecords() }), /applicability context/i,
    "Extraction requires an applicability context");
  assert.throws(() => extractSlotTemplate({ context, records: consistentRecords().map((record) => ({
    ...record,
    values: record.values.map((entry) => (entry.fieldId === COMPOSITION_GRID ? { ...entry, value: "invented_layout" } : entry))
  })) }), /illegal value/i, "A consistent but illegal enum value must never be locked");

  const provisional = extractSlotTemplate({ context, records: consistentRecords(4) });
  assert.equal(provisional.warnings.some((warning) => warning.code === "SLOT_TEMPLATE_PROVISIONAL_SAMPLE"), true,
    "Fewer than the recommended samples must mark the template provisional");

  // --- statistics surface ------------------------------------------------------------------
  const summary = summarizeField(fieldById.get(COMPOSITION_GRID), consistentRecords());
  assert.equal(summary.observedCount, 8, "Every sample contributed an observation");
  assert.equal(summary.coverage, 1, "Coverage must reflect the observed share");
  assert.equal(summary.modeShare, 1, "A single repeated value has a mode share of 1");
  assert.equal(summarizeField(fieldById.get(PRODUCT_SCALE), consistentRecords()).relativeSpread, 0,
    "An identical numeric value has zero relative spread");
  assert.equal(extractSlotTemplate({ context, records: consistentRecords() }).stats.length, templateFields.length,
    "Statistics must be reported for every template field");
  assert.equal(extractSlotTemplate({ context, records: consistentRecords() }).stats.every((entry) => entry.decision), true,
    "Every statistic must carry a decision");
  console.log(JSON.stringify({ ok: true, cases: 47, templateFields: templateFields.length }, null, 2));
}

main();
