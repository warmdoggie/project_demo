const { enumerateApplicabilityContexts, getOntologyCatalog, selectApplicableFieldsFromCatalog, validateOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");
const { contentDigest, deepFreeze, freezeClone } = require("./artifactSchema");
const { validatePreparedManifestArtifact } = require("./sampleManifest");
const { isDeepStrictEqual } = require("node:util");

const STATES = new Set(["observed", "not_applicable", "not_observable", "unknown"]);
const ANNOTATION_BATCH_SCHEMA_VERSION = "visual-annotation-batch-v2";
const ANNOTATION_AGREEMENT_SCHEMA_VERSION = "visual-annotation-agreement-v2";
const ANNOTATION_AGREEMENT_ARTIFACT_TYPE = "signed-annotation-agreement-v2";
const RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION = "visual-resolved-annotation-batch-v2";
const RESOLVED_ANNOTATION_BATCH_ARTIFACT_TYPE = "signed-resolved-annotation-batch-v2";
const CONTEXT_ACTIVATION_TAGS = {
  hasCopy: "has_copy",
  hasPerson: "has_person",
  hasProps: "has_props",
  isSuite: "is_suite",
  isComparison: "is_comparison",
  isSkuSeries: "is_sku_series"
};
const CONTEXT_KEYS = ["category", "slotId", ...Object.keys(CONTEXT_ACTIVATION_TAGS)];

function validateContext(context, catalog = getOntologyCatalog()) {
  if (!context || typeof context !== "object" || Array.isArray(context) || Object.keys(context).length !== CONTEXT_KEYS.length || CONTEXT_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(context, key))
    || typeof context.category !== "string" || !context.category.trim() || typeof context.slotId !== "string" || !context.slotId.trim()
    || Object.keys(CONTEXT_ACTIVATION_TAGS).some((key) => typeof context[key] !== "boolean")) {
    throw createHttpError(400, "VISUAL_ANNOTATION_CONTEXT_INVALID", "Annotation context must contain category, slot and explicit activation flags");
  }
  const normalized = { ...context, category: context.category.trim(), slotId: context.slotId.trim() };
  if (!catalog.supportedCategories.includes(normalized.category) || !catalog.supportedSlots.includes(normalized.slotId)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_CONTEXT_UNSUPPORTED", "Annotation category and slot must use the supported applicability contract");
  }
  return normalized;
}

function selectApplicableFields(context, catalog = getOntologyCatalog()) {
  context = validateContext(context, catalog);
  return selectApplicableFieldsFromCatalog(context, catalog);
}

function validateApplicabilityEnvelope(catalog = getOntologyCatalog()) {
  validateOntologyCatalog(catalog);
  return true;
}

function validateObservedValue(field, value) {
  let valid = false;
  if (field.dataType === "enum") valid = typeof value === "string" && field.allowedValues.includes(value);
  else if (field.dataType === "string") valid = typeof value === "string" && value.trim().length > 0;
  else if (field.dataType === "number") {
    valid = typeof value === "number" && Number.isFinite(value);
    if (valid && field.allowedValues.includes("0_to_1")) valid = value >= 0 && value <= 1;
    if (valid && field.allowedValues.includes("positive_integer")) valid = Number.isInteger(value) && value > 0;
    if (valid && field.allowedValues.includes("nonnegative_integer")) valid = Number.isInteger(value) && value >= 0;
  } else if (field.dataType === "array") {
    valid = Array.isArray(value) && value.length > 0;
    if (valid && field.allowedValues.length > 1) valid = value.every((item) => field.allowedValues.includes(item));
    else if (valid) valid = value.every((item) => ["string", "number", "boolean"].includes(typeof item) && (typeof item !== "string" || item.trim().length > 0));
  }
  if (!valid) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_TYPE_INVALID", "Observed value does not satisfy ontology metadata", { fieldId: field.fieldId, dataType: field.dataType, allowedValues: field.allowedValues });
}

function validateEvidenceRegions(regions, fieldId) {
  if (!Array.isArray(regions)) throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Evidence regions must be an array", { fieldId });
  regions.forEach((region) => {
    const keys = ["x", "y", "width", "height"];
    if (!region || typeof region !== "object" || Array.isArray(region) || Object.keys(region).length !== keys.length || keys.some((key) => !Number.isFinite(region[key]))
      || region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 || region.x + region.width > 1 || region.y + region.height > 1) {
      throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Evidence regions must be normalized rectangles", { fieldId });
    }
  });
}

