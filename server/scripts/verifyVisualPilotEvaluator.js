const {
  evaluateCandidate,
  summarizeCandidateEvaluations
} = require("../visualOntology/pilotEvaluator");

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

let candidateSequence = 0;
function candidate({ findings = [], suiteConsistency = null, evidence = [{ source: "reviewer_1" }] } = {}) {
  candidateSequence += 1;
  return {
    candidateId: `candidate_${candidateSequence}`,
    fidelityFindings: findings,
    scores: {
      taskCompletion: 5,
      visualQuality: 5,
      commercialReadiness: 5,
      referencePatternMatch: 5,
      suiteConsistency
    },
    evidence
  };
}

const failed = evaluateCandidate(candidate({
  findings: [{ code: "incorrect_packaging_text", severity: "critical", evidence: "region_1" }]
}));
expect(failed.fidelityGate === "failed", "Critical findings must fail the fidelity gate despite perfect component scores");
expect(failed.criticalErrors.length === 1, "Critical findings must be retained");
expect(failed.criticalErrors[0].code === "incorrect_packaging_text", "Critical codes must remain traceable");
expect(failed.criticalErrors[0].evidence === "region_1", "Critical evidence must remain traceable");
expect(failed.suiteConsistency === "not_applicable", "A null suite score must be explicit not_applicable");

const passed = evaluateCandidate(candidate({ suiteConsistency: 4, evidence: [{ source: "reviewer_2" }] }));
const manualReview = evaluateCandidate(candidate({
  findings: [{ code: "ambiguous_claim", severity: "manual_review", evidence: "region_2" }]
}));
expect(passed.fidelityGate === "passed", "Findings-free candidates must pass the fidelity gate");
expect(manualReview.fidelityGate === "manual_review", "Manual-review findings without critical findings must require review");

for (const vector of [failed, passed, manualReview]) {
  expect(Object.keys(vector).sort().join(",") === [
    "commercialReadiness",
    "candidateId",
    "criticalErrors",
    "evidence",
    "failureLocations",
    "fidelityGate",
    "referencePatternMatch",
    "schemaVersion",
    "suiteConsistency",
    "taskCompletion",
    "vectorDigest",
    "visualQuality"
  ].sort().join(","), "Evaluation vectors must expose exactly the contract keys");
  expect(!Object.hasOwn(vector, "overallScore") && !Object.hasOwn(vector, "weightedScore") && !Object.hasOwn(vector, "totalScore"), "Evaluation vectors must not contain aggregate scores");
}

expectThrows(() => evaluateCandidate({}), "Evaluator inputs must be plain objects");
expectThrows(() => evaluateCandidate(candidate({ findings: [{ code: "x", severity: "unknown", evidence: "region" }] })), "Unknown finding severity must not pass silently");
expectThrows(() => evaluateCandidate(candidate({ findings: [{ severity: "critical", evidence: "region" }] })), "Critical findings require a code");
expectThrows(() => evaluateCandidate(candidate({ findings: [{ code: "x", severity: "critical" }] })), "Critical findings require evidence");
expectThrows(() => evaluateCandidate({
  fidelityFindings: [],
  candidateId: "invalid_score",
  scores: { taskCompletion: "5", visualQuality: 5, commercialReadiness: 5, referencePatternMatch: 5, suiteConsistency: null },
  evidence: []
}), "String scores must not be coerced");
expectThrows(() => evaluateCandidate({
  fidelityFindings: [],
  candidateId: "invalid_evidence",
  scores: { taskCompletion: 5, visualQuality: 5, commercialReadiness: 5, referencePatternMatch: 5, suiteConsistency: null },
  evidence: [{}]
}), "Evidence entries must be typed plain objects");

const summary = summarizeCandidateEvaluations([failed, passed, manualReview]);
expect(summary.gateCounts.failed === 1 && summary.gateCounts.passed === 1 && summary.gateCounts.manual_review === 1, "Summary must preserve independent gate counts");
expect(summary.componentStatistics.taskCompletion.mean === 5, "Summary component means must remain separate from gates");
expect(summary.suiteConsistency.notApplicableCount === 2, "Summary must count N/A suite values explicitly");
expect(summary.criticalErrors.count === 1 && summary.criticalErrors.codes.incorrect_packaging_text === 1, "Summary must retain critical code counts");
expect(summary.failedCandidates === 1, "Summary must retain failed candidates without averaging them away");
expect(summary.evidence.length === 3, "Summary must retain vector evidence traceability");
expect(!Object.hasOwn(summary, "overallScore") && !Object.hasOwn(summary, "weightedScore") && !Object.hasOwn(summary, "totalScore"), "Summary must not contain aggregate scores");
const emptySummary = summarizeCandidateEvaluations([]);
expect(emptySummary.gateCounts.failed === 0 && emptySummary.componentStatistics.taskCompletion.mean === null, "Empty vector lists must return explicit zero counts and null means");
expectThrows(() => summarizeCandidateEvaluations([{ ...passed, overallScore: 5 }]), "Summary must reject forged aggregate properties");
expectThrows(() => summarizeCandidateEvaluations([{ ...passed, taskCompletion: "5" }]), "Summary must reject malformed external vectors");

console.log(JSON.stringify({
  ok: true,
  gates: summary.gateCounts,
  criticalCodes: summary.criticalErrors.codes,
  suiteNotApplicable: summary.suiteConsistency.notApplicableCount
}, null, 2));
