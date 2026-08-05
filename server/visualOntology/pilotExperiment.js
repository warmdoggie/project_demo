const crypto = require("node:crypto");
const { createHttpError } = require("../utils/errors");
const { SHA256_PATTERN, contentDigest } = require("./artifactSchema");
const { COMPONENT_FIELDS, validateEvaluationArtifact } = require("./pilotEvaluator");

const MATRIX_SCHEMA_VERSION = "visual-pilot-matrix-v2";
const PUBLIC_MATRIX_ARTIFACT_TYPE = "signed-public-matrix-v2";
const PRIVATE_MATRIX_ARTIFACT_TYPE = "signed-private-matrix-v2";
const RATINGS_SCHEMA_VERSION = "visual-pilot-ratings-v2";
const RATINGS_ARTIFACT_TYPE = "signed-visual-pilot-ratings-v2";
const TASK_BATCH_SCHEMA_VERSION = "visual-pilot-task-batch-v2";
const TASK_BATCH_ARTIFACT_TYPE = "signed-task-batch-v2";
const ARMS = ["baseline", "optimized"];
const CORE_COMPONENTS = ["visualQuality", "commercialReadiness", "referencePatternMatch", "suiteConsistency"];

function fail(code, message) {
  throw createHttpError(400, code, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function canonicalTimestamp(value) {
  return nonEmpty(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function hashLabel(value) {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function validateTaskBatchArtifact(taskBatchArtifact, authority) {
  if (!authority || typeof authority.verify !== "function" || typeof authority.sign !== "function") {
    fail("VISUAL_PILOT_INPUT_INVALID", "Artifact authority is required");
  }
  const payload = authority.verify(taskBatchArtifact, {
    artifactType: TASK_BATCH_ARTIFACT_TYPE,
    payloadSchemaVersion: TASK_BATCH_SCHEMA_VERSION
  });
  if (!Array.isArray(taskBatchArtifact.parentDigests) || taskBatchArtifact.parentDigests.length === 0
    || !hasExactKeys(payload, ["platform", "tasks"]) || payload.platform !== "TEMU"
    || !Array.isArray(payload.tasks) || payload.tasks.length < 6 || payload.tasks.length > 12) {
    fail("VISUAL_PILOT_TASK_BATCH_INVALID", "A signed TEMU task batch with 6-12 authenticated tasks is required");
  }
  const taskIds = new Set();
  const categories = new Set();
  const tasks = payload.tasks.map((task, index) => {
    if (!isPlainObject(task) || !nonEmpty(task.taskId) || !nonEmpty(task.category) || !nonEmpty(task.slotId)
      || taskIds.has(task.taskId)) {
      fail("VISUAL_PILOT_TASK_BATCH_INVALID", `Task batch task ${index} has invalid or duplicate scope`);
    }
    taskIds.add(task.taskId);
    categories.add(task.category);
    return { taskId: task.taskId, category: task.category, slotId: task.slotId };
  });
  if (categories.size < 3) fail("VISUAL_PILOT_TASK_BATCH_INVALID", "Task batch must span at least three categories");
  return tasks;
}

function validateOptions(options) {
  const keys = ["candidatesPerArm", "secret", "reviewerId", "signedAt"];
  if (!hasExactKeys(options, keys) || !Number.isInteger(options.candidatesPerArm) || options.candidatesPerArm < 3
    || !nonEmpty(options.secret) || !nonEmpty(options.reviewerId) || !canonicalTimestamp(options.signedAt)) {
    fail("VISUAL_PILOT_OPTIONS_INVALID", `Matrix options must contain exactly: ${keys.join(", ")}`);
  }
  return options;
}

function buildExperimentMatrix(taskBatchArtifact, options, authority) {
  const tasks = validateTaskBatchArtifact(taskBatchArtifact, authority);
  const valid = validateOptions(options);
  const privateMapping = [];
  for (const task of tasks) {
    for (const arm of ARMS) {
      for (let candidateIndex = 0; candidateIndex < valid.candidatesPerArm; candidateIndex += 1) {
        privateMapping.push({
          publicLabel: hashLabel(`${valid.secret}:label:${task.taskId}:${arm}:${candidateIndex}`),
          taskId: task.taskId,
          category: task.category,
          slotId: task.slotId,
          arm,
          candidateIndex
        });
      }
    }
  }
  if (new Set(privateMapping.map((entry) => entry.publicLabel)).size !== privateMapping.length) {
    fail("VISUAL_PILOT_MATRIX_INVALID", "Public-label collision detected");
  }
  const cells = privateMapping.map(({ publicLabel, taskId, candidateIndex }) => ({ publicLabel, taskId, candidateIndex }))
    .sort((left, right) => {
      const leftOrder = hashLabel(`${valid.secret}:order:${left.publicLabel}`);
      const rightOrder = hashLabel(`${valid.secret}:order:${right.publicLabel}`);
      return leftOrder < rightOrder ? -1 : leftOrder > rightOrder ? 1 : 0;
    });
  const mappingByCell = new Map(privateMapping.map((entry) => [`${entry.taskId}\u0000${entry.arm}\u0000${entry.candidateIndex}`, entry]));
  const pairs = [];
  for (const task of tasks) {
    for (let candidateIndex = 0; candidateIndex < valid.candidatesPerArm; candidateIndex += 1) {
      const baseline = mappingByCell.get(`${task.taskId}\u0000baseline\u0000${candidateIndex}`);
      const optimized = mappingByCell.get(`${task.taskId}\u0000optimized\u0000${candidateIndex}`);
      const pairId = hashLabel(`${valid.secret}:pair:${task.taskId}:${candidateIndex}`);
      const optimizedLeft = parseInt(hashLabel(`${valid.secret}:side:${pairId}`).slice(0, 2), 16) % 2 === 0;
      pairs.push({
        pairId,
        taskId: task.taskId,
        candidateIndex,
        leftLabel: optimizedLeft ? optimized.publicLabel : baseline.publicLabel,
        rightLabel: optimizedLeft ? baseline.publicLabel : optimized.publicLabel
      });
    }
  }
  const matrixBindingDigest = contentDigest({ publicCells: cells, publicPairs: pairs, privateMapping });
  const signRequest = {
    payloadSchemaVersion: MATRIX_SCHEMA_VERSION,
    parentDigests: [taskBatchArtifact.payloadDigest],
    reviewerId: valid.reviewerId,
    signedAt: valid.signedAt
  };
  return {
    publicArtifact: authority.sign({
      ...signRequest,
      artifactType: PUBLIC_MATRIX_ARTIFACT_TYPE,
      payload: { matrixBindingDigest, cells, pairs }
    }),
    privateArtifact: authority.sign({
      ...signRequest,
      artifactType: PRIVATE_MATRIX_ARTIFACT_TYPE,
      payload: { matrixBindingDigest, privateMapping }
    })
  };
}

function validatePublicMatrix(payload) {
  if (!hasExactKeys(payload, ["matrixBindingDigest", "cells", "pairs"]) || !SHA256_PATTERN.test(payload.matrixBindingDigest)
    || !Array.isArray(payload.cells) || !payload.cells.length || !Array.isArray(payload.pairs) || !payload.pairs.length) {
    fail("VISUAL_PILOT_MATRIX_INVALID", "Public matrix payload is invalid");
  }
  const cellsByLabel = new Map();
  payload.cells.forEach((cell, index) => {
    if (!hasExactKeys(cell, ["publicLabel", "taskId", "candidateIndex"]) || !nonEmpty(cell.publicLabel) || !nonEmpty(cell.taskId)
      || !Number.isInteger(cell.candidateIndex) || cell.candidateIndex < 0 || cellsByLabel.has(cell.publicLabel)) {
      fail("VISUAL_PILOT_MATRIX_INVALID", `Public matrix cell ${index} is invalid`);
    }
    cellsByLabel.set(cell.publicLabel, cell);
  });
  const pairIds = new Set();
  const pairedLabels = new Set();
  const pairKeys = new Set();
  payload.pairs.forEach((pair, index) => {
    const left = cellsByLabel.get(pair?.leftLabel);
    const right = cellsByLabel.get(pair?.rightLabel);
    const pairKey = `${pair?.taskId}\u0000${pair?.candidateIndex}`;
    if (!hasExactKeys(pair, ["pairId", "taskId", "candidateIndex", "leftLabel", "rightLabel"])
      || !nonEmpty(pair.pairId) || pairIds.has(pair.pairId) || pairKeys.has(pairKey) || !left || !right
      || pair.leftLabel === pair.rightLabel || pairedLabels.has(pair.leftLabel) || pairedLabels.has(pair.rightLabel)
      || left.taskId !== pair.taskId || right.taskId !== pair.taskId
      || left.candidateIndex !== pair.candidateIndex || right.candidateIndex !== pair.candidateIndex) {
      fail("VISUAL_PILOT_MATRIX_INVALID", `Public matrix pair ${index} is invalid`);
    }
    pairIds.add(pair.pairId);
    pairKeys.add(pairKey);
    pairedLabels.add(pair.leftLabel);
    pairedLabels.add(pair.rightLabel);
  });
  if (pairedLabels.size !== cellsByLabel.size) fail("VISUAL_PILOT_MATRIX_INVALID", "Public matrix pairs must cover every cell exactly once");
  return { cellsByLabel, pairsById: new Map(payload.pairs.map((pair) => [pair.pairId, pair])) };
}

function validatePrivateMatrix(payload, publicPayload, publicIndex) {
  if (!hasExactKeys(payload, ["matrixBindingDigest", "privateMapping"]) || !SHA256_PATTERN.test(payload.matrixBindingDigest)
    || !Array.isArray(payload.privateMapping) || payload.privateMapping.length !== publicPayload.cells.length) {
    fail("VISUAL_PILOT_MATRIX_INVALID", "Private matrix payload is invalid");
  }
  const mappingByLabel = new Map();
  const taskArmCounts = new Map();
  payload.privateMapping.forEach((entry, index) => {
    const publicCell = publicIndex.cellsByLabel.get(entry?.publicLabel);
    if (!hasExactKeys(entry, ["publicLabel", "taskId", "category", "slotId", "arm", "candidateIndex"])
      || !publicCell || mappingByLabel.has(entry.publicLabel) || !nonEmpty(entry.category) || !nonEmpty(entry.slotId)
      || !ARMS.includes(entry.arm) || publicCell.taskId !== entry.taskId || publicCell.candidateIndex !== entry.candidateIndex) {
      fail("VISUAL_PILOT_MATRIX_INVALID", `Private mapping entry ${index} is invalid`);
    }
    mappingByLabel.set(entry.publicLabel, entry);
    const key = `${entry.taskId}\u0000${entry.arm}`;
    taskArmCounts.set(key, (taskArmCounts.get(key) || 0) + 1);
  });
  for (const pair of publicPayload.pairs) {
    const left = mappingByLabel.get(pair.leftLabel);
    const right = mappingByLabel.get(pair.rightLabel);
    if (!left || !right || left.taskId !== right.taskId || left.candidateIndex !== right.candidateIndex
      || left.category !== right.category || left.slotId !== right.slotId || new Set([left.arm, right.arm]).size !== 2) {
      fail("VISUAL_PILOT_MATRIX_INVALID", "Private mapping must bind each public pair to opposite arms of one exact task cell");
    }
  }
  const taskIds = new Set(payload.privateMapping.map((entry) => entry.taskId));
  const armCounts = [];
  for (const taskId of taskIds) {
    const baseline = taskArmCounts.get(`${taskId}\u0000baseline`) || 0;
    const optimized = taskArmCounts.get(`${taskId}\u0000optimized`) || 0;
    if (baseline < 3 || baseline !== optimized) fail("VISUAL_PILOT_MATRIX_INVALID", "Matrix task and arm counts must be balanced");
    armCounts.push(baseline);
  }
  if (new Set(armCounts).size !== 1 || new Set(payload.privateMapping.map((entry) => entry.category)).size < 3) {
    fail("VISUAL_PILOT_MATRIX_INVALID", "Matrix task coverage and candidate counts must be balanced across at least three categories");
  }
  return mappingByLabel;
}

function validatePrivateShape(payload, publicCellCount) {
  if (!hasExactKeys(payload, ["matrixBindingDigest", "privateMapping"]) || !SHA256_PATTERN.test(payload.matrixBindingDigest)
    || !Array.isArray(payload.privateMapping) || payload.privateMapping.length !== publicCellCount) {
    fail("VISUAL_PILOT_MATRIX_INVALID", "Private matrix payload is invalid");
  }
  const labels = new Set();
  payload.privateMapping.forEach((entry, index) => {
    if (!hasExactKeys(entry, ["publicLabel", "taskId", "category", "slotId", "arm", "candidateIndex"])
      || !nonEmpty(entry.publicLabel) || labels.has(entry.publicLabel) || !nonEmpty(entry.taskId) || !nonEmpty(entry.category)
      || !nonEmpty(entry.slotId) || !ARMS.includes(entry.arm) || !Number.isInteger(entry.candidateIndex) || entry.candidateIndex < 0) {
      fail("VISUAL_PILOT_MATRIX_INVALID", `Private mapping entry ${index} is invalid`);
    }
    labels.add(entry.publicLabel);
  });
}

function evaluationBatchDigest(evaluationArtifacts) {
  return contentDigest(evaluationArtifacts.map((artifact) => artifact.payloadDigest).sort());
}

function verifyPublicEvaluations(publicArtifact, evaluationArtifacts, authority) {
  const publicPayload = authority.verify(publicArtifact, {
    artifactType: PUBLIC_MATRIX_ARTIFACT_TYPE,
    payloadSchemaVersion: MATRIX_SCHEMA_VERSION
  });
  const publicIndex = validatePublicMatrix(publicPayload);
  if (!Array.isArray(evaluationArtifacts) || evaluationArtifacts.length !== publicPayload.cells.length) {
    fail("VISUAL_PILOT_EVALUATION_INVALID", "Evaluation artifacts must cover every public matrix cell exactly once");
  }
  const evaluationsByLabel = new Map();
  const candidateIds = new Set();
  evaluationArtifacts.forEach((artifact) => {
    let payload;
    try {
      payload = validateEvaluationArtifact(artifact, publicArtifact, authority);
    } catch (error) {
      if (error?.code?.startsWith("VISUAL_ARTIFACT_")) throw error;
      fail("VISUAL_PILOT_EVALUATION_INVALID", "Evaluation artifact is invalid or unbound");
    }
    if (evaluationsByLabel.has(payload.publicLabel) || candidateIds.has(payload.candidateId)) {
      fail("VISUAL_PILOT_EVALUATION_INVALID", "Evaluation labels and candidate IDs must be unique");
    }
    evaluationsByLabel.set(payload.publicLabel, payload);
    candidateIds.add(payload.candidateId);
  });
  if ([...publicIndex.cellsByLabel.keys()].some((label) => !evaluationsByLabel.has(label))) {
    fail("VISUAL_PILOT_EVALUATION_INVALID", "Evaluation artifacts do not cover the exact public label set");
  }
  return { publicPayload, publicIndex, evaluationsByLabel, batchDigest: evaluationBatchDigest(evaluationArtifacts) };
}

function validateRatingsInput(input) {
  const keys = ["publicArtifact", "evaluationArtifacts", "ratings", "raterId", "completedAt"];
  if (!hasExactKeys(input, keys) || !Array.isArray(input.ratings) || !nonEmpty(input.raterId) || !canonicalTimestamp(input.completedAt)) {
    fail("VISUAL_PILOT_RATINGS_INVALID", `Ratings input must contain exactly: ${keys.join(", ")}`);
  }
}

function validateRatingCoverage(ratings, pairsById) {
  if (!Array.isArray(ratings) || ratings.length !== pairsById.size) fail("VISUAL_PILOT_RATINGS_INVALID", "Ratings must cover every public pair exactly once");
  const ratedPairs = new Set();
  ratings.forEach((rating, index) => {
    if (!hasExactKeys(rating, ["pairId", "preference"]) || !pairsById.has(rating.pairId) || ratedPairs.has(rating.pairId)
      || !["left", "right", "tie"].includes(rating.preference)) {
      fail("VISUAL_PILOT_RATINGS_INVALID", `Rating ${index} must bind one known pair and left, right, or tie`);
    }
    ratedPairs.add(rating.pairId);
  });
  return new Map(ratings.map((rating) => [rating.pairId, rating.preference]));
}

function createRatingsArtifact(input, authority) {
  validateRatingsInput(input);
  const verified = verifyPublicEvaluations(input.publicArtifact, input.evaluationArtifacts, authority);
  validateRatingCoverage(input.ratings, verified.publicIndex.pairsById);
  const payload = {
    ratings: input.ratings.map((rating) => ({ pairId: rating.pairId, preference: rating.preference })),
    raterId: input.raterId.trim(),
    completedAt: input.completedAt,
    publicMatrixDigest: input.publicArtifact.payloadDigest,
    evaluationBatchDigest: verified.batchDigest
  };
  return authority.sign({
    artifactType: RATINGS_ARTIFACT_TYPE,
    payloadSchemaVersion: RATINGS_SCHEMA_VERSION,
    payload,
    parentDigests: [payload.publicMatrixDigest, payload.evaluationBatchDigest],
    reviewerId: payload.raterId,
    signedAt: payload.completedAt
  });
}

function verifyExperimentArtifacts(input, authority) {
  const inputKeys = ["publicArtifact", "privateArtifact", "ratingsArtifact", "evaluationArtifacts"];
  if (!hasExactKeys(input, inputKeys)) fail("VISUAL_PILOT_INPUT_INVALID", `Outcome input must contain exactly: ${inputKeys.join(", ")}`);
  const publicPayload = authority.verify(input.publicArtifact, {
    artifactType: PUBLIC_MATRIX_ARTIFACT_TYPE,
    payloadSchemaVersion: MATRIX_SCHEMA_VERSION
  });
  const publicIndex = validatePublicMatrix(publicPayload);
  const privatePayload = authority.verify(input.privateArtifact, {
    artifactType: PRIVATE_MATRIX_ARTIFACT_TYPE,
    payloadSchemaVersion: MATRIX_SCHEMA_VERSION
  });
  validatePrivateShape(privatePayload, publicPayload.cells.length);
  const publicParents = input.publicArtifact.parentDigests;
  const privateParents = input.privateArtifact.parentDigests;
  if (!Array.isArray(publicParents) || publicParents.length !== 1 || !Array.isArray(privateParents) || privateParents.length !== 1
    || publicParents[0] !== privateParents[0]) {
    fail("VISUAL_PILOT_BINDING_INVALID", "Public and private matrices must share one signed task-batch parent");
  }
  if (publicPayload.matrixBindingDigest !== privatePayload.matrixBindingDigest) {
    fail("VISUAL_PILOT_BINDING_INVALID", "Public and private matrices do not share the same binding digest");
  }
  const expectedBinding = contentDigest({
    publicCells: publicPayload.cells,
    publicPairs: publicPayload.pairs,
    privateMapping: privatePayload.privateMapping
  });
  if (expectedBinding !== publicPayload.matrixBindingDigest) {
    fail("VISUAL_PILOT_BINDING_INVALID", "Matrix binding digest does not bind the exact public/private pair");
  }
  const mappingByLabel = validatePrivateMatrix(privatePayload, publicPayload, publicIndex);
  const verified = verifyPublicEvaluations(input.publicArtifact, input.evaluationArtifacts, authority);
  const ratingsPayload = authority.verify(input.ratingsArtifact, {
    artifactType: RATINGS_ARTIFACT_TYPE,
    payloadSchemaVersion: RATINGS_SCHEMA_VERSION,
    parentDigests: [input.publicArtifact.payloadDigest, verified.batchDigest]
  });
  const ratingKeys = ["ratings", "raterId", "completedAt", "publicMatrixDigest", "evaluationBatchDigest"];
  if (!hasExactKeys(ratingsPayload, ratingKeys) || !nonEmpty(ratingsPayload.raterId) || !canonicalTimestamp(ratingsPayload.completedAt)
    || ratingsPayload.publicMatrixDigest !== input.publicArtifact.payloadDigest || ratingsPayload.evaluationBatchDigest !== verified.batchDigest
    || input.ratingsArtifact.reviewerId !== ratingsPayload.raterId || input.ratingsArtifact.signedAt !== ratingsPayload.completedAt) {
    fail("VISUAL_PILOT_RATINGS_INVALID", "Ratings artifact identity or digest binding is invalid");
  }
  const preferencesByPair = validateRatingCoverage(ratingsPayload.ratings, verified.publicIndex.pairsById);
  return {
    publicMatrix: publicPayload,
    privateMatrix: privatePayload,
    evaluationsByLabel: verified.evaluationsByLabel,
    mappingByLabel,
    preferencesByPair
  };
}

function groupedEvaluations(bound) {
  const grouped = { baseline: [], optimized: [] };
  bound.privateMatrix.privateMapping.forEach((entry) => grouped[entry.arm].push({ ...entry, vector: bound.evaluationsByLabel.get(entry.publicLabel) }));
  return grouped;
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function calculateComponentDeltas(grouped) {
  return Object.fromEntries(COMPONENT_FIELDS.map((component) => {
    const baseline = grouped.baseline.map((entry) => entry.vector[component]).filter((value) => value !== "not_applicable");
    const optimized = grouped.optimized.map((entry) => entry.vector[component]).filter((value) => value !== "not_applicable");
    if (!baseline.length && !optimized.length) return [component, 0];
    if (!baseline.length || !optimized.length) return [component, null];
    return [component, average(optimized) - average(baseline)];
  }));
}

function pairResults(bound) {
  return bound.publicMatrix.pairs.map((pair) => {
    const preference = bound.preferencesByPair.get(pair.pairId);
    const preferredLabel = preference === "left" ? pair.leftLabel : preference === "right" ? pair.rightLabel : null;
    return {
      pair,
      preference,
      preferredArm: preferredLabel ? bound.mappingByLabel.get(preferredLabel).arm : "tie",
      category: bound.mappingByLabel.get(pair.leftLabel).category
    };
  });
}

function categoryTrends(results) {
  return [...new Set(results.map((result) => result.category))].sort().map((category) => {
    const categoryResults = results.filter((result) => result.category === category);
    const optimizedWins = categoryResults.filter((result) => result.preferredArm === "optimized").length;
    const baselineWins = categoryResults.filter((result) => result.preferredArm === "baseline").length;
    const ties = categoryResults.length - optimizedWins - baselineWins;
    const preferenceDelta = (optimizedWins - baselineWins) / categoryResults.length;
    return { category, optimizedWins, baselineWins, ties, preferenceDelta, direction: preferenceDelta > 0 ? "positive" : preferenceDelta < 0 ? "negative" : "neutral" };
  });
}

function hardRegressionCount(bound) {
  const byCell = new Map(bound.privateMatrix.privateMapping.map((entry) => [`${entry.taskId}\u0000${entry.candidateIndex}\u0000${entry.arm}`, bound.evaluationsByLabel.get(entry.publicLabel)]));
  let count = 0;
  for (const pair of bound.publicMatrix.pairs) {
    const baseline = byCell.get(`${pair.taskId}\u0000${pair.candidateIndex}\u0000baseline`);
    const optimized = byCell.get(`${pair.taskId}\u0000${pair.candidateIndex}\u0000optimized`);
    if (optimized.criticalFindings.length > baseline.criticalFindings.length
      || (optimized.fidelityGate === "failed" && baseline.fidelityGate !== "failed")) count += 1;
  }
  return count;
}

function calculateExperimentOutcome(input, authority) {
  const bound = verifyExperimentArtifacts(input, authority);
  const grouped = groupedEvaluations(bound);
  const componentDeltas = calculateComponentDeltas(grouped);
  const results = pairResults(bound);
  const optimizedWins = results.filter((result) => result.preferredArm === "optimized").length;
  const baselineWins = results.filter((result) => result.preferredArm === "baseline").length;
  const ties = results.length - optimizedWins - baselineWins;
  const decidedPairs = optimizedWins + baselineWins;
  const optimizedPreferenceRate = decidedPairs ? optimizedWins / decidedPairs : 0;
  const criticalErrorDelta = average(grouped.optimized.map((entry) => entry.vector.criticalFindings.length))
    - average(grouped.baseline.map((entry) => entry.vector.criticalFindings.length));
  const failedCandidateDelta = grouped.optimized.filter((entry) => entry.vector.fidelityGate === "failed").length
    - grouped.baseline.filter((entry) => entry.vector.fidelityGate === "failed").length;
  const trends = categoryTrends(results);
  const hardRegressions = hardRegressionCount(bound);
  const positiveCategories = trends.filter((trend) => trend.direction === "positive").length;
  const coreRegression = CORE_COMPONENTS.some((component) => componentDeltas[component] === null || componentDeltas[component] < 0);
  const decision = hardRegressions > 0 ? "stop"
    : optimizedPreferenceRate >= 0.65 && componentDeltas.taskCompletion > 0 && positiveCategories >= 3 && !coreRegression ? "expand"
      : "revise";
  const traced = bound.privateMatrix.privateMapping.map((entry) => ({ ...entry, vector: bound.evaluationsByLabel.get(entry.publicLabel) }));
  return {
    optimizedPreferenceRate,
    criticalErrorDelta,
    failedCandidateDelta,
    hardRegressionCount: hardRegressions,
    taskCompletionDelta: componentDeltas.taskCompletion,
    componentDeltas,
    categoryTrends: trends,
    decision,
    denominators: {
      baselineCandidates: grouped.baseline.length,
      optimizedCandidates: grouped.optimized.length,
      pairs: results.length,
      decidedPairs,
      ties
    },
    evidenceRefs: traced.flatMap((entry) => entry.vector.evidenceRefs.map((evidenceRef) => ({
      publicLabel: entry.publicLabel,
      candidateId: entry.vector.candidateId,
      arm: entry.arm,
      evidenceRef
    }))),
    failureLocations: traced.flatMap((entry) => entry.vector.failureLocations.map((failureLocation) => ({
      publicLabel: entry.publicLabel,
      candidateId: entry.vector.candidateId,
      arm: entry.arm,
      failureLocation
    })))
  };
}

module.exports = {
  MATRIX_SCHEMA_VERSION,
  RATINGS_SCHEMA_VERSION,
  buildExperimentMatrix,
  calculateExperimentOutcome,
  createRatingsArtifact
};
