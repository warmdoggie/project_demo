const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const {
  buildExperimentMatrix,
  calculateExperimentOutcome,
  createRatingsArtifact
} = require("../visualOntology/pilotExperiment");
const { createTaskBatchArtifact } = require("../visualOntology/taskBatch");
const { buildRealManifestInput, createVisualConstraintFixture } = require("./fixtures/promptVisualConstraintInput");
const pilotRunner = require("./runVisualOntologyPilot");

function expect(condition, message) { if (!condition) throw new Error(message); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function expectCode(action, code, message) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
}
function caughtCode(action) {
  try { action(); } catch (error) { return error?.code; }
  return undefined;
}

const taskFixture = createVisualConstraintFixture();
const authority = taskFixture.authority;
const taskBatch = taskFixture.taskBatchArtifact;
const taskBatchParents = taskFixture.taskBatchParents;
const matrixReview = { reviewerId: "matrix_reviewer", signedAt: "2026-08-05T01:00:00.000Z" };

function matrixOptions(secret = "offline-matrix-secret", candidatesPerArm = 3) {
  return {
    candidatesPerArm,
    secret,
    ...matrixReview,
    taskBatchParents
  };
}

const signedThreeFieldFake = authority.sign({
  artifactType: "signed-task-batch-v2",
  payloadSchemaVersion: "visual-pilot-task-batch-v2",
  payload: {
    platform: "TEMU",
    tasks: taskFixture.tasks.map(({ taskId, category, slotId }) => ({ taskId, category, slotId }))
  },
  parentDigests: taskBatch.parentDigests,
  reviewerId: taskBatch.reviewerId,
  signedAt: taskBatch.signedAt
});
expectCode(() => buildExperimentMatrix(signedThreeFieldFake, matrixOptions("fake-task-secret"), authority), "VISUAL_TASK_INVALID", "Authority-signed three-field task batches must fail Task 4 semantic validation");

function matrix(secret = "offline-matrix-secret", candidatesPerArm = 3) {
  return buildExperimentMatrix(taskBatch, matrixOptions(secret, candidatesPerArm), authority);
}

function evaluationsFor(publicArtifact, privateArtifact, mode = "expand", evaluationTransform) {
  return privateArtifact.payload.privateMapping.map((entry, index) => {
    const optimized = entry.arm === "optimized";
    const hardRegression = mode === "stop" && optimized && entry.taskId === taskFixture.tasks[0].taskId && entry.candidateIndex === 0;
    const optimizedScores = mode === "revise"
      ? { taskCompletion: 3, visualQuality: 3, commercialReadiness: 3, referencePatternMatch: 3, suiteConsistency: 3 }
      : { taskCompletion: 4, visualQuality: 4, commercialReadiness: 4, referencePatternMatch: 4, suiteConsistency: 4 };
    const scores = optimized ? optimizedScores : {
      taskCompletion: 3,
      visualQuality: 3,
      commercialReadiness: 3,
      referencePatternMatch: 3,
      suiteConsistency: 3
    };
    const evaluationInput = {
      candidateId: `candidate_${entry.taskId}_${entry.arm}_${entry.candidateIndex}`,
      publicLabel: entry.publicLabel,
      publicArtifact,
      fidelityFindings: hardRegression ? [{
        code: "incorrect_packaging_text",
        severity: "critical",
        evidenceRef: `evidence://${entry.publicLabel}/critical`,
        failureLocation: `region:${entry.publicLabel}`
      }] : [],
      scores,
      evidenceRefs: [`evidence://${entry.publicLabel}/review`],
      evaluatorId: "blind_evaluator",
      evaluatedAt: `2026-08-05T02:${String(index).padStart(2, "0")}:00.000Z`
    };
    if (evaluationTransform) evaluationTransform(evaluationInput, entry, index);
    return evaluateCandidate(evaluationInput, authority);
  });
}

function ratingsFor(publicArtifact, evaluationArtifacts, privateArtifact, mode = "expand", preferenceForPair) {
  const mapping = new Map(privateArtifact.payload.privateMapping.map((entry) => [entry.publicLabel, entry]));
  const categoryIndexes = new Map();
  const ratings = publicArtifact.payload.pairs.map((pair, index) => {
    const category = mapping.get(pair.leftLabel).category;
    const categoryIndex = categoryIndexes.get(category) || 0;
    categoryIndexes.set(category, categoryIndex + 1);
    const leftOptimized = mapping.get(pair.leftLabel).arm === "optimized";
    const desiredArm = preferenceForPair
      ? preferenceForPair({ pair, index, category, categoryIndex })
      : mode === "revise" && index % 2 === 0 ? "tie" : "optimized";
    const preference = desiredArm === "tie" ? "tie"
      : desiredArm === "optimized" ? (leftOptimized ? "left" : "right")
        : leftOptimized ? "right" : "left";
    return { pairId: pair.pairId, preference };
  });
  return createRatingsArtifact({
    publicArtifact,
    evaluationArtifacts,
    ratings,
    raterId: "rater_1",
    completedAt: "2026-08-05T03:00:00.000Z"
  }, authority);
}

function fixture(mode = "expand", secret, candidatesPerArm = 3, { evaluationTransform, preferenceForPair } = {}) {
  const options = matrixOptions(secret, candidatesPerArm);
  const built = buildExperimentMatrix(taskBatch, options, authority);
  const evaluationArtifacts = evaluationsFor(built.publicArtifact, built.privateArtifact, mode, evaluationTransform);
  const ratingsArtifact = ratingsFor(built.publicArtifact, evaluationArtifacts, built.privateArtifact, mode, preferenceForPair);
  return { ...built, evaluationArtifacts, ratingsArtifact, taskBatchArtifact: taskBatch, matrixOptions: options };
}

