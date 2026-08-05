const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { evaluateCandidate, validateEvaluationArtifact } = require("../visualOntology/pilotEvaluator");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectCode(action, code, message) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
}

const authority = createHmacArtifactAuthority({
  keyId: "evaluation-test-key",
  secret: "evaluation-test-secret-0123456789abcdef"
});
const matrixBindingDigest = "a".repeat(64);
const publicArtifact = authority.sign({
  artifactType: "signed-public-matrix-v2",
  payloadSchemaVersion: "visual-pilot-matrix-v2",
  payload: {
    matrixBindingDigest,
    cells: [{ publicLabel: "public_a", taskId: "task_1", candidateIndex: 0 }],
    pairs: []
  },
  parentDigests: ["b".repeat(64)],
  reviewerId: "matrix_reviewer",
  signedAt: "2026-08-05T00:00:00.000Z"
});

function candidate({ findings = [], suiteConsistency = null, publicLabel = "public_a" } = {}) {
  return {
    candidateId: "candidate_a",
    publicLabel,
    publicArtifact,
    fidelityFindings: findings,
    scores: {
      taskCompletion: 5,
      visualQuality: 4,
      commercialReadiness: 4,
      referencePatternMatch: 3,
      suiteConsistency
    },
    evidenceRefs: ["evidence://candidate_a/visual-review"],
    evaluatorId: "evaluator_1",
    evaluatedAt: "2026-08-05T00:10:00.000Z"
  };
}

const failed = evaluateCandidate(candidate({
  findings: [{ code: "incorrect_packaging_text", severity: "critical", evidenceRef: "evidence://candidate_a/region_1", failureLocation: "region_1" }]
}), authority);
const failedPayload = validateEvaluationArtifact(failed, publicArtifact, authority);
expect(failed.artifactType === "signed-evaluation-vector-v2", "Evaluation vectors must be signed v2 artifacts");
expect(failed.parentDigests.length === 1 && failed.parentDigests[0] === publicArtifact.payloadDigest, "Evaluation signatures must bind the public matrix digest");
expect(failedPayload.matrixBindingDigest === matrixBindingDigest && failedPayload.publicLabel === "public_a", "Evaluation payloads must bind the public label and matrix binding digest");
expect(failedPayload.fidelityGate === "failed", "Critical findings must fail the hard fidelity gate despite high component scores");
expect(failedPayload.criticalFindings.length === 1 && failedPayload.failureLocations[0] === "region_1", "Critical findings and failure locations must remain traceable");
expect(failedPayload.suiteConsistency === "not_applicable", "Null suite consistency must remain explicit N/A state");

const passed = evaluateCandidate(candidate({ suiteConsistency: 4 }), authority);
const passedPayload = validateEvaluationArtifact(passed, publicArtifact, authority);
expect(passedPayload.fidelityGate === "passed" && passedPayload.suiteConsistency === 4, "Findings-free applicable suite evaluations must pass");
const review = evaluateCandidate(candidate({
  findings: [{ code: "ambiguous_claim", severity: "manual_review", evidenceRef: "evidence://candidate_a/region_2", failureLocation: "region_2" }]
}), authority);
expect(validateEvaluationArtifact(review, publicArtifact, authority).fidelityGate === "manual_review", "Manual-review findings must not be averaged into a pass");

const expectedPayloadKeys = [
  "candidateId", "commercialReadiness", "criticalFindings", "evaluatorId", "evidenceRefs",
  "failureLocations", "fidelityGate", "matrixBindingDigest", "publicLabel", "referencePatternMatch",
  "suiteConsistency", "taskCompletion", "visualQuality"
].sort();
expect(Object.keys(failed.payload).sort().join(",") === expectedPayloadKeys.join(","), "Evaluation payloads must expose exactly the signed v2 contract");
expect(!Object.hasOwn(failed.payload, "overallScore") && !Object.hasOwn(failed.payload, "weightedScore"), "Evaluation payloads must never contain aggregate scores");

const tampered = JSON.parse(JSON.stringify(passed));
tampered.payload.taskCompletion = 0;
expectCode(() => validateEvaluationArtifact(tampered, publicArtifact, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Tampered component scores must fail signature verification");
expectCode(() => evaluateCandidate(candidate({ publicLabel: "unbound_label" }), authority), "VISUAL_EVALUATION_BINDING_INVALID", "Evaluations must reject public labels absent from the signed public matrix");
expectCode(() => evaluateCandidate({ ...candidate(), scores: { ...candidate().scores, taskCompletion: "5" } }, authority), "VISUAL_EVALUATION_INPUT_INVALID", "String scores must not be coerced");
expectCode(() => evaluateCandidate({ ...candidate(), overallScore: 5 }, authority), "VISUAL_EVALUATION_INPUT_INVALID", "Self-reported aggregate metrics must be rejected");

console.log(JSON.stringify({
  ok: true,
  artifactType: failed.artifactType,
  gates: [failedPayload.fidelityGate, passedPayload.fidelityGate, "manual_review"],
  publicMatrixDigest: publicArtifact.payloadDigest
}, null, 2));
