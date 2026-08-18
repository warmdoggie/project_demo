const fs = require("node:fs");

const FIXED_FALLBACK_COPY = Object.freeze([
  "discover the details",
  "designed for everyday use",
  "see every angle",
  "made to stand out",
  "see the full look",
  "explore the product",
  "take a closer look",
  "compare product details",
  "product dimensions",
  "product specifications",
  "what's included",
  "crafted with care",
  "explore the collection",
  "product ingredients",
  "how to use",
  "customer support",
  "choose the right option"
]);

function fail(message) {
  throw new Error(message);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function rate(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

function validateHash(value, field) {
  if (!/^[a-f0-9]{64}$/.test(text(value))) fail(`${field} must be a SHA-256 hash`);
}

function containsUnsafeFixtureData(value, key = "") {
  if (/url|base64|user.?id|owner/i.test(key)) return true;
  if (typeof value === "string") return /https?:\/\/|data:image|;base64,/i.test(value);
  if (Array.isArray(value)) return value.some((entry) => containsUnsafeFixtureData(entry, key));
  return value && typeof value === "object"
    ? Object.entries(value).some(([childKey, child]) => containsUnsafeFixtureData(child, childKey))
    : false;
}

function validateEvaluationSet(dataset) {
  if (!text(dataset?.datasetVersion) || !text(dataset?.rubricVersion)) fail("Evaluation set versions are required");
  if (!Array.isArray(dataset.fixtures) || !dataset.fixtures.length) fail("Evaluation fixtures are required");
  if (!Array.isArray(dataset.batches) || !dataset.batches.length) fail("Fixed evaluation batches are required");
  if (containsUnsafeFixtureData(dataset)) fail("Evaluation fixtures must contain synthetic descriptors and hashes only");
  const fixtureIds = new Set();
  for (const fixture of dataset.fixtures) {
    const id = text(fixture.caseId);
    if (!id || fixtureIds.has(id)) fail("Evaluation fixture IDs must be unique");
    fixtureIds.add(id);
    if (!text(fixture.syntheticDescriptor)) fail("Every fixture requires a synthetic descriptor");
    if (!Array.isArray(fixture.traits) || !fixture.traits.length) fail("Every fixture requires coverage traits");
    if (!Array.isArray(fixture.slotSnapshot) || !fixture.slotSnapshot.length) fail("Every fixture freezes slotSnapshot");
    validateHash(fixture.factSnapshotHash, `${id}.factSnapshotHash`);
    if (!Array.isArray(fixture.assetSnapshotHashes) || !fixture.assetSnapshotHashes.length) fail("Every fixture freezes assetSnapshotHashes");
    fixture.assetSnapshotHashes.forEach((hash, index) => validateHash(hash, `${id}.assetSnapshotHashes.${index}`));
    if (!text(fixture.aspectRatio) || !text(fixture.resolution) || fixture.rubricVersion !== dataset.rubricVersion) {
      fail("Every fixture freezes aspectRatio, resolution, and rubricVersion");
    }
    if (!fixture.results || typeof fixture.results !== "object") fail("Every fixture requires static arm results");
    for (const result of Object.values(fixture.results)) {
      const required = Number(result?.requiredAnchorCount);
      const passed = Number(result?.requiredAnchorsPassed);
      if (!Number.isSafeInteger(required) || required < 0 || !Number.isSafeInteger(passed) || passed < 0 || passed > required) {
        fail("Static rubric anchor counts are invalid");
      }
      if (![true, false].includes(result.obviousSuiteRepetition)
        || ![true, false].includes(result.productSpecificCopy)
        || ![true, false].includes(result.promptValid)
        || ![true, false].includes(result.requestValid)) {
        fail("Static rubric decisions must be explicit booleans");
      }
    }
  }
  dataset.batches.forEach((batch) => validateEvaluationBatch(batch, dataset));
  return dataset;
}

function validateEvaluationBatch(batch, dataset) {
  if (!text(batch?.id) || !Array.isArray(batch.fixtureIds) || !batch.fixtureIds.length) fail("A fixed batch and fixtures are required");
  const fixtureIds = new Set(dataset.fixtures.map((fixture) => fixture.caseId));
  if (batch.fixtureIds.some((id) => !fixtureIds.has(id))) fail("Batch references a non-fixed fixture");
  if (!Array.isArray(batch.arms) || batch.arms.length < 2) fail("A/B batch requires at least two arms");
  const seen = new Set();
  for (const arm of batch.arms) {
    const keys = Object.keys(arm || {}).sort();
    if (keys.join(",") !== "model,pipelineVersion") fail("Evaluation arms may vary only pipelineVersion and model");
    if (!["legacy_v5", "identity_creative_v1"].includes(arm.pipelineVersion) || !text(arm.model)) fail("Evaluation arm is invalid");
    const key = `${arm.pipelineVersion}:${arm.model}`;
    if (seen.has(key)) fail("Evaluation arms must be unique");
    seen.add(key);
    if (batch.fixtureIds.some((fixtureId) => !dataset.fixtures.find((fixture) => fixture.caseId === fixtureId)?.results?.[key])) {
      fail("Every fixed fixture requires a result for every arm");
    }
  }
  return batch;
}

function fallbackCopy(copyText) {
  const normalized = text(copyText).toLowerCase();
  return FIXED_FALLBACK_COPY.some((phrase) => normalized.includes(phrase));
}

function buildEvaluationReport(samplesInput, variables = {}) {
  const samples = Array.isArray(samplesInput) ? samplesInput : [];
  const pipelineVersion = text(variables.pipelineVersion);
  const model = text(variables.model);
  const fixedFallbackCount = samples.filter((sample) => fallbackCopy(sample.copyText)).length;
  if (pipelineVersion === "identity_creative_v1" && fixedFallbackCount) {
    fail("identity_creative_v1 evaluation contains fixed fallback copy");
  }
  const anchorRequired = samples.reduce((total, sample) => total + Number(sample.requiredAnchorCount || 0), 0);
  const anchorPassed = samples.reduce((total, sample) => total + Number(sample.requiredAnchorsPassed || 0), 0);
  const copySamples = samples.filter((sample) => text(sample.copyText));
  return {
    measurementKind: "offline_static_quality_proxy",
    pipelineVersion,
    model,
    sampleCount: samples.length,
    requiredAnchorPassRate: rate(anchorPassed, anchorRequired),
    obviousSuiteRepetitionRate: rate(samples.filter((sample) => sample.obviousSuiteRepetition === true).length, samples.length),
    productSpecificCopyRate: rate(copySamples.filter((sample) => sample.productSpecificCopy === true).length, copySamples.length),
    fixedFallbackCopyRate: rate(fixedFallbackCount, copySamples.length) ?? 0,
    promptRequestPassRate: rate(samples.filter((sample) => sample.promptValid === true && sample.requestValid === true).length, samples.length)
  };
}

function loadEvaluationSet(fixturePath) {
  return validateEvaluationSet(JSON.parse(fs.readFileSync(fixturePath, "utf8")));
}

function runOfflineEvaluation(datasetInput, batchId) {
  const dataset = validateEvaluationSet(datasetInput);
  const batch = dataset.batches.find((candidate) => candidate.id === batchId);
  if (!batch) fail("Evaluation requires a fixed batch");
  const fixtures = batch.fixtureIds.map((id) => dataset.fixtures.find((fixture) => fixture.caseId === id));
  const grouped = new Map();
  for (const arm of batch.arms) {
    const armKey = `${arm.pipelineVersion}:${arm.model}`;
    for (const fixture of fixtures) {
      for (const slotType of fixture.slotSnapshot) {
        const groupKey = [arm.pipelineVersion, arm.model, fixture.productCategory, slotType].join("\u0000");
        if (!grouped.has(groupKey)) grouped.set(groupKey, {
          groupBy: { pipelineVersion: arm.pipelineVersion, model: arm.model, productCategory: fixture.productCategory, slotType },
          samples: []
        });
        grouped.get(groupKey).samples.push({ ...fixture.results[armKey], caseId: fixture.caseId });
      }
    }
  }
  const groups = [...grouped.values()].map((group) => ({
    groupBy: group.groupBy,
    ...buildEvaluationReport(group.samples, group.groupBy)
  }));
  return {
    measurementKind: "offline_static_quality_proxy",
    datasetVersion: dataset.datasetVersion,
    rubricVersion: dataset.rubricVersion,
    batchId: batch.id,
    providerCalls: 0,
    notObserved: ["firstGenerationAdoptionRate", "realUserAdoption", "realProviderImageQuality"],
    groups
  };
}

function assertPaidEvaluationAuthorized({ paid, batchId, env = process.env, dataset }) {
  if (!paid) return false;
  if (!text(batchId)) fail("Paid evaluation requires explicit --batch");
  if (env.ALLOW_PAID_IDENTITY_CREATIVE_EVAL !== "true") fail("Paid evaluation requires ALLOW_PAID_IDENTITY_CREATIVE_EVAL=true");
  if (!dataset?.batches?.some((batch) => batch.id === batchId)) fail("Paid evaluation requires an existing fixed batch");
  return true;
}

module.exports = {
  FIXED_FALLBACK_COPY,
  assertPaidEvaluationAuthorized,
  buildEvaluationReport,
  loadEvaluationSet,
  runOfflineEvaluation,
  validateEvaluationBatch,
  validateEvaluationSet
};
