const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { SHA256_PATTERN, contentDigest } = require("../visualOntology/artifactSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { OBSERVATION_SCHEMA_VERSION } = require("./observationSchema");

const QUOTE_TTL_MS = 15 * 60 * 1000;
const QUOTE_PHASES = new Set(["smoke", "completion", "observation_retry", "synthesis_retry"]);
const PRIMARY_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION = 2;
const MODEL_SCALAR_KEYS = ["provider", "requestedModel", "observationCostCny", "synthesisCostCny"];
const MODEL_BUNDLE_KEYS = ["primaryRequestsPerObservation", "maximumRepairRequestsPerObservation", "maximumProviderRequestsPerObservation"];

function invalidProviderContract() {
  return createHttpError(409, "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID", "Visual research provider contract is invalid");
}

function nonEmptyText(value) {
  return typeof value === "string" && value.trim() === value && Boolean(value);
}

function providerContractDigests({
  provider,
  requestedModel,
  observationCostCny,
  synthesisCostCny,
  manifestDigest,
  ontologyVersion,
  analysisContractVersion,
  researchQuestion
}) {
  const scalarContract = { provider, requestedModel, observationCostCny, synthesisCostCny };
  const binding = { manifestDigest, ontologyVersion, analysisContractVersion, researchQuestion };
  const canonicalContract = {
    ...scalarContract,
    primaryRequestsPerObservation: PRIMARY_REQUESTS_PER_OBSERVATION,
    maximumRepairRequestsPerObservation: MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
    maximumProviderRequestsPerObservation: MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION
  };
  return {
    canonicalContract,
    canonicalDigest: contentDigest({ ...canonicalContract, ...binding }),
    legacyDigest: contentDigest({ ...scalarContract, ...binding })
  };
}

function providerContract({
  roleConfig,
  observationCostCny,
  synthesisCostCny,
  manifestDigest,
  ontologyVersion,
  analysisContractVersion,
  researchQuestion
}) {
  const { canonicalContract, canonicalDigest } = providerContractDigests({
    provider: roleConfig.provider,
    requestedModel: roleConfig.model,
    observationCostCny,
    synthesisCostCny,
    manifestDigest,
    ontologyVersion,
    analysisContractVersion,
    researchQuestion
  });
  return {
    ...canonicalContract,
    contractDigest: canonicalDigest
  };
}

function normalizePersistedProviderContract(run) {
  const model = run?.model;
  if (!run || typeof run !== "object" || Array.isArray(run) || !model || typeof model !== "object" || Array.isArray(model)) {
    throw invalidProviderContract();
  }
  const scalarValuesValid = nonEmptyText(model.provider)
    && nonEmptyText(model.requestedModel)
    && [model.observationCostCny, model.synthesisCostCny].every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0);
  const bindingValuesValid = nonEmptyText(run.manifestDigest) && nonEmptyText(run.researchQuestion);
  const presentBundleKeys = MODEL_BUNDLE_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(model, key));
  const bundleAbsent = presentBundleKeys.length === 0;
  const bundleCanonical = presentBundleKeys.length === MODEL_BUNDLE_KEYS.length
    && model.primaryRequestsPerObservation === PRIMARY_REQUESTS_PER_OBSERVATION
    && model.maximumRepairRequestsPerObservation === MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION
    && model.maximumProviderRequestsPerObservation === MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION;
  const allowedKeys = new Set([...MODEL_SCALAR_KEYS, ...MODEL_BUNDLE_KEYS, "contractDigest"]);
  if (!scalarValuesValid || !bindingValuesValid || (!bundleAbsent && !bundleCanonical)
    || Object.keys(model).some((key) => !allowedKeys.has(key)) || !SHA256_PATTERN.test(model.contractDigest)) {
    throw invalidProviderContract();
  }
  const digests = providerContractDigests({
    provider: model.provider,
    requestedModel: model.requestedModel,
    observationCostCny: model.observationCostCny,
    synthesisCostCny: model.synthesisCostCny,
    manifestDigest: run.manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: OBSERVATION_SCHEMA_VERSION,
    researchQuestion: run.researchQuestion
  });
  if (model.contractDigest !== digests.canonicalDigest && model.contractDigest !== digests.legacyDigest) {
    throw invalidProviderContract();
  }
  return {
    ...JSON.parse(JSON.stringify(run)),
    model: { ...digests.canonicalContract, contractDigest: digests.canonicalDigest }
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

function isExecutableVisualResearchQuote(quote, run) {
  const model = run?.model;
  if (!quote || typeof quote !== "object" || Array.isArray(quote)
    || !model || typeof model !== "object" || Array.isArray(model)
    || !nonEmptyText(quote.id) || !SHA256_PATTERN.test(quote.digest)
    || !QUOTE_PHASES.has(quote.phase)
    || !quote.operations || typeof quote.operations !== "object" || Array.isArray(quote.operations)
    || !isDeepStrictEqual(Object.keys(quote.operations).sort(), ["observation", "synthesis"])) {
    return false;
  }
  const observation = quote.operations.observation;
  const synthesis = quote.operations.synthesis;
  if (![observation, synthesis].every((value) => Number.isInteger(value) && value >= 0)
    || quote.providerContractDigest !== model.contractDigest
    || quote.provider !== model.provider
    || quote.requestedModel !== model.requestedModel
    || quote.observationCostCny !== model.observationCostCny
    || quote.synthesisCostCny !== model.synthesisCostCny
    || !nonEmptyText(quote.createdAt) || Number.isNaN(Date.parse(quote.createdAt))
    || !nonEmptyText(quote.expiresAt) || Number.isNaN(Date.parse(quote.expiresAt))) {
    return false;
  }
  const expectedPayload = quotePayload({
    run,
    phase: quote.phase,
    sampleId: quote.sampleId || null,
    operations: { observation, synthesis },
    createdAt: quote.createdAt,
    expiresAt: quote.expiresAt
  });
  return Object.keys(expectedPayload).every((key) => isDeepStrictEqual(quote[key], expectedPayload[key]))
    && quote.digest === quoteDigest(expectedPayload, quote.id);
}

module.exports = {
  MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION,
  MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
  PRIMARY_REQUESTS_PER_OBSERVATION,
  QUOTE_PHASES,
  QUOTE_TTL_MS,
  createVisualResearchQuote,
  isExecutableVisualResearchQuote,
  normalizePersistedProviderContract,
  providerContract,
  providerContractDigests,
  quoteDigest,
  quoteOperations,
  quotePayload
};
