const { contentDigest } = require("../visualOntology/artifactSchema");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const {
  buildExperimentMatrix,
  calculateExperimentOutcome,
  createRatingsArtifact
} = require("../visualOntology/pilotExperiment");

function expect(condition, message) { if (!condition) throw new Error(message); }
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function expectCode(action, code, message) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
}

const authority = createHmacArtifactAuthority({
  keyId: "experiment-test-key",
  secret: "experiment-test-secret-0123456789abcdef"
});
const TASK_PARENT = "c".repeat(64);
const matrixReview = { reviewerId: "matrix_reviewer", signedAt: "2026-08-05T01:00:00.000Z" };

function taskBatchArtifact() {
  const categories = ["cosmetics", "home", "electronics", "cosmetics", "home", "electronics"];
  const tasks = categories.map((category, index) => ({
    taskId: `task_${index + 1}`,
    category,
    slotId: "hero",
    sampleId: `sample_${index + 1}`,
    preparedManifestDigest: "1".repeat(64),
    fabeApprovalDigests: ["2".repeat(64)],
    annotationBatchDigest: "3".repeat(64),
    patternSelectionDigest: "4".repeat(64),
    baselineInput: { constraints: { platform: "TEMU", category }, skill: { slotId: "hero" }, creativeIr: null },
    optimizedRequest: { category, slotId: "hero" }
  }));
  return authority.sign({
    artifactType: "signed-task-batch-v2",
    payloadSchemaVersion: "visual-pilot-task-batch-v2",
    payload: { platform: "TEMU", tasks },
    parentDigests: [TASK_PARENT],
    reviewerId: "task_reviewer",
    signedAt: "2026-08-05T00:30:00.000Z"
  });
}

const taskBatch = taskBatchArtifact();

function matrix(secret = "offline-matrix-secret") {
  return buildExperimentMatrix(taskBatch, {
    candidatesPerArm: 3,
    secret,
    ...matrixReview
  }, authority);
}

function evaluationsFor(publicArtifact, privateArtifact, mode = "expand") {
  return privateArtifact.payload.privateMapping.map((entry, index) => {
    const optimized = entry.arm === "optimized";
    const hardRegression = mode === "stop" && optimized && entry.taskId === "task_1" && entry.candidateIndex === 0;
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
    return evaluateCandidate({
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
    }, authority);
  });
}

function ratingsFor(publicArtifact, evaluationArtifacts, privateArtifact, mode = "expand") {
  const mapping = new Map(privateArtifact.payload.privateMapping.map((entry) => [entry.publicLabel, entry]));
  const ratings = publicArtifact.payload.pairs.map((pair, index) => {
    if (mode === "revise" && index % 2 === 0) return { pairId: pair.pairId, preference: "tie" };
    const leftOptimized = mapping.get(pair.leftLabel).arm === "optimized";
    return { pairId: pair.pairId, preference: leftOptimized ? "left" : "right" };
  });
  return createRatingsArtifact({
    publicArtifact,
    evaluationArtifacts,
    ratings,
    raterId: "rater_1",
    completedAt: "2026-08-05T03:00:00.000Z"
  }, authority);
}

function fixture(mode = "expand", secret) {
  const built = matrix(secret);
  const evaluationArtifacts = evaluationsFor(built.publicArtifact, built.privateArtifact, mode);
  const ratingsArtifact = ratingsFor(built.publicArtifact, evaluationArtifacts, built.privateArtifact, mode);
  return { ...built, evaluationArtifacts, ratingsArtifact };
}

const expandFixture = fixture("expand");
const expand = calculateExperimentOutcome(expandFixture, authority);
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
expect(expand.categoryTrends.filter((trend) => trend.direction === "positive").length === 3, "Expand requires at least three positive categories");
expect(expand.evidenceRefs.length === 36 && expand.failureLocations.length === 0, "Outcome must derive exact evaluation evidence and failure references");

const reviseFixture = fixture("revise", "revise-matrix-secret");
const revise = calculateExperimentOutcome(reviseFixture, authority);
expect(revise.decision === "revise" && revise.optimizedPreferenceRate === 1 && revise.taskCompletionDelta === 0, "Non-positive task completion must revise even with favorable decided pairs");

const stopFixture = fixture("stop", "stop-matrix-secret");
const stop = calculateExperimentOutcome(stopFixture, authority);
expect(stop.decision === "stop" && stop.hardRegressionCount > 0 && stop.failureLocations.length === 1, "Any optimized hard-gate regression must stop with its failure reference");

const swappedFixture = fixture("expand", "swapped-matrix-secret");
expectCode(() => calculateExperimentOutcome({ ...expandFixture, publicArtifact: swappedFixture.publicArtifact }, authority), "VISUAL_PILOT_BINDING_INVALID", "A signed public matrix from another pair must fail closed");
expectCode(() => calculateExperimentOutcome({ ...expandFixture, privateArtifact: swappedFixture.privateArtifact }, authority), "VISUAL_PILOT_BINDING_INVALID", "A signed private matrix from another pair must fail closed");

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

console.log(JSON.stringify({
  ok: true,
  cells: expandFixture.publicArtifact.payload.cells.length,
  pairs: expandFixture.publicArtifact.payload.pairs.length,
  evaluationBatchDigest: expandFixture.ratingsArtifact.payload.evaluationBatchDigest,
  decisions: { expand: expand.decision, revise: revise.decision, stop: stop.decision }
}, null, 2));
