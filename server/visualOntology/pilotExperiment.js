const crypto = require("node:crypto");
const { createHttpError } = require("../utils/errors");
const { validateEvaluationVector } = require("./pilotEvaluator");

const RATINGS_SCHEMA_VERSION = "visual-pilot-ratings-v1";

const ARMS = ["baseline", "optimized"];
const ERROR_CODES = {
  INPUT: "VISUAL_PILOT_INPUT_INVALID",
  TASKS: "VISUAL_PILOT_TASKS_INVALID",
  OPTIONS: "VISUAL_PILOT_OPTIONS_INVALID",
  MATRIX: "VISUAL_PILOT_MATRIX_INVALID",
  SECRET: "VISUAL_PILOT_SECRET_INVALID",
  RATINGS: "VISUAL_PILOT_RATINGS_INVALID"
};

function fail(code, message) {
  throw createHttpError(400, code, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function requirePlainObject(value, field, code = ERROR_CODES.INPUT) {
  if (!isPlainObject(value)) fail(code, `${field} must be a plain object`);
  return value;
}

function requireExactObject(value, keys, field, code = ERROR_CODES.INPUT) {
  requirePlainObject(value, field, code);
  if (!hasExactKeys(value, keys)) fail(code, `${field} must contain exactly: ${keys.join(", ")}`);
  return value;
}

function requireNonEmptyString(value, field, code = ERROR_CODES.INPUT) {
  if (typeof value !== "string" || !value.trim()) fail(code, `${field} must be a non-empty primitive string`);
  return value;
}

function requireCandidateCount(value) {
  if (!Number.isInteger(value) || value < 3) fail(ERROR_CODES.OPTIONS, "options.candidatesPerArm must be an integer of at least 3");
  return value;
}

function validateTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 6 || tasks.length > 12) {
    fail(ERROR_CODES.TASKS, "tasks must contain from 6 to 12 entries");
  }
  const taskIds = new Set();
  const categories = new Set();
  return tasks.map((task, index) => {
    requireExactObject(task, ["taskId", "category", "slotId"], `tasks[${index}]`, ERROR_CODES.TASKS);
    requireNonEmptyString(task.taskId, `tasks[${index}].taskId`, ERROR_CODES.TASKS);
    requireNonEmptyString(task.category, `tasks[${index}].category`, ERROR_CODES.TASKS);
    requireNonEmptyString(task.slotId, `tasks[${index}].slotId`, ERROR_CODES.TASKS);
    if (taskIds.has(task.taskId)) fail(ERROR_CODES.TASKS, "tasks taskId values must be unique");
    taskIds.add(task.taskId);
    categories.add(task.category);
    return { taskId: task.taskId, category: task.category, slotId: task.slotId };
  }).map((task, index, validTasks) => {
    if (index === validTasks.length - 1 && categories.size < 3) fail(ERROR_CODES.TASKS, "tasks must span at least 3 categories");
    return task;
  });
}

function validateOptions(options) {
  requireExactObject(options, ["candidatesPerArm"], "options", ERROR_CODES.OPTIONS);
  return { candidatesPerArm: requireCandidateCount(options.candidatesPerArm) };
}

function buildExperimentMatrix(tasks, options) {
  const validTasks = validateTasks(tasks);
  const { candidatesPerArm } = validateOptions(options);
  const cells = [];
  for (const task of validTasks) {
    for (const arm of ARMS) {
      for (let candidateIndex = 0; candidateIndex < candidatesPerArm; candidateIndex += 1) {
        cells.push({ ...task, arm, candidateIndex });
      }
    }
  }
  return { cells, privateMapping: [], pairs: [] };
}

