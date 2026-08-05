const { contentDigest } = require("../visualOntology/artifactSchema");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const {
  buildExperimentMatrix,
  calculateExperimentOutcome,
  createRatingsArtifact
} = require("../visualOntology/pilotExperiment");
const { createVisualConstraintFixture } = require("./fixtures/promptVisualConstraintInput");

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
    cosmetics: ["optimized", "optimized", "optimized", "optimized", "baseline", "baseline", "tie", "tie"],
    home: ["optimized", "optimized", "optimized", "optimized", "baseline", "baseline", "tie", "tie"],
    electronics: ["optimized", "optimized", "optimized", "baseline"],
    apparel: ["optimized", "optimized", "baseline", "baseline"]
  })
});
const exactThreshold = calculateExperimentOutcome(exactThresholdFixture, authority);
expect(exactThreshold.optimizedPreferenceRate === 0.65
  && exactThreshold.categoryTrends.filter((trend) => trend.direction === "positive").length === 3
  && exactThreshold.decision === "expand", "Exact 0.65 preference and exactly three positive categories must satisfy expansion thresholds");

const twoCategoryFixture = fixture("expand", "two-category-secret", 3, {
  preferenceForPair: categoryPlan({
    cosmetics: Array(6).fill("optimized"),
    home: Array(6).fill("optimized"),
    electronics: Array(3).fill("baseline"),
    apparel: Array(3).fill("tie")
  })
});
const twoCategory = calculateExperimentOutcome(twoCategoryFixture, authority);
expect(twoCategory.optimizedPreferenceRate === 0.8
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

console.log(JSON.stringify({
  ok: true,
  cells: expandFixture.publicArtifact.payload.cells.length,
  pairs: expandFixture.publicArtifact.payload.pairs.length,
  evaluationBatchDigest: expandFixture.ratingsArtifact.payload.evaluationBatchDigest,
  decisions: { expand: expand.decision, revise: revise.decision, stop: stop.decision }
}, null, 2));
