const { createHttpError } = require("../utils/errors");

const ROLE_SPECS = Object.freeze({
  // visual_analyzer carries the largest structured output in the system: a full ontology annotation
  // is one six-key entry per applicable field (66 entries for a single hero slot), each with a value,
  // an evidence rectangle and a note. Without explicit budgets the vision contract falls back to
  // 3000 tokens / 120s and the call either truncates mid-JSON or times out, so this role declares its
  // own output budget instead of inheriting the shared text-agent one.
  visual_analyzer: Object.freeze({
    providerKey: "VISUAL_ANALYZER_PROVIDER",
    modelKey: "VISUAL_ANALYZER_MODEL",
    maxTokensKey: "VISUAL_ANALYZER_MAX_TOKENS",
    defaultMaxTokens: 16000,
    timeoutKey: "VISUAL_ANALYZER_TIMEOUT_MS",
    defaultTimeoutMs: 300000,
    requiresImages: true,
    structuredOutput: true
  }),
  // The two suite planning roles also emit large structured output. `creative_concept_planner` returns
  // one style contract whose every field is free descriptive text, and `layout_planner` returns six
  // creative plans in a single response. Both measurably exceed the shared 4000-token text budget: with
  // the default, a six-plan request came back with two plans and the other four silently degraded to
  // fallbacks. Same failure class as the annotation path, same fix.
  creative_concept_planner: Object.freeze({
    providerKey: "CREATIVE_CONCEPT_PLANNER_PROVIDER",
    modelKey: "CREATIVE_CONCEPT_PLANNER_MODEL",
    maxTokensKey: "CREATIVE_CONCEPT_PLANNER_MAX_TOKENS",
    defaultMaxTokens: 8000,
    requiresImages: false,
    structuredOutput: true,
    responsesApi: true
  }),
  layout_planner: Object.freeze({
    providerKey: "LAYOUT_PLANNER_PROVIDER",
    modelKey: "LAYOUT_PLANNER_MODEL",
    maxTokensKey: "LAYOUT_PLANNER_MAX_TOKENS",
    defaultMaxTokens: 12000,
    requiresImages: false,
    structuredOutput: true,
    responsesApi: true
  }),
  copy_agent: Object.freeze({ providerKey: "COPY_AGENT_PROVIDER", modelKey: "COPY_AGENT_MODEL", requiresImages: false, structuredOutput: true }),
  creative_critic: Object.freeze({ providerKey: "CREATIVE_CRITIC_PROVIDER", modelKey: "CREATIVE_CRITIC_MODEL", requiresImages: false, structuredOutput: true })
});
const LEGACY_ROLE_SPECS = Object.freeze({
  creative_planner: Object.freeze({ providerKey: "CREATIVE_PLANNER_PROVIDER", modelKey: "CREATIVE_PLANNER_MODEL", requiresImages: false, structuredOutput: true })
});
const CONFIGURED_ROLE_SPECS = Object.freeze({ ...ROLE_SPECS, ...LEGACY_ROLE_SPECS });

function value(env, key) {
  return String(env?.[key] || "").trim();
}

function positiveInteger(value) {
  const configured = Number(value);
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : undefined;
}

function roleMaxTokens(roleSpec, env) {
  if (!roleSpec?.defaultMaxTokens) return undefined;
  return positiveInteger(value(env, roleSpec.maxTokensKey)) ?? roleSpec.defaultMaxTokens;
}

function roleTimeoutMs(roleSpec, env) {
  if (!roleSpec?.defaultTimeoutMs) return undefined;
  return positiveInteger(value(env, roleSpec.timeoutKey)) ?? roleSpec.defaultTimeoutMs;
}

function spec(role) {
  const resolved = ROLE_SPECS[role] || LEGACY_ROLE_SPECS[role];
  if (!resolved) throw createHttpError(500, "CONFIGURATION_ERROR", `Unknown prompt model role: ${role}`);
  return resolved;
}