function validatePrivateCells(cells) {
  if (!Array.isArray(cells)) fail(ERROR_CODES.MATRIX, "matrix.cells must be an array");
  const tasks = new Map();
  const cellIds = new Set();
  cells.forEach((cell, index) => {
    requireExactObject(cell, ["taskId", "category", "slotId", "arm", "candidateIndex"], `matrix.cells[${index}]`, ERROR_CODES.MATRIX);
    requireNonEmptyString(cell.taskId, `matrix.cells[${index}].taskId`, ERROR_CODES.MATRIX);
    requireNonEmptyString(cell.category, `matrix.cells[${index}].category`, ERROR_CODES.MATRIX);
    requireNonEmptyString(cell.slotId, `matrix.cells[${index}].slotId`, ERROR_CODES.MATRIX);
    if (!ARMS.includes(cell.arm)) fail(ERROR_CODES.MATRIX, `matrix.cells[${index}].arm is invalid`);
    if (!Number.isInteger(cell.candidateIndex) || cell.candidateIndex < 0) fail(ERROR_CODES.MATRIX, `matrix.cells[${index}].candidateIndex is invalid`);
    const previousTask = tasks.get(cell.taskId);
    if (previousTask && (previousTask.category !== cell.category || previousTask.slotId !== cell.slotId)) {
      fail(ERROR_CODES.MATRIX, "matrix task metadata must be consistent");
    }
    tasks.set(cell.taskId, { category: cell.category, slotId: cell.slotId });
    const cellId = `${cell.taskId}\u0000${cell.arm}\u0000${cell.candidateIndex}`;
    if (cellIds.has(cellId)) fail(ERROR_CODES.MATRIX, "matrix cells must be unique by task, arm, and candidate index");
    cellIds.add(cellId);
  });
  const validTasks = [...tasks].map(([taskId, task]) => ({ taskId, ...task }));
  validateTasks(validTasks);
  for (const task of validTasks) {
    const counts = ARMS.map((arm) => cells.filter((cell) => cell.taskId === task.taskId && cell.arm === arm)
      .sort((left, right) => left.candidateIndex - right.candidateIndex));
    if (counts.some((entries) => entries.length < 3) || counts[0].length !== counts[1].length) {
      fail(ERROR_CODES.MATRIX, "matrix must contain equal candidate counts of at least 3 per arm");
    }
    for (const entries of counts) {
      if (entries.some((entry, index) => entry.candidateIndex !== index)) fail(ERROR_CODES.MATRIX, "matrix candidate indexes must be contiguous");
    }
  }
  return cells;
}

