const crypto = require("node:crypto");

const ARMS = ["baseline", "optimized"];

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function requirePlainObject(value, field) {
  if (!isPlainObject(value)) fail(`${field} must be a plain object`);
  return value;
}

function requireExactObject(value, keys, field) {
  requirePlainObject(value, field);
  if (!hasExactKeys(value, keys)) fail(`${field} must contain exactly: ${keys.join(", ")}`);
  return value;
}

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || !value.trim()) fail(`${field} must be a non-empty primitive string`);
  return value;
}

function requireCandidateCount(value) {
  if (!Number.isInteger(value) || value < 3) fail("options.candidatesPerArm must be an integer of at least 3");
  return value;
}

function validateTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 6 || tasks.length > 12) {
    fail("tasks must contain from 6 to 12 entries");
  }
  const taskIds = new Set();
  const categories = new Set();
  return tasks.map((task, index) => {
    requireExactObject(task, ["taskId", "category", "slotId"], `tasks[${index}]`);
    requireNonEmptyString(task.taskId, `tasks[${index}].taskId`);
    requireNonEmptyString(task.category, `tasks[${index}].category`);
    requireNonEmptyString(task.slotId, `tasks[${index}].slotId`);
    if (taskIds.has(task.taskId)) fail("tasks taskId values must be unique");
    taskIds.add(task.taskId);
    categories.add(task.category);
    return { taskId: task.taskId, category: task.category, slotId: task.slotId };
  }).map((task, index, validTasks) => {
    if (index === validTasks.length - 1 && categories.size < 3) fail("tasks must span at least 3 categories");
    return task;
  });
}

function validateOptions(options) {
  requireExactObject(options, ["candidatesPerArm"], "options");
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
  return { cells, privateMapping: [] };
}

function validatePrivateCells(cells) {
  if (!Array.isArray(cells)) fail("matrix.cells must be an array");
  const tasks = new Map();
  const cellIds = new Set();
  cells.forEach((cell, index) => {
    requireExactObject(cell, ["taskId", "category", "slotId", "arm", "candidateIndex"], `matrix.cells[${index}]`);
    requireNonEmptyString(cell.taskId, `matrix.cells[${index}].taskId`);
    requireNonEmptyString(cell.category, `matrix.cells[${index}].category`);
    requireNonEmptyString(cell.slotId, `matrix.cells[${index}].slotId`);
    if (!ARMS.includes(cell.arm)) fail(`matrix.cells[${index}].arm is invalid`);
    if (!Number.isInteger(cell.candidateIndex) || cell.candidateIndex < 0) fail(`matrix.cells[${index}].candidateIndex is invalid`);
    const previousTask = tasks.get(cell.taskId);
    if (previousTask && (previousTask.category !== cell.category || previousTask.slotId !== cell.slotId)) {
      fail("matrix task metadata must be consistent");
    }
    tasks.set(cell.taskId, { category: cell.category, slotId: cell.slotId });
    const cellId = `${cell.taskId}\u0000${cell.arm}\u0000${cell.candidateIndex}`;
    if (cellIds.has(cellId)) fail("matrix cells must be unique by task, arm, and candidate index");
    cellIds.add(cellId);
  });
  const validTasks = [...tasks].map(([taskId, task]) => ({ taskId, ...task }));
  validateTasks(validTasks);
  for (const task of validTasks) {
    const counts = ARMS.map((arm) => cells.filter((cell) => cell.taskId === task.taskId && cell.arm === arm)
      .sort((left, right) => left.candidateIndex - right.candidateIndex));
    if (counts.some((entries) => entries.length < 3) || counts[0].length !== counts[1].length) {
      fail("matrix must contain equal candidate counts of at least 3 per arm");
    }
    for (const entries of counts) {
      if (entries.some((entry, index) => entry.candidateIndex !== index)) fail("matrix candidate indexes must be contiguous");
    }
  }
  return cells;
}

function validateMatrix(matrix, requireMapping) {
  requireExactObject(matrix, ["cells", "privateMapping"], "matrix");
  const cells = validatePrivateCells(matrix.cells);
  if (!Array.isArray(matrix.privateMapping)) fail("matrix.privateMapping must be an array");
  if (!requireMapping && matrix.privateMapping.length !== 0) fail("matrix is already blinded");
  if (!requireMapping) return cells;
  if (matrix.privateMapping.length !== cells.length) fail("matrix.privateMapping must cover every cell");
  const cellIds = new Set(cells.map((cell) => `${cell.taskId}\u0000${cell.arm}\u0000${cell.candidateIndex}`));
  const labels = new Set();
  matrix.privateMapping.forEach((entry, index) => {
    requireExactObject(entry, ["label", "taskId", "category", "slotId", "arm", "candidateIndex"], `matrix.privateMapping[${index}]`);
    requireNonEmptyString(entry.label, `matrix.privateMapping[${index}].label`);
    if (!/^[a-f0-9]{16}$/.test(entry.label)) fail("matrix.privateMapping labels must be 16 lowercase hexadecimal characters");
    if (!ARMS.includes(entry.arm) || !Number.isInteger(entry.candidateIndex) || entry.candidateIndex < 0) fail("matrix.privateMapping entry is invalid");
    const cellId = `${entry.taskId}\u0000${entry.arm}\u0000${entry.candidateIndex}`;
    if (!cellIds.has(cellId) || labels.has(entry.label)) fail("matrix.privateMapping must contain one unique label per cell");
    const cell = cells.find((candidate) => `${candidate.taskId}\u0000${candidate.arm}\u0000${candidate.candidateIndex}` === cellId);
    if (cell.category !== entry.category || cell.slotId !== entry.slotId) fail("matrix.privateMapping metadata must match its cell");
    labels.add(entry.label);
  });
  return cells;
}