/**
 * Validate and normalize one annotation entry list against an explicit field list.
 *
 * `validateAnnotationRecord` always scopes itself to every field the applicability context selects.
 * The model adapter needs the same strict rules over a *slice* of those fields, because one request
 * cannot carry all of them: the provider truncates or times out well before 66 entries come back.
 * Both callers share this function rather than reimplementing the rules.
 */
function validateAnnotationValuesForFields(values, fields) {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw createHttpError(400, "VISUAL_ANNOTATION_FIELD_SET_INVALID", "Field-scoped validation requires at least one field", { fieldCount: Array.isArray(fields) ? fields.length : null });
  }
  const expected = new Set(fields.map((field) => field.fieldId));
  const fieldOrder = new Map(fields.map((field, index) => [field.fieldId, index]));
  const list = Array.isArray(values) ? values : [];
  const actual = new Set(list.map((entry) => entry?.fieldId));
  if (list.length !== actual.size || expected.size !== actual.size || [...expected].some((fieldId) => !actual.has(fieldId))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_FIELD_SET_INVALID", "Annotation fields do not match applicability", { expected: [...expected], actual: [...actual] });
  }
  return list.map((entry) => {
    const field = fields[fieldOrder.get(entry.fieldId)];
    if (!STATES.has(entry.state)) throw createHttpError(400, "VISUAL_ANNOTATION_STATE_INVALID", "Unknown annotation state", { fieldId: entry.fieldId });
    if (entry.state === "observed" && entry.value == null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_REQUIRED", "Observed fields require a value", { fieldId: entry.fieldId });
    if (entry.state !== "observed" && entry.value != null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_FORBIDDEN", "Missing-value states cannot carry a value", { fieldId: entry.fieldId });
    if (entry.state === "observed") validateObservedValue(field, entry.value);
    const confidence = entry.confidence;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw createHttpError(400, "VISUAL_ANNOTATION_CONFIDENCE_INVALID", "Confidence must be 0-1", { fieldId: entry.fieldId });
    validateEvidenceRegions(entry.evidenceRegions, entry.fieldId);
    if (entry.note !== undefined && typeof entry.note !== "string") throw createHttpError(400, "VISUAL_ANNOTATION_NOTE_INVALID", "Note must be a string", { fieldId: entry.fieldId });
    return { fieldId: entry.fieldId, state: entry.state, value: entry.value, confidence, evidenceRegions: entry.evidenceRegions, note: entry.note === undefined ? "" : entry.note };
  }).sort((left, right) => fieldOrder.get(left.fieldId) - fieldOrder.get(right.fieldId));
}

function validateAnnotationRecord(record, context) {
  const catalog = getOntologyCatalog();
  context = validateContext(context, catalog);
  if (typeof record.sampleId !== "string" || record.sampleId.trim().length === 0) {
    throw createHttpError(400, "VISUAL_ANNOTATION_SAMPLE_ID_INVALID", "Sample ID must be a non-empty string");
  }
  if (record.ontologyVersion !== catalog.version) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ONTOLOGY_VERSION_INVALID", "Annotation ontology version does not match catalog", { expected: catalog.version, actual: record.ontologyVersion });
  }
  const normalized = validateAnnotationValuesForFields(record.values, selectApplicableFields(context));
  return deepFreeze({ sampleId: record.sampleId.trim(), ontologyVersion: String(record.ontologyVersion), values: normalized });
}

function validTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function compareCanonicalStrings(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function validateAnnotationBatch(batch) {
  const rootKeys = ["schemaVersion", "ontologyVersion", "mode", "annotatorId", "records"];
  if (!batch || typeof batch !== "object" || Array.isArray(batch) || Object.keys(batch).length !== rootKeys.length || rootKeys.some((key) => !Object.prototype.hasOwnProperty.call(batch, key))
    || batch.schemaVersion !== ANNOTATION_BATCH_SCHEMA_VERSION || batch.ontologyVersion !== getOntologyCatalog().version
    || !["synthetic", "real_pilot"].includes(batch.mode) || typeof batch.annotatorId !== "string" || !batch.annotatorId.trim() || !Array.isArray(batch.records)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_INVALID", "Annotation batch root contract is invalid");
  }
  if (batch.mode === "real_pilot" && (batch.records.length < 30 || batch.records.length > 60)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_ENVELOPE_INVALID", "Real-pilot annotation batches require 30-60 image records", { recordCount: batch.records.length });
  }
  if (batch.mode === "synthetic" && batch.records.length < 1) throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_INVALID", "Synthetic annotation batches require at least one record");
  const sampleIds = new Set();
  const normalizedRecords = batch.records.map((record, index) => {
    const keys = ["sampleId", "ontologyVersion", "context", "openDescription", "startedAt", "completedAt", "values"];
    if (!record || typeof record !== "object" || Array.isArray(record) || Object.keys(record).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(record, key))
      || typeof record.openDescription !== "string" || !record.openDescription.trim() || !validTimestamp(record.startedAt) || !validTimestamp(record.completedAt)
      || Date.parse(record.completedAt) <= Date.parse(record.startedAt)) {
      throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_RECORD_INVALID", "Annotation batch record is incomplete or has invalid timing", { index });
    }
    const context = validateContext(record.context);
    const normalized = validateAnnotationRecord({ sampleId: record.sampleId, ontologyVersion: record.ontologyVersion, values: record.values }, context);
    if (sampleIds.has(normalized.sampleId)) throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_SAMPLE_DUPLICATE", "Annotation batch sample IDs must be unique", { sampleId: normalized.sampleId });
    sampleIds.add(normalized.sampleId);
    return { ...normalized, context, openDescription: record.openDescription.trim(), startedAt: record.startedAt, completedAt: record.completedAt };
  });
  return deepFreeze({ schemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION, ontologyVersion: batch.ontologyVersion, mode: batch.mode, annotatorId: batch.annotatorId.trim(), records: normalizedRecords });
}

function validateReview(review) {
  const keys = ["reviewerId", "signedAt"];
  if (!review || typeof review !== "object" || Array.isArray(review) || Object.keys(review).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(review, key))
    || typeof review.reviewerId !== "string" || !review.reviewerId.trim() || !validTimestamp(review.signedAt)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_REVIEW_INVALID", "Annotation signing requires canonical reviewer metadata");
  }
  return { reviewerId: review.reviewerId.trim(), signedAt: review.signedAt };
}

function validateBatchAgainstManifest(batch, prepared) {
  const samplesById = new Map(prepared.samples.map((sample) => [sample.sampleId, sample]));
  batch.records.forEach((record) => {
    const sample = samplesById.get(record.sampleId);
    if (!sample || record.context.category !== sample.normalizedCategory || record.context.slotId !== sample.slot || record.context.isSuite !== Boolean(sample.suiteId)) {
      throw createHttpError(400, "VISUAL_ANNOTATION_SAMPLE_CONTEXT_MISMATCH", "Annotation sample and context must match the verified prepared manifest", { sampleId: record.sampleId });
    }
  });
  return deepFreeze({ ...batch, records: [...batch.records].sort((left, right) => compareCanonicalStrings(left.sampleId, right.sampleId)) });
}

function canonicalBatchPayload(batch, manifestArtifactDigest) {
  return {
    schemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
    ontologyVersion: batch.ontologyVersion,
    manifestArtifactDigest,
    mode: batch.mode,
    annotatorId: batch.annotatorId,
    records: batch.records
  };
}

function createAnnotationBatchArtifact(batch, review, preparedManifestArtifact, authority) {
  const prepared = validatePreparedManifestArtifact(preparedManifestArtifact, authority);
  const normalized = validateBatchAgainstManifest(validateAnnotationBatch(batch), prepared);
  const canonical = canonicalBatchPayload(normalized, preparedManifestArtifact.payloadDigest);
  const payload = freezeClone({ ...canonical, batchDigest: contentDigest(canonical) });
  review = validateReview(review);
  return authority.sign({
    artifactType: ANNOTATION_BATCH_SCHEMA_VERSION,
    payloadSchemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
    payload,
    parentDigests: [preparedManifestArtifact.payloadDigest],
    reviewerId: review.reviewerId,
    signedAt: review.signedAt
  });
}

