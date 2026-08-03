const { compareAnnotationPair, summarizeAgreement } = require("../visualOntology/annotationAgreement");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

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

const catalog = getOntologyCatalog();
const left = { sampleId: "sample_001", values: [
  { fieldId: "D03.F019", state: "observed", value: 0.68 },
  { fieldId: "D08.F058", state: "observed", value: "studio_solid" }
] };
const right = { sampleId: "sample_001", values: [
  { fieldId: "D03.F019", state: "observed", value: 0.71 },
  { fieldId: "D08.F058", state: "observed", value: "studio_solid" }
] };
const summary = summarizeAgreement([compareAnnotationPair(left, right, catalog)]);
expect(compareAnnotationPair(left, right).comparisons.length === 2, "Omitted catalog must use the validated ontology catalog");
expect(summary.categoricalAgreement === 1, "Matching enums must agree");
expect(summary.numericToleranceAgreement === 1, "Product area ratios within 0.05 must agree");
expect(summary.stateAgreement === 1, "Matching states must agree");
expect(summary.denominators.categorical === 1 && summary.denominators.numeric === 1 && summary.denominators.state === 2, "Agreement denominators must be explicit");
const toleranceBoundary = summarizeAgreement([compareAnnotationPair({ sampleId: "sample_boundary", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, { sampleId: "sample_boundary", values: [{ fieldId: "D03.F019", state: "observed", value: 0.55 }] }, catalog)]);
expect(toleranceBoundary.numericToleranceAgreement === 1, "A ratio difference of exactly 0.05 must agree");

const changedEnum = compareAnnotationPair(left, { ...right, values: [right.values[0], { ...right.values[1], value: "contextual_scene" }] }, catalog);
const changedSummary = summarizeAgreement([changedEnum]);
expect(changedSummary.fieldDisagreements.length === 1, "Changed enum must create one disagreement");
expect(changedSummary.fieldDisagreements[0].fieldId === "D08.F058", "Changed enum must name the field");
expect(changedSummary.fieldDisagreements[0].reason === "value_mismatch", "Changed enum must give an explicit reason");

const stateMismatch = compareAnnotationPair(left, { ...right, values: [{ ...right.values[0], state: "not_observable", value: null }, right.values[1]] }, catalog);
const stateSummary = summarizeAgreement([stateMismatch]);
expect(stateSummary.denominators.numeric === 0, "State mismatches must not enter value agreement");
expect(stateSummary.fieldDisagreements.some((item) => item.fieldId === "D03.F019" && item.reason === "state_mismatch"), "State mismatches must be reported");

const nonFinite = compareAnnotationPair({ sampleId: "sample_002", values: [{ fieldId: "D03.F019", state: "observed", value: Number.NaN }] }, { sampleId: "sample_002", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, catalog);
const nonFiniteSummary = summarizeAgreement([nonFinite]);
expect(nonFiniteSummary.denominators.numeric === 0 && Number.isFinite(nonFiniteSummary.numericToleranceAgreement), "Only finite numbers may enter numeric agreement");
expect(nonFiniteSummary.fieldDisagreements[0].reason === "numeric_value_not_finite", "Non-finite numeric values must be explicit disagreements");

const hardDisagreement = compareAnnotationPair({ sampleId: "sample_003", values: [{ fieldId: "D01.F001", state: "observed", value: "a" }] }, { sampleId: "sample_003", values: [{ fieldId: "D01.F001", state: "observed", value: "b" }] }, catalog);
const queueSummary = summarizeAgreement([changedEnum, hardDisagreement]);
expect(queueSummary.adjudicationQueue.length === 1 && queueSummary.adjudicationQueue[0].fieldId === "D01.F001", "Hard or fidelity disagreements must enter adjudication");
const laterHardDisagreement = compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D01.F002", state: "observed", value: "a" }] }, { sampleId: "sample_004", values: [{ fieldId: "D01.F002", state: "observed", value: "b" }] }, catalog);
const orderedSummary = summarizeAgreement([laterHardDisagreement, hardDisagreement, changedEnum]);
expect(orderedSummary.fieldDisagreements.map((item) => `${item.sampleId}/${item.fieldId}`).join(",") === "sample_001/D08.F058,sample_003/D01.F001,sample_004/D01.F002", "Field disagreements must have deterministic order");
expect(orderedSummary.adjudicationQueue.map((item) => item.sampleId).join(",") === "sample_003,sample_004", "Adjudication queue must have deterministic order");

expectError(() => compareAnnotationPair(null, right, catalog), "VISUAL_ANNOTATION_AGREEMENT_PAIR_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "", values: [] }, { sampleId: "", values: [] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_SAMPLE_ID_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: {} }, { sampleId: "sample_004", values: [] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_VALUES_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, { sampleId: "sample_004", values: [] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_FIELD_SET_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }, { fieldId: "D03.F019", state: "observed", value: 0.5 }] }, { sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_FIELD_SET_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", value: 0.5 }] }, { sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_STATE_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "invalid", value: 0.5 }] }, { sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_STATE_INVALID");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: null }] }, { sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "observed", value: 0.5 }] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_VALUE_REQUIRED");
expectError(() => compareAnnotationPair({ sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "not_observable", value: 0.5 }] }, { sampleId: "sample_004", values: [{ fieldId: "D03.F019", state: "not_observable", value: 0.5 }] }, catalog), "VISUAL_ANNOTATION_AGREEMENT_VALUE_FORBIDDEN");
expectError(() => compareAnnotationPair(left, right, { fields: [{ dataType: "number" }] }), "VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID");
expectError(() => compareAnnotationPair(left, right, { fields: [{ fieldId: "D03.F019", dataType: "number" }, { fieldId: "D03.F019", dataType: "number" }] }), "VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID");
expectError(() => compareAnnotationPair(left, right, { fields: [{ fieldId: "D03.F019", dataType: "number" }, { fieldId: "D08.F058", dataType: "unsupported" }] }), "VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID");
expectError(() => compareAnnotationPair(left, right, { fields: [{ fieldId: "D03.F019", dataType: "number" }] }), "VISUAL_ANNOTATION_AGREEMENT_FIELD_UNKNOWN");
expectError(() => summarizeAgreement({}), "VISUAL_ANNOTATION_AGREEMENT_REPORTS_INVALID");
expectError(() => summarizeAgreement([{}]), "VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID");
expectError(() => summarizeAgreement([{ sampleId: "sample_005", comparisons: [{ fieldId: "D03.F019", numeric: true, stateMatch: false, valueComparable: false, valueMatch: null, reason: null, leftState: "observed", rightState: "not_observable", requiresAdjudication: false }] }]), "VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID");

console.log(JSON.stringify({ ok: true, summary, changedEnum: changedSummary.fieldDisagreements[0], adjudicationQueue: queueSummary.adjudicationQueue }, null, 2));
