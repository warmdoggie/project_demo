const { assertPromptRoleReady, getPromptRoleReadiness } = require("./promptModelRoles");

const PROMPT_AGENT_REQUIRED_KEYS = Object.freeze(["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", "CREATIVE_PLANNER_MODEL"]);
const FIDELITY_REQUIRED_KEYS = Object.freeze(["FIDELITY_BASE_URL", "FIDELITY_API_KEY", "FIDELITY_MODEL"]);

function getPromptAgentReadiness(env = process.env) {
  return getPromptRoleReadiness("creative_planner", env);
}

function assertPromptAgentReady(env = process.env) {
  assertPromptRoleReady("creative_planner", env);
  return getPromptAgentReadiness(env);
}

function getFidelityReadiness(env = process.env) {
  const provider = String(env.FIDELITY_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return { status: "MOCK", provider, missing: [] };
  if (!["apimart", "openai-compatible"].includes(provider)) {
    return { status: "MISCONFIGURED", provider, missing: ["FIDELITY_PROVIDER"] };
  }
  const resolved = {
    FIDELITY_BASE_URL: env.FIDELITY_BASE_URL || env.APIMART_BASE_URL,
    FIDELITY_API_KEY: env.FIDELITY_API_KEY || env.APIMART_API_KEY,
    FIDELITY_MODEL: env.FIDELITY_MODEL
  };
  const missing = FIDELITY_REQUIRED_KEYS.filter((key) => !String(resolved[key] || "").trim());
  return { status: missing.length ? "MISCONFIGURED" : "READY", provider, missing };
}

function assertFidelityReady(env = process.env) {
  const readiness = getFidelityReadiness(env);
  if (readiness.status !== "READY") {
    const error = new Error(`Fidelity provider is not ready: ${readiness.missing.join(", ") || readiness.status}`);
    error.code = "FIDELITY_CONFIGURATION_ERROR";
    error.details = readiness;
    throw error;
  }
  return readiness;
}

module.exports = {
  FIDELITY_REQUIRED_KEYS,
  PROMPT_AGENT_REQUIRED_KEYS,
  assertFidelityReady,
  assertPromptAgentReady,
  getFidelityReadiness,
  getPromptAgentReadiness
};