const expandFixture = fixture("expand");
const expand = calculateExperimentOutcome(expandFixture, authority);
expectCode(() => calculateExperimentOutcome({ ...expandFixture, taskBatchArtifact: signedThreeFieldFake }, authority), "VISUAL_TASK_INVALID", "Outcome validation must re-run Task 4 semantics for its caller-supplied task batch");
const tamperedOutcomeOptions = copy(expandFixture.matrixOptions);
tamperedOutcomeOptions.taskBatchParents.preparedManifestArtifact.payload.samples[0].normalizedCategory = "home";
expectCode(() => calculateExperimentOutcome({ ...expandFixture, matrixOptions: tamperedOutcomeOptions }, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Outcome validation must re-authenticate caller-supplied Task 4 parents");
expect(expandFixture.publicArtifact.artifactType === "signed-public-matrix-v2" && expandFixture.privateArtifact.artifactType === "signed-private-matrix-v2", "Matrix halves must be signed separately");
expect(expandFixture.publicArtifact.parentDigests[0] === taskBatch.payloadDigest && expandFixture.privateArtifact.parentDigests[0] === taskBatch.payloadDigest, "Task batch payload digest must be the sole matrix parent");
expect(expandFixture.publicArtifact.payload.matrixBindingDigest === expandFixture.privateArtifact.payload.matrixBindingDigest, "Public and private matrix halves must share one binding digest");
expect(Object.keys(expandFixture.ratingsArtifact.payload).sort().join(",") === ["ratings", "raterId", "completedAt", "publicMatrixDigest", "evaluationBatchDigest"].sort().join(","), "Ratings payloads must contain only preferences, rater/time, and exact matrix/evaluation digest bindings");
expectCode(() => createRatingsArtifact({
  publicArtifact: expandFixture.publicArtifact,
  evaluationArtifacts: expandFixture.evaluationArtifacts,
  ratings: expandFixture.ratingsArtifact.payload.ratings,
  raterId: "rater_1",
  completedAt: "2026-08-05T03:00:00.000Z",
  criticalErrorCount: 0
}, authority), "VISUAL_PILOT_RATINGS_INVALID", "Ratings creation must reject self-reported critical metrics");
expect(expand.decision === "expand" && expand.optimizedPreferenceRate === 1, "Signed favorable ratings and complete positive components must expand");
expect(expand.taskCompletionDelta === 1 && Object.keys(expand.componentDeltas).sort().join(",") === [
  "commercialReadiness", "referencePatternMatch", "suiteConsistency", "taskCompletion", "visualQuality"
].sort().join(","), "Outcome must derive every component delta without omissions");
expect(expand.categoryTrends.filter((trend) => trend.direction === "positive").length >= 3, "Expand requires at least three positive categories");
expect(expand.evidenceRefs.length === 36 && expand.failureLocations.length === 0, "Outcome must derive exact evaluation evidence and failure references");

const reviseFixture = fixture("revise", "revise-matrix-secret");
const revise = calculateExperimentOutcome(reviseFixture, authority);
expect(revise.decision === "revise" && revise.optimizedPreferenceRate === 1 && revise.taskCompletionDelta === 0, "Non-positive task completion must revise even with favorable decided pairs");

const asymmetricSuiteFixture = fixture("expand", "asymmetric-suite-secret", 3, {
  evaluationTransform(input, entry) {
    if (entry.taskId === taskFixture.tasks[0].taskId && entry.candidateIndex === 0 && entry.arm === "baseline") {
      input.scores.suiteConsistency = null;
    }
  }
});
const asymmetricSuite = calculateExperimentOutcome(asymmetricSuiteFixture, authority);
expect(asymmetricSuite.componentDeltas.suiteConsistency === null && asymmetricSuite.decision === "revise", "Asymmetric paired suite N/A must derive null and prevent expansion");

const pairedSuiteNaFixture = fixture("expand", "paired-suite-na-secret", 3, {
  evaluationTransform(input, entry) {
    if (entry.taskId === taskFixture.tasks[0].taskId && entry.candidateIndex === 0) input.scores.suiteConsistency = null;
  }
});
const pairedSuiteNa = calculateExperimentOutcome(pairedSuiteNaFixture, authority);
expect(pairedSuiteNa.componentDeltas.suiteConsistency === 17 / 18 && pairedSuiteNa.decision === "expand", "A paired suite N/A/N/A cell must contribute an exact neutral zero delta");

const stopFixture = fixture("stop", "stop-matrix-secret");
const stop = calculateExperimentOutcome(stopFixture, authority);
expect(stop.decision === "stop" && stop.hardRegressionCount > 0 && stop.failureLocations.length === 1, "Any optimized hard-gate regression must stop with its failure reference");

const manualRegressionFixture = fixture("expand", "manual-regression-secret", 3, {
  evaluationTransform(input, entry) {
    if (entry.taskId === taskFixture.tasks[0].taskId && entry.candidateIndex === 0 && entry.arm === "optimized") {
      input.fidelityFindings = [{
        code: "ambiguous_optimized_claim",
        severity: "manual_review",
        evidenceRef: "evidence://manual-regression/optimized",
        failureLocation: "region:manual-regression"
      }];
    }
  }
});
const manualRegression = calculateExperimentOutcome(manualRegressionFixture, authority);

const changedCriticalFixture = fixture("expand", "changed-critical-secret", 3, {
  evaluationTransform(input, entry) {
    if (entry.taskId !== taskFixture.tasks[0].taskId || entry.candidateIndex !== 0) return;
    input.fidelityFindings = [entry.arm === "baseline" ? {
      code: "baseline_critical_a",
      severity: "critical",
      evidenceRef: "evidence://critical/baseline-a",
      failureLocation: "region:baseline-a"
    } : {
      code: "optimized_critical_b",
      severity: "critical",
      evidenceRef: "evidence://critical/optimized-b",
      failureLocation: "region:optimized-b"
    }];
  }
});
const changedCritical = calculateExperimentOutcome(changedCriticalFixture, authority);
expect(manualRegression.decision === "stop" && manualRegression.hardRegressionCount === 1
  && changedCritical.decision === "stop" && changedCritical.hardRegressionCount === 1,
`Manual-review worsening and equal-count changed critical identities must stop: ${manualRegression.decision}/${manualRegression.hardRegressionCount},${changedCritical.decision}/${changedCritical.hardRegressionCount}`);

const nulCollisionFixture = fixture("expand", "nul-collision-secret", 3, {
  evaluationTransform(input, entry) {
    if (entry.taskId !== taskFixture.tasks[0].taskId || entry.candidateIndex !== 0) return;
    input.fidelityFindings = [entry.arm === "baseline" ? {
      code: "a",
      severity: "critical",
      evidenceRef: "b\0c",
      failureLocation: "d"
    } : {
      code: "a\0b",
      severity: "critical",
      evidenceRef: "c",
      failureLocation: "d"
    }];
  }
});
const nulCollision = calculateExperimentOutcome(nulCollisionFixture, authority);
expect(nulCollision.decision === "stop" && nulCollision.hardRegressionCount === 1,
  `NUL-containing critical tuples must retain unambiguous identity: ${nulCollision.decision}/${nulCollision.hardRegressionCount}`);

function categoryPlan(plan) {
  return ({ category, categoryIndex }) => plan[category][categoryIndex];
}

const exactThresholdFixture = fixture("expand", "exact-threshold-secret", 4, {
  preferenceForPair: categoryPlan({
    face: ["optimized", "optimized", "optimized", "optimized", "baseline", "baseline", "tie", "tie"],
    brow: ["optimized", "optimized", "optimized", "optimized"],
    eye: ["optimized", "optimized", "optimized", "baseline"],
    lip: ["optimized", "optimized", "baseline", "baseline"],
    skincare: ["baseline", "baseline", "tie", "tie"]
  })
});
const exactThreshold = calculateExperimentOutcome(exactThresholdFixture, authority);
expect(exactThreshold.optimizedPreferenceRate === 0.65
  && exactThreshold.categoryTrends.filter((trend) => trend.direction === "positive").length === 3
  && exactThreshold.decision === "expand", "Exact 0.65 preference and exactly three positive categories must satisfy expansion thresholds");

const twoCategoryFixture = fixture("expand", "two-category-secret", 3, {
  preferenceForPair: categoryPlan({
    face: Array(6).fill("optimized"),
    brow: Array(3).fill("optimized"),
    eye: Array(3).fill("baseline"),
    lip: Array(3).fill("tie"),
    skincare: Array(3).fill("tie")
  })
});
const twoCategory = calculateExperimentOutcome(twoCategoryFixture, authority);
expect(twoCategory.optimizedPreferenceRate === 0.75
  && twoCategory.categoryTrends.filter((trend) => trend.direction === "positive").length === 2
  && twoCategory.decision === "revise", "Two positive categories must revise even above the preference threshold");

const evaluationCoverageCodes = [
  caughtCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: expandFixture.evaluationArtifacts.slice(1) }, authority)),
  caughtCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: [...expandFixture.evaluationArtifacts, expandFixture.evaluationArtifacts[0]] }, authority)),
  caughtCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: [expandFixture.evaluationArtifacts[0], expandFixture.evaluationArtifacts[0], ...expandFixture.evaluationArtifacts.slice(2)] }, authority))
];
expect(evaluationCoverageCodes.every((code) => code === "VISUAL_PILOT_EVALUATION_INVALID"), `Missing, extra, and duplicate evaluations must fail exact coverage: ${evaluationCoverageCodes.join(",")}`);

