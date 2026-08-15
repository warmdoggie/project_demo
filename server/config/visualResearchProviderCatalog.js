const { assertPromptRoleReady } = require("./promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { OBSERVATION_SCHEMA_VERSION } = require("../visualResearch/observationSchema");
const { providerContract } = require("../visualResearch/providerQuote");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

function configuredCost(env, key, allowImplicitZero) {
  const raw = String(env?.[key] ?? "").trim();
  if (!raw && allowImplicitZero) return 0;
  const amount = Number(raw);
  if (!raw || !Number.isFinite(amount) || amount < 0) {
    throw createHttpError(503, "VISUAL_RESEARCH_PRICING_NOT_CONFIGURED", "Visual research provider pricing is not configured");
  }
  return amount;
}

function resolveVisualResearchProviderContract({
  manifestDigest,
  ontologyVersion = VISUAL_ONTOLOGY_VERSION,
  analysisContractVersion = OBSERVATION_SCHEMA_VERSION,
  researchQuestion,
  roleConfig = assertPromptRoleReady("visual_analyzer"),
  env = process.env
}) {
  const mock = roleConfig.provider === "mock";
  return providerContract({
    roleConfig,
    observationCostCny: configuredCost(env, "VISUAL_RESEARCH_OBSERVATION_COST_CNY", mock),
    synthesisCostCny: configuredCost(env, "VISUAL_RESEARCH_SYNTHESIS_COST_CNY", mock),
    manifestDigest,
    ontologyVersion,
    analysisContractVersion,
    researchQuestion
  });
}

module.exports = { resolveVisualResearchProviderContract };
