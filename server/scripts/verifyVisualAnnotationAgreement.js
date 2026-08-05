const { compareAnnotationBatches, compareAnnotationPair, summarizeAgreement } = require("../visualOntology/annotationAgreement");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { createAnnotationBatchArtifact, selectApplicableFields } = require("../visualOntology/annotationSchema");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const { createPreparedManifestArtifact } = require("../visualOntology/sampleManifest");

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

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function realManifest() {
  const categories = ["cosmetics", "home", "electronics", "apparel", "sports"];
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion: "annotation-agreement-verifier-v2",
    platform: "TEMU",
    provenanceRecords: [],
    samples: Array.from({ length: 30 }, (_, index) => {
      const listingIndex = Math.floor(index / 2);
      const sampleId = `agreement_sample_${String(index + 1).padStart(3, "0")}`;
      return {
        sampleId,
        listingId: `agreement_listing_${String(listingIndex + 1).padStart(3, "0")}`,
        normalizedCategory: categories[listingIndex % categories.length],
        sourceType: "local_synthetic",
        assetRef: `local://synthetic/${sampleId}.png`,
        slot: index % 2 === 0 ? "hero" : "product_detail",
        evidenceLevel: "own_product",
        sha256: contentDigest({ sampleId }),
        perceptualHash: `${(index + 1).toString(2).padStart(5, "0").repeat(12)}0000`.match(/.{4}/g).map((bits) => Number.parseInt(bits, 2).toString(16)).join(""),
        productFamilyId: `agreement_family_${listingIndex + 1}`,
        sourceUrlOrInternalSource: `local://source/${sampleId}`,
        capturedAt: "2026-08-04T00:00:00.000Z",
        width: 1200,
        height: 1200,
        reviewStatus: "approved",
        rightsStatus: "owned",
        rightsReviewedBy: "rights_reviewer_001",
        rightsReviewedAt: "2026-08-04T00:00:00.000Z"
      };
    })
  };
}
function observedValue(field) {
  if (field.dataType === "number") return field.allowedValues.includes("positive_integer") ? 1 : 0.5;
  if (field.dataType === "array") return [field.allowedValues[0]];
  return field.allowedValues[0];
}
function valuesFor(context, note) {
  return selectApplicableFields(context).map((field) => ({ fieldId: field.fieldId, state: "observed", value: observedValue(field), confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note }));
}
function annotationBatch(prepared, annotatorId, durationMinutes, note) {
  return {
    schemaVersion: "visual-annotation-batch-v2",
    ontologyVersion: "visual-ontology-v0.1",
    mode: "real_pilot",
    annotatorId,
    records: prepared.payload.samples.map((sample, index) => {
      const context = { category: sample.normalizedCategory, slotId: sample.slot, hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
      const startedAt = new Date(Date.UTC(2026, 7, 4, 2, index)).toISOString();
      return { sampleId: sample.sampleId, ontologyVersion: "visual-ontology-v0.1", context, openDescription: `Observed ${sample.normalizedCategory} product image`, startedAt, completedAt: new Date(Date.parse(startedAt) + durationMinutes * 60000).toISOString(), values: valuesFor(context, note) };
    })
  };
}

const batchAuthority = createHmacArtifactAuthority({ keyId: "agreement-test-key", secret: "test-only-agreement-artifact-secret" });
const agreementManifest = realManifest();
const agreementAssignments = Object.fromEntries([...new Set(agreementManifest.samples.map((sample) => sample.listingId))].map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
const preparedManifestArtifact = createPreparedManifestArtifact(agreementManifest, agreementAssignments, { reviewId: "agreement_manifest_review", reviewerId: "manifest_reviewer", reviewedAt: "2026-08-04T01:00:00.000Z" }, batchAuthority);
const leftBatch = annotationBatch(preparedManifestArtifact, "annotator_left", 10, "left visible");
const rightBatch = annotationBatch(preparedManifestArtifact, "annotator_right", 12, "right visible");
rightBatch.records[0].values.find((entry) => entry.fieldId === "D01.F002").value = "alternate_verified_brand";
rightBatch.records[0].values.find((entry) => entry.fieldId === "D08.F058").value = "scene";
const leftArtifact = createAnnotationBatchArtifact(leftBatch, { reviewerId: "annotation_reviewer", signedAt: "2026-08-04T10:00:00.000Z" }, preparedManifestArtifact, batchAuthority);
const rightArtifact = createAnnotationBatchArtifact(rightBatch, { reviewerId: "annotation_reviewer", signedAt: "2026-08-04T10:01:00.000Z" }, preparedManifestArtifact, batchAuthority);
const batchComparison = compareAnnotationBatches(leftArtifact, rightArtifact, { authority: batchAuthority, preparedManifestArtifact });
expect(batchComparison.reports.length === 30 && batchComparison.summary.sampleCoverage === 1, "Signed batch comparison must cover all 30 paired samples");
expect(batchComparison.summary.annotationCoverage.left === 1 && batchComparison.summary.annotationCoverage.right === 1, "Observed field coverage must be exact");
expect(batchComparison.summary.denominators.categorical === 1920 && batchComparison.summary.denominators.numeric === 60 && batchComparison.summary.denominators.state === 1980, "Agreement denominators must cover every applicable field");
expect(batchComparison.summary.categoricalAgreement === 1918 / 1920, "Categorical agreement must reflect exactly two changed values");
expect(batchComparison.summary.numericToleranceAgreement === 1 && batchComparison.summary.stateAgreement === 1, "Numeric and state agreement must be exact");
expect(batchComparison.summary.fieldDisagreements.length === 2, "Signed batches must report exactly two disagreements");
expect(batchComparison.summary.adjudicationQueue.length === 1 && batchComparison.summary.adjudicationQueue[0].fieldId === "D01.F002", "Hard-fidelity disagreement must enter adjudication");
expect(batchComparison.summary.medianReviewMinutes.left === 10 && batchComparison.summary.medianReviewMinutes.right === 12 && batchComparison.summary.medianReviewMinutes.combined === 11, "Median review minutes must be exact");
expect(batchComparison.summary.fieldDisagreements[0].left.note === "left visible" && batchComparison.summary.fieldDisagreements[0].right.note === "right visible", "Agreement must retain both annotators' notes and evidence");

const duplicateAnnotator = annotationBatch(preparedManifestArtifact, "annotator_left", 12, "duplicate");
const duplicateArtifact = createAnnotationBatchArtifact(duplicateAnnotator, { reviewerId: "annotation_reviewer", signedAt: "2026-08-04T10:02:00.000Z" }, preparedManifestArtifact, batchAuthority);
expectError(() => compareAnnotationBatches(leftArtifact, duplicateArtifact, { authority: batchAuthority, preparedManifestArtifact }), "VISUAL_ANNOTATION_ANNOTATOR_DUPLICATE");
const changedContext = copy(rightBatch);
changedContext.records[0].context.hasCopy = true;
changedContext.records[0].values = valuesFor(changedContext.records[0].context, "right visible");
const changedContextArtifact = createAnnotationBatchArtifact(changedContext, { reviewerId: "annotation_reviewer", signedAt: "2026-08-04T10:03:00.000Z" }, preparedManifestArtifact, batchAuthority);
expectError(() => compareAnnotationBatches(leftArtifact, changedContextArtifact, { authority: batchAuthority, preparedManifestArtifact }), "VISUAL_ANNOTATION_CONTEXT_MISMATCH");

console.log(JSON.stringify({ ok: true, summary: batchComparison.summary, disagreements: batchComparison.summary.fieldDisagreements.length, fidelityQueue: batchComparison.summary.adjudicationQueue.length }, null, 2));