const swappedFixture = fixture("expand", "swapped-matrix-secret");
expectCode(() => calculateExperimentOutcome({ ...expandFixture, publicArtifact: swappedFixture.publicArtifact }, authority), "VISUAL_PILOT_BINDING_INVALID", "A signed public matrix from another pair must fail closed");
expectCode(() => calculateExperimentOutcome({ ...expandFixture, privateArtifact: swappedFixture.privateArtifact }, authority), "VISUAL_PILOT_BINDING_INVALID", "A signed private matrix from another pair must fail closed");

function resignedMatrixMutation(mutate) {
  const publicArtifact = copy(expandFixture.publicArtifact);
  const privateArtifact = copy(expandFixture.privateArtifact);
  mutate(publicArtifact.payload, privateArtifact.payload);
  const matrixBindingDigest = contentDigest({
    publicCells: publicArtifact.payload.cells,
    publicPairs: publicArtifact.payload.pairs,
    privateMapping: privateArtifact.payload.privateMapping
  });
  publicArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  privateArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  return {
    publicArtifact: authority.sign({ ...publicArtifact, payload: publicArtifact.payload }),
    privateArtifact: authority.sign({ ...privateArtifact, payload: privateArtifact.payload })
  };
}

const canonicalMutations = [
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    pair.candidateIndex = 99;
    publicPayload.cells.filter((cell) => [pair.leftLabel, pair.rightLabel].includes(cell.publicLabel)).forEach((cell) => { cell.candidateIndex = 99; });
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => { entry.candidateIndex = 99; });
  }),
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    const originalCategory = privatePayload.privateMapping.find((entry) => entry.publicLabel === pair.leftLabel).category;
    const replacementCategory = privatePayload.privateMapping.find((entry) => entry.category !== originalCategory).category;
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => { entry.category = replacementCategory; });
  }),
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => {
      entry.arm = entry.arm === "baseline" ? "optimized" : "baseline";
    });
  }),
  resignedMatrixMutation((publicPayload) => { publicPayload.cells.reverse(); })
];
const canonicalMutationCodes = canonicalMutations.map((mutation) => caughtCode(() => calculateExperimentOutcome({ ...expandFixture, ...mutation }, authority)));
expect(canonicalMutationCodes.every((code) => code === "VISUAL_PILOT_MATRIX_INVALID"), `Candidate-index, category, arm, and public-order mutations must fail canonical matrix validation: ${canonicalMutationCodes.join(",")}`);

const changedPairPublic = copy(expandFixture.publicArtifact);
changedPairPublic.payload.pairs[0].rightLabel = changedPairPublic.payload.pairs[0].leftLabel;
changedPairPublic.payload.matrixBindingDigest = contentDigest({
  publicCells: changedPairPublic.payload.cells,
  publicPairs: changedPairPublic.payload.pairs,
  privateMapping: expandFixture.privateArtifact.payload.privateMapping
});
const resignedChangedPair = authority.sign({ ...changedPairPublic, payload: changedPairPublic.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, publicArtifact: resignedChangedPair }, authority), "VISUAL_PILOT_MATRIX_INVALID", "A changed public pair side must fail exact pair validation");

const duplicatePrivate = copy(expandFixture.privateArtifact);
duplicatePrivate.payload.privateMapping[1].publicLabel = duplicatePrivate.payload.privateMapping[0].publicLabel;
duplicatePrivate.payload.matrixBindingDigest = contentDigest({
  publicCells: expandFixture.publicArtifact.payload.cells,
  publicPairs: expandFixture.publicArtifact.payload.pairs,
  privateMapping: duplicatePrivate.payload.privateMapping
});
const resignedDuplicatePrivate = authority.sign({ ...duplicatePrivate, payload: duplicatePrivate.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, privateArtifact: resignedDuplicatePrivate }, authority), "VISUAL_PILOT_MATRIX_INVALID", "Duplicate private mapping targets must fail bijection validation");

const wrongBinding = copy(expandFixture.publicArtifact);
wrongBinding.payload.matrixBindingDigest = "f".repeat(64);
const resignedWrongBinding = authority.sign({ ...wrongBinding, payload: wrongBinding.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, publicArtifact: resignedWrongBinding }, authority), "VISUAL_PILOT_BINDING_INVALID", "A wrong shared matrix binding digest must fail closed");

const tamperedEvaluations = copy(expandFixture.evaluationArtifacts);
tamperedEvaluations[0].payload.taskCompletion = 0;
expectCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: tamperedEvaluations }, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "A tampered evaluation component must fail its signature");

const selfReportedRating = copy(expandFixture.ratingsArtifact);
selfReportedRating.payload.criticalErrorCount = 0;
const resignedSelfReported = authority.sign({ ...selfReportedRating, payload: selfReportedRating.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, ratingsArtifact: resignedSelfReported }, authority), "VISUAL_PILOT_RATINGS_INVALID", "Ratings must reject self-reported critical metrics");

const unboundEvaluation = copy(expandFixture.evaluationArtifacts[0]);
unboundEvaluation.payload.publicLabel = "unbound_public_label";
const resignedUnbound = authority.sign({ ...unboundEvaluation, payload: unboundEvaluation.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: [resignedUnbound, ...expandFixture.evaluationArtifacts.slice(1)] }, authority), "VISUAL_PILOT_EVALUATION_INVALID", "Unbound evaluation public labels must fail closed");

