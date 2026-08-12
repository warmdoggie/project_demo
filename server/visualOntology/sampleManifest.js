const { createHttpError } = require("../utils/errors");
const { isDeepStrictEqual } = require("node:util");
const { freezeClone } = require("./artifactSchema");

const EVIDENCE_LEVELS = new Set([
  "verified_performance",
  "platform_signal",
  "curated_reference",
  "ordinary_competitor",
  "own_product",
  "generated_candidate"
]);
const SPLITS = new Set(["discovery", "validation", "golden"]);
const REQUIRED_STRING_FIELDS = ["sampleId", "listingId", "normalizedCategory", "sourceType", "assetRef", "slot", "perceptualHash"];
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const PERCEPTUAL_HASH_PATTERN = /^[a-f0-9]{16}$/;
const NEAR_DUPLICATE_DISTANCE = 8;
const REAL_MANIFEST_SCHEMA_VERSION = "visual-pilot-manifest-v1";
const PREPARED_MANIFEST_SCHEMA_VERSION = "signed-prepared-manifest-v2";
const REAL_REVIEW_STATUSES = new Set(["approved"]);
const REAL_RIGHTS_STATUSES = new Set(["approved_internal_research", "owned"]);

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function invalid(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function validateSampleManifest(manifest) {
  if (!isPlainObject(manifest)) invalid("SAMPLE_MANIFEST_INVALID", "Manifest must be a plain object");
  if (!Array.isArray(manifest.samples)) invalid("SAMPLE_MANIFEST_SAMPLES_INVALID", "Manifest samples must be an array");

  const samples = manifest.samples.map((sample, index) => {
    if (!isPlainObject(sample)) invalid("SAMPLE_INVALID", "Each sample must be a plain object", { index });
    const missingField = REQUIRED_STRING_FIELDS.find((field) => !nonEmptyString(sample[field]));
    if (missingField) invalid("SAMPLE_METADATA_REQUIRED", "Sample identifiers must be non-empty strings", { index, field: missingField });
    if (!EVIDENCE_LEVELS.has(sample.evidenceLevel)) invalid("SAMPLE_EVIDENCE_INVALID", "Evidence level is invalid", { sampleId: sample.sampleId });
    if (typeof sample.sha256 !== "string" || !SHA256_PATTERN.test(sample.sha256)) invalid("SAMPLE_HASH_INVALID", "SHA-256 is invalid", { sampleId: sample.sampleId });
    if (typeof sample.perceptualHash !== "string" || !PERCEPTUAL_HASH_PATTERN.test(sample.perceptualHash)) invalid("SAMPLE_PERCEPTUAL_HASH_INVALID", "Perceptual hash must be a 64-bit lowercase hexadecimal string", { sampleId: sample.sampleId });
    if (sample.suiteId !== undefined && !nonEmptyString(sample.suiteId)) invalid("SAMPLE_SUITE_INVALID", "Suite id must be a non-empty string", { sampleId: sample.sampleId });
    if (sample.duplicateOf !== undefined && !nonEmptyString(sample.duplicateOf)) invalid("SAMPLE_DUPLICATE_REFERENCE_INVALID", "Duplicate reference must be a non-empty string", { sampleId: sample.sampleId });
    return {
      ...sample,
      ...Object.fromEntries(REQUIRED_STRING_FIELDS.map((field) => [field, sample[field].trim()])),
      productFamilyId: typeof sample.productFamilyId === "string" ? sample.productFamilyId.trim() : sample.productFamilyId,
      suiteId: sample.suiteId === undefined ? undefined : sample.suiteId.trim(),
      duplicateOf: sample.duplicateOf === undefined ? undefined : sample.duplicateOf.trim()
    };
  });

  const ids = new Map();
  samples.forEach((sample, index) => {
    if (ids.has(sample.sampleId)) invalid("SAMPLE_ID_DUPLICATE", "Sample ids must be unique", { sampleId: sample.sampleId });
    ids.set(sample.sampleId, { sample, index });
  });

  const canonicalBySha256 = new Map();
  samples.forEach((sample, index) => {
    if (sample.duplicateOf === undefined) {
      if (canonicalBySha256.has(sample.sha256)) invalid("SAMPLE_SHA256_DUPLICATE_UNDECLARED", "Identical SHA-256 samples must declare a canonical duplicate", { sampleId: sample.sampleId });
      canonicalBySha256.set(sample.sha256, sample.sampleId);
      return;
    }
    if (sample.duplicateOf === sample.sampleId) invalid("SAMPLE_DUPLICATE_SELF_REFERENCE", "A sample cannot duplicate itself", { sampleId: sample.sampleId });
    const target = ids.get(sample.duplicateOf);
    if (!target || target.index >= index) invalid("SAMPLE_DUPLICATE_REFERENCE_INVALID", "Duplicate reference must point to an earlier canonical sample", { sampleId: sample.sampleId, duplicateOf: sample.duplicateOf });
    if (target.sample.duplicateOf !== undefined) invalid("SAMPLE_DUPLICATE_CHAIN_INVALID", "Duplicate references cannot form chains", { sampleId: sample.sampleId, duplicateOf: sample.duplicateOf });
    if (target.sample.sha256 !== sample.sha256) invalid("SAMPLE_DUPLICATE_HASH_MISMATCH", "Duplicate reference must have the same SHA-256", { sampleId: sample.sampleId, duplicateOf: sample.duplicateOf });
  });

  return freezeClone({ ...manifest, samples });
}

function validateRealPilotManifest(manifest) {
  const rootKeys = ["schemaVersion", "datasetVersion", "platform", "provenanceRecords", "samples"];
  if (!isPlainObject(manifest) || Object.keys(manifest).length !== rootKeys.length || rootKeys.some((key) => !Object.prototype.hasOwnProperty.call(manifest, key))
    || manifest.schemaVersion !== REAL_MANIFEST_SCHEMA_VERSION || !nonEmptyString(manifest.datasetVersion) || manifest.platform !== "TEMU"
    || !Array.isArray(manifest.provenanceRecords) || !Array.isArray(manifest.samples)) {
    invalid("SAMPLE_REAL_PILOT_ENVELOPE_INVALID", "Real-pilot manifest root contract is invalid");
  }
  const normalized = validateSampleManifest(manifest);
  const provenanceRecords = normalized.provenanceRecords.map((record) => (
    isPlainObject(record) && typeof record.refId === "string"
      ? { ...record, refId: record.refId.trim() }
      : record
  ));
  const listingCount = new Set(normalized.samples.map((sample) => sample.listingId)).size;
  const categoryCount = new Set(normalized.samples.map((sample) => sample.normalizedCategory)).size;
  if (normalized.samples.length < 30 || normalized.samples.length > 60 || listingCount < 12 || listingCount > 20 || categoryCount < 4 || categoryCount > 5) {
    invalid("SAMPLE_REAL_PILOT_ENVELOPE_INVALID", "Real pilot requires 30-60 images, 12-20 listings, and 4-5 beauty areas", { imageCount: normalized.samples.length, listingCount, categoryCount });
  }
  const required = ["productFamilyId", "sourceUrlOrInternalSource", "capturedAt", "width", "height", "reviewStatus", "rightsStatus", "rightsReviewedBy", "rightsReviewedAt"];
  normalized.samples.forEach((sample) => {
    if (required.some((field) => !Object.prototype.hasOwnProperty.call(sample, field)) || ![sample.productFamilyId, sample.sourceUrlOrInternalSource, sample.capturedAt, sample.reviewStatus, sample.rightsStatus, sample.rightsReviewedBy, sample.rightsReviewedAt].every(nonEmptyString)
      || !Number.isInteger(sample.width) || sample.width < 1 || !Number.isInteger(sample.height) || sample.height < 1
      || Number.isNaN(Date.parse(sample.capturedAt)) || Number.isNaN(Date.parse(sample.rightsReviewedAt))
      || !REAL_REVIEW_STATUSES.has(sample.reviewStatus) || !REAL_RIGHTS_STATUSES.has(sample.rightsStatus)) {
      invalid("SAMPLE_REAL_PILOT_METADATA_INVALID", "Real-pilot samples require approved provenance, rights, dimensions, and review metadata", { sampleId: sample.sampleId });
    }
  });
  const provenanceIds = new Set();
  provenanceRecords.forEach((record) => {
    const keys = ["refId", "source", "rightsStatus", "reviewStatus", "reviewedBy", "reviewedAt"];
    if (!isPlainObject(record) || Object.keys(record).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(record, key))
      || !keys.every((key) => nonEmptyString(record[key])) || provenanceIds.has(record.refId) || !REAL_RIGHTS_STATUSES.has(record.rightsStatus) || !REAL_REVIEW_STATUSES.has(record.reviewStatus) || Number.isNaN(Date.parse(record.reviewedAt))) {
      invalid("SAMPLE_REAL_PILOT_PROVENANCE_INVALID", "Real-pilot provenance records must be unique and rights-approved", { refId: record?.refId });
    }
    provenanceIds.add(record.refId);
  });
  return freezeClone({ ...normalized, provenanceRecords });
}

