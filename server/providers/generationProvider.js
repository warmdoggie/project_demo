const mockProvider = require("./mockProvider");
const { createHttpError } = require("../utils/errors");

const providers = {
  mock: mockProvider
};

async function generate(input) {
  const providerName = input.modelConfig?.provider || "mock";
  const provider = providers[providerName];

  if (!provider) {
    throw createHttpError(400, "VALIDATION_ERROR", `Generation provider ${providerName} is not supported`);
  }

  return provider.generate(input);
}

module.exports = {
  generate
};
