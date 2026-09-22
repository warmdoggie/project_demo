const SUPPORTED_STORAGE_DRIVERS = new Set(["postgres"]);
const SUPPORTED_AI_PROVIDERS = new Set(["mock", "openai", "gemini", "apimart"]);
const SUPPORTED_FIDELITY_PROVIDERS = new Set(["mock", "apimart", "openai-compatible"]);
const RETIRED_IMAGE_MODELS = new Set(["gemini-2.5-flash-image-preview", "gemini-3-pro-image-preview", "gemini-3.1-flash-image-preview"]);
const { resolveModelContract } = require("../providers/apimartPrecisionContract");
const { NANO_BANANA_MODELS, NANO_BODY_KEYS } = require("../providers/nanoBananaRequestCompiler");
const { isFidelityVerificationEnabled } = require("./fidelityVerificationPolicy");
const { IDENTITY_CREATIVE_VERSION_BUNDLE } = require("../services/promptExecutionPackage");
const { CONFIGURED_ROLE_SPECS, getPromptRoleReadiness, isValidPromptProviderId, promptApiStyle } = require("./promptModelRoles");

const IDENTITY_ONLY_ROLES = new Set(["creative_concept_planner", "layout_planner", "creative_critic"]);
const REQUIRED_IDENTITY_ROLES = Object.freeze(["visual_analyzer", "creative_concept_planner", "layout_planner", "copy_agent"]);
const EXPECTED_NANO_BODY_KEYS = Object.freeze(["model", "prompt", "size", "n", "resolution", "image_urls"]);
const EXPECTED_IDENTITY_VERSIONS = Object.freeze({
  compilerVersion: "identity-creative-prompt-compiler-v1",
  identitySchemaVersion: "product-identity-ir-v2",
  creativeSchemaVersion: "identity-creative-item-v1",
  layoutSchemaVersion: "layout-ir-v1"
});

function isTrue(value) {
  return String(value || "").toLowerCase() === "true";
}

function positiveInteger(env, key, fallback, minimum = 1) {
  const raw = env[key] ?? String(fallback);
  const value = Number(raw);
  return Number.isInteger(value) && value >= minimum
    ? null
    : `${key} must be an integer greater than or equal to ${minimum}`;
}

function boundedProductionInteger(env, key, fallback, maximum) {
  const value = Number(env[key] ?? String(fallback));
  return Number.isInteger(value) && value >= 1 && value <= maximum
    ? null
    : `${key} must be an integer between 1 and ${maximum} in production`;
}

