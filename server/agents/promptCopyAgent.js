const mockAgent = require("./mockPromptCopyAgent");
const openaiCompatibleAgent = require("./openaiCompatiblePromptCopyAgent");
const { assertPromptRoleReady } = require("../config/promptModelRoles");

function getPromptCopyAgent() {
  const config = assertPromptRoleReady("copy_agent");
  return config.provider === "mock" ? mockAgent : openaiCompatibleAgent;
}

function suggestCopies(input) {
  return getPromptCopyAgent().suggestCopies(input);
}

module.exports = { getPromptCopyAgent, suggestCopies };
