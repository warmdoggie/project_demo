const { assertPromptRoleReady, getPromptRoleReadiness } = require("./promptModelRoles");

const PROMPT_AGENT_REQUIRED_KEYS = Object.freeze(["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", "CREATIVE_PLANNER_MODEL"]);

function getPromptAgentReadiness(env = process.env) {
  return getPromptRoleReadiness("creative_planner", env);
}

function assertPromptAgentReady(env = process.env) {
  assertPromptRoleReady("creative_planner", env);
  return getPromptAgentReadiness(env);
}

module.exports = {
  PROMPT_AGENT_REQUIRED_KEYS,
  assertPromptAgentReady,
  getPromptAgentReadiness
};