function validateRuntimeConfig(env = process.env) {
  const errors = [];
  const warnings = [];
  const isProduction = env.NODE_ENV === "production";
  const storageDriver = env.STORAGE_DRIVER || "postgres";
  const aiProvider = env.AI_PROVIDER || "mock";
  const fidelityProvider = env.FIDELITY_PROVIDER || "mock";
  const precisionFidelityProvider = env.PRECISION_FIDELITY_PROVIDER || "mock";
  const fidelityVerificationEnabled = isFidelityVerificationEnabled(env);
  const backgroundRemovalEnabled = isTrue(env.BACKGROUND_REMOVAL_ENABLED);
  const objectStorageDriver = env.OBJECT_STORAGE_DRIVER || "local";
  const promptPipelineDefault = String(env.PROMPT_PIPELINE_DEFAULT || "legacy_v5").trim();
  const identitySwitchRaw = env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED === undefined
    ? "false" : String(env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED).trim().toLowerCase();
  const identityCreativeEnabled = identitySwitchRaw === "true";
  const commerceLingxingMode = String(env.COMMERCE_LINGXING_MODE || "disabled").trim().toLowerCase();

  if (!["disabled", "fixture", "live"].includes(commerceLingxingMode)) {
    errors.push("COMMERCE_LINGXING_MODE must be one of: disabled, fixture, live");
  }
  if (isProduction && commerceLingxingMode === "fixture") {
    errors.push("COMMERCE_LINGXING_MODE=fixture is not allowed in production");
  }
  if (commerceLingxingMode === "live") {
    for (const key of ["LINGXING_APP_ID", "LINGXING_APP_SECRET"]) {
      if (!String(env[key] || "").trim()) errors.push(`${key} is required when COMMERCE_LINGXING_MODE=live`);
    }
  }

  const trafficRefreshLeaseError = positiveInteger(env, "COMMERCE_TRAFFIC_REFRESH_LEASE_MS", 300000, 60000);
  if (trafficRefreshLeaseError) errors.push(trafficRefreshLeaseError);

  const generatedImageMaxBytesError = positiveInteger(env, "GENERATED_IMAGE_MAX_BYTES", 31457280, 1);
  if (generatedImageMaxBytesError) errors.push(generatedImageMaxBytesError);
  const generationConcurrencyError = positiveInteger(env, "GENERATION_GLOBAL_CONCURRENCY", 12, 1);
  if (generationConcurrencyError) errors.push(generationConcurrencyError);
  const generationTaskConcurrencyError = positiveInteger(env, "GENERATION_TASK_CONCURRENCY", 6, 1);
  if (generationTaskConcurrencyError) errors.push(generationTaskConcurrencyError);

  for (const key of ["GEMINI_IMAGE_MODEL", "PREVIEW_IMAGE_MODEL", "FINAL_IMAGE_MODEL"]) {
    if (RETIRED_IMAGE_MODELS.has(String(env[key] || "").trim())) errors.push(`${key} uses a retired preview image model`);
  }

  if (!SUPPORTED_STORAGE_DRIVERS.has(storageDriver)) {
    errors.push(`STORAGE_DRIVER must be one of: ${[...SUPPORTED_STORAGE_DRIVERS].join(", ")}`);
  }
  if (!env.DATABASE_URL) {
    errors.push("DATABASE_URL is required when STORAGE_DRIVER=postgres");
  }
  if (!SUPPORTED_AI_PROVIDERS.has(aiProvider)) {
    errors.push(`AI_PROVIDER must be one of: ${[...SUPPORTED_AI_PROVIDERS].join(", ")}`);
  }
  if (!["legacy_v5", "identity_creative_v1"].includes(promptPipelineDefault)) {
    errors.push("PROMPT_PIPELINE_DEFAULT must be one of: legacy_v5, identity_creative_v1");
  }
  if (!["true", "false"].includes(identitySwitchRaw)) {
    errors.push("PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED must be true or false");
  }
  if (promptPipelineDefault === "identity_creative_v1" && !identityCreativeEnabled) {
    errors.push("PROMPT_PIPELINE_DEFAULT cannot be identity_creative_v1 when PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED is false");
  }
  for (const [role, roleSpec] of Object.entries(CONFIGURED_ROLE_SPECS)) {
    if (IDENTITY_ONLY_ROLES.has(role) && !identityCreativeEnabled) continue;
    const provider = String(env[roleSpec.providerKey] || "").trim();
    const model = String(env[roleSpec.modelKey] || "").trim();
    if (provider && !isValidPromptProviderId(provider)) {
      errors.push(`${roleSpec.providerKey} must contain only letters, digits, underscores, or hyphens`);
    }
    if (role !== "creative_planner" && provider && promptApiStyle(provider, model) === "responses" && roleSpec.responsesApi !== true) {
      errors.push(`${roleSpec.modelKey} requires a Responses adapter for ${role}`);
    }
  }
  if (identityCreativeEnabled) {
    if (aiProvider !== "apimart") errors.push("AI_PROVIDER=apimart is required when identity_creative_v1 is enabled");
    const imageModel = String(env.APIMART_IMAGE_MODEL || "").trim().toLowerCase();
    if (!NANO_BANANA_MODELS.has(imageModel)) {
      errors.push("APIMART_IMAGE_MODEL must be a verified Nano Banana Pro model when identity_creative_v1 is enabled");
    }
    for (const role of REQUIRED_IDENTITY_ROLES) {
      const readiness = getPromptRoleReadiness(role, env);
      if (readiness.status === "MISCONFIGURED") {
        for (const key of [...readiness.missing, ...readiness.invalid]) {
          errors.push(`${key} is required and must support the configured API style when identity_creative_v1 is enabled`);
        }
      }
      if (isProduction && readiness.status === "MOCK") {
        errors.push(`${role} must use a real Provider in production when identity_creative_v1 is enabled`);
      }
    }
    if (JSON.stringify(NANO_BODY_KEYS) !== JSON.stringify(EXPECTED_NANO_BODY_KEYS)) {
      errors.push("identity_creative_v1 Nano request contract does not match nano-banana-generation-v1");
    }
    if (JSON.stringify(IDENTITY_CREATIVE_VERSION_BUNDLE) !== JSON.stringify(EXPECTED_IDENTITY_VERSIONS)) {
      errors.push("identity_creative_v1 pipeline version bundle is unsupported");
    }
    for (const [key, expected] of [
      ["APIMART_IMAGE_GENERATION_PATH", "/images/generations"],
      ["APIMART_IMAGE_SIZE_PARAMETER", "aspect_ratio"],
      ["APIMART_REFERENCE_IMAGES_PARAMETER", "image_urls"]
    ]) {
      if (env[key] !== undefined && String(env[key]).trim() !== expected) {
        errors.push(`${key} must equal ${expected} when identity_creative_v1 is enabled`);
      }
    }
    if (isProduction && fidelityProvider === "mock") {
      errors.push("FIDELITY_PROVIDER must use a real vision provider when identity_creative_v1 is enabled in production");
    }
  }
  if (fidelityVerificationEnabled && !SUPPORTED_FIDELITY_PROVIDERS.has(fidelityProvider)) {
    errors.push(`FIDELITY_PROVIDER must be one of: ${[...SUPPORTED_FIDELITY_PROVIDERS].join(", ")}`);
  }
  if (fidelityVerificationEnabled && aiProvider === "apimart" && fidelityProvider === "mock") {
    errors.push("FIDELITY_PROVIDER must use a real vision provider when AI_PROVIDER=apimart");
  }
  if (fidelityVerificationEnabled && !SUPPORTED_FIDELITY_PROVIDERS.has(precisionFidelityProvider)) {
    errors.push(`PRECISION_FIDELITY_PROVIDER must be one of: ${[...SUPPORTED_FIDELITY_PROVIDERS].join(", ")}`);
  }
  const promptTemperature = Number(env.PROMPT_AGENT_TEMPERATURE ?? 0.3);
  if (!Number.isFinite(promptTemperature) || promptTemperature < 0 || promptTemperature > 2) {
    errors.push("PROMPT_AGENT_TEMPERATURE must be a number between 0 and 2");
  }
  const promptMaxTokensError = positiveInteger(env, "PROMPT_AGENT_MAX_TOKENS", 4000, 1);
  if (promptMaxTokensError) errors.push(promptMaxTokensError);
  const promptPreviewError = positiveInteger(env, "PROMPT_RESPONSE_PREVIEW_MAX_CHARS", 4000, 1);
  if (promptPreviewError) errors.push(promptPreviewError);
  if (Number(env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS ?? 4000) > 4000) {
    errors.push("PROMPT_RESPONSE_PREVIEW_MAX_CHARS must be at most 4000");
  }
  const promptRepairAttempts = Number(env.PROMPT_SCHEMA_REPAIR_ATTEMPTS ?? 1);
  if (!Number.isInteger(promptRepairAttempts) || promptRepairAttempts !== 1) {
    errors.push("PROMPT_SCHEMA_REPAIR_ATTEMPTS must equal 1");
  }
  if (fidelityVerificationEnabled && ["apimart", "openai-compatible"].includes(fidelityProvider)) {
    const fidelityRequirements = [
      ["FIDELITY_BASE_URL", env.FIDELITY_BASE_URL || env.APIMART_BASE_URL],
      ["FIDELITY_API_KEY", env.FIDELITY_API_KEY || env.APIMART_API_KEY],
      ["FIDELITY_MODEL", env.FIDELITY_MODEL]
    ];
    for (const [key, configured] of fidelityRequirements) {
      if (!configured) errors.push(`${key} is required when FIDELITY_PROVIDER=${fidelityProvider}`);
    }
  }
  const fidelityThreshold = Number(env.FIDELITY_SCORE_THRESHOLD ?? 0.85);
  if (fidelityVerificationEnabled && (!Number.isFinite(fidelityThreshold) || fidelityThreshold < 0 || fidelityThreshold > 1)) {
    errors.push("FIDELITY_SCORE_THRESHOLD must be a number between 0 and 1");
  }
  if (backgroundRemovalEnabled) {
    const backgroundRemovalUrl = String(env.BACKGROUND_REMOVAL_URL || "http://127.0.0.1:8001");
    try {
      const parsed = new URL(backgroundRemovalUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("unsupported protocol");
    } catch (error) {
      errors.push("BACKGROUND_REMOVAL_URL must be a valid HTTP or HTTPS URL");
    }
    for (const [key, fallback] of [
      ["BACKGROUND_REMOVAL_TIMEOUT_MS", 120000],
      ["BACKGROUND_REMOVAL_CONCURRENCY", 1],
      ["BACKGROUND_REMOVAL_RESULT_MAX_BYTES", 31457280]
    ]) {
      const validationError = positiveInteger(env, key, fallback, 1);
      if (validationError) errors.push(validationError);
    }
  }

  const requiredProviderKeys = {
    openai: ["OPENAI_API_KEY"],
    gemini: ["GEMINI_API_KEY"],
    apimart: ["APIMART_API_KEY", "APIMART_BASE_URL", "APIMART_IMAGE_MODEL"]
  };
  for (const key of requiredProviderKeys[aiProvider] || []) {
    if (!env[key]) errors.push(`${key} is required when AI_PROVIDER=${aiProvider}`);
  }
  if (aiProvider === "apimart") {
    const numericSettings = [
      ["APIMART_SUBMIT_MAX_ATTEMPTS", 3, 1],
      ["APIMART_POLL_ERROR_RETRIES", 5, 1],
      ["APIMART_TASK_RECOVERY_WINDOW_MS", 1800000, 60000],
      ["APIMART_SLOT_MAX_ATTEMPTS", 3, 1]
    ];
    for (const [key, fallback, minimum] of numericSettings) {
      const error = positiveInteger(env, key, fallback, minimum);
      if (error) errors.push(error);
    }
  }
  if (isTrue(env.APIMART_EXACT_EDIT_ENABLED)) {
    for (const key of ["APIMART_API_KEY", "APIMART_BASE_URL", "APIMART_IMAGE_MODEL"]) {
      if (!env[key]) errors.push(`${key} is required when APIMART_EXACT_EDIT_ENABLED=true`);
    }
    if (env.APIMART_IMAGE_MODEL && !resolveModelContract(env.APIMART_IMAGE_MODEL)) {
      errors.push("APIMART_IMAGE_MODEL must have a verified precision region contract when APIMART_EXACT_EDIT_ENABLED=true");
    }
  }

  if (isProduction) {
    if (!env.SESSION_SECRET || env.SESSION_SECRET === "dev-session-secret-change-me" || env.SESSION_SECRET === "change-this-session-secret") {
      errors.push("SESSION_SECRET must be set to a non-default value in production");
    }
    if (env.ALLOWED_ORIGINS !== "https://frame.heciai.net") errors.push("ALLOWED_ORIGINS=https://frame.heciai.net is required in production");
    if (!isTrue(env.AUTH_REQUIRED)) errors.push("AUTH_REQUIRED=true is required in production");
    if (objectStorageDriver !== "oss") errors.push("OBJECT_STORAGE_DRIVER=oss is required in production");
    if (env.OSS_REGION !== "oss-cn-heyuan") errors.push("OSS_REGION=oss-cn-heyuan is required in production");
    if (env.OSS_BUCKET !== "heci-002") errors.push("OSS_BUCKET=heci-002 is required in production");
    if (!/^https:\/\/oss-cn-heyuan-internal\.aliyuncs\.com\/?$/.test(String(env.OSS_ENDPOINT || ""))) {
      errors.push("OSS_ENDPOINT must use the Heyuan internal endpoint in production");
    }
    if (!/^https:\/\/oss-cn-heyuan\.aliyuncs\.com\/?$/.test(String(env.OSS_PUBLIC_ENDPOINT || ""))) {
      errors.push("OSS_PUBLIC_ENDPOINT must use the browser-reachable Heyuan endpoint in production");
    }
    if (String(env.OSS_PREFIX || "") !== "frame/") errors.push("OSS_PREFIX=frame/ is required in production");
    if (Number(env.SESSION_TTL_MS || 28800000) !== 28800000) errors.push("SESSION_TTL_MS must be 28800000 in production");
    if (String(env.TRUST_PROXY_HOPS || "") !== "1") errors.push("TRUST_PROXY_HOPS must be 1 in production");
    for (const [key, fallback, maximum] of [
      ["GENERATION_GLOBAL_CONCURRENCY", 12, 12],
      ["GENERATION_TASK_CONCURRENCY", 6, 6],
      ["UPLOAD_MAX_SIZE", 31457280, 31457280],
      ["APIMART_MAX_REFERENCE_IMAGE_BYTES", 31457280, 31457280],
      ["UPLOAD_MAX_FILES", 8, 8],
      ["UPLOAD_MAX_PIXELS", 40000000, 40000000],
      ["OSS_SIGNED_URL_TTL_SECONDS", 300, 300]
    ]) {
      const error = boundedProductionInteger(env, key, fallback, maximum);
      if (error) errors.push(error);
    }
    if (Number(env.GENERATION_TASK_CONCURRENCY ?? 6) > Number(env.GENERATION_GLOBAL_CONCURRENCY ?? 12)) {
      errors.push("GENERATION_TASK_CONCURRENCY must not exceed GENERATION_GLOBAL_CONCURRENCY");
    }
    if (!/^[a-f0-9]{40}$/.test(String(env.APP_VERSION || ""))) {
      errors.push("APP_VERSION must be a full lowercase 40-character Git SHA in production");
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(String(env.SESSION_TABLE_NAME || "user_sessions"))) {
      errors.push("SESSION_TABLE_NAME must be a safe table name or schema.table name in production");
    }
    for (const key of ["DEFAULT_ADMIN_EMAIL", "DEFAULT_ADMIN_NAME", "DEFAULT_ADMIN_PASSWORD"]) {
      if (!String(env[key] || "").trim()) errors.push(`${key} is required in production`);
    }
    const defaultAdminPassword = String(env.DEFAULT_ADMIN_PASSWORD || "");
    if (defaultAdminPassword && (
      defaultAdminPassword.length < 16
        || new Set(["admin123", "frameadmin-2026!", "<set-on-ecs>", "change-me"]).has(defaultAdminPassword.toLowerCase())
    )) {
      errors.push("DEFAULT_ADMIN_PASSWORD must be at least 16 characters and must not use a known default in production");
    }
    if (backgroundRemovalEnabled) errors.push("BACKGROUND_REMOVAL_ENABLED=false is required for this production release");
    if (!isTrue(env.APIMART_DOWNLOAD_IMAGES)) errors.push("APIMART_DOWNLOAD_IMAGES=true is required in production");
    if (backgroundRemovalEnabled && !env.BACKGROUND_REMOVAL_SERVICE_TOKEN) {
      errors.push("BACKGROUND_REMOVAL_SERVICE_TOKEN is required when background removal is enabled in production");
    }
    warnings.push("The default in-memory session store is not suitable for multi-instance deployment");
    warnings.push("Local uploads require a shared volume, backup policy, or object storage before multi-instance deployment");
  }

  return { errors, warnings, storageDriver, aiProvider, fidelityProvider, precisionFidelityProvider };
}

function assertRuntimeConfig(env = process.env) {
  const result = validateRuntimeConfig(env);
  if (result.errors.length) {
    throw new Error(`Invalid runtime configuration:\n- ${result.errors.join("\n- ")}`);
  }
  return result;
}

module.exports = { RETIRED_IMAGE_MODELS, assertRuntimeConfig, validateRuntimeConfig };
