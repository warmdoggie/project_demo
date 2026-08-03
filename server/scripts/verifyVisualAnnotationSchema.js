const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");

function expect(condition, message) { if (!condition) throw new Error(message); }
function expectError(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

const heroContext = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const fields = selectApplicableFields(heroContext);
expect(fields.length >= 35 && fields.length <= 70, "A simple hero must activate 35-70 fields");
expect(!fields.some((field) => field.activationTags.includes("has_person")), "Person-only fields must stay inactive");

[
  ["hasCopy", "has_copy"],
  ["hasPerson", "has_person"],
  ["hasProps", "has_props"],
  ["isSuite", "is_suite"],
  ["isComparison", "is_comparison"],
  ["isSkuSeries", "is_sku_series"]
].forEach(([contextKey, activationTag]) => {
  const conditionalFields = selectApplicableFields({ ...heroContext, [contextKey]: true });
  expect(conditionalFields.some((field) => field.activationTags.includes(activationTag)), `${contextKey} must activate ${activationTag} fields`);
});

const missingValues = fields.map((field) => ({ fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" }));
const normalized = validateAnnotationRecord({
  sampleId: "sample_001",
  ontologyVersion: "visual-ontology-v0.1",
  values: missingValues
}, heroContext);
expect(normalized.values.length === fields.length, "Record must contain exactly the applicable fields");
expectError(() => validateAnnotationRecord({ sampleId: null, ontologyVersion: "visual-ontology-v0.1", values: missingValues }, heroContext), "VISUAL_ANNOTATION_SAMPLE_ID_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], evidenceRegions: "region_001" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], note: {} }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_NOTE_INVALID");

const unknownValues = missingValues.map((entry) => ({ ...entry, state: "unknown" }));
expect(validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: unknownValues }, heroContext).values.every((entry) => entry.state === "unknown"), "Unknown missing-value state must be accepted");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], state: "unsupported" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_STATE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: missingValues.slice(1) }, heroContext), "VISUAL_ANNOTATION_FIELD_SET_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [...missingValues, missingValues[0]] }, heroContext), "VISUAL_ANNOTATION_FIELD_SET_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.0", values: missingValues }, heroContext), "VISUAL_ANNOTATION_ONTOLOGY_VERSION_INVALID");

const observedValues = missingValues.map((entry, index) => index === 0 ? { ...entry, state: "observed", value: "confirmed_category", confidence: 1, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }] } : entry);
expect(validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: observedValues }, heroContext).values[0].value === "confirmed_category", "Observed values must be retained");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], state: "observed" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_VALUE_REQUIRED");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], value: "forbidden" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_VALUE_FORBIDDEN");

const confidenceBoundaries = missingValues.map((entry, index) => ({ ...entry, confidence: index === 0 ? 1 : 0 }));
expect(validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: confidenceBoundaries }, heroContext).values[0].confidence === 1, "Confidence boundary 1 must be accepted");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: "0.5" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: null }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: true }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: -0.01 }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: 1.01 }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");

console.log(JSON.stringify({ ok: true, activeFields: fields.length }, null, 2));
