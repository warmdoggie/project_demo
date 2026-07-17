const mockAgent = require("./mockTemuPromptAgent");
const apimartAgent = require("./apimartTemuPromptAgent");
const { createHttpError } = require("../utils/errors");

function getPromptAgent() {
  const provider = String(process.env.PROMPT_AGENT_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return mockAgent;
  if (provider === "apimart") {
    const missing = ["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", "PROMPT_AGENT_MODEL"]
      .filter((key) => !String(process.env[key] || "").trim());
    if (missing.length) {
      throw createHttpError(500, "CONFIGURATION_ERROR", "Prompt agent configuration is incomplete", { missing });
    }
    return apimartAgent;
  }
  throw createHttpError(500, "CONFIGURATION_ERROR", `Unsupported prompt agent provider: ${provider}`);
}

async function planSlots(input) {
  return getPromptAgent().planSlots(input);
}

module.exports = {
  getPromptAgent,
  planSlots
};
