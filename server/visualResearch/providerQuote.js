const { contentDigest } = require("../visualOntology/artifactSchema");

const QUOTE_TTL_MS = 15 * 60 * 1000;
const QUOTE_PHASES = new Set(["smoke", "completion", "observation_retry", "synthesis_retry"]);
const PRIMARY_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION = 2;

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
    synthesisCostCny,
    primaryRequestsPerObservation: PRIMARY_REQUESTS_PER_OBSERVATION,
    maximumRepairRequestsPerObservation: MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
    maximumProviderRequestsPerObservation: MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION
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
  const observationImages = operations.observation;
  const primaryObservationRequests = observationImages * run.model.primaryRequestsPerObservation;
  const conditionalRepairRequests = observationImages * run.model.maximumRepairRequestsPerObservation;
  const maximumObservationProviderRequests = observationImages * run.model.maximumProviderRequestsPerObservation;
  const synthesisRequests = operations.synthesis;
  const maximumProviderRequests = maximumObservationProviderRequests + synthesisRequests;
  const maximumEstimatedCostCny = Number((
    maximumObservationProviderRequests * run.model.observationCostCny
      + synthesisRequests * run.model.synthesisCostCny
  ).toFixed(6));
  return {
    phase,
    sampleId: sampleId || null,
    provider: run.model.provider,
    requestedModel: run.model.requestedModel,
    providerContractDigest: run.model.contractDigest,
    operations,
    totalCalls,
    observationImages,
    primaryObservationRequests,
    conditionalRepairRequests,
    maximumObservationProviderRequests,
    synthesisRequests,
    maximumProviderRequests,
    observationCostCny: run.model.observationCostCny,
    synthesisCostCny: run.model.synthesisCostCny,
    estimatedCostCny,
    maximumEstimatedCostCny,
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
  MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION,
  MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
  PRIMARY_REQUESTS_PER_OBSERVATION,
  QUOTE_PHASES,
  QUOTE_TTL_MS,
  createVisualResearchQuote,
  providerContract,
  quoteDigest,
  quoteOperations,
  quotePayload
};