const wrongEvaluationBinding = copy(expandFixture.evaluationArtifacts[0]);
wrongEvaluationBinding.payload.matrixBindingDigest = "e".repeat(64);
const resignedWrongEvaluationBinding = authority.sign({ ...wrongEvaluationBinding, payload: wrongEvaluationBinding.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, evaluationArtifacts: [resignedWrongEvaluationBinding, ...expandFixture.evaluationArtifacts.slice(1)] }, authority), "VISUAL_PILOT_EVALUATION_INVALID", "Evaluation vectors with the wrong matrix binding digest must fail closed");

const missingPairRating = copy(expandFixture.ratingsArtifact);
missingPairRating.payload.ratings = missingPairRating.payload.ratings.slice(1);
const resignedMissingPair = authority.sign({ ...missingPairRating, payload: missingPairRating.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, ratingsArtifact: resignedMissingPair }, authority), "VISUAL_PILOT_RATINGS_INVALID", "Missing pair ratings must fail exact coverage");

const wrongRatingBinding = copy(expandFixture.ratingsArtifact);
wrongRatingBinding.payload.publicMatrixDigest = swappedFixture.publicArtifact.payloadDigest;
const resignedWrongRatingBinding = authority.sign({ ...wrongRatingBinding, payload: wrongRatingBinding.payload });
expectCode(() => calculateExperimentOutcome({ ...expandFixture, ratingsArtifact: resignedWrongRatingBinding }, authority), "VISUAL_PILOT_RATINGS_INVALID", "Ratings with a swapped public-matrix digest must fail closed");

const runnerPath = path.join(__dirname, "runVisualOntologyPilot.js");
const cliRoot = fs.mkdtempSync(path.join(os.tmpdir(), "visual-pilot-signed-runner-"));
const approvalSecret = "task-4-offline-fixture-secret";
const blindingSecret = "offline-runner-blinding-secret";
const approvalEnv = {
  ...process.env,
  VISUAL_PILOT_APPROVAL_KEY_ID: "task-4-fixture-key",
  VISUAL_PILOT_APPROVAL_SECRET: approvalSecret
};

