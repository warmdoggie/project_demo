const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const { buildExperimentMatrix, blindExperimentMatrix, calculateExperimentOutcome } = require("../visualOntology/pilotExperiment");
const { main: runPilotInProcess } = require("./runVisualOntologyPilot");
const promptFixture = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) { if (!condition) throw new Error(message); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function expectError(action, code, message) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error && error.code === code, `${message}: expected ${code}, received ${error?.code}`);
}
function writeJson(filePath, value) { fs.writeFileSync(filePath, JSON.stringify(value, null, 2)); }
function readJson(filePath) { return JSON.parse(fs.readFileSync(filePath, "utf8")); }
function runPilot(args) { return spawnSync(process.execPath, ["server/scripts/runVisualOntologyPilot.js", ...args], { encoding: "utf8" }); }

function annotationBatch(annotatorId) {
  const context = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
  const values = selectApplicableFields(context).map((field) => ({ fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" }));
  return { schemaVersion: "visual-annotation-batch-v1", ontologyVersion: "visual-ontology-v0.1", mode: "synthetic", annotatorId, records: [{ sampleId: "real_sample_001", ontologyVersion: "visual-ontology-v0.1", context, openDescription: "Synthetic product on clean background", startedAt: "2026-08-03T00:00:00.000Z", completedAt: "2026-08-03T00:06:00.000Z", values }] };
}

function taskBatch() {
  const categories = ["cosmetics", "cosmetics", "home", "home", "electronics", "electronics"];
  const tasks = categories.map((category, index) => {
    const constraintInput = promptFixture.visualConstraintInput({ category, pattern: category === "cosmetics" });
    const promptInput = promptFixture.promptInput();
    promptInput.registry = constraintInput.factRegistry;
    promptInput.constraints.category = category;
    return { taskId: `pilot_compile_${index + 1}`, category, slotId: "hero", promptInput, constraintInput };
  });
  return { schemaVersion: "visual-pilot-task-batch-v1", preparedManifest: tasks[0].constraintInput.preparedManifest, tasks };
}

function ratingsFor(matrix, { optimizedCritical = false, tie = false } = {}) {
  const evaluatorVectors = matrix.privateMapping.map((entry) => evaluateCandidate({
    candidateId: entry.label,
    fidelityFindings: optimizedCritical && entry.arm === "optimized" ? [{ code: "incorrect_packaging_text", severity: "critical", evidence: `region:${entry.label}` }] : [],
    scores: { taskCompletion: entry.arm === "optimized" ? 4 : 3, visualQuality: 4, commercialReadiness: 4, referencePatternMatch: 3, suiteConsistency: null },
    evidence: [{ source: "blind_review", label: entry.label }]
  }));
  const mapping = new Map(matrix.privateMapping.map((entry) => [entry.label, entry]));
  const pairwisePreferences = matrix.pairs.map((pair) => {
    if (tie) return { pairId: pair.pairId, preference: "tie" };
    return { pairId: pair.pairId, preference: mapping.get(pair.leftLabel).arm === "optimized" ? "left" : "right" };
  });
  return { schemaVersion: "visual-pilot-ratings-v1", evaluatorVectors, pairwisePreferences };
}

const help = runPilot(["--help"]);
expect(help.status === 0 && ["prepare", "agreement", "compile", "report"].every((command) => help.stdout.includes(command)), "Runner help must list all offline phases");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "visual-pilot-"));
const safeTempRoot = path.resolve(tempRoot);
try {
  const manifestPath = path.join(tempRoot, "manifest.json");
  const preparedDir = path.join(tempRoot, "prepared");
  writeJson(manifestPath, promptFixture.buildRealManifestInput());
  const prepared = runPilot(["prepare", "--manifest", manifestPath, "--out", preparedDir]);
  expect(prepared.status === 0, `Real prepare must complete offline: ${prepared.stderr}`);
  const preparedOutput = readJson(path.join(preparedDir, "prepared-manifest.json"));
  expect(preparedOutput.summary.imageCount === 30 && preparedOutput.summary.listingCount === 12 && preparedOutput.summary.categoryCount === 4, "Prepare must enforce and emit real envelope counts");

  const leftPath = path.join(tempRoot, "left.json");
  const rightPath = path.join(tempRoot, "right.json");
  const agreementPath = path.join(tempRoot, "agreement.json");
  writeJson(leftPath, annotationBatch("annotator_a"));
  writeJson(rightPath, annotationBatch("annotator_b"));
  const agreement = runPilot(["agreement", "--left", leftPath, "--right", rightPath, "--out", agreementPath]);
  expect(agreement.status === 0, `Batch agreement must complete offline: ${agreement.stderr}`);
  const agreementOutput = readJson(agreementPath);
  expect(agreementOutput.summary.sampleCoverage === 1 && agreementOutput.summary.medianReviewMinutes.combined === 6, "Agreement must retain paired coverage and median review time");

  const taskPath = path.join(tempRoot, "tasks.json");
  const compiledDir = path.join(tempRoot, "compiled");
  writeJson(taskPath, taskBatch());
  const compiled = runPilot(["compile", "--task", taskPath, "--out", compiledDir]);
  expect(compiled.status === 0, `Batch compile must complete offline: ${compiled.stderr}`);
  const compiledOutput = readJson(path.join(compiledDir, "compiled-constraints.json"));
  expect(compiledOutput.taskCount === 6 && compiledOutput.tasks.every((task) => task.baseline.inputFingerprint !== task.optimized.inputFingerprint), "Compile must emit six paired execution packages");
  expect(JSON.stringify(compiledOutput).includes("privateMapping") === false, "Compile output must not leak experiment mapping");

  const tasks = Array.from({ length: 6 }, (_, index) => ({ taskId: `task_${index + 1}`, category: ["cosmetics", "home", "electronics"][index % 3], slotId: "hero" }));
  const blinded = blindExperimentMatrix(buildExperimentMatrix(tasks, { candidatesPerArm: 3 }), "pilot-secret");
  expect(blinded.publicMatrix.cells.length === 36 && blinded.publicMatrix.pairs.length === 18, "Blind matrix must publish every cell and explicit pair");
  expect(!JSON.stringify(blinded.publicMatrix).includes("baseline") && !JSON.stringify(blinded.publicMatrix).includes("optimized"), "Public matrix must hide arms");
  const expand = calculateExperimentOutcome(blinded.privateMatrix, ratingsFor(blinded.privateMatrix));
  expect(expand.decision === "expand" && expand.optimizedPreferenceRate === 1 && expand.denominators.pairs === 18, "Evaluator-bound positive ratings must expand");
  const tied = calculateExperimentOutcome(blinded.privateMatrix, ratingsFor(blinded.privateMatrix, { tie: true }));
  expect(tied.decision === "revise" && tied.denominators.ties === 18, "Explicit ties must use deterministic denominators and revise");
  const stop = calculateExperimentOutcome(blinded.privateMatrix, ratingsFor(blinded.privateMatrix, { optimizedCritical: true }));
  expect(stop.decision === "stop" && stop.criticalErrorDelta > 0 && stop.failureLocations.length === 18, "Evaluator hard-failure regression must stop with locations");

  const damaged = copy(blinded.privateMatrix);
  damaged.privateMapping[35] = { ...damaged.privateMapping[0], label: "ffffffffffffffff" };
  expectError(() => calculateExperimentOutcome(damaged, ratingsFor(blinded.privateMatrix)), "VISUAL_PILOT_MATRIX_INVALID", "Damaged mappings must fail before decision");
  const unbound = ratingsFor(blinded.privateMatrix);
  unbound.evaluatorVectors[0] = { ...unbound.evaluatorVectors[0], candidateId: "unbound" };
  expectError(() => calculateExperimentOutcome(blinded.privateMatrix, unbound), "VISUAL_PILOT_RATINGS_INVALID", "Unbound vectors must never yield expand");
  const tampered = ratingsFor(blinded.privateMatrix);
  tampered.evaluatorVectors[0] = { ...tampered.evaluatorVectors[0], taskCompletion: 5 };
  expectError(() => calculateExperimentOutcome(blinded.privateMatrix, tampered), "VISUAL_PILOT_RATINGS_INVALID", "Digest-tampered vectors must never yield expand");

  const matrixPath = path.join(tempRoot, "matrix-private.json");
  const ratingsPath = path.join(tempRoot, "ratings.json");
  const reportPath = path.join(tempRoot, "report.json");
  writeJson(matrixPath, blinded.privateMatrix);
  writeJson(ratingsPath, ratingsFor(blinded.privateMatrix));
  const report = runPilot(["report", "--matrix", matrixPath, "--ratings", ratingsPath, "--out", reportPath]);
  expect(report.status === 0 && readJson(reportPath).outcome.decision === "expand", `Report must calculate outcome: ${report.stderr}`);
  expect(!JSON.stringify(readJson(reportPath)).includes("privateMapping"), "Public report must not leak private mapping");

  const overwrite = runPilot(["agreement", "--left", leftPath, "--right", rightPath, "--out", leftPath]);
  expect(overwrite.status === 1 && overwrite.stderr.includes("PILOT_OUTPUT_OVERWRITE_FORBIDDEN"), "Runner must refuse input overwrite");
  const escapedDir = path.join(tempRoot, "escaped-output");
  const junctionOut = path.join(tempRoot, "junction-output");
  fs.mkdirSync(escapedDir);
  fs.symlinkSync(escapedDir, junctionOut, "junction");
  const junctionEscape = runPilot(["prepare", "--manifest", manifestPath, "--out", junctionOut]);
  expect(junctionEscape.status === 1 && junctionEscape.stderr.includes("PILOT_OUTPUT_PATH_SYMLINK_FORBIDDEN"), "Runner must refuse junction output routes");

  const outputRoot = path.join(tempRoot, "race-output");
  const escapedRoot = path.join(tempRoot, "race-escaped");
  fs.mkdirSync(outputRoot);
  fs.mkdirSync(escapedRoot);
  let stderr = "";
  const code = runPilotInProcess(["prepare", "--manifest", manifestPath, "--out", outputRoot], { stdout: { write() {} }, stderr: { write(value) { stderr += value; } } }, {
    onWriteStage(stage) {
      if (stage !== "post-check/pre-open") return;
      fs.rmdirSync(outputRoot);
      fs.symlinkSync(escapedRoot, outputRoot, "junction");
    }
  });
  expect(code === 1 && /PILOT_OUTPUT_PATH_(SYMLINK_FORBIDDEN|SAFETY_INVALID)/.test(stderr), "Runner must reject output-parent junction races");
} finally {
  if (safeTempRoot.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(safeTempRoot).startsWith("visual-pilot-")) fs.rmSync(safeTempRoot, { recursive: true, force: true });
}

console.log(JSON.stringify({ ok: true, cells: 36, decisions: { expand: "expand", tie: "revise", stop: "stop" } }, null, 2));
