const mockAgent = require("./mockPromptCopyAgent");
const apimartAgent = require("./apimartPromptCopyAgent");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");

function getPromptCopyAgent() {
  const provider = String(process.env.PROMPT_AGENT_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return mockAgent;
  if (provider === "apimart") {
    assertPromptRoleReady("copy_agent");
    return apimartAgent;
  }
  throw createHttpError(500, "CONFIGURATION_ERROR", `Unsupported prompt copy agent provider: ${provider}`);
}

function suggestCopies(input) {
  return getPromptCopyAgent().suggestCopies(input);
}

module.exports = { getPromptCopyAgent, suggestCopies };