function partitionByListing(manifest, assignments) {
  const normalized = validateSampleManifest(manifest);
  if (!isPlainObject(assignments)) invalid("SAMPLE_SPLIT_ASSIGNMENTS_INVALID", "Split assignments must be a plain object");
  const listingIds = new Set(normalized.samples.map((sample) => sample.listingId));
  for (const listingId of listingIds) {
    if (!Object.prototype.hasOwnProperty.call(assignments, listingId)) invalid("SAMPLE_SPLIT_REQUIRED", "Every listing requires one split", { listingId });
    if (!SPLITS.has(assignments[listingId])) invalid("SAMPLE_SPLIT_INVALID", "Split is invalid", { listingId, split: assignments[listingId] });
  }
  for (const listingId of Object.keys(assignments)) {
    if (!listingIds.has(listingId)) invalid("SAMPLE_SPLIT_UNKNOWN_LISTING", "Split assignment references an unknown listing", { listingId });
  }

  const parents = normalized.samples.map((_, index) => index);
  const find = (index) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const unite = (left, right) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };
  for (let left = 0; left < normalized.samples.length; left += 1) {
    for (let right = left + 1; right < normalized.samples.length; right += 1) {
      const a = normalized.samples[left];
      const b = normalized.samples[right];
      if (a.listingId === b.listingId || (nonEmptyString(a.productFamilyId) && a.productFamilyId === b.productFamilyId)
        || a.sha256 === b.sha256 || perceptualHashDistance(a.perceptualHash, b.perceptualHash) <= NEAR_DUPLICATE_DISTANCE) unite(left, right);
    }
  }
  const splitsByComponent = new Map();
  normalized.samples.forEach((sample, index) => {
    const root = find(index);
    const split = assignments[sample.listingId];
    if (splitsByComponent.has(root) && splitsByComponent.get(root) !== split) invalid("SAMPLE_SPLIT_COMPONENT_LEAKAGE", "Listing, product-family, exact-hash, and near-duplicate components must remain in one split", { sampleId: sample.sampleId });
    splitsByComponent.set(root, split);
  });

  const result = { discovery: [], validation: [], golden: [] };
  normalized.samples.forEach((sample) => result[assignments[sample.listingId]].push(sample));
  return result;
}