function validateAnnotationBatchArtifact(artifact, preparedManifestArtifact, authority) {
  const prepared = validatePreparedManifestArtifact(preparedManifestArtifact, authority);
  const manifestArtifactDigest = preparedManifestArtifact.payloadDigest;
  const payload = authority.verify(artifact, {
    artifactType: ANNOTATION_BATCH_SCHEMA_VERSION,
    payloadSchemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
    parentDigests: [manifestArtifactDigest]
  });
  const keys = ["schemaVersion", "ontologyVersion", "manifestArtifactDigest", "mode", "annotatorId", "records", "batchDigest"];
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(payload, key))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_INVALID", "Signed annotation batch payload is invalid");
  }
  if (payload.manifestArtifactDigest !== manifestArtifactDigest) {
    throw createHttpError(400, "VISUAL_ANNOTATION_MANIFEST_DIGEST_INVALID", "Annotation batch does not bind the verified prepared manifest");
  }
  const normalized = validateBatchAgainstManifest(validateAnnotationBatch({
    schemaVersion: payload.schemaVersion,
    ontologyVersion: payload.ontologyVersion,
    mode: payload.mode,
    annotatorId: payload.annotatorId,
    records: payload.records
  }), prepared);
  const canonical = canonicalBatchPayload(normalized, manifestArtifactDigest);
  if (payload.batchDigest !== contentDigest(canonical) || !isDeepStrictEqual(Object.fromEntries(Object.keys(canonical).map((key) => [key, payload[key]])), canonical)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_BATCH_DIGEST_INVALID", "Annotation batch payload is not canonical");
  }
  return freezeClone(payload);
}

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function agreementContext(input, authority) {
  const keys = ["preparedManifestArtifact", "leftAnnotationArtifact", "rightAnnotationArtifact"];
  if (!exactKeys(input, keys) && !exactKeys(input, [...keys, "adjudication"]) && !exactKeys(input, [...keys, "agreementArtifact"])) {
    throw createHttpError(400, "VISUAL_ANNOTATION_AGREEMENT_INPUT_INVALID", "Gate 2 requires the prepared manifest and exact left/right signed batches");
  }
  const prepared = validatePreparedManifestArtifact(input.preparedManifestArtifact, authority);
  const left = validateAnnotationBatchArtifact(input.leftAnnotationArtifact, input.preparedManifestArtifact, authority);
  const right = validateAnnotationBatchArtifact(input.rightAnnotationArtifact, input.preparedManifestArtifact, authority);
  const { compareAnnotationBatches } = require("./annotationAgreement");
  const comparison = compareAnnotationBatches(input.leftAnnotationArtifact, input.rightAnnotationArtifact, {
    authority,
    preparedManifestArtifact: input.preparedManifestArtifact
  });
  return { prepared, left, right, comparison };
}

function canonicalResolutionValue(resolution, left, right) {
  const leftRecord = left.records.find((record) => record.sampleId === resolution.sampleId);
  const rightRecord = right.records.find((record) => record.sampleId === resolution.sampleId);
  const leftValue = leftRecord?.values.find((entry) => entry.fieldId === resolution.fieldId);
  const rightValue = rightRecord?.values.find((entry) => entry.fieldId === resolution.fieldId);
  if (!leftRecord || !rightRecord || !leftValue || !rightValue) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Gate 2 resolution must identify one paired annotation field");
  }
  if (resolution.selection === "left") return freezeClone(leftValue);
  if (resolution.selection === "right") return freezeClone(rightValue);
  const valueKeys = ["fieldId", "state", "value", "confidence", "evidenceRegions", "note"];
  if (resolution.selection !== "canonical" || !exactKeys(resolution.canonicalValue, valueKeys) || resolution.canonicalValue.fieldId !== resolution.fieldId) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Canonical Gate 2 resolutions require one complete validated annotation value");
  }
  const candidate = freezeClone(resolution.canonicalValue);
  const values = leftRecord.values.map((entry) => entry.fieldId === resolution.fieldId ? candidate : entry);
  try {
    validateAnnotationRecord({ sampleId: leftRecord.sampleId, ontologyVersion: leftRecord.ontologyVersion, values }, leftRecord.context);
  } catch {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Canonical Gate 2 resolution value is invalid for the ontology field");
  }
  return candidate;
}

