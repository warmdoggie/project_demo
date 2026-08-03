const crypto = require("node:crypto");
const {
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
} = require("../visualOntology/pilotExperiment");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectThrowsWithCode(action, code, message) {
  let error;
  try {
    action();
  } catch (caught) {
    error = caught;
  }
  expect(error && error.code === code, message);
}

const tasks = [
  { taskId: "task_01", category: "apparel", slotId: "hero" },
  { taskId: "task_02", category: "apparel", slotId: "detail" },
  { taskId: "task_03", category: "home", slotId: "hero" },
  { taskId: "task_04", category: "home", slotId: "detail" },
  { taskId: "task_05", category: "beauty", slotId: "hero" },
  { taskId: "task_06", category: "beauty", slotId: "detail" }
];
const options = { candidatesPerArm: 3 };
const secret = "pilot-secret";

function labelFor(secretValue, taskId, arm, candidateIndex) {
  return crypto.createHash("sha256").update(`${secretValue}:${taskId}:${arm}:${candidateIndex}`).digest("hex").slice(0, 16);
}

function buildRatings(matrix, values) {
  return matrix.privateMapping.map((entry) => ({
    label: entry.label,
    preferred: values[entry.arm].preferred,
    criticalErrors: values[entry.arm].criticalErrors,
    taskCompletion: values[entry.arm].taskCompletion
  }));
}

function hasCompleteArmBlocks(arms) {
  const splitIndex = arms.findIndex((arm) => arm !== arms[0]);
  return splitIndex > 0 && splitIndex < arms.length
    && arms.slice(0, splitIndex).every((arm) => arm === arms[0])
    && arms.slice(splitIndex).every((arm) => arm !== arms[0]);
}

function publicArmsByTask(blindedMatrix, taskId) {
  const mappingByLabel = new Map(blindedMatrix.privateMatrix.privateMapping.map((entry) => [entry.label, entry]));
  return blindedMatrix.publicMatrix.cells
    .map((cell) => mappingByLabel.get(cell.label))
    .filter((entry) => entry.taskId === taskId)
    .map((entry) => entry.arm);
}

const matrix = buildExperimentMatrix(tasks, options);
expect(matrix.cells.length === 36, "Six tasks, two arms, and three candidates must create 36 private cells");
expect(matrix.cells.filter((cell) => cell.arm === "baseline").length === 18, "Private cells must retain baseline allocation");
expect(matrix.cells.filter((cell) => cell.arm === "optimized").length === 18, "Private cells must retain optimized allocation");

const matrixSnapshot = JSON.stringify(matrix);
const blinded = blindExperimentMatrix(matrix, secret);
const publicMatrix = blinded.publicMatrix;
const privateMatrix = blinded.privateMatrix;
expect(publicMatrix.cells.length === 36, "Blinded matrix must publish every cell");
expect(JSON.stringify(publicMatrix).includes("baseline") === false && JSON.stringify(publicMatrix).includes("optimized") === false, "Public matrix must not expose experiment arms");
expect(JSON.stringify(publicMatrix).includes(secret) === false, "Public matrix must not expose the secret");
expect(Object.hasOwn(publicMatrix, "privateMapping") === false, "Public matrix must not expose the private mapping");
expect(Object.keys(publicMatrix).join(",") === "cells" && publicMatrix.cells.every((cell) => Object.keys(cell).join(",") === "label"), "Public matrix must use non-reversible label-only cells");
expect(new Set(publicMatrix.cells.map((cell) => cell.label)).size === 36, "Public labels must be unique");
expect(JSON.stringify(matrix) === matrixSnapshot, "Blinding must not mutate the source matrix");

const repeatedBlind = blindExperimentMatrix(matrix, secret);
expect(JSON.stringify(repeatedBlind) === JSON.stringify(blinded), "Repeated blinding with one secret must be stable without retaining state");
expect(JSON.stringify(matrix) === matrixSnapshot, "Repeated blinding must preserve the source matrix snapshot");
const otherSecretBlind = blindExperimentMatrix(matrix, "different-pilot-secret");

const mappingByLabel = new Map(privateMatrix.privateMapping.map((entry) => [entry.label, entry]));
expect(privateMatrix.privateMapping.every((entry) => entry.label === labelFor(secret, entry.taskId, entry.arm, entry.candidateIndex)), "Private mapping must retain the known SHA-256 label-to-arm mapping");
expect(otherSecretBlind.privateMatrix.privateMapping.every((entry) => entry.label === labelFor("different-pilot-secret", entry.taskId, entry.arm, entry.candidateIndex)), "Each supplied secret must retain its own known private mapping");
expect(publicMatrix.cells.every((cell) => mappingByLabel.has(cell.label)), "Every public label must resolve through the private mapping");
const publicIdentityOrder = publicMatrix.cells.map((cell) => {
  const entry = mappingByLabel.get(cell.label);
  return `${entry.taskId}:${entry.arm}:${entry.candidateIndex}`;
}).join(",");
const otherMappingByLabel = new Map(otherSecretBlind.privateMatrix.privateMapping.map((entry) => [entry.label, entry]));
const otherIdentityOrder = otherSecretBlind.publicMatrix.cells.map((cell) => {
  const entry = otherMappingByLabel.get(cell.label);
  return `${entry.taskId}:${entry.arm}:${entry.candidateIndex}`;
}).join(",");
expect(otherIdentityOrder !== publicIdentityOrder, "Changing the supplied secret must change the public permutation, not only the labels");
for (const task of tasks) {
  expect(!hasCompleteArmBlocks(publicArmsByTask(blinded, task.taskId)), `Public order for ${task.taskId} must not reveal complete arm blocks`);
}
const reviewSecretBlind = blindExperimentMatrix(matrix, "review-secret-2");
expect(!hasCompleteArmBlocks(publicArmsByTask(reviewSecretBlind, "task_06")), "review-secret-2 must not expose task_06 in reverse complete arm blocks");
for (const permutationSecret of ["pilot-secret", "different-pilot-secret", "review-secret-2", "secret-a", "secret-b"]) {
  const permutationBlind = blindExperimentMatrix(matrix, permutationSecret);
  expect(tasks.every((task) => !hasCompleteArmBlocks(publicArmsByTask(permutationBlind, task.taskId))), `${permutationSecret} must not expose any task as two complete arm blocks`);
}