function increment(counts, key) {
  counts[key] = (counts[key] || 0) + 1;
}

function compareStrings(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function perceptualHashDistance(left, right) {
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    let difference = parseInt(left[index], 16) ^ parseInt(right[index], 16);
    while (difference > 0) {
      distance += 1;
      difference &= difference - 1;
    }
  }
  return distance;
}

function nearDuplicateGroups(samples) {
  const orderedSamples = [...samples].sort((left, right) => compareStrings(left.sampleId, right.sampleId));
  const visited = new Set();
  const groups = [];

  for (let start = 0; start < orderedSamples.length; start += 1) {
    if (visited.has(start)) continue;
    const component = [];
    const stack = [start];
    visited.add(start);

    while (stack.length > 0) {
      const index = stack.pop();
      const sample = orderedSamples[index];
      component.push(sample);
      for (let candidate = 0; candidate < orderedSamples.length; candidate += 1) {
        if (visited.has(candidate)) continue;
        if (perceptualHashDistance(sample.perceptualHash, orderedSamples[candidate].perceptualHash) <= NEAR_DUPLICATE_DISTANCE) {
          visited.add(candidate);
          stack.push(candidate);
        }
      }
    }

    if (component.length > 1) {
      component.sort((left, right) => compareStrings(left.sampleId, right.sampleId));
      groups.push({
        perceptualHash: component[0].perceptualHash,
        sampleIds: component.map((sample) => sample.sampleId)
      });
    }
  }

  return groups.sort((left, right) => compareStrings(left.sampleIds[0], right.sampleIds[0]));
}