function normalizeAnnotationAdjudication(adjudication, comparison, left, right) {
  if (!exactKeys(adjudication, ["status", "resolutions"]) || adjudication.status !== "approved" || !Array.isArray(adjudication.resolutions)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Gate 2 adjudication must be an approved canonical resolution list");
  }
  const disagreements = comparison?.summary?.fieldDisagreements;
  if (!Array.isArray(disagreements)) throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Gate 2 comparison disagreements are invalid");
  const required = new Set(disagreements.map((item) => `${item.sampleId}\u0000${item.fieldId}`));
  const resolved = new Set();
  const normalized = adjudication.resolutions.map((resolution) => {
    const commonKeys = ["sampleId", "fieldId", "selection"];
    const expectedKeys = resolution?.selection === "canonical" ? [...commonKeys, "canonicalValue"] : commonKeys;
    if (!exactKeys(resolution, expectedKeys) || ![resolution.sampleId, resolution.fieldId].every((value) => typeof value === "string" && value.trim())
      || !["left", "right", "canonical"].includes(resolution.selection)) {
      throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Gate 2 resolutions must select left, right, or one explicit canonical value");
    }
    const key = `${resolution.sampleId}\u0000${resolution.fieldId}`;
    if (!required.has(key) || resolved.has(key)) {
      throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Gate 2 resolutions must cover each disagreement exactly once");
    }
    resolved.add(key);
    canonicalResolutionValue(resolution, left, right);
    return freezeClone(resolution);
  }).sort((leftResolution, rightResolution) => compareCanonicalStrings(leftResolution.sampleId, rightResolution.sampleId)
    || compareCanonicalStrings(leftResolution.fieldId, rightResolution.fieldId));
  if (resolved.size !== required.size || [...required].some((key) => !resolved.has(key))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Every Gate 2 disagreement must have one deterministic resolution");
  }
  return freezeClone({ status: "approved", resolutions: normalized });
}

function createAnnotationAgreementArtifact(input, review, authority) {
  if (!exactKeys(input, ["preparedManifestArtifact", "leftAnnotationArtifact", "rightAnnotationArtifact", "adjudication"])) {
    throw createHttpError(400, "VISUAL_ANNOTATION_AGREEMENT_INPUT_INVALID", "Gate 2 agreement input is invalid");
  }
  const verified = agreementContext(input, authority);
  const adjudication = normalizeAnnotationAdjudication(input.adjudication, verified.comparison, verified.left, verified.right);
  review = validateReview(review);
  const payload = freezeClone({
    schemaVersion: ANNOTATION_AGREEMENT_SCHEMA_VERSION,
    preparedManifestDigest: input.preparedManifestArtifact.payloadDigest,
    leftAnnotationDigest: input.leftAnnotationArtifact.payloadDigest,
    rightAnnotationDigest: input.rightAnnotationArtifact.payloadDigest,
    comparison: verified.comparison,
    adjudication
  });
  return authority.sign({
    artifactType: ANNOTATION_AGREEMENT_ARTIFACT_TYPE,
    payloadSchemaVersion: ANNOTATION_AGREEMENT_SCHEMA_VERSION,
    payload,
    parentDigests: [input.leftAnnotationArtifact.payloadDigest, input.rightAnnotationArtifact.payloadDigest],
    reviewerId: review.reviewerId,
    signedAt: review.signedAt
  });
}

function validateAnnotationAgreementArtifact(artifact, input, authority) {
  const verified = agreementContext(input, authority);
  const payload = authority.verify(artifact, {
    artifactType: ANNOTATION_AGREEMENT_ARTIFACT_TYPE,
    payloadSchemaVersion: ANNOTATION_AGREEMENT_SCHEMA_VERSION,
    parentDigests: [input.leftAnnotationArtifact.payloadDigest, input.rightAnnotationArtifact.payloadDigest]
  });
  const keys = ["schemaVersion", "preparedManifestDigest", "leftAnnotationDigest", "rightAnnotationDigest", "comparison", "adjudication"];
  if (!exactKeys(payload, keys) || payload.schemaVersion !== ANNOTATION_AGREEMENT_SCHEMA_VERSION
    || payload.preparedManifestDigest !== input.preparedManifestArtifact.payloadDigest
    || payload.leftAnnotationDigest !== input.leftAnnotationArtifact.payloadDigest
    || payload.rightAnnotationDigest !== input.rightAnnotationArtifact.payloadDigest
    || !isDeepStrictEqual(payload.comparison, verified.comparison)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_AGREEMENT_INVALID", "Signed Gate 2 agreement does not match its authenticated source batches");
  }
  const adjudication = normalizeAnnotationAdjudication(payload.adjudication, verified.comparison, verified.left, verified.right);
  if (!isDeepStrictEqual(payload.adjudication, adjudication)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Signed Gate 2 adjudication is not canonical");
  }
  return { ...verified, agreement: freezeClone(payload), adjudication };
}

