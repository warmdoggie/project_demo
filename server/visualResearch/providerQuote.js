const { contentDigest } = require("../visualOntology/artifactSchema");

const QUOTE_TTL_MS = 15 * 60 * 1000;
const QUOTE_PHASES = new Set(["smoke", "completion", "observation_retry", "synthesis_retry"]);

function providerContract({
  roleConfig,
  observationCostCny,
  synthesisCostCny,
  manifestDigest,
  ontologyVersion,
  analysisContractVersion,
  researchQuestion
}) {
  const contract = {
    provider: roleConfig.provider,
    requestedModel: roleConfig.model,
    observationCostCny,
    synthesisCostCny
  };
  return {
    ...contract,
    contractDigest: contentDigest({
      ...contract,
      manifestDigest,
      ontologyVersion,
      analysisContractVersion,
      researchQuestion
    })
  };
}

function quotePayload({ run, phase, sampleId, operations, createdAt, expiresAt }) {
  const totalCalls = operations.observation + operations.synthesis;
  const estimatedCostCny = Number((
    operations.observation * run.model.observationCostCny
      + operations.synthesis * run.model.synthesisCostCny
  ).toFixed(6));
  return {
    phase,
    sampleId: sampleId || null,
    provider: run.model.provider,
    requestedModel: run.model.requestedModel,
    providerContractDigest: run.model.contractDigest,
    operations,
    totalCalls,
    observationCostCny: run.model.observationCostCny,
    synthesisCostCny: run.model.synthesisCostCny,
    estimatedCostCny,
    createdAt,
    expiresAt
  };
}

function quoteOperations({ run, phase }) {
  if (phase === "smoke") return { observation: 1, synthesis: 0 };
  if (phase === "completion") {
    return {
      observation: run.samples.filter((sample, index) => index > 0 && sample.status === "waiting").length,
      synthesis: 1
    };
  }
  if (phase === "observation_retry") return { observation: 1, synthesis: 0 };
  if (phase === "synthesis_retry") return { observation: 0, synthesis: 1 };
  throw new TypeError("Unsupported visual research quote phase");
}

function createVisualResearchQuote({ run, phase, sampleId, clock = () => new Date() }) {
  if (!QUOTE_PHASES.has(phase)) throw new TypeError("Unsupported visual research quote phase");
  const created = clock();
  const createdAt = (created instanceof Date ? created : new Date(created)).toISOString();
  const expiresAt = new Date(new Date(createdAt).getTime() + QUOTE_TTL_MS).toISOString();
  return quotePayload({ run, phase, sampleId, operations: quoteOperations({ run, phase }), createdAt, expiresAt });
}

function quoteDigest(payload, id) {
  return contentDigest({ ...payload, id });
}

module.exports = {
  QUOTE_PHASES,
  QUOTE_TTL_MS,
  createVisualResearchQuote,
  providerContract,
  quoteDigest,
  quoteOperations,
  quotePayload
};