function summarizeManifest(manifest) {
  const normalized = validateSampleManifest(manifest);
  const categoryCounts = {};
  const slotCounts = {};
  const evidenceLevelCounts = {};

  for (const sample of normalized.samples) {
    increment(categoryCounts, sample.normalizedCategory);
    increment(slotCounts, sample.slot);
    increment(evidenceLevelCounts, sample.evidenceLevel);
  }

  return {
    imageCount: normalized.samples.length,
    listingCount: new Set(normalized.samples.map((sample) => sample.listingId)).size,
    categoryCount: new Set(normalized.samples.map((sample) => sample.normalizedCategory)).size,
    datasetVersion: normalized.datasetVersion || normalized.version || null,
    categoryCounts,
    slotCounts,
    singleSuiteCounts: {
      single: normalized.samples.filter((sample) => sample.suiteId === undefined).length,
      suite: normalized.samples.filter((sample) => sample.suiteId !== undefined).length
    },
    evidenceLevelCounts,
    nearDuplicateGroups: nearDuplicateGroups(normalized.samples)
  };
}

function exactDuplicateGroups(samples) {
  const groups = new Map();
  samples.forEach((sample) => {
    if (sample.duplicateOf === undefined) return;
    if (!groups.has(sample.duplicateOf)) groups.set(sample.duplicateOf, [sample.duplicateOf]);
    groups.get(sample.duplicateOf).push(sample.sampleId);
  });
  return [...groups.entries()]
    .map(([canonicalSampleId, sampleIds]) => ({ canonicalSampleId, sampleIds: sampleIds.sort(compareStrings) }))
    .sort((left, right) => compareStrings(left.canonicalSampleId, right.canonicalSampleId));
}

function manifestRights(manifest) {
  return {
    samples: manifest.samples.map((sample) => ({
      sampleId: sample.sampleId,
      reviewStatus: sample.reviewStatus,
      rightsStatus: sample.rightsStatus,
      rightsReviewedBy: sample.rightsReviewedBy,
      rightsReviewedAt: sample.rightsReviewedAt
    })),
    provenanceRecords: manifest.provenanceRecords.map((record) => ({
      refId: record.refId,
      reviewStatus: record.reviewStatus,
      rightsStatus: record.rightsStatus,
      reviewedBy: record.reviewedBy,
      reviewedAt: record.reviewedAt
    }))
  };
}

function canonicalAssignments(assignments) {
  return Object.fromEntries(Object.keys(assignments).sort(compareStrings).map((listingId) => [listingId, assignments[listingId]]));
}

function partitionCounts(partitions) {
  return Object.fromEntries(Object.entries(partitions).map(([split, samples]) => [split, samples.length]));
}

function assignmentsFromPartitions(partitions) {
  const assignments = {};
  Object.entries(partitions).forEach(([split, samples]) => {
    samples.forEach((sample) => { assignments[sample.listingId] = split; });
  });
  return canonicalAssignments(assignments);
}

function duplicateComponents(manifest, summary) {
  return {
    exact: exactDuplicateGroups(manifest.samples),
    perceptual: summary.nearDuplicateGroups
  };
}

function assertPreparedSummary(payload, recomputedSummary, recomputedPartitions) {
  const expected = {
    summary: recomputedSummary,
    assignments: assignmentsFromPartitions(recomputedPartitions),
    partitionCounts: partitionCounts(recomputedPartitions),
    duplicateComponents: duplicateComponents({ samples: payload.samples }, recomputedSummary),
    rights: manifestRights({ samples: payload.samples, provenanceRecords: payload.provenanceRecords })
  };
  const actual = Object.fromEntries(Object.keys(expected).map((key) => [key, payload[key]]));
  if (!isDeepStrictEqual(actual, expected)) {
    invalid("VISUAL_PREPARED_MANIFEST_CONTENT_INVALID", "Prepared manifest summaries and governed content must be recomputed from signed samples");
  }
}

