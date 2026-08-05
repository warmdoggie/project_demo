const { enumerateApplicabilityContexts, getOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");
const { contentDigest, deepFreeze, freezeClone } = require("./artifactSchema");
const { validatePreparedManifestArtifact } = require("./sampleManifest");
const { isDeepStrictEqual } = require("node:util");

const STATES = new Set(["observed", "not_applicable", "not_observable", "unknown"]);
const ANNOTATION_BATCH_SCHEMA_VERSION = "visual-annotation-batch-v2";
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

function matchesList(values, candidate) {
  return values.includes("*") || values.includes(candidate);
}

function activeTags(context) {
  return new Set(Object.entries(CONTEXT_ACTIVATION_TAGS).filter(([key]) => context[key] === true).map(([, tag]) => tag));
}

function selectApplicableFields(context, catalog = getOntologyCatalog()) {
  context = validateContext(context, catalog);
  const tags = activeTags(context);
  const excluded = new Set(catalog.applicabilityProfiles.filter((profile) => (
    matchesList(profile.categories, context.category)
    && matchesList(profile.slots, context.slotId)
    && profile.whenAll.every((tag) => tags.has(tag))
    && profile.whenNone.every((tag) => !tags.has(tag))
  )).flatMap((profile) => profile.excludeFieldIds));
  return catalog.fields.filter((field) => (
    matchesList(field.applicableCategories, context.category)
    && matchesList(field.applicableSlots, context.slotId)
    && field.activationTags.every((tag) => tags.has(tag))
    && !field.notApplicableTags.some((tag) => tags.has(tag))
    && !excluded.has(field.fieldId)
  ));
}

function validateApplicabilityEnvelope(catalog = getOntologyCatalog()) {
  for (const context of enumerateApplicabilityContexts(catalog)) {
    const count = selectApplicableFields(context, catalog).length;
    if (count < 35 || count > 70) {
      throw createHttpError(500, "VISUAL_ONTOLOGY_INVALID", "Ontology applicability profile is outside 35-70", { context, count });
    }
  }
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

function validateEvidenceRegions(regions, fieldId, observed) {
  if (!Array.isArray(regions) || (observed && regions.length === 0)) throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Observed fields require normalized evidence regions", { fieldId });
  regions.forEach((region) => {
    const keys = ["x", "y", "width", "height"];
    if (!region || typeof region !== "object" || Array.isArray(region) || Object.keys(region).length !== keys.length || keys.some((key) => !Number.isFinite(region[key]))
      || region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 || region.x + region.width > 1 || region.y + region.height > 1) {
      throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Evidence regions must be normalized rectangles", { fieldId });
    }
  });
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
  const applicable = selectApplicableFields(context);
  const expected = new Set(applicable.map((field) => field.fieldId));
  const applicableOrder = new Map(applicable.map((field, index) => [field.fieldId, index]));
  const values = Array.isArray(record.values) ? record.values : [];
  const actual = new Set(values.map((entry) => entry.fieldId));
  if (values.length !== actual.size || expected.size !== actual.size || [...expected].some((fieldId) => !actual.has(fieldId))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_FIELD_SET_INVALID", "Annotation fields do not match applicability", { expected: [...expected], actual: [...actual] });
  }
  const normalized = values.map((entry) => {
    const field = catalog.fields.find((candidate) => candidate.fieldId === entry.fieldId);
    if (!STATES.has(entry.state)) throw createHttpError(400, "VISUAL_ANNOTATION_STATE_INVALID", "Unknown annotation state", { fieldId: entry.fieldId });
    if (entry.state === "observed" && entry.value == null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_REQUIRED", "Observed fields require a value", { fieldId: entry.fieldId });
    if (entry.state !== "observed" && entry.value != null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_FORBIDDEN", "Missing-value states cannot carry a value", { fieldId: entry.fieldId });
    if (entry.state === "observed") validateObservedValue(field, entry.value);
    const confidence = entry.confidence;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw createHttpError(400, "VISUAL_ANNOTATION_CONFIDENCE_INVALID", "Confidence must be 0-1", { fieldId: entry.fieldId });
    validateEvidenceRegions(entry.evidenceRegions, entry.fieldId, entry.state === "observed");
    if (entry.note !== undefined && typeof entry.note !== "string") throw createHttpError(400, "VISUAL_ANNOTATION_NOTE_INVALID", "Note must be a string", { fieldId: entry.fieldId });
    return { fieldId: entry.fieldId, state: entry.state, value: entry.value, confidence, evidenceRegions: entry.evidenceRegions, note: entry.note === undefined ? "" : entry.note };
  }).sort((left, right) => applicableOrder.get(left.fieldId) - applicableOrder.get(right.fieldId));
  return deepFreeze({ sampleId: record.sampleId.trim(), ontologyVersion: String(record.ontologyVersion), values: normalized });
}

function validTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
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
  return deepFreeze({ ...batch, records: [...batch.records].sort((left, right) => left.sampleId.localeCompare(right.sampleId)) });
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

module.exports = { ANNOTATION_BATCH_SCHEMA_VERSION, createAnnotationBatchArtifact, enumerateApplicabilityContexts, selectApplicableFields, validateAnnotationBatch, validateAnnotationBatchArtifact, validateAnnotationRecord, validateApplicabilityEnvelope };
