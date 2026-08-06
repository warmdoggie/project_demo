const { createHttpError } = require("../utils/errors");
const { SHA256_PATTERN } = require("./artifactSchema");

const EVALUATION_VECTOR_SCHEMA_VERSION = "visual-evaluation-vector-v2";
const EVALUATION_ARTIFACT_TYPE = "signed-evaluation-vector-v2";
const PUBLIC_MATRIX_SCHEMA_VERSION = "visual-pilot-matrix-v2";
const PUBLIC_MATRIX_ARTIFACT_TYPE = "signed-public-matrix-v2";
const COMPONENT_FIELDS = [
  "taskCompletion",
  "visualQuality",
  "commercialReadiness",
  "referencePatternMatch",
  "suiteConsistency"
];
const INPUT_KEYS = [
  "candidateId",
  "publicLabel",
  "publicArtifact",
  "fidelityFindings",
  "scores",
  "evidenceRefs",
  "evaluatorId",
  "evaluatedAt"
];
const PAYLOAD_KEYS = [
  "candidateId",
  "publicLabel",
  "matrixBindingDigest",
  "taskCompletion",
  "visualQuality",
  "commercialReadiness",
  "referencePatternMatch",
  "suiteConsistency",
  "fidelityGate",
  "criticalFindings",
  "failureLocations",
  "evidenceRefs",
  "evaluatorId"
];
const FINDING_KEYS = ["code", "severity", "evidenceRef", "failureLocation"];
const FINDING_SEVERITIES = new Set(["critical", "manual_review"]);
const GATES = new Set(["passed", "manual_review", "failed"]);

