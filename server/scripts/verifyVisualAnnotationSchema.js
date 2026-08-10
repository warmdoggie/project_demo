const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { createPreparedManifestArtifact } = require("../visualOntology/sampleManifest");
const {
  ANNOTATION_BATCH_SCHEMA_VERSION,
  RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION,
  createAnnotationAgreementArtifact,
  createAnnotationBatchArtifact,
  createResolvedAnnotationBatchArtifact,
  selectApplicableFields,
  validateAnnotationBatchArtifact,
  validateAnnotationRecord,
  validateResolvedAnnotationBatchArtifact
} = require("../visualOntology/annotationSchema");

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
expectError(() => selectApplicableFields({ ...heroContext, category: "toys" }), "VISUAL_ANNOTATION_CONTEXT_UNSUPPORTED");
expectError(() => selectApplicableFields({ ...heroContext, slotId: "thumbnail" }), "VISUAL_ANNOTATION_CONTEXT_UNSUPPORTED");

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
const ordinaryFieldIndex = fields.findIndex((field) => field.constraintStrength !== "hard" && field.errorSeverity !== "critical");
const ordinaryObservedValues = missingValues.map((entry, index) => index === ordinaryFieldIndex
  ? { ...entry, state: "observed", value: fields[index].allowedValues[0], confidence: 0.8, evidenceRegions: [] }
  : entry);
expect(validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: ordinaryObservedValues }, heroContext).values[ordinaryFieldIndex].evidenceRegions.length === 0,
  "Ordinary observed fields may omit evidence regions at the base schema layer");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], state: "observed" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_VALUE_REQUIRED");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], value: "forbidden" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_VALUE_FORBIDDEN");