function validateMatrix(matrix, requireMapping) {
  requireExactObject(matrix, ["cells", "privateMapping", "pairs"], "matrix", ERROR_CODES.MATRIX);
  const cells = validatePrivateCells(matrix.cells);
  if (!Array.isArray(matrix.privateMapping) || !Array.isArray(matrix.pairs)) fail(ERROR_CODES.MATRIX, "matrix mapping and pairs must be arrays");
  if (!requireMapping && (matrix.privateMapping.length !== 0 || matrix.pairs.length !== 0)) fail(ERROR_CODES.MATRIX, "matrix is already blinded");
  if (!requireMapping) return cells;
  if (matrix.privateMapping.length !== cells.length) fail(ERROR_CODES.MATRIX, "matrix.privateMapping must cover every cell");
  const cellIds = new Set(cells.map((cell) => `${cell.taskId}\u0000${cell.arm}\u0000${cell.candidateIndex}`));
  const labels = new Set();
  const mappedCellIds = new Set();
  matrix.privateMapping.forEach((entry, index) => {
    requireExactObject(entry, ["label", "taskId", "category", "slotId", "arm", "candidateIndex"], `matrix.privateMapping[${index}]`, ERROR_CODES.MATRIX);
    requireNonEmptyString(entry.label, `matrix.privateMapping[${index}].label`, ERROR_CODES.MATRIX);
    if (!/^[a-f0-9]{16}$/.test(entry.label)) fail(ERROR_CODES.MATRIX, "matrix.privateMapping labels must be 16 lowercase hexadecimal characters");
    if (!ARMS.includes(entry.arm) || !Number.isInteger(entry.candidateIndex) || entry.candidateIndex < 0) fail(ERROR_CODES.MATRIX, "matrix.privateMapping entry is invalid");
    const cellId = `${entry.taskId}\u0000${entry.arm}\u0000${entry.candidateIndex}`;
    if (!cellIds.has(cellId) || labels.has(entry.label) || mappedCellIds.has(cellId)) fail(ERROR_CODES.MATRIX, "matrix.privateMapping must be an exact bijection with one unique label per cell");
    const cell = cells.find((candidate) => `${candidate.taskId}\u0000${candidate.arm}\u0000${candidate.candidateIndex}` === cellId);
    if (cell.category !== entry.category || cell.slotId !== entry.slotId) fail(ERROR_CODES.MATRIX, "matrix.privateMapping metadata must match its cell");
    labels.add(entry.label);
    mappedCellIds.add(cellId);
  });
  if (mappedCellIds.size !== cellIds.size || [...cellIds].some((cellId) => !mappedCellIds.has(cellId))) fail(ERROR_CODES.MATRIX, "matrix.privateMapping must cover every cell exactly once");
  const mappedLabels = new Set(matrix.privateMapping.map((entry) => entry.label));
  const pairedLabels = new Set();
  const pairIds = new Set();
  if (matrix.pairs.length * 2 !== mappedLabels.size) fail(ERROR_CODES.MATRIX, "matrix pairs must compare every mapped cell exactly once");
  matrix.pairs.forEach((pair, index) => {
    requireExactObject(pair, ["pairId", "taskId", "category", "candidateIndex", "leftLabel", "rightLabel"], `matrix.pairs[${index}]`, ERROR_CODES.MATRIX);
    if (![pair.pairId, pair.taskId, pair.category, pair.leftLabel, pair.rightLabel].every((value) => typeof value === "string" && value.trim()) || !Number.isInteger(pair.candidateIndex)
      || pairIds.has(pair.pairId) || pair.leftLabel === pair.rightLabel || !mappedLabels.has(pair.leftLabel) || !mappedLabels.has(pair.rightLabel) || pairedLabels.has(pair.leftLabel) || pairedLabels.has(pair.rightLabel)) fail(ERROR_CODES.MATRIX, "matrix pairs must uniquely bind mapped labels");
    const entries = [pair.leftLabel, pair.rightLabel].map((label) => matrix.privateMapping.find((entry) => entry.label === label));
    if (entries.some((entry) => entry.taskId !== pair.taskId || entry.category !== pair.category || entry.candidateIndex !== pair.candidateIndex) || new Set(entries.map((entry) => entry.arm)).size !== 2) fail(ERROR_CODES.MATRIX, "matrix pair metadata must bind opposite arms of one task candidate");
    pairIds.add(pair.pairId);
    pairedLabels.add(pair.leftLabel);
    pairedLabels.add(pair.rightLabel);
  });
  return cells;
}

function requireSecret(secret) {
  if (typeof secret !== "string" || !secret.trim()) {
    fail(ERROR_CODES.SECRET, "secret must be a non-empty primitive string");
  }
  return secret;
}

function completeArmBlockSplit(arms) {
  const splitIndex = arms.findIndex((arm) => arm !== arms[0]);
  if (splitIndex <= 0 || splitIndex === arms.length) return -1;
  return arms.slice(0, splitIndex).every((arm) => arm === arms[0])
    && arms.slice(splitIndex).every((arm) => arm !== arms[0]) ? splitIndex : -1;
}

