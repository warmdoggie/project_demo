const mockProvider = require("./mockProvider");
const openaiProvider = require("./openaiProvider");
const geminiProvider = require("./geminiProvider");
const apimartProvider = require("./apimartProvider");
const { createHttpError } = require("../utils/errors");
const { assertPrecisionCapabilities } = require("./precisionProviderCapabilities");

const providers = {
  mock: mockProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  apimart: apimartProvider
};

function resolveProviderName(input = {}) {
  const operationMode = String(input.operationMode || "").trim();
  const acceptedTask = Boolean(String(input.upstreamTaskId || "").trim());
  if (acceptedTask || ["guided_edit", "exact_edit"].includes(operationMode)) {
    return input.modelConfig?.provider || process.env.AI_PROVIDER || "mock";
  }
  return process.env.AI_PROVIDER || input.modelConfig?.provider || "mock";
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
    });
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

module.exports = {
  assertSupports,
  generate,
  resolveProviderName
};