function writeFixture(name, value) {
  const filePath = path.join(cliRoot, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n", "utf8");
  return filePath;
}

function readFixture(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function spawnRunner(args, env = approvalEnv) {
  return childProcess.spawnSync(process.execPath, [runnerPath, ...args], {
    cwd: path.resolve(__dirname, "../.."),
    env,
    encoding: "utf8"
  });
}

function expectSpawnCode(result, code, message) {
  expect(result.status === 1 && result.stderr.includes(`${code}:`), `${message}: status=${result.status}, stderr=${result.stderr}`);
}

const manifestPath = writeFixture("manifest.json", {
  ...buildRealManifestInput(),
  review: {
    reviewId: "manifest_review_task_4",
    reviewerId: "manifest_reviewer",
    reviewedAt: "2026-08-04T00:00:00.000Z"
  }
});
const placeholderPath = writeFixture("placeholder.json", {});
const commandArguments = [
  ["prepare", "--manifest", manifestPath, "--out", path.join(cliRoot, "missing-key-prepare")],
  ["agreement", "--left", placeholderPath, "--right", placeholderPath, "--approval", placeholderPath, "--out", path.join(cliRoot, "missing-key-agreement.json")],
  ["compile", "--task", placeholderPath, "--out", path.join(cliRoot, "missing-key-compile")],
  ["report", "--public-matrix", placeholderPath, "--private-matrix", placeholderPath, "--ratings", placeholderPath, "--evaluations", placeholderPath, "--out", path.join(cliRoot, "missing-key-report.json")]
];
const noApprovalEnv = { ...process.env };
delete noApprovalEnv.VISUAL_PILOT_APPROVAL_KEY_ID;
delete noApprovalEnv.VISUAL_PILOT_APPROVAL_SECRET;
commandArguments.forEach((args) => expectSpawnCode(spawnRunner(args, noApprovalEnv), "VISUAL_ARTIFACT_KEY_REQUIRED", `${args[0]} must fail closed without the HMAC key`));

const malformedManifest = readFixture(manifestPath);
malformedManifest.review = { reviewerId: "manifest_reviewer", reviewedAt: "2026-08-04T00:00:00.000Z" };
const malformedPrepare = spawnRunner(["prepare", "--manifest", writeFixture("malformed-manifest.json", malformedManifest), "--out", path.join(cliRoot, "malformed-prepare")]);
expectSpawnCode(malformedPrepare, "VISUAL_PREPARED_MANIFEST_REVIEW_INVALID", "Prepare must reject malformed Gate 1 review metadata");

const prepareDir = path.join(cliRoot, "prepared");
const preparedRun = spawnRunner(["prepare", "--manifest", manifestPath, "--out", prepareDir]);
expect(preparedRun.status === 0, `Signed prepare phase must succeed: ${preparedRun.stderr}`);
const preparedOutput = readFixture(path.join(prepareDir, "prepared-manifest.json"));
expect(preparedOutput.preparedManifestArtifact.artifactType === "signed-prepared-manifest-v2"
  && preparedOutput.preparedManifestArtifact.payload.samples.length === 30,
"Prepare must sign the complete 30-image real manifest");
const existingPrepareDir = path.join(cliRoot, "existing-prepare");
fs.mkdirSync(existingPrepareDir, { recursive: true });
fs.writeFileSync(path.join(existingPrepareDir, "prepared-manifest.json"), "prepare-sentinel\n", "utf8");
expectSpawnCode(spawnRunner(["prepare", "--manifest", manifestPath, "--out", existingPrepareDir]),
  "PILOT_OUTPUT_EXISTS", "Prepare must never overwrite an existing prepared manifest");
expect(fs.readFileSync(path.join(existingPrepareDir, "prepared-manifest.json"), "utf8") === "prepare-sentinel\n", "Prepare must preserve an existing output");

function rawAnnotationBatch(artifact, annotatorId) {
  return {
    schemaVersion: artifact.payload.schemaVersion,
    ontologyVersion: artifact.payload.ontologyVersion,
    mode: artifact.payload.mode,
    annotatorId,
    records: copy(artifact.payload.records)
  };
}

const leftPath = writeFixture("left-annotations.json", rawAnnotationBatch(taskFixture.leftAnnotationArtifact, "annotation_fixture_author"));
const rightBatchDraft = rawAnnotationBatch(taskFixture.leftAnnotationArtifact, "annotation_fixture_peer");
rightBatchDraft.records[0].values.find((entry) => entry.fieldId === "D01.F002").value = "PEER BRAND";
const rightPath = writeFixture("right-annotations.json", rightBatchDraft);
const agreementApproval = {
  preparedManifestArtifact: preparedOutput.preparedManifestArtifact,
  leftReview: { reviewerId: "annotation_reviewer", signedAt: "2026-08-04T02:00:00.000Z" },
  rightReview: { reviewerId: "annotation_peer_reviewer", signedAt: "2026-08-04T02:05:00.000Z" },
  agreementReview: { reviewerId: "gate_2_reviewer", signedAt: "2026-08-04T02:10:00.000Z" },
  adjudication: {
    status: "approved",
    resolutions: [{ sampleId: "real_sample_001", fieldId: "D01.F002", selection: "left" }]
  }
};
const approvalPath = writeFixture("agreement-approval.json", agreementApproval);
const agreementPath = path.join(cliRoot, "agreement.json");
const agreementRun = spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", approvalPath, "--out", agreementPath]);
expect(agreementRun.status === 0, `Signed agreement phase must succeed: ${agreementRun.stderr}`);
const agreementOutput = readFixture(agreementPath);
const agreementArtifactsPath = path.join(cliRoot, "agreement-artifacts.json");
const agreementCustody = readFixture(agreementArtifactsPath);
expect(agreementOutput.artifacts.leftAnnotation.artifactType === "visual-annotation-batch-v2"
  && !Object.hasOwn(agreementOutput.artifacts.leftAnnotation, "payloadDigest")
  && agreementCustody.leftAnnotationArtifact.payloadDigest === taskFixture.leftAnnotationArtifact.payloadDigest,
"Public agreement metadata must identify the signed source type without publishing its raw-derived digest");
expect(agreementCustody.agreementArtifact.artifactType === "signed-annotation-agreement-v2"
  && agreementCustody.agreementArtifact.parentDigests.length === 2,
"Agreement must sign the Gate 2 result over both annotation artifacts");
expect(agreementCustody.resolvedAnnotationArtifact.artifactType === "signed-resolved-annotation-batch-v2"
  && agreementCustody.resolvedAnnotationArtifact.parentDigests.includes(agreementCustody.agreementArtifact.payloadDigest),
"Agreement must sign one canonical resolved annotation artifact over both batches and Gate 2 proof");
const publicAgreementJson = JSON.stringify(agreementOutput);
expect(!/["']?(records|openDescription|evidenceRegions|note|adjudication|resolutions)["']?\s*:/.test(publicAgreementJson)
  && !publicAgreementJson.includes("PEER BRAND") && !publicAgreementJson.includes("left visible")
  && ![agreementCustody.leftAnnotationArtifact, agreementCustody.rightAnnotationArtifact, agreementCustody.agreementArtifact, agreementCustody.resolvedAnnotationArtifact]
    .some((artifact) => publicAgreementJson.includes(artifact.payloadDigest))
  && agreementOutput.gate2Summary.sampleCount === 30 && agreementOutput.gate2Summary.disagreementCount === 1,
"Public agreement output must contain only public-safe Gate 2 counts, rates, and artifact metadata");
expect(JSON.stringify(agreementCustody).includes("PEER BRAND") && agreementCustody.leftAnnotationArtifact && agreementCustody.rightAnnotationArtifact,
  "Restricted agreement custody must retain full signed sources, resolutions, and resolved output");
expectCode(() => pilotRunner.compileTaskBatch({
  taskBatchArtifact: taskFixture.taskBatchArtifact,
  taskBatchParents: agreementOutput,
  matrixOptions: { candidatesPerArm: 3, secret: "public-only-secret", reviewerId: "public_only_reviewer", signedAt: "2026-08-05T00:00:00.000Z" }
}, authority), "VISUAL_PILOT_RESOLVED_ANNOTATION_REQUIRED", "Public agreement output alone must not authorize Task 4 compilation");
const existingAgreementPath = path.join(cliRoot, "existing-agreement.json");
fs.writeFileSync(existingAgreementPath, "agreement-sentinel\n", "utf8");
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", approvalPath, "--out", existingAgreementPath]),
  "PILOT_OUTPUT_EXISTS", "Agreement must never overwrite an existing signed Gate 2 output");
expect(fs.readFileSync(existingAgreementPath, "utf8") === "agreement-sentinel\n", "Agreement must preserve an existing output");
const custodyCollisionPath = path.join(cliRoot, "custody-collision-agreement-artifacts.json");
const custodyCollisionPublic = path.join(cliRoot, "custody-collision-agreement.json");
fs.writeFileSync(custodyCollisionPath, "agreement-custody-sentinel\n", "utf8");
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", approvalPath, "--out", custodyCollisionPublic]),
  "PILOT_OUTPUT_EXISTS", "Agreement must preflight restricted custody before publishing public output");
expect(!fs.existsSync(custodyCollisionPublic) && fs.readFileSync(custodyCollisionPath, "utf8") === "agreement-custody-sentinel\n",
  "Agreement custody collision must preserve the sentinel and publish no public partial");
const partialAgreementPath = path.join(cliRoot, "partial-agreement.json");
let partialStdout = "";
let partialStderr = "";
const partialStatus = pilotRunner.main(["agreement", "--left", leftPath, "--right", rightPath, "--approval", approvalPath, "--out", partialAgreementPath], {
  stdout: { write: (value) => { partialStdout += value; } },
  stderr: { write: (value) => { partialStderr += value; } }
}, {
  authority,
  onWriteStage(stage, state) {
    if (stage === "pre-rename" && state.targetPath.endsWith("partial-agreement-artifacts.json")) throw new Error("injected agreement custody failure");
  }
});
expect(partialStatus === 1 && !partialStdout && partialStderr.includes("PILOT_OPERATION_FAILED")
  && !fs.existsSync(partialAgreementPath) && !fs.existsSync(path.join(cliRoot, "partial-agreement-artifacts.json")),
"Agreement publication failure must roll back the public member and restricted temporary member");

const malformedApproval = copy(agreementApproval);
malformedApproval.agreementReview = { reviewerId: "gate_2_reviewer" };
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", writeFixture("malformed-approval.json", malformedApproval), "--out", path.join(cliRoot, "malformed-agreement.json")]),
  "VISUAL_AGREEMENT_REVIEW_INVALID", "Agreement must reject malformed Gate 2 review metadata");
const incompleteAdjudication = copy(agreementApproval);
incompleteAdjudication.adjudication.resolutions = [];
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", writeFixture("incomplete-adjudication.json", incompleteAdjudication), "--out", path.join(cliRoot, "incomplete-adjudication-output.json")]),
  "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Agreement must reject an incomplete disagreement resolution set");
const duplicateAdjudication = copy(agreementApproval);
duplicateAdjudication.adjudication.resolutions.push(copy(duplicateAdjudication.adjudication.resolutions[0]));
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", writeFixture("duplicate-adjudication.json", duplicateAdjudication), "--out", path.join(cliRoot, "duplicate-adjudication-output.json")]),
  "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Agreement must reject duplicate disagreement resolutions");
