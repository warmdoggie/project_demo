const mockProvider = require("./mockProvider");
const openaiProvider = require("./openaiProvider");
const geminiProvider = require("./geminiProvider");
const apimartProvider = require("./apimartProvider");
const { createHttpError } = require("../utils/errors");

const providers = {
  mock: mockProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  apimart: apimartProvider
};

async function generate(input) {
  const providerName = process.env.AI_PROVIDER || input.modelConfig?.provider || "mock";
  const provider = providers[providerName];

  if (!provider) {
    throw createHttpError(400, "VALIDATION_ERROR", `Generation provider ${providerName} is not supported`);
  }

  return provider.generate(input);
}

module.exports = {
  generate
};