function blindExperimentMatrix(matrix, secret) {
  const cells = validateMatrix(matrix, false);
  const validSecret = requireSecret(secret);
  const labels = new Set();
  const privateMapping = cells.map((cell) => {
    const label = crypto.createHash("sha256")
      .update(`${validSecret}:${cell.taskId}:${cell.arm}:${cell.candidateIndex}`)
      .digest("hex")
      .slice(0, 16);
    if (labels.has(label)) fail(ERROR_CODES.MATRIX, "Public-label collision detected");
    labels.add(label);
    return { label, ...cell };
  });
  const orderedEntries = privateMapping.map(({ label, taskId, arm }) => ({
    label,
    taskId,
    arm,
    orderHash: crypto.createHash("sha256").update(`${validSecret}:order:${label}`).digest("hex")
  })).sort((left, right) => left.orderHash.localeCompare(right.orderHash));
  for (const taskId of new Set(privateMapping.map((entry) => entry.taskId))) {
    const publicIndexes = orderedEntries.reduce((indexes, entry, index) => {
      if (entry.taskId === taskId) indexes.push(index);
      return indexes;
    }, []);
    const orderedArms = publicIndexes.map((index) => orderedEntries[index].arm);
    const blockSplitIndex = completeArmBlockSplit(orderedArms);
    if (blockSplitIndex !== -1) {
      [orderedEntries[publicIndexes[1]], orderedEntries[publicIndexes[blockSplitIndex]]] = [orderedEntries[publicIndexes[blockSplitIndex]], orderedEntries[publicIndexes[1]]];
    }
  }
  const publicCells = orderedEntries.map(({ label }) => ({ label }));
  const privateByCell = new Map(privateMapping.map((entry) => [`${entry.taskId}\u0000${entry.arm}\u0000${entry.candidateIndex}`, entry]));
  const pairs = [];
  for (const taskId of new Set(privateMapping.map((entry) => entry.taskId))) {
    const candidateIndexes = [...new Set(privateMapping.filter((entry) => entry.taskId === taskId).map((entry) => entry.candidateIndex))].sort((a, b) => a - b);
    candidateIndexes.forEach((candidateIndex) => {
      const baseline = privateByCell.get(`${taskId}\u0000baseline\u0000${candidateIndex}`);
      const optimized = privateByCell.get(`${taskId}\u0000optimized\u0000${candidateIndex}`);
      const pairId = crypto.createHash("sha256").update(`${validSecret}:pair:${taskId}:${candidateIndex}`).digest("hex").slice(0, 16);
      const optimizedLeft = crypto.createHash("sha256").update(`${validSecret}:side:${pairId}`).digest()[0] % 2 === 0;
      pairs.push({ pairId, taskId, category: baseline.category, candidateIndex, leftLabel: optimizedLeft ? optimized.label : baseline.label, rightLabel: optimizedLeft ? baseline.label : optimized.label });
    });
  }
  return {
    publicMatrix: { cells: publicCells, pairs: pairs.map((pair) => ({ ...pair })) },
    privateMatrix: {
      cells: cells.map((cell) => ({ ...cell })),
      privateMapping: privateMapping.map((entry) => ({ ...entry })),
      pairs: pairs.map((pair) => ({ ...pair }))
    }
  };
}

function validateRatings(ratings, matrix) {
  requireExactObject(ratings, ["schemaVersion", "evaluatorVectors", "pairwisePreferences"], "ratings", ERROR_CODES.RATINGS);
  if (ratings.schemaVersion !== RATINGS_SCHEMA_VERSION || !Array.isArray(ratings.evaluatorVectors) || !Array.isArray(ratings.pairwisePreferences)) fail(ERROR_CODES.RATINGS, "ratings artifact schema is invalid");
  const labels = new Set(matrix.privateMapping.map((entry) => entry.label));
  if (ratings.evaluatorVectors.length !== labels.size) fail(ERROR_CODES.RATINGS, "ratings must bind exactly one evaluator vector to every public label");
  const vectorsByLabel = new Map();
  ratings.evaluatorVectors.forEach((vector) => {
    let valid;
    try { valid = validateEvaluationVector(vector); } catch { fail(ERROR_CODES.RATINGS, "ratings contain an invalid or digest-tampered evaluator vector"); }
    if (!labels.has(valid.candidateId) || vectorsByLabel.has(valid.candidateId)) fail(ERROR_CODES.RATINGS, "evaluator vectors must bind unique public labels");
    vectorsByLabel.set(valid.candidateId, valid);
  });
  if (ratings.pairwisePreferences.length !== matrix.pairs.length) fail(ERROR_CODES.RATINGS, "ratings must contain exactly one preference per pair");
  const pairsById = new Map(matrix.pairs.map((pair) => [pair.pairId, pair]));
  const preferencesByPair = new Map();
  ratings.pairwisePreferences.forEach((preference, index) => {
    requireExactObject(preference, ["pairId", "preference"], `ratings.pairwisePreferences[${index}]`, ERROR_CODES.RATINGS);
    if (!pairsById.has(preference.pairId) || preferencesByPair.has(preference.pairId) || !["left", "right", "tie"].includes(preference.preference)) fail(ERROR_CODES.RATINGS, "pairwise preferences must uniquely bind known pairs with an explicit tie option");
    preferencesByPair.set(preference.pairId, preference.preference);
  });
  return { vectorsByLabel, preferencesByPair };
}

