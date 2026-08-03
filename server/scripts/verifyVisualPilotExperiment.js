const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main: runPilotInProcess } = require("./runVisualOntologyPilot");
const {
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
} = require("../visualOntology/pilotExperiment");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const runnerHelp = spawnSync(process.execPath, ["server/scripts/runVisualOntologyPilot.js", "--help"], { encoding: "utf8" });
expect(runnerHelp.status === 0, "Pilot runner help must exit successfully");
expect(["prepare", "agreement", "compile", "report"].every((command) => runnerHelp.stdout.includes(command)), "Help must list all four offline phases");

function runPilot(args) {
  return spawnSync(process.execPath, ["server/scripts/runVisualOntologyPilot.js", ...args], { encoding: "utf8" });
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function expectVersions(output, message) {
  expect(output.versions && ["ontology", "pattern", "promptCompiler", "datasetPilot"].every((key) => typeof output.versions[key] === "string"), message);
  expect(output.provenance && Array.isArray(output.provenance.inputs), `${message} must include input provenance`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "visual-pilot-"));
const safeTempRoot = path.resolve(tempRoot);
expect(path.relative(path.resolve(os.tmpdir()), safeTempRoot).split(path.sep)[0].startsWith("visual-pilot-"), "Synthetic runner directory must stay inside the OS temporary directory");
try {
  const fixture = readJson("server/fixtures/visual-ontology-pilot-fixtures.json");
  const manifestPath = path.join(tempRoot, "manifest.json");
  const preparedDir = path.join(tempRoot, "prepared");
  writeJson(manifestPath, fixture);
  const prepared = runPilot(["prepare", "--manifest", manifestPath, "--out", preparedDir]);
  expect(prepared.status === 0, `Prepare must complete offline: ${prepared.stderr}`);
  const preparedOutput = readJson(path.join(preparedDir, "prepared-manifest.json"));
  expect(preparedOutput.summary.categoryCounts.cosmetics === 2 && preparedOutput.partitions.discovery.length === 2, "Prepare must persist manifest summary and listing partitions");
  expectVersions(preparedOutput, "Prepare output");

  const leftPath = path.join(tempRoot, "left.json");
  const rightPath = path.join(tempRoot, "right.json");
  const agreementPath = path.join(tempRoot, "agreement.json");
  const annotation = { sampleId: "sample_01", values: [{ fieldId: "D01.F001", state: "observed", value: "synthetic" }] };
  writeJson(leftPath, annotation);
  writeJson(rightPath, annotation);
  const agreement = runPilot(["agreement", "--left", leftPath, "--right", rightPath, "--out", agreementPath]);
  expect(agreement.status === 0, `Agreement must complete offline: ${agreement.stderr}`);
  const agreementOutput = readJson(agreementPath);
  expect(agreementOutput.summary.fieldDisagreements.length === 0, "Agreement must summarize independent records");
  expectVersions(agreementOutput, "Agreement output");

  const taskPath = path.join(tempRoot, "task.json");
  const compiledDir = path.join(tempRoot, "compiled");
  writeJson(taskPath, {
    taskId: "task_01",
    input: {
      factRegistry: { facts: [
        { factId: "product_name", type: "product_name", value: "NOVA Lip Gloss", sourceRole: "product_identity", sourceRef: "product_name" },
        { factId: "brand_name", type: "brand", value: "NOVA", sourceRole: "product_brand", sourceRef: "brand_name" },
        { factId: "package_text_001", type: "package_text", value: "NOVA", sourceRole: "product_copy", sourceRef: "package_text_001" },
        { factId: "color_001", type: "color", value: "silver", sourceRole: "product_identity", sourceRef: "color_001", fieldId: "D03.F019" },
        { factId: "sku_001", type: "registered_sku", value: "03 Rose", sourceRole: "product_sku", sourceRef: "sku_001" }
      ] },
      fabeEntries: [{ claimId: "fabe_001", feature: "Silicone applicator", advantage: "precise lip edge", benefit: "controlled application", evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary", status: "approved", source: "user_verified" }],
      observations: [{ observationId: "obs_001", fieldId: "D03.F019", operator: "equals", value: "silver", confidence: 0.92, sourceRef: "observation:obs_001", affects: "identity" }],
      pattern: require("../visualOntology/patternCatalog").getPattern("cosmetics.hero.product_effect.v0"),
      slotId: "hero"
    }
  });
  const compile = runPilot(["compile", "--task", taskPath, "--out", compiledDir]);
  expect(compile.status === 0, `Compile must complete offline: ${compile.stderr}`);
  const compiledOutput = readJson(path.join(compiledDir, "compiled-constraints.json"));
  const ruleCount = Object.entries(compiledOutput.pack).filter(([key]) => key !== "provenance").flatMap(([, rules]) => rules).length;
  expect(ruleCount >= 15 && ruleCount <= 30, "Compile must retain the bounded 15-30 rule pack");
  expectVersions(compiledOutput, "Compile output");

  const syntheticTasks = [
    { taskId: "pilot_01", category: "apparel", slotId: "hero" },
    { taskId: "pilot_02", category: "apparel", slotId: "detail" },
    { taskId: "pilot_03", category: "home", slotId: "hero" },
    { taskId: "pilot_04", category: "home", slotId: "detail" },
    { taskId: "pilot_05", category: "beauty", slotId: "hero" },
    { taskId: "pilot_06", category: "beauty", slotId: "detail" }
  ];
  const privateMatrix = blindExperimentMatrix(buildExperimentMatrix(syntheticTasks, { candidatesPerArm: 3 }), "synthetic-secret").privateMatrix;
  const matrixPath = path.join(tempRoot, "matrix-private.json");
  const ratingsPath = path.join(tempRoot, "ratings.json");
  const reportPath = path.join(tempRoot, "report.json");
  writeJson(matrixPath, privateMatrix);
  writeJson(ratingsPath, privateMatrix.privateMapping.map((entry) => ({
    label: entry.label,
    preferred: entry.arm === "optimized",
    criticalErrors: 0,
    taskCompletion: entry.arm === "optimized" ? 0.9 : 0.7
  })));
  const report = runPilot(["report", "--matrix", matrixPath, "--ratings", ratingsPath, "--out", reportPath]);
  expect(report.status === 0, `Report must complete offline: ${report.stderr}`);
  const reportOutput = readJson(reportPath);
  expect(reportOutput.outcome.decision === "expand", "Report must calculate the blinded experiment outcome from the private matrix");
  expect(JSON.stringify(reportOutput).includes("privateMapping") === false && privateMatrix.privateMapping.every((entry) => JSON.stringify(reportOutput).includes(entry.label) === false), "Public report must not leak private arm mapping");
  expectVersions(reportOutput, "Report output");

  [["unknown"], ["prepare", "--manifest", manifestPath], ["prepare", "--manifest", manifestPath, "--manifest", manifestPath, "--out", preparedDir], ["prepare", "--manifest", manifestPath, "--out", preparedDir, "--extra", "value"]].forEach((args) => {
    const result = runPilot(args);
    expect(result.status === 2 && result.stderr.includes("PILOT_ARGUMENTS_INVALID"), `Runner must reject malformed arguments: ${args.join(" ")}`);
  });
  const malformedPath = path.join(tempRoot, "malformed.json");
  fs.writeFileSync(malformedPath, "{");
  const malformed = runPilot(["prepare", "--manifest", malformedPath, "--out", preparedDir]);
  expect(malformed.status === 1 && malformed.stderr.includes("PILOT_JSON_PARSE_INVALID"), "Runner must return a stable malformed-JSON error");
  const wrongTypePath = path.join(tempRoot, "wrong-type.json");
  writeJson(wrongTypePath, {});
  const wrongType = runPilot(["report", "--matrix", matrixPath, "--ratings", wrongTypePath, "--out", reportPath]);
  expect(wrongType.status === 1 && wrongType.stderr.includes("PILOT_JSON_TYPE_INVALID"), "Runner must return a stable JSON-type error");
  const overwrite = runPilot(["agreement", "--left", leftPath, "--right", rightPath, "--out", leftPath]);
  expect(overwrite.status === 1 && overwrite.stderr.includes("PILOT_OUTPUT_OVERWRITE_FORBIDDEN"), "Runner must refuse input/output overwrite");
  if (process.platform !== "win32") throw new Error("The required Windows case-alias output-safety test must run on Windows");
  const caseAlias = path.join(path.dirname(matrixPath), path.basename(matrixPath).toUpperCase());
  expect(caseAlias !== matrixPath && fs.existsSync(caseAlias), "Case-alias test requires an existing Windows case-insensitive input alias");
  const caseOverwrite = runPilot(["report", "--matrix", matrixPath, "--ratings", ratingsPath, "--out", caseAlias]);
  expect(caseOverwrite.status === 1 && caseOverwrite.stderr.includes("PILOT_OUTPUT_OVERWRITE_FORBIDDEN"), "Runner must refuse Windows case aliases of input files");

  const escapedDir = path.join(tempRoot, "escaped-output");
  const junctionOut = path.join(tempRoot, "junction-output");
  fs.mkdirSync(escapedDir);
  try {
    fs.symlinkSync(escapedDir, junctionOut, "junction");
  } catch (error) {
    throw new Error(`The required junction output-safety test could not create a Windows junction: ${error.message}`);
  }
  const junctionEscape = runPilot(["prepare", "--manifest", manifestPath, "--out", junctionOut]);
  expect(junctionEscape.status === 1 && junctionEscape.stderr.includes("PILOT_OUTPUT_PATH_SYMLINK_FORBIDDEN"), "Runner must refuse output paths routed through a junction");
  expect(fs.existsSync(path.join(escapedDir, "prepared-manifest.json")) === false, "Refused junction output must not write outside the explicit output root");

  ["post-check/pre-open", "pre-rename"].forEach((stage) => {
    const outputRoot = path.join(tempRoot, `race-${stage.replace(/[^a-z]/g, "-")}`);
    const escapedRoot = path.join(tempRoot, `escaped-${stage.replace(/[^a-z]/g, "-")}`);
    const movedRoot = path.join(tempRoot, `moved-${stage.replace(/[^a-z]/g, "-")}`);
    fs.mkdirSync(outputRoot);
    fs.mkdirSync(escapedRoot);
    let stderr = "";
    const code = runPilotInProcess(["prepare", "--manifest", manifestPath, "--out", outputRoot], {
      stdout: { write: () => {} },
      stderr: { write: (value) => { stderr += value; } }
    }, {
      onWriteStage(currentStage) {
        if (currentStage !== stage) return;
        try {
          if (stage === "post-check/pre-open") fs.rmdirSync(outputRoot);
          else fs.renameSync(outputRoot, movedRoot);
          fs.symlinkSync(escapedRoot, outputRoot, "junction");
        } catch (error) {
          throw new Error(`The required ${stage} junction-race test could not replace the output parent: ${error.message}`);
        }
      }
    });
    expect(code === 1 && /PILOT_OUTPUT_PATH_(SYMLINK_FORBIDDEN|SAFETY_INVALID)/.test(stderr), `Runner must reject a ${stage} output-parent junction race`);
    expect(fs.existsSync(path.join(escapedRoot, "prepared-manifest.json")) === false, `A ${stage} junction race must not write outside the trusted output parent`);
  });
} finally {
  if (safeTempRoot.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(safeTempRoot).startsWith("visual-pilot-")) {
    fs.rmSync(safeTempRoot, { recursive: true, force: true });
  }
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