function requirePrimitiveSecret(secret) {
  if (!["string", "number", "boolean", "bigint"].includes(typeof secret)) fail("secret must be a primitive value");
  return secret;
}

function blindExperimentMatrix(matrix, secret) {
  const cells = validateMatrix(matrix, false);
  const validSecret = requirePrimitiveSecret(secret);
  const labels = new Set();
  const privateMapping = cells.map((cell) => {
    const label = crypto.createHash("sha256")
      .update(`${String(validSecret)}:${cell.taskId}:${cell.arm}:${cell.candidateIndex}`)
      .digest("hex")
      .slice(0, 16);
    if (labels.has(label)) fail("Public-label collision detected");
    labels.add(label);
    return { label, ...cell };
  });
  matrix.privateMapping = privateMapping;
  return { cells: privateMapping.map(({ label }) => ({ label })) };
}

function validateRatings(ratings, privateMapping) {
  if (!Array.isArray(ratings) || ratings.length !== privateMapping.length) {
    fail("ratings must contain exactly one entry per public label");
  }
  const labels = new Set(privateMapping.map((entry) => entry.label));
  const ratingsByLabel = new Map();
  ratings.forEach((rating, index) => {
    requireExactObject(rating, ["label", "preferred", "criticalErrors", "taskCompletion"], `ratings[${index}]`);
    requireNonEmptyString(rating.label, `ratings[${index}].label`);
    if (!labels.has(rating.label) || ratingsByLabel.has(rating.label)) fail("ratings labels must be unique public labels from the matrix");
    if (typeof rating.preferred !== "boolean") fail(`ratings[${index}].preferred must be a primitive boolean`);
    if (!Number.isInteger(rating.criticalErrors) || rating.criticalErrors < 0) fail(`ratings[${index}].criticalErrors must be a nonnegative integer`);
    if (typeof rating.taskCompletion !== "number" || !Number.isFinite(rating.taskCompletion) || rating.taskCompletion < 0 || rating.taskCompletion > 1) {
      fail(`ratings[${index}].taskCompletion must be a finite number from 0 to 1`);
    }
    ratingsByLabel.set(rating.label, rating);
  });
  return ratingsByLabel;
}

function average(entries, field) {
  return entries.reduce((sum, entry) => sum + entry[field], 0) / entries.length;
}

function preferenceRate(entries) {
  return entries.filter((entry) => entry.preferred).length / entries.length;
}

function calculateExperimentOutcome(matrix, ratings) {
  validateMatrix(matrix, true);
  const ratingsByLabel = validateRatings(ratings, matrix.privateMapping);
  const grouped = { baseline: [], optimized: [] };
  matrix.privateMapping.forEach((entry) => {
    grouped[entry.arm].push({ ...entry, ...ratingsByLabel.get(entry.label) });
  });
  const categoryTrends = [...new Set(matrix.privateMapping.map((entry) => entry.category))].sort().map((category) => {
    const baseline = grouped.baseline.filter((entry) => entry.category === category);
    const optimized = grouped.optimized.filter((entry) => entry.category === category);
    const preferenceDelta = preferenceRate(optimized) - preferenceRate(baseline);
    return {
      category,
      baselinePreferenceRate: preferenceRate(baseline),
      optimizedPreferenceRate: preferenceRate(optimized),
      preferenceDelta,
      direction: preferenceDelta > 0 ? "positive" : preferenceDelta < 0 ? "negative" : "neutral"
    };
  });
  const optimizedPreferenceRate = preferenceRate(grouped.optimized);
  const criticalErrorDelta = average(grouped.optimized, "criticalErrors") - average(grouped.baseline, "criticalErrors");
  const taskCompletionDelta = average(grouped.optimized, "taskCompletion") - average(grouped.baseline, "taskCompletion");
  const positiveCategories = categoryTrends.filter((trend) => trend.direction === "positive").length;
  const decision = criticalErrorDelta > 0 ? "stop"
    : optimizedPreferenceRate >= 0.65 && taskCompletionDelta > 0 && positiveCategories >= 3 ? "expand"
      : "revise";
  return {
    optimizedPreferenceRate,
    criticalErrorDelta,
    categoryTrends,
    taskCompletionDelta,
    decision,
    denominators: {
      baseline: grouped.baseline.length,
      optimized: grouped.optimized.length
    }
  };
}

module.exports = {
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
};
