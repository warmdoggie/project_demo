const COMPONENT_FIELDS = [
  "taskCompletion",
  "visualQuality",
  "commercialReadiness",
  "referencePatternMatch",
  "suiteConsistency"
];

const VECTOR_KEYS = [
  "fidelityGate",
  "taskCompletion",
  "visualQuality",
  "commercialReadiness",
  "referencePatternMatch",
  "suiteConsistency",
  "criticalErrors",
  "evidence"
];

const GATES = new Set(["passed", "manual_review", "failed"]);
const FINDING_SEVERITIES = new Set(["critical", "manual_review"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function fail(message) {
  throw new Error(message);
}

function requirePlainObject(value, field) {
  if (!isPlainObject(value)) fail(`${field} must be a plain object`);
  return value;
}

function requireScore(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
    fail(`${field} must be a finite primitive number from 0 to 5`);
  }
  return value;
}

function isJsonValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isPlainObject(value) && Object.values(value).every(isJsonValue);
}

function requireEvidenceRecord(value, field) {
  requirePlainObject(value, field);
  if (Object.keys(value).length === 0 || !isJsonValue(value)) fail(`${field} must contain JSON-compatible trace data`);
  return value;
}

function requireEvidenceList(value, field) {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  value.forEach((item, index) => requireEvidenceRecord(item, `${field}[${index}]`));
  return value;
}

function requireTraceableFindingEvidence(value, field) {
  if (typeof value === "string" && value.trim()) return value;
  if (isPlainObject(value)) return requireEvidenceRecord(value, field);
  fail(`${field} must be a non-empty string or plain evidence object`);
}

function requireFinding(value, field) {
  requirePlainObject(value, field);
  if (typeof value.code !== "string" || !value.code.trim()) fail(`${field}.code must be a non-empty string`);
  if (typeof value.severity !== "string" || !FINDING_SEVERITIES.has(value.severity)) {
    fail(`${field}.severity must be one of: critical, manual_review`);
  }
  requireTraceableFindingEvidence(value.evidence, `${field}.evidence`);
  if (!isJsonValue(value)) fail(`${field} must contain JSON-compatible data`);
  return value;
}

function requireFindings(value, field) {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  value.forEach((finding, index) => requireFinding(finding, `${field}[${index}]`));
  return value;
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function requireScores(value) {
  requirePlainObject(value, "scores");
  if (!hasExactKeys(value, COMPONENT_FIELDS)) fail("scores must contain exactly the component score fields");
  for (const field of COMPONENT_FIELDS.slice(0, -1)) requireScore(value[field], `scores.${field}`);
  if (value.suiteConsistency !== null) requireScore(value.suiteConsistency, "scores.suiteConsistency");
  return value;
}

function validateCandidateInput(input) {
  requirePlainObject(input, "input");
  if (!Object.hasOwn(input, "fidelityFindings") || !Object.hasOwn(input, "scores") || !Object.hasOwn(input, "evidence")) {
    fail("input must include fidelityFindings, scores, and evidence");
  }
  return {
    findings: requireFindings(input.fidelityFindings, "fidelityFindings"),
    scores: requireScores(input.scores),
    evidence: requireEvidenceList(input.evidence, "evidence")
  };
}

function evaluateCandidate(input) {
  const { findings, scores, evidence } = validateCandidateInput(input);
  const criticalErrors = findings.filter((finding) => finding.severity === "critical");
  const hasManualReview = findings.some((finding) => finding.severity === "manual_review");

  return {
    fidelityGate: criticalErrors.length ? "failed" : hasManualReview ? "manual_review" : "passed",
    taskCompletion: scores.taskCompletion,
    visualQuality: scores.visualQuality,
    commercialReadiness: scores.commercialReadiness,
    referencePatternMatch: scores.referencePatternMatch,
    suiteConsistency: scores.suiteConsistency === null ? "not_applicable" : scores.suiteConsistency,
    criticalErrors,
    evidence
  };
}

function validateExternalVector(vector, index) {
  const field = `vectors[${index}]`;
  requirePlainObject(vector, field);
  if (!hasExactKeys(vector, VECTOR_KEYS)) fail(`${field} must contain exactly the EvaluationVector keys`);
  if (typeof vector.fidelityGate !== "string" || !GATES.has(vector.fidelityGate)) fail(`${field}.fidelityGate is invalid`);
  for (const component of COMPONENT_FIELDS.slice(0, -1)) requireScore(vector[component], `${field}.${component}`);
  if (vector.suiteConsistency !== "not_applicable") requireScore(vector.suiteConsistency, `${field}.suiteConsistency`);
  const criticalErrors = requireFindings(vector.criticalErrors, `${field}.criticalErrors`);
  if (criticalErrors.some((finding) => finding.severity !== "critical")) fail(`${field}.criticalErrors must contain only critical findings`);
  if ((vector.fidelityGate === "failed") !== (criticalErrors.length > 0)) fail(`${field}.fidelityGate must reflect critical findings`);
  requireEvidenceList(vector.evidence, `${field}.evidence`);
  return vector;
}

function componentStatistics(values) {
  const distribution = {};
  for (const value of values) distribution[String(value)] = (distribution[String(value)] || 0) + 1;
  return {
    count: values.length,
    mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
    distribution
  };
}

function summarizeCandidateEvaluations(vectors) {
  if (!Array.isArray(vectors)) fail("vectors must be an array");
  const validVectors = vectors.map(validateExternalVector);
  const gateCounts = { passed: 0, manual_review: 0, failed: 0 };
  const valuesByComponent = Object.fromEntries(COMPONENT_FIELDS.map((field) => [field, []]));
  const criticalCodes = {};
  let notApplicableCount = 0;
  let criticalCount = 0;

  validVectors.forEach((vector) => {
    gateCounts[vector.fidelityGate] += 1;
    for (const component of COMPONENT_FIELDS.slice(0, -1)) valuesByComponent[component].push(vector[component]);
    if (vector.suiteConsistency === "not_applicable") notApplicableCount += 1;
    else valuesByComponent.suiteConsistency.push(vector.suiteConsistency);
    for (const finding of vector.criticalErrors) {
      criticalCount += 1;
      criticalCodes[finding.code] = (criticalCodes[finding.code] || 0) + 1;
    }
  });

  return {
    gateCounts,
    componentStatistics: Object.fromEntries(COMPONENT_FIELDS.map((field) => [field, componentStatistics(valuesByComponent[field])])),
    suiteConsistency: {
      notApplicableCount,
      applicableCount: valuesByComponent.suiteConsistency.length
    },
    criticalErrors: {
      count: criticalCount,
      codes: criticalCodes
    },
    failedCandidates: gateCounts.failed,
    evidence: validVectors.map((vector, candidateIndex) => ({ candidateIndex, evidence: vector.evidence }))
  };
}

module.exports = {
  evaluateCandidate,
  summarizeCandidateEvaluations
};
