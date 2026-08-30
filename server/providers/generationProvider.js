const mockProvider = require("./mockProvider");
const openaiProvider = require("./openaiProvider");
const geminiProvider = require("./geminiProvider");
const apimartProvider = require("./apimartProvider");
const tosProvider = require("./tosProvider");
const { createHttpError } = require("../utils/errors");
const { assertPrecisionCapabilities } = require("./precisionProviderCapabilities");

const providers = {
  mock: mockProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  apimart: apimartProvider,
  tos: tosProvider
};

function resolveProviderName(input = {}) {
  const operationMode = String(input.operationMode || "").trim();
  const acceptedTask = Boolean(String(input.upstreamTaskId || "").trim());
  if (input.pipelineVersion === "identity_creative_v1" || acceptedTask || ["guided_edit", "exact_edit"].includes(operationMode)) {
    return input.modelConfig?.provider || process.env.AI_PROVIDER || "mock";
  }
  return input.modelConfig?.provider || process.env.AI_PROVIDER || "mock";
}

function assertSupports(input = {}) {
  const providerName = resolveProviderName(input);
  if (input.operationMode === "exact_edit") {
    const replacementCount = Array.isArray(input.assetRoles?.replacementReferenceIds)
      ? input.assetRoles.replacementReferenceIds.length
      : 0;
    assertPrecisionCapabilities(providerName, {
      exactEdit: true,
      multipleReferences: replacementCount > 0,
      roleAwareInputs: true,
      editRegion: Boolean(input.editRegion)
    }, input);
  }
  return providerName;
}

async function generate(input) {
  const providerName = assertSupports(input);
  const provider = providers[providerName];

  if (!provider) {
    throw createHttpError(400, "VALIDATION_ERROR", `Generation provider ${providerName} is not supported`);
  }

  return provider.generate(input);
}

async function compileRequest(input) {
  const providerName = assertSupports(input);
  const provider = providers[providerName];
  if (!provider?.compileRequest) {
    throw createHttpError(409, "PROVIDER_CAPABILITY_UNSUPPORTED", `Generation provider ${providerName} does not expose the required request compiler`);
  }
  return provider.compileRequest(input);
}

module.exports = {
  assertSupports,
  compileRequest,
  generate,
  resolveProviderName
};
