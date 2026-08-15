const assert = require("node:assert/strict");
const {
  buildVisualResearchEvidenceIndex,
  validateVisualResearchSynthesis
} = require("../visualResearch/synthesisSchema");
const { createVisualResearchSynthesizer } = require("../visualResearch/synthesizer");
const { getFieldDefinition, VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

const denominators = { curated: 8, included: 7, ready: 6, failed: 1, excluded: 1 };
const samples = Array.from({ length: 6 }, (_, index) => {
  const number = index + 1;
  return {
    sampleId: `s${number}`,
    category: "face",
    slot: number <= 4 ? "hero" : "detail",
    productFamily: "serum",
    suiteRole: number === 6 ? "supporting" : "primary",
    privateUrl: `https://private.invalid/s${number}.png`,
    objectKey: `private/research/s${number}.png`
  };
});
const observations = samples.map(({ sampleId, slot }) => ({
  sampleId,
  openDescription: slot === "hero"
    ? "A centered face and product on a restrained studio background."
    : "A close product detail with visible material texture.",
  values: [
    {
      fieldId: "D03.F017",
      state: "observed",
      value: sampleId === "s6" ? "asymmetric" : "centered",
      confidence: 0.9,
      evidenceRegions: [{ x: 0.2, y: 0.1, width: 0.6, height: 0.8 }]
    },
    {
      fieldId: "D04.F030",
      state: "observed",
      value: slot === "hero" ? "restrained" : "close_detail",
      confidence: 0.85,
      evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }]
    }
  ],
  modelMeta: { provider: "mock", privateUrl: `https://private.invalid/result/${sampleId}` }
}));

const fixture = {
  schemaVersion: "visual-research-synthesis-v1",
  summary: "The curated set favors centered hero compositions and restrained props.",
  clusters: [{ id: "cluster-hero-centered", label: "Centered hero", sampleIds: ["s1", "s2", "s3"] }],
  outliers: [{ sampleId: "s6", note: "Uses a scene background instead of a solid studio background." }],
  rules: [{
    ruleId: "rule-hero-centered",
    section: "compositionTargets",
    statement: "For face hero images, keep the primary face and product centrally dominant.",
    appliesTo: { categories: ["face"], slots: ["hero"] },
    supportingEvidence: [{ sampleId: "s1", fieldIds: ["D03.F017"] }, { sampleId: "s2", fieldIds: ["D03.F017"] }],
    contradictingEvidence: [{ sampleId: "s6", fieldIds: ["D03.F017"] }],
    confidence: 0.86,
    evidenceStrength: "curated_correlation",
    rationale: "Five of six hero images use central dominance."
  }]
};

function copy(value) { return JSON.parse(JSON.stringify(value)); }

function expectInvalid(mutate, message) {
  const evidenceIndex = buildVisualResearchEvidenceIndex({ samples, observations, denominators });
  assert.throws(
    () => validateVisualResearchSynthesis(mutate(copy({ ...fixture, denominators })), evidenceIndex),
    (error) => error?.code === "VISUAL_RESEARCH_SYNTHESIS_INVALID",
    message
  );
}

function expectInvalidEvidence(candidateObservations, message) {
  const evidenceIndex = buildVisualResearchEvidenceIndex({ samples, observations: candidateObservations, denominators });
  assert.throws(
    () => validateVisualResearchSynthesis(copy({ ...fixture, denominators }), evidenceIndex),
    (error) => error?.code === "VISUAL_RESEARCH_SYNTHESIS_INVALID",
    message
  );
}

