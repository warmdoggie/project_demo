const { createHttpError } = require("../utils/errors");

const ROLE_SPECS = Object.freeze({
  visual_analyzer: Object.freeze({ modelKey: "VISUAL_ANALYZER_MODEL", requiresImages: true, structuredOutput: true }),
  creative_planner: Object.freeze({ modelKey: "CREATIVE_PLANNER_MODEL", requiresImages: false, structuredOutput: true }),
  copy_agent: Object.freeze({ modelKey: "COPY_AGENT_MODEL", requiresImages: false, structuredOutput: true }),
  patch_agent: Object.freeze({ modelKey: "PATCH_MODEL", requiresImages: false, structuredOutput: true }),
  evaluator: Object.freeze({ modelKey: "EVALUATOR_MODEL", requiresImages: true, structuredOutput: true })
});

function value(env, key) {
  return String(env?.[key] || "").trim();
}

function spec(role) {
  const resolved = ROLE_SPECS[role];
  if (!resolved) throw createHttpError(500, "CONFIGURATION_ERROR", `Unknown prompt model role: ${role}`);
  return resolved;
}

function getPromptRoleConfig(role, env = process.env) {
  const roleSpec = spec(role);
  return {
    role,
    provider: value(env, "PROMPT_AGENT_PROVIDER").toLowerCase() || "mock",
    baseUrl: value(env, "PROMPT_AGENT_BASE_URL"),
    apiKey: value(env, "PROMPT_AGENT_API_KEY"),
    model: value(env, roleSpec.modelKey),
    modelKey: roleSpec.modelKey,
    path: value(env, "PROMPT_AGENT_PATH") || "/chat/completions",
    proxyUrl: value(env, "PROMPT_AGENT_PROXY_URL") || value(env, "APIMART_PROXY_URL"),
    requiresImages: roleSpec.requiresImages,
    structuredOutput: roleSpec.structuredOutput
  };
}

function getPromptRoleReadiness(role, env = process.env) {
  const config = getPromptRoleConfig(role, env);
  if (config.provider === "mock") return { status: "MOCK", role, provider: "mock", missing: [] };
  const missing = ["PROMPT_AGENT_BASE_URL", "PROMPT_AGENT_API_KEY", config.modelKey]
    .filter((key) => !value(env, key));
  return { status: missing.length ? "MISCONFIGURED" : "READY", role, provider: config.provider, missing };
}

function assertPromptRoleReady(role, env = process.env) {
  const readiness = getPromptRoleReadiness(role, env);
  if (readiness.status === "MISCONFIGURED") {
    throw createHttpError(503, "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt model role is not configured", readiness);
  }
  return getPromptRoleConfig(role, env);
}

module.exports = { ROLE_SPECS, assertPromptRoleReady, getPromptRoleConfig, getPromptRoleReadiness };