const expand = calculateExperimentOutcome(privateMatrix, buildRatings(privateMatrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}));
expect(expand.optimizedPreferenceRate === 1, "Optimized preference rate must be computed from private arm mapping");
expect(expand.criticalErrorDelta === 0 && expand.taskCompletionDelta > 0, "Outcome deltas must compare optimized against baseline");
expect(expand.decision === "expand", "Positive results in three categories must expand");
expect(expand.categoryTrends.map((trend) => trend.category).join(",") === "apparel,beauty,home", "Category trends must be deterministic");
expect(expand.categoryTrends.every((trend) => trend.direction === "positive"), "Each category must report its direction");
expect(expand.denominators.baseline === 18 && expand.denominators.optimized === 18, "Arm denominators must remain independent and explicit");

const boundaryTasks = Array.from({ length: 10 }, (_, index) => ({
  taskId: `boundary_${index + 1}`,
  category: ["apparel", "beauty", "home"][index % 3],
  slotId: "hero"
}));
const boundaryMatrix = blindExperimentMatrix(buildExperimentMatrix(boundaryTasks, { candidatesPerArm: 10 }), secret).privateMatrix;
let optimizedPreferred = 0;
const boundaryRatings = boundaryMatrix.privateMapping.map((entry) => ({
  label: entry.label,
  preferred: entry.arm === "optimized" && optimizedPreferred++ < 65,
  criticalErrors: 0,
  taskCompletion: entry.arm === "optimized" ? 0.9 : 0.7
}));
const boundary = calculateExperimentOutcome(boundaryMatrix, boundaryRatings);
expect(boundary.optimizedPreferenceRate === 0.65 && boundary.decision === "expand", "An exact 0.65 optimized preference rate must satisfy the expansion boundary");

const revise = calculateExperimentOutcome(privateMatrix, buildRatings(privateMatrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.9 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.8 }
}));
expect(revise.decision === "revise", "Non-positive task completion delta must revise");

const stop = calculateExperimentOutcome(privateMatrix, buildRatings(privateMatrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 1, taskCompletion: 0.9 }
}));
expect(stop.decision === "stop", "A critical-error regression must hard-stop before expansion");

expectThrowsWithCode(() => buildExperimentMatrix(tasks.slice(0, 5), options), "VISUAL_PILOT_TASKS_INVALID", "At least six unique tasks must return a stable task-validation code");
expectThrowsWithCode(() => buildExperimentMatrix([...tasks.slice(0, 5), { ...tasks[5], taskId: "task_01" }], options), "VISUAL_PILOT_TASKS_INVALID", "Duplicate task identifiers must return a stable task-validation code");
expectThrowsWithCode(() => buildExperimentMatrix(tasks, { candidatesPerArm: 2 }), "VISUAL_PILOT_OPTIONS_INVALID", "Each arm must have at least three candidates");
expectThrowsWithCode(() => blindExperimentMatrix(buildExperimentMatrix(tasks, options), { secret }), "VISUAL_PILOT_SECRET_INVALID", "The secret must be primitive");
expectThrowsWithCode(() => blindExperimentMatrix(buildExperimentMatrix(tasks, options), ""), "VISUAL_PILOT_SECRET_INVALID", "Blinding must require an explicit non-empty secret");
expectThrowsWithCode(() => blindExperimentMatrix(buildExperimentMatrix(tasks, options), 1), "VISUAL_PILOT_SECRET_INVALID", "Numeric secrets must be rejected instead of being coerced to strings");
expectThrowsWithCode(() => blindExperimentMatrix(buildExperimentMatrix(tasks, options), true), "VISUAL_PILOT_SECRET_INVALID", "Boolean secrets must be rejected instead of being coerced to strings");
expect(blindExperimentMatrix(buildExperimentMatrix(tasks, options), "1").publicMatrix.cells.length === 36, "The non-empty string secret \"1\" must remain valid");
expectThrowsWithCode(() => calculateExperimentOutcome(privateMatrix, [...buildRatings(privateMatrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}), { label: "extra", preferred: true, criticalErrors: 0, taskCompletion: 1 }]), "VISUAL_PILOT_RATINGS_INVALID", "Extra rating labels must return a stable ratings-validation code");
expectThrowsWithCode(() => calculateExperimentOutcome(privateMatrix, buildRatings(privateMatrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}).map((rating, index) => index === 0 ? { ...rating, arm: "optimized" } : rating)), "VISUAL_PILOT_RATINGS_INVALID", "Ratings must not be accepted by arm");

console.log(JSON.stringify({
  ok: true,
  cells: publicMatrix.cells.length,
  decisions: { expand: expand.decision, boundary: boundary.decision, revise: revise.decision, stop: stop.decision }
}, null, 2));
