const { createHttpError } = require("../utils/errors");

const PROMPT_AGENT_REQUIRED_KEYS = Object.freeze([
  "PROMPT_AGENT_BASE_URL",
  "PROMPT_AGENT_API_KEY",
  "PROMPT_AGENT_MODEL"
]);

function value(env, key) {
  return String(env?.[key] || "").trim();
}

function getPromptAgentReadiness(env = process.env) {
  const provider = value(env, "PROMPT_AGENT_PROVIDER").toLowerCase() || "mock";
  if (provider === "mock") return { status: "MOCK", provider, missing: [] };
  const missing = PROMPT_AGENT_REQUIRED_KEYS.filter((key) => !value(env, key));
  return {
    status: missing.length ? "MISCONFIGURED" : "READY",
    provider,
    missing
  };
}

function assertPromptAgentReady(env = process.env) {
  const readiness = getPromptAgentReadiness(env);
  if (readiness.status === "MISCONFIGURED") {
    throw createHttpError(
      503,
      "PROMPT_AGENT_CONFIGURATION_ERROR",
      "Prompt optimization provider is not configured",
      { provider: readiness.provider, missing: readiness.missing }
    );
  }
  return readiness;
}

module.exports = {
  PROMPT_AGENT_REQUIRED_KEYS,
  assertPromptAgentReady,
  getPromptAgentReadiness
};