async function main() {
  let calls = 0;
  let captured;
  const synthesizer = createVisualResearchSynthesizer({
    requestStructuredText: async (request) => {
      calls += 1;
      captured = request;
      return { data: fixture };
    },
    resolveApprovedProductFacts: async () => [{ factId: "fact-1", name: "Product family", value: "serum", privateUrl: "https://private.invalid/fact" }],
    resolveAuthorizedBusinessEvidence: async () => [{
      evidenceId: "experiment:hero-2026-08",
      evidenceType: "controlled_experiment",
      measuredAt: "2026-08-01T00:00:00.000Z",
      privateMetric: "must-not-leak"
    }]
  });
  const synthesis = await synthesizer.synthesizeVisualResearch({
    run: { denominators, researchQuestion: "Which hero-image rules repeat across this set?", projectId: "project-1", ownerUserId: "owner-1" },
    samples,
    observations
  });
  assert.equal(calls, 1, "a successful synthesis uses one structured-text request");
  assert.equal(captured.task.samples.length, 6, "all six ready observations reach synthesis");
  assert.equal(captured.task.samples.filter((sample) => sample.metadata.slot === "hero").length, 4, "hero/detail metadata remains available");
  assert.equal(captured.task.samples[0].fields[0].evidenceRegions[0].width, 0.6, "evidence coordinates reach synthesis");
  assert.equal(captured.task.researchQuestion, "Which hero-image rules repeat across this set?");
  assert.equal(captured.task.ontologyVersion, VISUAL_ONTOLOGY_VERSION);
  const definition = getFieldDefinition("D03.F017");
  assert.deepEqual(captured.task.fieldSemantics.find(({ fieldId }) => fieldId === "D03.F017"), {
    fieldId: "D03.F017",
    nameZh: definition.nameZh,
    definition: definition.definition,
    dataType: definition.dataType,
    allowedValues: definition.allowedValues
  });
  assert.deepEqual(captured.task.approvedProductFacts, [{ factId: "fact-1", name: "Product family", value: "serum" }]);
  assert.deepEqual(captured.task.authorizedBusinessEvidence, [{ evidenceId: "experiment:hero-2026-08", evidenceType: "controlled_experiment", measuredAt: "2026-08-01T00:00:00.000Z" }]);
  assert.equal(JSON.stringify(captured).includes("private.invalid"), false, "private URLs never reach text synthesis");
  assert.equal(JSON.stringify(captured).includes("private/research"), false, "private object keys never reach text synthesis");
  assert.deepEqual(synthesis.denominators, denominators, "failed and excluded counts are preserved");
  assert.equal(synthesis.rules.length, 1);

  expectInvalid((value) => { value.rules[0].supportingEvidence[0].sampleId = "missing"; return value; }, "missing sample citations must fail");
  expectInvalid((value) => { value.rules[0].supportingEvidence[0].fieldIds = ["D99.F999"]; return value; }, "missing field citations must fail");
  expectInvalid((value) => { value.rules.push(copy(value.rules[0])); return value; }, "duplicate rule IDs must fail");
  expectInvalid((value) => { value.rules[0].section = "inventedRules"; return value; }, "unsupported sections must fail");
  expectInvalid((value) => { value.rules[0].confidence = 1.01; return value; }, "confidence above one must fail");
  expectInvalid((value) => { value.rules[0].supportingEvidence = []; return value; }, "empty support must fail");
  expectInvalid((value) => { value.rules[0].statement = "This composition increases sales."; return value; }, "unsupported causality must fail");
  expectInvalid((value) => { value.denominators.failed = 0; return value; }, "denominator drift must fail");
  for (const state of ["unknown", "not_observable", "not_applicable"]) {
    const candidateObservations = copy(observations);
    candidateObservations[0].values[0].state = state;
    expectInvalidEvidence(candidateObservations, `${state} field citations must fail`);
  }
  for (const key of [
    "ruleId", "section", "statement", "appliesTo", "supportingEvidence",
    "contradictingEvidence", "confidence", "evidenceStrength", "rationale"
  ]) {
    expectInvalid((value) => { delete value.rules[0][key]; return value; }, `missing rule ${key} must fail`);
  }
  for (const key of ["schemaVersion", "summary", "clusters", "outliers", "rules", "denominators"]) {
    expectInvalid((value) => { delete value[key]; return value; }, `missing synthesis ${key} must fail`);
  }

  const performance = copy({ ...fixture, denominators });
  performance.rules[0].evidenceStrength = "verified_performance";
  performance.rules[0].businessEvidenceRef = "experiment:hero-2026-08";
  const downgraded = validateVisualResearchSynthesis(
    performance,
    buildVisualResearchEvidenceIndex({ samples, observations, denominators })
  );
  assert.equal(downgraded.rules[0].evidenceStrength, "curated_correlation");
  assert.equal(downgraded.rules[0].businessEvidenceRef, undefined);
  assert.equal(downgraded.rules[0].evidenceProvenance, null);
  assert.doesNotMatch(downgraded.rules[0].statement, /CTR|conversion|GMV|sales|revenue/iu);
  const authorized = validateVisualResearchSynthesis(
    performance,
    buildVisualResearchEvidenceIndex({
      samples,
      observations,
      denominators,
      authorizedBusinessEvidence: [{
        evidenceId: "experiment:hero-2026-08",
        evidenceType: "controlled_experiment",
        measuredAt: "2026-08-01T00:00:00.000Z"
      }]
    })
  );
  assert.equal(authorized.rules[0].evidenceStrength, "verified_performance");
  assert.deepEqual(authorized.rules[0].evidenceProvenance, {
    evidenceId: "experiment:hero-2026-08",
    evidenceType: "controlled_experiment",
    measuredAt: "2026-08-01T00:00:00.000Z"
  });
  const unsupportedPerformance = copy(performance);
  unsupportedPerformance.rules[0].statement = "This curated layout has higher CTR.";
  assert.throws(
    () => validateVisualResearchSynthesis(unsupportedPerformance, buildVisualResearchEvidenceIndex({ samples, observations, denominators })),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" },
    "downgraded rules cannot retain unsupported commercial-outcome wording"
  );

  console.log(JSON.stringify({ ok: true, sampleCount: captured.task.samples.length, acceptedRuleCount: synthesis.rules.length, rejectedMutationCount: 27, transportCalls: calls }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