const confidenceBoundaries = missingValues.map((entry, index) => ({ ...entry, confidence: index === 0 ? 1 : 0 }));
expect(validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: confidenceBoundaries }, heroContext).values[0].confidence === 1, "Confidence boundary 1 must be accepted");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: "0.5" }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: null }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: true }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: -0.01 }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
expectError(() => validateAnnotationRecord({ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", values: [{ ...missingValues[0], confidence: 1.01 }, ...missingValues.slice(1)] }, heroContext), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function realManifest(datasetVersion = "annotation-schema-verifier-v2") {
  const categories = ["cosmetics", "home", "electronics", "apparel", "sports"];
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion,
    platform: "TEMU",
    provenanceRecords: [],
    samples: Array.from({ length: 30 }, (_, index) => {
      const listingIndex = Math.floor(index / 2);
      const sampleId = `annotation_sample_${String(index + 1).padStart(3, "0")}`;
      return {
        sampleId,
        listingId: `annotation_listing_${String(listingIndex + 1).padStart(3, "0")}`,
        normalizedCategory: categories[listingIndex % categories.length],
        sourceType: "local_synthetic",
        assetRef: `local://synthetic/${sampleId}.png`,
        slot: index % 2 === 0 ? "hero" : "product_detail",
        evidenceLevel: "own_product",
        sha256: contentDigest({ sampleId }),
        perceptualHash: `${(index + 1).toString(2).padStart(5, "0").repeat(12)}0000`.match(/.{4}/g).map((bits) => Number.parseInt(bits, 2).toString(16)).join(""),
        productFamilyId: `annotation_family_${listingIndex + 1}`,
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
function annotationBatch(prepared, annotatorId = "annotator_left") {
  return {
    schemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
    ontologyVersion: "visual-ontology-v0.1",
    mode: "real_pilot",
    annotatorId,
    records: prepared.payload.samples.map((sample, index) => {
      const context = { category: sample.normalizedCategory, slotId: sample.slot, hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
      const startedAt = new Date(Date.UTC(2026, 7, 4, 2, index)).toISOString();
      return {
        sampleId: sample.sampleId,
        ontologyVersion: "visual-ontology-v0.1",
        context,
        openDescription: `Observed ${sample.normalizedCategory} product image`,
        startedAt,
        completedAt: new Date(Date.parse(startedAt) + 10 * 60000).toISOString(),
        values: selectApplicableFields(context).map((field) => ({ fieldId: field.fieldId, state: "observed", value: observedValue(field), confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note: "visible" }))
      };
    })
  };
}

expect(ANNOTATION_BATCH_SCHEMA_VERSION === "visual-annotation-batch-v2", "Annotation artifacts must use schema v2");
const authority = createHmacArtifactAuthority({ keyId: "annotation-test-key", secret: "test-only-annotation-artifact-secret" });
const manifest = realManifest();
const assignments = Object.fromEntries([...new Set(manifest.samples.map((sample) => sample.listingId))].map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
const preparedManifestArtifact = createPreparedManifestArtifact(manifest, assignments, { reviewId: "manifest_review_001", reviewerId: "manifest_reviewer_001", reviewedAt: "2026-08-04T01:00:00.000Z" }, authority);
const batch = annotationBatch(preparedManifestArtifact);
const review = { reviewerId: "annotation_reviewer_001", signedAt: "2026-08-04T10:00:00.000Z" };
const artifact = createAnnotationBatchArtifact(batch, review, preparedManifestArtifact, authority);
const validatedBatch = validateAnnotationBatchArtifact(copy(artifact), preparedManifestArtifact, authority);
expect(artifact.parentDigests.join("") === preparedManifestArtifact.payloadDigest, "Annotation artifact must bind the prepared-manifest digest as its sole parent");
expect(validatedBatch.records.length === 30 && validatedBatch.manifestArtifactDigest === preparedManifestArtifact.payloadDigest, "Signed annotation batch must preserve all governed records and manifest identity");
expect(Object.isFrozen(validatedBatch) && Object.isFrozen(validatedBatch.records[0].values[0]), "Verified annotation payload must be deeply frozen");
const reorderedBatch = copy(batch);
reorderedBatch.records.reverse();
reorderedBatch.records.forEach((record) => record.values.reverse());
const reorderedArtifact = createAnnotationBatchArtifact(reorderedBatch, review, preparedManifestArtifact, authority);
expect(reorderedArtifact.payload.batchDigest === artifact.payload.batchDigest, "Canonical batch digest must ignore input record and field ordering");
const unicodeManifest = realManifest("annotation-schema-unicode-order-v2");
unicodeManifest.samples[0].sampleId = "é";
unicodeManifest.samples[1].sampleId = "e\u0301";
const unicodePreparedManifestArtifact = createPreparedManifestArtifact(unicodeManifest, assignments, { reviewId: "manifest_review_unicode", reviewerId: "manifest_reviewer_001", reviewedAt: "2026-08-04T01:45:00.000Z" }, authority);
const unicodeBatch = annotationBatch(unicodePreparedManifestArtifact);
const unicodeArtifact = createAnnotationBatchArtifact(unicodeBatch, review, unicodePreparedManifestArtifact, authority);
const reversedUnicodeBatch = copy(unicodeBatch);
reversedUnicodeBatch.records.reverse();
const reversedUnicodeArtifact = createAnnotationBatchArtifact(reversedUnicodeBatch, review, unicodePreparedManifestArtifact, authority);
expect(JSON.stringify(reversedUnicodeArtifact.payload.records) === JSON.stringify(unicodeArtifact.payload.records), "Canonical records must use a total order for canonically distinct Unicode sample IDs");
expect(reversedUnicodeArtifact.payload.batchDigest === unicodeArtifact.payload.batchDigest, "Unicode-equivalent sample IDs must not make canonical batch digests input-order dependent");

const missingDescription = copy(batch);
missingDescription.records[0].openDescription = " ";
expectError(() => createAnnotationBatchArtifact(missingDescription, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_BATCH_RECORD_INVALID");
const invalidTiming = copy(batch);
invalidTiming.records[0].completedAt = invalidTiming.records[0].startedAt;
expectError(() => createAnnotationBatchArtifact(invalidTiming, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_BATCH_RECORD_INVALID");
const incompleteFields = copy(batch);
incompleteFields.records[0].values.pop();
expectError(() => createAnnotationBatchArtifact(incompleteFields, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_FIELD_SET_INVALID");
const invalidEvidence = copy(batch);
invalidEvidence.records[0].values[0].evidenceRegions = [{ x: 0.9, y: 0, width: 0.2, height: 1 }];
expectError(() => createAnnotationBatchArtifact(invalidEvidence, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID");
const wrongCategory = copy(batch);
wrongCategory.records[0].context.category = "home";
expectError(() => createAnnotationBatchArtifact(wrongCategory, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_SAMPLE_CONTEXT_MISMATCH");
const wrongSlot = copy(batch);
wrongSlot.records[0].context.slotId = "product_detail";
expectError(() => createAnnotationBatchArtifact(wrongSlot, review, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_SAMPLE_CONTEXT_MISMATCH");

const wrongDigestPayload = copy(artifact.payload);
wrongDigestPayload.manifestArtifactDigest = "f".repeat(64);
const wrongDigestArtifact = authority.sign({ artifactType: artifact.artifactType, payloadSchemaVersion: artifact.payloadSchemaVersion, payload: wrongDigestPayload, parentDigests: artifact.parentDigests, reviewerId: artifact.reviewerId, signedAt: artifact.signedAt });
expectError(() => validateAnnotationBatchArtifact(wrongDigestArtifact, preparedManifestArtifact, authority), "VISUAL_ANNOTATION_MANIFEST_DIGEST_INVALID");
const wrongManifest = realManifest("annotation-schema-wrong-manifest-v2");
const wrongPreparedManifestArtifact = createPreparedManifestArtifact(wrongManifest, assignments, { reviewId: "manifest_review_002", reviewerId: "manifest_reviewer_001", reviewedAt: "2026-08-04T01:30:00.000Z" }, authority);
expectError(() => validateAnnotationBatchArtifact(artifact, wrongPreparedManifestArtifact, authority), "VISUAL_ARTIFACT_PARENT_INVALID");

const rightBatch = copy(batch);
rightBatch.annotatorId = "annotator_right";
const disputedField = selectApplicableFields(rightBatch.records[0].context)
  .find((field) => field.dataType === "enum" && field.allowedValues.length > 1);
const rightDisputedValue = rightBatch.records[0].values.find((entry) => entry.fieldId === disputedField.fieldId);
rightDisputedValue.value = disputedField.allowedValues.find((value) => value !== rightDisputedValue.value);
const rightArtifact = createAnnotationBatchArtifact(rightBatch, {
  reviewerId: "annotation_reviewer_002",
  signedAt: "2026-08-04T10:05:00.000Z"
}, preparedManifestArtifact, authority);
const adjudication = {
  status: "approved",
  resolutions: [{ sampleId: rightBatch.records[0].sampleId, fieldId: disputedField.fieldId, selection: "left" }]
};
const agreementReview = { reviewerId: "gate_2_reviewer", signedAt: "2026-08-04T10:10:00.000Z" };
const agreementInput = {
  preparedManifestArtifact,
  leftAnnotationArtifact: artifact,
  rightAnnotationArtifact: rightArtifact,
  adjudication
};
const agreementArtifact = createAnnotationAgreementArtifact(agreementInput, agreementReview, authority);
const resolvedInput = { ...agreementInput, agreementArtifact };
delete resolvedInput.adjudication;
const resolvedArtifact = createResolvedAnnotationBatchArtifact(resolvedInput, authority);
const resolved = validateResolvedAnnotationBatchArtifact(copy(resolvedArtifact), resolvedInput, authority);
expect(RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION === "visual-resolved-annotation-batch-v2"
  && resolvedArtifact.artifactType === "signed-resolved-annotation-batch-v2",
"Gate 2 must create a distinct resolved annotation schema and signed artifact type");
expect(resolvedArtifact.parentDigests.join(",") === [preparedManifestArtifact.payloadDigest, artifact.payloadDigest, rightArtifact.payloadDigest, agreementArtifact.payloadDigest].join(","),
  "Resolved annotation artifacts must bind the manifest, both source batches, and Gate 2 agreement in exact order");
expect(resolved.records[0].values.find((entry) => entry.fieldId === disputedField.fieldId).value
  === artifact.payload.records[0].values.find((entry) => entry.fieldId === disputedField.fieldId).value,
"A left resolution must deterministically select the complete canonical left annotation value");
expectError(() => createAnnotationAgreementArtifact({ ...agreementInput, adjudication: { status: "approved", resolutions: [] } }, agreementReview, authority), "VISUAL_ANNOTATION_ADJUDICATION_INVALID");
expectError(() => createAnnotationAgreementArtifact({ ...agreementInput, adjudication: { status: "approved", resolutions: [adjudication.resolutions[0], adjudication.resolutions[0]] } }, agreementReview, authority), "VISUAL_ANNOTATION_ADJUDICATION_INVALID");
expectError(() => createAnnotationAgreementArtifact({ ...agreementInput, adjudication: { status: "approved", resolutions: [{ ...adjudication.resolutions[0], selection: "free_form" }] } }, agreementReview, authority), "VISUAL_ANNOTATION_ADJUDICATION_INVALID");
expectError(() => createAnnotationAgreementArtifact({
  ...agreementInput,
  adjudication: {
    status: "approved",
    resolutions: [{ ...adjudication.resolutions[0], selection: "canonical", canonicalValue: { fieldId: disputedField.fieldId, state: "observed", value: "invalid", confidence: 2, evidenceRegions: [], note: "" } }]
  }
}, agreementReview, authority), "VISUAL_ANNOTATION_ADJUDICATION_INVALID");
const alteredRight = copy(rightArtifact);
alteredRight.payload.records[0].openDescription = "altered after signing";
expectError(() => validateResolvedAnnotationBatchArtifact(resolvedArtifact, { ...resolvedInput, rightAnnotationArtifact: alteredRight }, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

console.log(JSON.stringify({ ok: true, activeFields: fields.length, signedRecords: validatedBatch.records.length, batchDigest: validatedBatch.batchDigest }, null, 2));
