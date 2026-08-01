const mockAgent = require("./mockTemuPromptAgent");
const openaiCompatibleAgent = require("./openaiCompatibleTemuPromptAgent");
const { assertPromptRoleReady } = require("../config/promptModelRoles");

function getPromptAgent() {
  const config = assertPromptRoleReady("creative_planner");
  return config.provider === "mock" ? mockAgent : openaiCompatibleAgent;
}

async function planSlots(input) {
  return getPromptAgent().planSlots(input);
}

module.exports = {
  getPromptAgent,
  planSlots
};