function calculateExperimentOutcome(matrix, ratings) {
  validateMatrix(matrix, true);
  const { vectorsByLabel, preferencesByPair } = validateRatings(ratings, matrix);
  const grouped = { baseline: [], optimized: [] };
  matrix.privateMapping.forEach((entry) => {
    grouped[entry.arm].push({ ...entry, vector: vectorsByLabel.get(entry.label) });
  });
  const mappingByLabel = new Map(matrix.privateMapping.map((entry) => [entry.label, entry]));
  const pairResults = matrix.pairs.map((pair) => {
    const preference = preferencesByPair.get(pair.pairId);
    const preferredLabel = preference === "left" ? pair.leftLabel : preference === "right" ? pair.rightLabel : null;
    return { ...pair, preference, preferredArm: preferredLabel ? mappingByLabel.get(preferredLabel).arm : "tie" };
  });
  const categoryTrends = [...new Set(matrix.privateMapping.map((entry) => entry.category))].sort().map((category) => {
    const pairs = pairResults.filter((pair) => pair.category === category);
    const optimizedWins = pairs.filter((pair) => pair.preferredArm === "optimized").length;
    const baselineWins = pairs.filter((pair) => pair.preferredArm === "baseline").length;
    const preferenceDelta = (optimizedWins - baselineWins) / pairs.length;
    return {
      category,
      optimizedWins,
      baselineWins,
      ties: pairs.length - optimizedWins - baselineWins,
      preferenceDelta,
      direction: preferenceDelta > 0 ? "positive" : preferenceDelta < 0 ? "negative" : "neutral"
    };
  });
  const optimizedWins = pairResults.filter((pair) => pair.preferredArm === "optimized").length;
  const baselineWins = pairResults.filter((pair) => pair.preferredArm === "baseline").length;
  const ties = pairResults.length - optimizedWins - baselineWins;
  const decidedPairs = optimizedWins + baselineWins;
  const optimizedPreferenceRate = decidedPairs ? optimizedWins / decidedPairs : 0;
  const criticalAverage = (entries) => entries.reduce((sum, entry) => sum + entry.vector.criticalErrors.length, 0) / entries.length;
  const failedCount = (entries) => entries.filter((entry) => entry.vector.fidelityGate === "failed").length;
  const completionAverage = (entries) => entries.reduce((sum, entry) => sum + entry.vector.taskCompletion, 0) / entries.length;
  const criticalErrorDelta = criticalAverage(grouped.optimized) - criticalAverage(grouped.baseline);
  const failedCandidateDelta = failedCount(grouped.optimized) - failedCount(grouped.baseline);
  const taskCompletionDelta = completionAverage(grouped.optimized) - completionAverage(grouped.baseline);
  const positiveCategories = categoryTrends.filter((trend) => trend.direction === "positive").length;
  const decision = criticalErrorDelta > 0 || failedCandidateDelta > 0 ? "stop"
    : optimizedPreferenceRate >= 0.65 && taskCompletionDelta > 0 && positiveCategories >= 3 ? "expand"
      : "revise";
  return {
    optimizedPreferenceRate,
    criticalErrorDelta,
    failedCandidateDelta,
    categoryTrends,
    taskCompletionDelta,
    decision,
    denominators: {
      baselineCandidates: grouped.baseline.length,
      optimizedCandidates: grouped.optimized.length,
      pairs: pairResults.length,
      decidedPairs,
      ties
    },
    componentDeltas: { taskCompletion: taskCompletionDelta },
    failureLocations: grouped.optimized.flatMap((entry) => entry.vector.failureLocations.map((location) => ({ label: entry.label, location })))
  };
}

module.exports = {
  RATINGS_SCHEMA_VERSION,
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
};