const invalidAdjudication = copy(agreementApproval);
invalidAdjudication.adjudication.resolutions[0].selection = "unresolved_free_text";
expectSpawnCode(spawnRunner(["agreement", "--left", leftPath, "--right", rightPath, "--approval", writeFixture("invalid-adjudication.json", invalidAdjudication), "--out", path.join(cliRoot, "invalid-adjudication-output.json")]),
  "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Agreement must reject non-canonical free-form resolutions");

const runnerParents = {
  ...taskFixture.taskBatchParents,
  preparedManifestArtifact: preparedOutput.preparedManifestArtifact,
  annotationBatchArtifact: agreementCustody.resolvedAnnotationArtifact,
  annotationSourceArtifacts: [agreementCustody.leftAnnotationArtifact, agreementCustody.rightAnnotationArtifact],
  annotationAgreementArtifact: agreementCustody.agreementArtifact
};
const runnerTasks = copy(taskFixture.tasks);
runnerTasks.forEach((task) => {
  task.baselineInput.registry = copy(taskFixture.factRegistry);
  task.annotationBatchDigest = agreementCustody.resolvedAnnotationArtifact.payloadDigest;
});
const runnerTaskBatch = createTaskBatchArtifact({ platform: "TEMU", tasks: runnerTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, runnerParents, authority);

const compileInput = {
  taskBatchArtifact: runnerTaskBatch,
  taskBatchParents: runnerParents,
  matrixOptions: {
    candidatesPerArm: 3,
    secret: blindingSecret,
    reviewerId: "matrix_reviewer",
    signedAt: "2026-08-05T01:00:00.000Z"
  }
};
const taskPath = writeFixture("task-batch.json", compileInput);
function resignedRunnerTaskBatch(mutate) {
  const payload = copy(runnerTaskBatch.payload);
  mutate(payload.tasks[0]);
  return authority.sign({ ...runnerTaskBatch, payload });
}
const suppliedBaselinePackInput = copy(compileInput);
suppliedBaselinePackInput.taskBatchArtifact = resignedRunnerTaskBatch((task) => {
  task.baselineInput.constraints.visualConstraintPack = { artifact: "caller_supplied" };
});
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("supplied-baseline-pack-task.json", suppliedBaselinePackInput), "--out", path.join(cliRoot, "supplied-baseline-pack-compile")]),
  "VISUAL_TASK_PACK_SUPPLIED", "Compile must reject a signed task batch carrying a caller-supplied baseline pack");
const suppliedOptimizedPackInput = copy(compileInput);
suppliedOptimizedPackInput.taskBatchArtifact = resignedRunnerTaskBatch((task) => {
  task.optimizedRequest.visualConstraintPack = { artifact: "caller_supplied" };
});
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("supplied-optimized-pack-task.json", suppliedOptimizedPackInput), "--out", path.join(cliRoot, "supplied-optimized-pack-compile")]),
  "VISUAL_TASK_PACK_SUPPLIED", "Compile must reject a signed task batch carrying a caller-supplied optimized-request pack");
const missingAgreementInput = copy(compileInput);
delete missingAgreementInput.taskBatchParents.annotationAgreementArtifact;
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("missing-agreement-task.json", missingAgreementInput), "--out", path.join(cliRoot, "missing-agreement-compile")]),
  "VISUAL_TASK_PARENT_INVALID", "Compile must reject a resolved annotation without its Gate 2 agreement parent");
const wrongAgreementInput = copy(compileInput);
wrongAgreementInput.taskBatchParents.annotationAgreementArtifact.signature = "1".repeat(64);
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("wrong-agreement-task.json", wrongAgreementInput), "--out", path.join(cliRoot, "wrong-agreement-compile")]),
  "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Compile must reject a wrong Gate 2 agreement signature");
const alteredSourceInput = copy(compileInput);
alteredSourceInput.taskBatchParents.annotationSourceArtifacts[1].payload.records[0].openDescription = "altered source after Gate 2";
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("altered-source-task.json", alteredSourceInput), "--out", path.join(cliRoot, "altered-source-compile")]),
  "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Compile must reject an altered Gate 2 source annotation batch");
const unresolvedProofInput = copy(compileInput);
unresolvedProofInput.taskBatchParents.annotationBatchArtifact = agreementCustody.leftAnnotationArtifact;
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("proof-without-resolution-task.json", unresolvedProofInput), "--out", path.join(cliRoot, "proof-without-resolution-compile")]),
  "VISUAL_PILOT_RESOLVED_ANNOTATION_REQUIRED", "Gate 2 proof without the resolved annotation artifact must not authorize compilation");
const wrongKeyRun = spawnRunner(["compile", "--task", taskPath, "--out", path.join(cliRoot, "wrong-key-compile")], {
  ...approvalEnv,
  VISUAL_PILOT_APPROVAL_KEY_ID: "wrong-key-id"
});
expectSpawnCode(wrongKeyRun, "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Compile must reject artifacts signed by another key id");
const badSignatureInput = copy(compileInput);
badSignatureInput.taskBatchArtifact.signature = "0".repeat(64);
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("bad-signature-task.json", badSignatureInput), "--out", path.join(cliRoot, "bad-signature-compile")]),
  "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Compile must reject a bad task signature");
const legacyInput = copy(compileInput);
legacyInput.taskBatchArtifact = copy(taskFixture.taskBatchArtifact.payload);
expectSpawnCode(spawnRunner(["compile", "--task", writeFixture("legacy-task.json", legacyInput), "--out", path.join(cliRoot, "legacy-compile")]),
  "VISUAL_ARTIFACT_SCHEMA_INVALID", "Compile must reject unsigned legacy task JSON");

const collisionDir = path.join(cliRoot, "private-matrix-collision");
fs.mkdirSync(collisionDir, { recursive: true });
const collisionSentinel = path.join(collisionDir, "private-matrix.json");
fs.writeFileSync(collisionSentinel, "restricted-custody-sentinel\n", "utf8");
const collisionRun = spawnRunner(["compile", "--task", taskPath, "--out", collisionDir]);
expectSpawnCode(collisionRun, "PILOT_OUTPUT_EXISTS", "Compile must preflight a private-matrix collision before publishing any output");
expect(fs.readFileSync(collisionSentinel, "utf8") === "restricted-custody-sentinel\n"
  && !fs.existsSync(path.join(collisionDir, "public-matrix.json"))
  && !fs.existsSync(path.join(collisionDir, "compiled-constraints.json")),
"A compile publication failure must retain the existing custody file and leave no partial output set");