function promptApiStyle(provider, model) {
  return /^gpt-5\.6(?:-|$)/i.test(String(model || "").trim()) || String(provider || "").trim().toLowerCase() === "openai-responses"
    ? "responses"
    : "chat_completions";
}

function isValidPromptProviderId(provider) {
  return /^[a-z0-9_-]+$/i.test(String(provider || ""));
}

function providerEnvPrefix(provider) {
  if (!isValidPromptProviderId(provider)) return null;
  return `PROMPT_PROVIDER_${String(provider).toUpperCase().replace(/-/g, "_")}`;
}

function getPromptRoleConfig(role, env = process.env) {
  const roleSpec = spec(role);
  const provider = value(env, roleSpec.providerKey).toLowerCase();
  const prefix = providerEnvPrefix(provider);
  const model = value(env, roleSpec.modelKey);
  const apiStyle = LEGACY_ROLE_SPECS[role] ? "chat_completions" : promptApiStyle(provider, model);
  const apiStyleSupported = apiStyle !== "responses" || roleSpec.responsesApi === true;
  const defaultPath = apiStyle === "responses" && apiStyleSupported ? "/responses" : "/chat/completions";
  const configuredPath = prefix ? value(env, `${prefix}_PATH`) : "";
  return {
    role,
    provider,
    providerKey: roleSpec.providerKey,
    baseUrl: prefix ? value(env, `${prefix}_BASE_URL`) : "",
    apiKey: prefix ? value(env, `${prefix}_API_KEY`) : "",
    model,
    modelKey: roleSpec.modelKey,
    maxTokens: roleMaxTokens(roleSpec, env),
    timeoutMs: roleTimeoutMs(roleSpec, env),
    path: apiStyleSupported ? configuredPath || defaultPath : "/chat/completions",
    proxyUrl: prefix ? value(env, `${prefix}_PROXY_URL`) : "",
    disableThinking: provider === "apimart" && apiStyle === "chat_completions"
      && (role === "layout_planner" || (/^qwen/i.test(model) && ["creative_concept_planner", "copy_agent"].includes(role))),
    requiresImages: roleSpec.requiresImages,
    structuredOutput: roleSpec.structuredOutput,
    apiStyle,
    apiStyleSupported
  };
}

function getPromptRoleReadiness(role, env = process.env) {
  const config = getPromptRoleConfig(role, env);
  if (!config.provider) {
    return { status: "MISCONFIGURED", role, provider: "", missing: [config.providerKey], invalid: [] };
  }
  if (!isValidPromptProviderId(config.provider)) {
    return { status: "MISCONFIGURED", role, provider: config.provider, missing: [], invalid: [config.providerKey] };
  }
  if (config.provider === "mock") {
    return { status: "MOCK", role, provider: "mock", missing: [], invalid: [] };
  }
  if (!config.apiStyleSupported) {
    return {
      status: "MISCONFIGURED",
      role,
      provider: config.provider,
      missing: [],
      invalid: [config.modelKey],
      reason: "RESPONSES_API_UNSUPPORTED_FOR_ROLE"
    };
  }
  const prefix = providerEnvPrefix(config.provider);
  const required = [
    [config.modelKey, config.model],
    [`${prefix}_BASE_URL`, config.baseUrl],
    [`${prefix}_API_KEY`, config.apiKey]
  ];
  const missing = required.filter(([, configured]) => !configured).map(([key]) => key);
  return { status: missing.length ? "MISCONFIGURED" : "READY", role, provider: config.provider, missing, invalid: [] };
}

function assertPromptRoleReady(role, env = process.env) {
  const readiness = getPromptRoleReadiness(role, env);
  if (readiness.status === "MISCONFIGURED") {
    throw createHttpError(503, "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt model role is not configured", readiness);
  }
  return getPromptRoleConfig(role, env);
}

module.exports = {
  ROLE_SPECS,
  CONFIGURED_ROLE_SPECS,
  assertPromptRoleReady,
  getPromptRoleConfig,
  getPromptRoleReadiness,
  isValidPromptProviderId,
  promptApiStyle,
  providerEnvPrefix,
  roleMaxTokens,
  roleTimeoutMs
};
