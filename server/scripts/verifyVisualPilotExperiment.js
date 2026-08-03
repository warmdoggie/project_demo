const crypto = require("node:crypto");
const {
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
} = require("../visualOntology/pilotExperiment");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectThrows(action, message) {
  let threw = false;
  try {
    action();
  } catch (error) {
    threw = true;
  }
  expect(threw, message);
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

function labelFor(taskId, arm, candidateIndex) {
  return crypto.createHash("sha256").update(`${secret}:${taskId}:${arm}:${candidateIndex}`).digest("hex").slice(0, 16);
}

function buildRatings(matrix, values) {
  return matrix.privateMapping.map((entry) => ({
    label: entry.label,
    preferred: values[entry.arm].preferred,
    criticalErrors: values[entry.arm].criticalErrors,
    taskCompletion: values[entry.arm].taskCompletion
  }));
}

const matrix = buildExperimentMatrix(tasks, options);
expect(matrix.cells.length === 36, "Six tasks, two arms, and three candidates must create 36 private cells");
expect(matrix.cells.filter((cell) => cell.arm === "baseline").length === 18, "Private cells must retain baseline allocation");
expect(matrix.cells.filter((cell) => cell.arm === "optimized").length === 18, "Private cells must retain optimized allocation");

const publicMatrix = blindExperimentMatrix(matrix, secret);
expect(publicMatrix.cells.length === 36, "Blinded matrix must publish every cell");
expect(JSON.stringify(publicMatrix).includes("baseline") === false && JSON.stringify(publicMatrix).includes("optimized") === false, "Public matrix must not expose experiment arms");
expect(Object.hasOwn(publicMatrix, "privateMapping") === false, "Public matrix must not expose the private mapping");
expect(Object.keys(publicMatrix).join(",") === "cells" && publicMatrix.cells.every((cell) => Object.keys(cell).join(",") === "label"), "Public matrix must use non-reversible label-only cells");
expect(publicMatrix.cells[0].label === labelFor("task_01", "baseline", 0), "Public labels must be deterministic SHA-256 prefixes");
expect(new Set(publicMatrix.cells.map((cell) => cell.label)).size === 36, "Public labels must be unique");

const expand = calculateExperimentOutcome(matrix, buildRatings(matrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}));
expect(expand.optimizedPreferenceRate === 1, "Optimized preference rate must be computed from private arm mapping");
expect(expand.criticalErrorDelta === 0 && expand.taskCompletionDelta > 0, "Outcome deltas must compare optimized against baseline");
expect(expand.decision === "expand", "Positive results in three categories must expand");
expect(expand.categoryTrends.map((trend) => trend.category).join(",") === "apparel,beauty,home", "Category trends must be deterministic");
expect(expand.categoryTrends.every((trend) => trend.direction === "positive"), "Each category must report its direction");
expect(expand.denominators.baseline === 18 && expand.denominators.optimized === 18, "Arm denominators must remain independent and explicit");

const boundaryMatrix = buildExperimentMatrix(tasks, options);
blindExperimentMatrix(boundaryMatrix, secret);
const boundaryRatings = boundaryMatrix.privateMapping.map((entry, index) => ({
  label: entry.label,
  preferred: entry.arm === "optimized" ? index % 3 !== 0 : false,
  criticalErrors: 0,
  taskCompletion: entry.arm === "optimized" ? 0.9 : 0.7
}));
const boundary = calculateExperimentOutcome(boundaryMatrix, boundaryRatings);
expect(boundary.optimizedPreferenceRate === 2 / 3 && boundary.decision === "expand", "A 0.65-or-higher optimized preference rate must satisfy the expansion boundary");

const revise = calculateExperimentOutcome(matrix, buildRatings(matrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.9 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.8 }
}));
expect(revise.decision === "revise", "Non-positive task completion delta must revise");

const stop = calculateExperimentOutcome(matrix, buildRatings(matrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 1, taskCompletion: 0.9 }
}));
expect(stop.decision === "stop", "A critical-error regression must hard-stop before expansion");

expectThrows(() => buildExperimentMatrix(tasks.slice(0, 5), options), "At least six unique tasks must be required");
expectThrows(() => buildExperimentMatrix([...tasks.slice(0, 5), { ...tasks[5], taskId: "task_01" }], options), "Task identifiers must be unique");
expectThrows(() => buildExperimentMatrix(tasks, { candidatesPerArm: 2 }), "Each arm must have at least three candidates");
expectThrows(() => blindExperimentMatrix(buildExperimentMatrix(tasks, options), { secret }), "The secret must be primitive");
expectThrows(() => calculateExperimentOutcome(matrix, [...buildRatings(matrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}), { label: "extra", preferred: true, criticalErrors: 0, taskCompletion: 1 }]), "Extra rating labels must be rejected");
expectThrows(() => calculateExperimentOutcome(matrix, buildRatings(matrix, {
  baseline: { preferred: false, criticalErrors: 0, taskCompletion: 0.7 },
  optimized: { preferred: true, criticalErrors: 0, taskCompletion: 0.9 }
}).map((rating, index) => index === 0 ? { ...rating, arm: "optimized" } : rating)), "Ratings must not be accepted by arm");

console.log(JSON.stringify({
  ok: true,
  cells: publicMatrix.cells.length,
  decisions: { expand: expand.decision, boundary: boundary.decision, revise: revise.decision, stop: stop.decision }
}, null, 2));