function fail(code, message) {
  throw createHttpError(400, code, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function canonicalTimestamp(value) {
  return nonEmpty(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function requireScore(value, field, code = "VISUAL_EVALUATION_INPUT_INVALID") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
    fail(code, `${field} must be a finite primitive number from 0 to 5`);
  }
  return value;
}

function requireStringList(value, field, code) {
  if (!Array.isArray(value) || value.some((entry) => !nonEmpty(entry)) || new Set(value).size !== value.length) {
    fail(code, `${field} must be a unique list of non-empty strings`);
  }
  return value;
}

function verifyPublicMatrix(publicArtifact, authority) {
  if (!authority || typeof authority.verify !== "function") fail("VISUAL_EVALUATION_INPUT_INVALID", "Evaluation authority is required");
  const payload = authority.verify(publicArtifact, {
    artifactType: PUBLIC_MATRIX_ARTIFACT_TYPE,
    payloadSchemaVersion: PUBLIC_MATRIX_SCHEMA_VERSION
  });
  if (!hasExactKeys(payload, ["matrixBindingDigest", "cells", "pairs"])
    || !SHA256_PATTERN.test(payload.matrixBindingDigest) || !Array.isArray(payload.cells) || !Array.isArray(payload.pairs)) {
    fail("VISUAL_EVALUATION_BINDING_INVALID", "Signed public matrix payload is invalid");
  }
  const labels = new Set();
  payload.cells.forEach((cell) => {
    if (!hasExactKeys(cell, ["publicLabel", "taskId", "candidateIndex"])
      || !nonEmpty(cell.publicLabel) || !nonEmpty(cell.taskId) || !Number.isInteger(cell.candidateIndex) || cell.candidateIndex < 0
      || labels.has(cell.publicLabel)) {
      fail("VISUAL_EVALUATION_BINDING_INVALID", "Signed public matrix cells are invalid");
    }
    labels.add(cell.publicLabel);
  });
  return { payload, labels };
}

function validateInput(input, authority) {
  if (!hasExactKeys(input, INPUT_KEYS)) fail("VISUAL_EVALUATION_INPUT_INVALID", `Evaluation input must contain exactly: ${INPUT_KEYS.join(", ")}`);
  if (![input.candidateId, input.publicLabel, input.evaluatorId].every(nonEmpty) || !canonicalTimestamp(input.evaluatedAt)) {
    fail("VISUAL_EVALUATION_INPUT_INVALID", "Evaluation identity and timestamp are invalid");
  }
  if (!hasExactKeys(input.scores, COMPONENT_FIELDS)) fail("VISUAL_EVALUATION_INPUT_INVALID", "scores must contain exactly the component score fields");
  COMPONENT_FIELDS.slice(0, -1).forEach((field) => requireScore(input.scores[field], `scores.${field}`));
  if (input.scores.suiteConsistency !== null) requireScore(input.scores.suiteConsistency, "scores.suiteConsistency");
  requireStringList(input.evidenceRefs, "evidenceRefs", "VISUAL_EVALUATION_INPUT_INVALID");
  if (!Array.isArray(input.fidelityFindings)) fail("VISUAL_EVALUATION_INPUT_INVALID", "fidelityFindings must be an array");
  input.fidelityFindings.forEach((finding, index) => {
    if (!hasExactKeys(finding, FINDING_KEYS) || !nonEmpty(finding.code) || !FINDING_SEVERITIES.has(finding.severity)
      || !nonEmpty(finding.evidenceRef) || !nonEmpty(finding.failureLocation)) {
      fail("VISUAL_EVALUATION_INPUT_INVALID", `fidelityFindings[${index}] is invalid`);
    }
  });
  const publicMatrix = verifyPublicMatrix(input.publicArtifact, authority);
  if (!publicMatrix.labels.has(input.publicLabel)) fail("VISUAL_EVALUATION_BINDING_INVALID", "Evaluation public label is not bound to the signed public matrix");
  return publicMatrix.payload;
}

function evaluateCandidate(input, authority) {
  const publicMatrix = validateInput(input, authority);
  const criticalFindings = input.fidelityFindings.filter((finding) => finding.severity === "critical");
  const hasManualReview = input.fidelityFindings.some((finding) => finding.severity === "manual_review");
  const payload = {
    candidateId: input.candidateId.trim(),
    publicLabel: input.publicLabel.trim(),
    matrixBindingDigest: publicMatrix.matrixBindingDigest,
    taskCompletion: input.scores.taskCompletion,
    visualQuality: input.scores.visualQuality,
    commercialReadiness: input.scores.commercialReadiness,
    referencePatternMatch: input.scores.referencePatternMatch,
    suiteConsistency: input.scores.suiteConsistency === null ? "not_applicable" : input.scores.suiteConsistency,
    fidelityGate: criticalFindings.length ? "failed" : hasManualReview ? "manual_review" : "passed",
    criticalFindings,
    failureLocations: [...new Set(input.fidelityFindings.map((finding) => finding.failureLocation))].sort(),
    evidenceRefs: [...new Set([...input.evidenceRefs, ...input.fidelityFindings.map((finding) => finding.evidenceRef)])].sort(),
    evaluatorId: input.evaluatorId.trim()
  };
  return authority.sign({
    artifactType: EVALUATION_ARTIFACT_TYPE,
    payloadSchemaVersion: EVALUATION_VECTOR_SCHEMA_VERSION,
    payload,
    parentDigests: [input.publicArtifact.payloadDigest],
    reviewerId: payload.evaluatorId,
    signedAt: input.evaluatedAt
  });
}

function validateEvaluationPayload(payload) {
  if (!hasExactKeys(payload, PAYLOAD_KEYS) || !nonEmpty(payload.candidateId) || !nonEmpty(payload.publicLabel)
    || !nonEmpty(payload.evaluatorId) || !SHA256_PATTERN.test(payload.matrixBindingDigest) || !GATES.has(payload.fidelityGate)) {
    fail("VISUAL_EVALUATION_VECTOR_INVALID", "Evaluation vector identity or gate is invalid");
  }
  COMPONENT_FIELDS.slice(0, -1).forEach((field) => requireScore(payload[field], field, "VISUAL_EVALUATION_VECTOR_INVALID"));
  if (payload.suiteConsistency !== "not_applicable") requireScore(payload.suiteConsistency, "suiteConsistency", "VISUAL_EVALUATION_VECTOR_INVALID");
  if (!Array.isArray(payload.criticalFindings)) fail("VISUAL_EVALUATION_VECTOR_INVALID", "criticalFindings must be an array");
  payload.criticalFindings.forEach((finding, index) => {
    if (!hasExactKeys(finding, FINDING_KEYS) || finding.severity !== "critical" || !nonEmpty(finding.code)
      || !nonEmpty(finding.evidenceRef) || !nonEmpty(finding.failureLocation)) {
      fail("VISUAL_EVALUATION_VECTOR_INVALID", `criticalFindings[${index}] is invalid`);
    }
  });
  requireStringList(payload.failureLocations, "failureLocations", "VISUAL_EVALUATION_VECTOR_INVALID");
  requireStringList(payload.evidenceRefs, "evidenceRefs", "VISUAL_EVALUATION_VECTOR_INVALID");
  if ((payload.fidelityGate === "failed") !== (payload.criticalFindings.length > 0)
    || payload.criticalFindings.some((finding) => !payload.failureLocations.includes(finding.failureLocation) || !payload.evidenceRefs.includes(finding.evidenceRef))) {
    fail("VISUAL_EVALUATION_VECTOR_INVALID", "Fidelity gate and critical finding traces are inconsistent");
  }
  return payload;
}

function validateEvaluationArtifact(artifact, publicArtifact, authority) {
  const publicMatrix = verifyPublicMatrix(publicArtifact, authority);
  const payload = authority.verify(artifact, {
    artifactType: EVALUATION_ARTIFACT_TYPE,
    payloadSchemaVersion: EVALUATION_VECTOR_SCHEMA_VERSION,
    parentDigests: [publicArtifact.payloadDigest]
  });
  validateEvaluationPayload(payload);
  if (!publicMatrix.labels.has(payload.publicLabel) || payload.matrixBindingDigest !== publicMatrix.payload.matrixBindingDigest
    || artifact.reviewerId !== payload.evaluatorId) {
    fail("VISUAL_EVALUATION_BINDING_INVALID", "Evaluation vector does not bind the signed public matrix and evaluator");
  }
  return payload;
}

module.exports = {
  COMPONENT_FIELDS,
  EVALUATION_ARTIFACT_TYPE,
  EVALUATION_VECTOR_SCHEMA_VERSION,
  evaluateCandidate,
  validateEvaluationArtifact
};
