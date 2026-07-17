const SUPPORTED_STORAGE_DRIVERS = new Set(["json", "postgres", "sqlite"]);
const SUPPORTED_AI_PROVIDERS = new Set(["mock", "openai", "gemini", "apimart"]);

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

function validateRuntimeConfig(env = process.env) {
  const errors = [];
  const warnings = [];
  const isProduction = env.NODE_ENV === "production";
  const storageDriver = env.STORAGE_DRIVER || "postgres";
  const aiProvider = env.AI_PROVIDER || "mock";

  if (!SUPPORTED_STORAGE_DRIVERS.has(storageDriver)) {
    errors.push(`STORAGE_DRIVER must be one of: ${[...SUPPORTED_STORAGE_DRIVERS].join(", ")}`);
  }
  if (storageDriver === "postgres" && !env.DATABASE_URL) {
    errors.push("DATABASE_URL is required when STORAGE_DRIVER=postgres");
  }
  if (!SUPPORTED_AI_PROVIDERS.has(aiProvider)) {
    errors.push(`AI_PROVIDER must be one of: ${[...SUPPORTED_AI_PROVIDERS].join(", ")}`);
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
      ["GENERATION_CONCURRENCY", 2, 1],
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

  if (isProduction) {
    if (!env.SESSION_SECRET || env.SESSION_SECRET === "dev-session-secret-change-me" || env.SESSION_SECRET === "change-this-session-secret") {
      errors.push("SESSION_SECRET must be set to a non-default value in production");
    }
    if (!env.ALLOWED_ORIGINS) errors.push("ALLOWED_ORIGINS is required in production");
    if (!isTrue(env.AUTH_REQUIRED)) errors.push("AUTH_REQUIRED=true is required in production");
    if (storageDriver === "json") errors.push("STORAGE_DRIVER=json is not supported in production");
    warnings.push("The default in-memory session store is not suitable for multi-instance deployment");
    warnings.push("Local uploads require a shared volume, backup policy, or object storage before multi-instance deployment");
  }

  return { errors, warnings, storageDriver, aiProvider };
}

function assertRuntimeConfig(env = process.env) {
  const result = validateRuntimeConfig(env);
  if (result.errors.length) {
    throw new Error(`Invalid runtime configuration:\n- ${result.errors.join("\n- ")}`);
  }
  return result;
}

module.exports = { assertRuntimeConfig, validateRuntimeConfig };