const compileDir = path.join(cliRoot, "compiled");
const compileRun = spawnRunner(["compile", "--task", taskPath, "--out", compileDir]);
expect(compileRun.status === 0, `Signed compile phase must succeed: ${compileRun.stderr}`);
const compiledOutput = readFixture(path.join(compileDir, "compiled-constraints.json"));
const publicArtifact = readFixture(path.join(compileDir, "public-matrix.json"));
const privateCustody = readFixture(path.join(compileDir, "private-matrix.json"));
expect(compiledOutput.tasks.length === 6 && compiledOutput.tasks.every((task) => (
  task.packArtifact.artifactType === "signed-visual-constraint-pack-v2"
  && task.baseline.executionPackage.versions.compilerVersion === "prompt-compiler-v5"
  && task.optimized.executionPackage.versions.compilerVersion === "prompt-compiler-v5"
  && task.baseline.executionPackage.versions.creativeSchemaVersion === "creative-ir-v3"
  && task.optimized.executionPackage.versions.creativeSchemaVersion === "creative-ir-v3"
  && task.baseline.fingerprint !== task.optimized.fingerprint
)), "Compile must emit six production-compiled baseline/optimized pairs with signed packs and actual versions");
expect(publicArtifact.artifactType === "signed-blind-review-matrix-v2"
  && privateCustody.publicArtifact.artifactType === "signed-public-matrix-v2"
  && privateCustody.privateArtifact.artifactType === "signed-private-matrix-v2"
  && privateCustody.taskBatchArtifact.payloadDigest === runnerTaskBatch.payloadDigest,
"Compile must publish a blind-only review matrix and restrict both bound Task 5 matrices with their revalidation context");

const mappingByLabel = new Map(privateCustody.privateArtifact.payload.privateMapping.map((entry) => [entry.publicLabel, entry]));
const evaluationsDraft = {
  evaluations: publicArtifact.payload.cells.map((cell, index) => {
    const mapping = mappingByLabel.get(cell.publicLabel);
    const score = mapping.arm === "optimized" ? 4 : 3;
    return {
      candidateId: `runner_candidate_${cell.publicLabel}`,
      publicLabel: cell.publicLabel,
      fidelityFindings: [],
      scores: { taskCompletion: score, visualQuality: score, commercialReadiness: score, referencePatternMatch: score, suiteConsistency: score },
      evidenceRefs: [`evidence://${cell.publicLabel}/review`],
      evaluatorId: "runner_blind_evaluator",
      evaluatedAt: `2026-08-05T02:${String(index).padStart(2, "0")}:00.000Z`
    };
  })
};
const ratingsDraft = {
  ratings: publicArtifact.payload.pairs.map((pair) => ({
    pairId: pair.pairId,
    preference: mappingByLabel.get(pair.leftLabel).arm === "optimized" ? "left" : "right"
  })),
  raterId: "runner_blind_rater",
  completedAt: "2026-08-05T03:00:00.000Z"
};
const evaluationsPath = writeFixture("evaluation-drafts.json", evaluationsDraft);
const ratingsPath = writeFixture("ratings-draft.json", ratingsDraft);
const selfBoundEvaluations = copy(evaluationsDraft);
selfBoundEvaluations.evaluations[0].publicArtifact = publicArtifact;
expectSpawnCode(spawnRunner([
  "report",
  "--public-matrix", path.join(compileDir, "public-matrix.json"),
  "--private-matrix", path.join(compileDir, "private-matrix.json"),
  "--ratings", ratingsPath,
  "--evaluations", writeFixture("self-bound-evaluation-drafts.json", selfBoundEvaluations),
  "--out", path.join(cliRoot, "self-bound-report.json")
]), "VISUAL_EVALUATION_INPUT_INVALID", "Raw evaluator drafts must not supply or replace the signed public matrix binding");
const reportCollisionPath = path.join(cliRoot, "report-collision.json");
const reportCustodyCollisionPath = path.join(cliRoot, "report-collision-artifacts.json");
fs.writeFileSync(reportCustodyCollisionPath, "report-custody-sentinel\n", "utf8");
expectSpawnCode(spawnRunner([
  "report",
  "--public-matrix", path.join(compileDir, "public-matrix.json"),
  "--private-matrix", path.join(compileDir, "private-matrix.json"),
  "--ratings", ratingsPath,
  "--evaluations", evaluationsPath,
  "--out", reportCollisionPath
]), "PILOT_OUTPUT_EXISTS", "Report must preflight restricted artifact custody before publishing the public report");
expect(!fs.existsSync(reportCollisionPath) && fs.readFileSync(reportCustodyCollisionPath, "utf8") === "report-custody-sentinel\n",
  "A report custody collision must preserve the existing file and leave no partial public report");
const reportPath = path.join(cliRoot, "report.json");
const reportRun = spawnRunner([
  "report",
  "--public-matrix", path.join(compileDir, "public-matrix.json"),
  "--private-matrix", path.join(compileDir, "private-matrix.json"),
  "--ratings", ratingsPath,
  "--evaluations", evaluationsPath,
  "--out", reportPath
]);
expect(reportRun.status === 0, `Bound signed report phase must succeed: ${reportRun.stderr}`);
const reportOutput = readFixture(reportPath);
const reportArtifactsPath = path.join(path.dirname(reportPath), `${path.basename(reportPath, path.extname(reportPath))}-artifacts.json`);
expect(fs.existsSync(reportArtifactsPath), "Report must persist signed evaluator/rating artifacts in separate restricted custody");
const reportArtifactCustody = readFixture(reportArtifactsPath);
expect(reportArtifactCustody.evaluationArtifacts.length === 36
  && reportArtifactCustody.ratingsArtifact.artifactType === "signed-visual-pilot-ratings-v2",
"Restricted report custody must retain all signed drafts without publishing them in the public report");
expect(reportOutput.outcome.decision === "expand"
  && Object.keys(reportOutput.outcome.componentDeltas).length === 5
  && reportOutput.outcome.categoryTrends.length >= 3,
"Report must sign all drafts and emit the complete bound outcome");
expect(reportOutput.inputArtifactDigests.blindReviewMatrix === publicArtifact.payloadDigest
  && reportOutput.inputArtifactDigests.taskBatch === runnerTaskBatch.payloadDigest
  && !Object.hasOwn(reportOutput.inputArtifactDigests, "publicMatrix")
  && !Object.hasOwn(reportOutput.inputArtifactDigests, "privateMatrix"),
"Public report must identify only public-safe chain inputs without committing to either restricted Task 5 matrix");

function reconstructPublishedArms(publicReport) {
  const reconstructed = new Map();
  function visit(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.publicLabel === "string" && ["baseline", "optimized"].includes(value.arm)) {
      reconstructed.set(value.publicLabel, value.arm);
    }
    Object.values(value).forEach(visit);
  }
  visit(publicReport);
  return reconstructed;
}