function resolvedPayload(input, verified) {
  const resolutions = new Map(verified.adjudication.resolutions.map((resolution) => [`${resolution.sampleId}\u0000${resolution.fieldId}`, resolution]));
  const records = verified.left.records.map((record) => {
    const values = record.values.map((entry) => {
      const resolution = resolutions.get(`${record.sampleId}\u0000${entry.fieldId}`);
      return resolution ? canonicalResolutionValue(resolution, verified.left, verified.right) : entry;
    });
    const normalized = validateAnnotationRecord({ sampleId: record.sampleId, ontologyVersion: record.ontologyVersion, values }, record.context);
    return freezeClone({ ...record, values: normalized.values });
  });
  const canonical = {
    schemaVersion: RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION,
    annotationSchemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
    ontologyVersion: verified.left.ontologyVersion,
    manifestArtifactDigest: input.preparedManifestArtifact.payloadDigest,
    mode: verified.left.mode,
    records,
    sourceAnnotationDigests: [input.leftAnnotationArtifact.payloadDigest, input.rightAnnotationArtifact.payloadDigest],
    agreementDigest: input.agreementArtifact.payloadDigest
  };
  return freezeClone({ ...canonical, batchDigest: contentDigest(canonical) });
}

function createResolvedAnnotationBatchArtifact(input, authority) {
  if (!exactKeys(input, ["preparedManifestArtifact", "leftAnnotationArtifact", "rightAnnotationArtifact", "agreementArtifact"])) {
    throw createHttpError(400, "VISUAL_RESOLVED_ANNOTATION_INPUT_INVALID", "Resolved annotation input is invalid");
  }
  const verified = validateAnnotationAgreementArtifact(input.agreementArtifact, input, authority);
  const payload = resolvedPayload(input, verified);
  return authority.sign({
    artifactType: RESOLVED_ANNOTATION_BATCH_ARTIFACT_TYPE,
    payloadSchemaVersion: RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION,
    payload,
    parentDigests: [input.preparedManifestArtifact.payloadDigest, input.leftAnnotationArtifact.payloadDigest, input.rightAnnotationArtifact.payloadDigest, input.agreementArtifact.payloadDigest],
    reviewerId: input.agreementArtifact.reviewerId,
    signedAt: input.agreementArtifact.signedAt
  });
}

function validateResolvedAnnotationBatchArtifact(artifact, input, authority) {
  if (!exactKeys(input, ["preparedManifestArtifact", "leftAnnotationArtifact", "rightAnnotationArtifact", "agreementArtifact"])) {
    throw createHttpError(400, "VISUAL_RESOLVED_ANNOTATION_INPUT_INVALID", "Resolved annotation verification context is invalid");
  }
  const verified = validateAnnotationAgreementArtifact(input.agreementArtifact, input, authority);
  const expectedParents = [input.preparedManifestArtifact.payloadDigest, input.leftAnnotationArtifact.payloadDigest, input.rightAnnotationArtifact.payloadDigest, input.agreementArtifact.payloadDigest];
  const payload = authority.verify(artifact, {
    artifactType: RESOLVED_ANNOTATION_BATCH_ARTIFACT_TYPE,
    payloadSchemaVersion: RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION,
    parentDigests: expectedParents
  });
  const expected = resolvedPayload(input, verified);
  if (artifact.reviewerId !== input.agreementArtifact.reviewerId || artifact.signedAt !== input.agreementArtifact.signedAt || !isDeepStrictEqual(payload, expected)) {
    throw createHttpError(400, "VISUAL_RESOLVED_ANNOTATION_INVALID", "Resolved annotation artifact does not match its complete Gate 2 chain");
  }
  return expected;
}

module.exports = {
  ANNOTATION_BATCH_SCHEMA_VERSION,
  RESOLVED_ANNOTATION_BATCH_SCHEMA_VERSION,
  createAnnotationAgreementArtifact,
  createAnnotationBatchArtifact,
  createResolvedAnnotationBatchArtifact,
  enumerateApplicabilityContexts,
  selectApplicableFields,
  validateAnnotationAgreementArtifact,
  validateAnnotationBatch,
  validateAnnotationBatchArtifact,
  validateAnnotationRecord,
  validateAnnotationValuesForFields,
  validateResolvedAnnotationBatchArtifact,
  validateApplicabilityEnvelope
};