function validatePreparedReview(review) {
  if (!isPlainObject(review) || !nonEmptyString(review.reviewId) || !nonEmptyString(review.reviewerId) || !nonEmptyString(review.reviewedAt)
    || Number.isNaN(Date.parse(review.reviewedAt)) || new Date(review.reviewedAt).toISOString() !== review.reviewedAt) {
    invalid("VISUAL_PREPARED_MANIFEST_REVIEW_INVALID", "Prepared manifest requires traceable review metadata");
  }
}

function createPreparedManifestArtifact(manifest, assignments, review, authority) {
  const normalized = validateRealPilotManifest(manifest);
  const partitions = partitionByListing(normalized, assignments);
  validatePreparedReview(review);
  const summary = summarizeManifest(normalized);
  const payload = freezeClone({
    schemaVersion: PREPARED_MANIFEST_SCHEMA_VERSION,
    manifestSchemaVersion: normalized.schemaVersion,
    datasetVersion: normalized.datasetVersion,
    platform: normalized.platform,
    samples: normalized.samples,
    provenanceRecords: normalized.provenanceRecords,
    assignments: canonicalAssignments(assignments),
    summary,
    partitionCounts: partitionCounts(partitions),
    duplicateComponents: duplicateComponents(normalized, summary),
    rights: manifestRights(normalized),
    reviewId: review.reviewId.trim(),
    reviewerId: review.reviewerId.trim(),
    reviewedAt: review.reviewedAt
  });
  return authority.sign({
    artifactType: PREPARED_MANIFEST_SCHEMA_VERSION,
    payloadSchemaVersion: payload.schemaVersion,
    payload,
    parentDigests: [],
    reviewerId: payload.reviewerId,
    signedAt: payload.reviewedAt
  });
}

function validatePreparedManifestArtifact(artifact, authority) {
  const payload = authority.verify(artifact, {
    artifactType: PREPARED_MANIFEST_SCHEMA_VERSION,
    payloadSchemaVersion: PREPARED_MANIFEST_SCHEMA_VERSION,
    parentDigests: []
  });
  const keys = ["schemaVersion", "manifestSchemaVersion", "datasetVersion", "platform", "samples", "provenanceRecords", "assignments", "summary", "partitionCounts", "duplicateComponents", "rights", "reviewId", "reviewerId", "reviewedAt"];
  if (!isPlainObject(payload) || Object.keys(payload).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(payload, key))
    || payload.schemaVersion !== PREPARED_MANIFEST_SCHEMA_VERSION || !nonEmptyString(payload.reviewId) || !nonEmptyString(payload.reviewerId)
    || payload.reviewerId !== artifact.reviewerId || payload.reviewedAt !== artifact.signedAt) {
    invalid("SAMPLE_PREPARED_MANIFEST_INVALID", "Prepared manifest artifact schema is invalid");
  }
  validatePreparedReview(payload);
  const manifest = validateRealPilotManifest({
    schemaVersion: payload.manifestSchemaVersion,
    datasetVersion: payload.datasetVersion,
    platform: payload.platform,
    provenanceRecords: payload.provenanceRecords,
    samples: payload.samples
  });
  if (!isDeepStrictEqual(payload.samples, manifest.samples) || !isDeepStrictEqual(payload.provenanceRecords, manifest.provenanceRecords)) {
    invalid("VISUAL_PREPARED_MANIFEST_CONTENT_INVALID", "Prepared manifest samples and provenance records must be canonical");
  }
  const partitions = partitionByListing(manifest, payload.assignments);
  assertPreparedSummary(payload, summarizeManifest(manifest), partitions);
  return freezeClone(payload);
}

module.exports = { PREPARED_MANIFEST_SCHEMA_VERSION, REAL_MANIFEST_SCHEMA_VERSION, createPreparedManifestArtifact, partitionByListing, summarizeManifest, validatePreparedManifestArtifact, validateRealPilotManifest, validateSampleManifest };