expect(reconstructPublishedArms(reportOutput).size === 0
  && !Object.hasOwn(reportOutput, "evaluationArtifacts")
  && !Object.hasOwn(reportOutput, "ratingsArtifact"),
"Public report semantics must not expose or make the blinded public-label to arm mapping reconstructible");

function evaluatorHypothesisDigest(cell, matrixBindingDigest, score) {
  return contentDigest({
    candidateId: `runner_candidate_${cell.publicLabel}`,
    publicLabel: cell.publicLabel,
    matrixBindingDigest,
    taskCompletion: score,
    visualQuality: score,
    commercialReadiness: score,
    referencePatternMatch: score,
    suiteConsistency: score,
    fidelityGate: "passed",
    criticalFindings: [],
    failureLocations: [],
    evidenceRefs: [`evidence://${cell.publicLabel}/review`],
    evaluatorId: "runner_blind_evaluator"
  });
}

function recoverArmsFromPublicDigestOracle(publicReport, publicMatrixArtifact) {
  const commitments = publicReport.inputArtifactDigests?.evaluations
    || publicReport.signedArtifactDigests?.evaluations
    || [];
  const recovered = new Map();
  publicMatrixArtifact.payload.cells.forEach((cell, index) => {
    const commitment = commitments[index];
    if (commitment === evaluatorHypothesisDigest(cell, publicMatrixArtifact.payload.matrixBindingDigest, 3)) recovered.set(cell.publicLabel, "baseline");
    if (commitment === evaluatorHypothesisDigest(cell, publicMatrixArtifact.payload.matrixBindingDigest, 4)) recovered.set(cell.publicLabel, "optimized");
  });
  return recovered;
}

expect(recoverArmsFromPublicDigestOracle(reportOutput, publicArtifact).size === 0
  && !Array.isArray(reportOutput.inputArtifactDigests.evaluations)
  && !Array.isArray(reportOutput.signedArtifactDigests?.evaluations)
  && !Object.hasOwn(publicArtifact.payload, "matrixBindingDigest")
  && !Object.hasOwn(compiledOutput, "publicMatrixDigest")
  && !Object.hasOwn(compiledOutput, "privateMatrixDigest")
  && reportOutput.signedArtifactSummary.evaluationCount === 36
  && reportOutput.signedArtifactSummary.evaluationBatchDigest === reportArtifactCustody.ratingsArtifact.payload.evaluationBatchDigest,
"Public report must expose no ordered per-evaluation commitment usable as a baseline/optimized digest oracle");

function fileSha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function recursivePublicStrings(value, found = []) {
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) value.forEach((entry) => recursivePublicStrings(entry, found));
  else if (value && typeof value === "object") Object.values(value).forEach((entry) => recursivePublicStrings(entry, found));
  return found;
}

function modelRawFileHashOracle(publicSurfaces, restrictedFiles, publicPairs, publicCells) {
  const publicStrings = recursivePublicStrings(publicSurfaces);
  const publicHashes = new Set(publicStrings.filter((value) => /^[a-f0-9]{64}$/.test(value)));
  const publicPaths = new Set(publicStrings.map((value) => path.resolve(value)));
  const leaked = restrictedFiles.filter((filePath) => publicHashes.has(fileSha256(filePath)) || publicPaths.has(path.resolve(filePath)));
  const evaluationDraftLeaked = leaked.some((filePath) => path.resolve(filePath) === path.resolve(evaluationsPath));
  const hypothesisCount = 2 ** publicPairs.length;
  return {
    leaked,
    hypothesisCount,
    recovered: evaluationDraftLeaked && hypothesisCount === 262144 ? publicCells.length : 0
  };
}

const rawFileOracle = modelRawFileHashOracle(
  { compiledOutput, publicArtifact, reportOutput },
  [taskPath, path.join(compileDir, "private-matrix.json"), ratingsPath, evaluationsPath, reportArtifactsPath],
  publicArtifact.payload.pairs,
  publicArtifact.payload.cells
);
expect(rawFileOracle.leaked.length === 0 && rawFileOracle.hypothesisCount === 262144 && rawFileOracle.recovered === 0,
  `Recursive public metadata must not expose a restricted-file hash/path oracle: leaked=${rawFileOracle.leaked.join(",")}, recovered=${rawFileOracle.recovered}/36`);

const publicOutputs = [
  preparedRun.stdout, preparedRun.stderr,
  agreementRun.stdout, agreementRun.stderr,
  compileRun.stdout, compileRun.stderr,
  reportRun.stdout, reportRun.stderr,
  JSON.stringify(preparedOutput),
  JSON.stringify(agreementOutput),
  JSON.stringify(compiledOutput),
  JSON.stringify(publicArtifact),
  JSON.stringify(reportOutput)
].join("\n");
expect(!publicOutputs.includes(approvalSecret) && !publicOutputs.includes(blindingSecret)
  && !publicOutputs.includes("privateMapping") && !publicOutputs.includes("VISUAL_PILOT_APPROVAL_SECRET"),
"Public outputs and logs must not disclose authority secrets, blinding secrets, environment names, or the private mapping");

console.log(JSON.stringify({
  ok: true,
  cells: expandFixture.publicArtifact.payload.cells.length,
  pairs: expandFixture.publicArtifact.payload.pairs.length,
  evaluationBatchDigest: expandFixture.ratingsArtifact.payload.evaluationBatchDigest,
  decisions: { expand: expand.decision, revise: revise.decision, stop: stop.decision },
  runner: {
    samples: preparedOutput.preparedManifestArtifact.payload.samples.length,
    tasks: compiledOutput.tasks.length,
    evaluations: reportOutput.signedArtifactSummary.evaluationCount,
    versions: {
      ...compiledOutput.versions,
      executionPackage: compiledOutput.tasks[0].baseline.executionPackage.versions
    },
    chain: {
      preparedManifest: preparedOutput.preparedManifestArtifact.payloadDigest,
      fabeApprovals: runnerParents.fabeApprovalArtifacts.map((artifact) => artifact.payloadDigest),
      annotationBatches: [agreementCustody.leftAnnotationArtifact.payloadDigest, agreementCustody.rightAnnotationArtifact.payloadDigest],
      agreement: agreementCustody.agreementArtifact.payloadDigest,
      patternSelections: runnerParents.patternSelectionArtifacts.map((artifact) => artifact.payloadDigest),
      taskBatch: runnerTaskBatch.payloadDigest,
      constraintPacks: compiledOutput.tasks.map((task) => task.packArtifact.payloadDigest),
      evaluationBatch: reportOutput.signedArtifactSummary.evaluationBatchDigest
    },
    publicMatrixDigest: publicArtifact.payloadDigest,
    privateMatrixDigest: privateCustody.privateArtifact.payloadDigest,
    ratingsDigest: reportArtifactCustody.ratingsArtifact.payloadDigest,
    decision: reportOutput.outcome.decision,
    secretScan: "clean"
  }
}, null, 2));
