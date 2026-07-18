const mockAgent = require("./mockTemuPromptAgent");
const apimartAgent = require("./apimartTemuPromptAgent");
const { createHttpError } = require("../utils/errors");
const { assertPromptAgentReady } = require("../config/providerReadiness");

function getPromptAgent() {
  const provider = String(process.env.PROMPT_AGENT_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return mockAgent;
  if (provider === "apimart") {
    assertPromptAgentReady();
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
