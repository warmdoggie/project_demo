const { createHttpError } = require("../utils/errors");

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

  return { ...manifest, samples };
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

module.exports = { partitionByListing, summarizeManifest, validateSampleManifest };
