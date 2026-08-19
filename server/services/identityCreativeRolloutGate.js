const crypto = require("node:crypto");
const controlledEvaluationSet = require("../fixtures/identityCreativeEvaluationSet.json");

const REAL_OUTCOME_EVIDENCE = "controlled_paid_human_review";
const SHA256 = /^[a-f0-9]{64}$/;

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function nonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function evidenceId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200
    && /^[A-Za-z0-9._:-]+$/.test(value);
}

function sha256Json(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sampleKey(value) {
  return [value.pipelineVersion, value.model, value.caseId, value.slotType].join(":");
}

function validOutputDigests(value, expectedCount) {
  return Array.isArray(value) && value.length === expectedCount
    && new Set(value).size === value.length
    && value.every((digest) => SHA256.test(String(digest || "")));
}

function controlledBatchSampleKeys(batch) {
  const fixedBatch = controlledEvaluationSet.batches.find((candidate) => candidate.id === batch?.batchId);
  if (!fixedBatch || batch.datasetVersion !== controlledEvaluationSet.datasetVersion
    || batch.rubricVersion !== controlledEvaluationSet.rubricVersion) return null;
  const fixtures = new Map(controlledEvaluationSet.fixtures.map((fixture) => [fixture.caseId, fixture]));
  const keys = new Set();
  for (const arm of fixedBatch.arms) {
    for (const fixtureId of fixedBatch.fixtureIds) {
      const fixture = fixtures.get(fixtureId);
      if (!fixture || !Array.isArray(fixture.slotSnapshot) || !fixture.slotSnapshot.length) return null;
      for (const slotType of fixture.slotSnapshot) {
        keys.add(sampleKey({ pipelineVersion: arm.pipelineVersion, model: arm.model, caseId: fixtureId, slotType }));
      }
    }
  }
  return keys;
}

function deriveControlledReviewEvidence(evidence) {
  const batch = evidence?.paidBatchResult;
  const reviewArtifact = evidence?.reviewArtifact;
  if (!batch || !reviewArtifact || reviewArtifact.kind !== "controlled_paid_human_review_v1"
    || !evidenceId(batch.datasetVersion) || !evidenceId(batch.batchId)
    || reviewArtifact.datasetVersion !== batch.datasetVersion || reviewArtifact.batchId !== batch.batchId
    || reviewArtifact.batchResultSha256 !== sha256Json(batch) || reviewArtifact.humanReviewComplete !== true
    || !Array.isArray(batch.armResults) || !batch.armResults.length || !Array.isArray(reviewArtifact.reviews)) return null;

  const samples = new Map();
  for (const entry of batch.armResults) {
    const pipelineVersion = entry?.arm?.pipelineVersion;
    const model = entry?.arm?.model;
    const results = entry?.result?.results;
    if (!["legacy_v5", "identity_creative_v1"].includes(pipelineVersion) || !evidenceId(model)
      || !Array.isArray(results) || !results.length || entry.result.sampleCount !== results.length) return null;
    for (const result of results) {
      const sample = { pipelineVersion, model, caseId: result?.caseId, slotType: result?.slotType };
      const key = sampleKey(sample);
      if (!evidenceId(sample.caseId) || !evidenceId(sample.slotType) || samples.has(key)
        || !Number.isSafeInteger(result.outputCount) || result.outputCount < 1
        || !validOutputDigests(result.outputSha256s, result.outputCount)) return null;
      samples.set(key, { ...sample, outputSha256s: result.outputSha256s });
    }
  }
  const controlledSampleKeys = controlledBatchSampleKeys(batch);
  if (!controlledSampleKeys || samples.size !== controlledSampleKeys.size
    || [...controlledSampleKeys].some((key) => !samples.has(key))
    || reviewArtifact.reviews.length !== samples.size) return null;

  const reviews = [];
  const reviewedKeys = new Set();
  for (const review of reviewArtifact.reviews) {
    const key = sampleKey(review || {});
    const sample = samples.get(key);
    if (!sample || reviewedKeys.has(key)
      || JSON.stringify(review.outputSha256s) !== JSON.stringify(sample.outputSha256s)
      || !nonNegativeInteger(review.requiredAnchorsPassed) || !nonNegativeInteger(review.requiredAnchorCount)
      || review.requiredAnchorsPassed > review.requiredAnchorCount
      || (review.pipelineVersion === "identity_creative_v1" && review.requiredAnchorCount < 1)
      || typeof review.obviousRepetition !== "boolean" || typeof review.fallbackCopy !== "boolean"
      || typeof review.adopted !== "boolean" || !nonNegativeInteger(review.retryCount)) return null;
    reviewedKeys.add(key);
    reviews.push(review);
  }

  const identity = reviews.filter((review) => review.pipelineVersion === "identity_creative_v1");
  const legacy = reviews.filter((review) => review.pipelineVersion === "legacy_v5");
  const identityAnchorCount = identity.reduce((total, review) => total + review.requiredAnchorCount, 0);
  const average = (items, field) => items.reduce((total, item) => total + Number(item[field]), 0) / items.length;
  return {
    evidence: {
      datasetVersion: batch.datasetVersion,
      batchId: batch.batchId,
      batchResultSha256: reviewArtifact.batchResultSha256,
      reviewArtifactSha256: sha256Json(reviewArtifact),
      sampleCount: samples.size,
      reviewedSampleCount: reviews.length,
      outputCount: [...samples.values()].reduce((total, sample) => total + sample.outputSha256s.length, 0),
      humanReviewComplete: true
    },
    metrics: {
      anchorPass: identity.reduce((total, review) => total + review.requiredAnchorsPassed, 0) / identityAnchorCount,
      repetition: identity.filter((review) => review.obviousRepetition).length / identity.length,
      fallbackCopy: identity.filter((review) => review.fallbackCopy).length / identity.length,
      adoptionLift: average(identity, "adopted") - average(legacy, "adopted"),
      retryDelta: average(identity, "retryCount") - average(legacy, "retryCount")
    }
  };
}

function controlledReviewEvidenceComplete(evidence) {
  return deriveControlledReviewEvidence(evidence) !== null;
}

function assessRolloutGate(metrics = {}) {
  if (metrics.evidenceKind !== REAL_OUTCOME_EVIDENCE) {
    return { passed: false, reason: "REAL_OUTCOME_EVIDENCE_REQUIRED" };
  }
  const derived = deriveControlledReviewEvidence(metrics.evidence);
  if (!derived) {
    return { passed: false, reason: "CONTROLLED_REVIEW_EVIDENCE_INCOMPLETE" };
  }
  const observed = derived.metrics;
  const checks = {
    anchorPass: finite(observed.anchorPass) && observed.anchorPass >= 0.95,
    repetition: finite(observed.repetition) && observed.repetition <= 0.15,
    fallbackCopy: finite(observed.fallbackCopy) && observed.fallbackCopy === 0,
    adoptionLift: finite(observed.adoptionLift) && observed.adoptionLift > 0,
    retryDelta: finite(observed.retryDelta) && observed.retryDelta < 0
  };
  return {
    passed: Object.values(checks).every(Boolean),
    reason: Object.values(checks).every(Boolean) ? null : "ROLLOUT_THRESHOLDS_NOT_MET",
    checks,
    evidence: derived.evidence,
    metrics: observed
  };
}

function meetsGate(metrics) {
  return assessRolloutGate(metrics).passed;
}

function canCreateNewPlan({ defaultVersion, enabled } = {}) {
  return defaultVersion !== "identity_creative_v1" || enabled === true;
}

function simulateRollback(env = {}) {
  return Object.freeze({
    proposedEnv: Object.freeze({
      ...env,
      PROMPT_PIPELINE_DEFAULT: "legacy_v5",
      PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false"
    }),
    sideEffects: Object.freeze({
      deployments: 0,
      deletedRecords: 0,
      cancelledJobs: 0,
      resubmittedJobs: 0
    })
  });
}

module.exports = {
  REAL_OUTCOME_EVIDENCE,
  assessRolloutGate,
  canCreateNewPlan,
  controlledReviewEvidenceComplete,
  deriveControlledReviewEvidence,
  meetsGate,
  simulateRollback
};
