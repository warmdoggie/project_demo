const { generateWithConfig } = require("./openaiCompatibleProvider");

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// OpenAI is one consumer of the shared OpenAI-compatible image transport.
async function generate(input) {
  return generateWithConfig(input, {
    apiKey: process.env.OPENAI_API_KEY,
    apiKeyName: "OPENAI_API_KEY",
    baseURL: process.env.OPENAI_BASE_URL,
    imageModel: process.env.OPENAI_IMAGE_MODEL,
    proxyUrl: process.env.OPENAI_PROXY_URL,
    timeoutMs: numberFromEnv("OPENAI_TIMEOUT_MS", 300000),
    maxRetries: numberFromEnv("OPENAI_MAX_RETRIES", 1),
    providerLabel: "openai",
    filePrefix: "openai"
  });
}

module.exports = {
  generate
};
