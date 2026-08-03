const { validateRuntimeConfig: validateRuntimeConfigRaw } = require("../config/validateRuntimeConfig");
const { assertPromptAgentReady, getPromptAgentReadiness } = require("../config/providerReadiness");
const { getPromptRoleConfig, getPromptRoleReadiness } = require("../config/promptModelRoles");
const { resolveGeminiImageModel } = require("../providers/geminiProvider");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const TEST_DATABASE_URL = "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";

function validateRuntimeConfig(env = {}) {
  return validateRuntimeConfigRaw({
    ...env,
    STORAGE_DRIVER: "postgres",
    DATABASE_URL: env.DATABASE_URL || TEST_DATABASE_URL
  });
}

function verify() {
  const development = validateRuntimeConfig({
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "mock"
  });
  expect(development.errors.length === 0, "Development mock configuration should be valid");

  const retiredStorage = validateRuntimeConfigRaw({
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "mock"
  });
  expect(retiredStorage.errors.some((message) => message.includes("STORAGE_DRIVER must be one of: postgres")), "SQLite runtime storage should be rejected");

  const postgresWithoutUrl = validateRuntimeConfigRaw({
    NODE_ENV: "development",
    STORAGE_DRIVER: "postgres",
    AI_PROVIDER: "mock"
  });
  expect(postgresWithoutUrl.errors.some((message) => message.includes("DATABASE_URL")), "PostgreSQL should require DATABASE_URL");

  const postgresDevelopment = validateRuntimeConfig({
    NODE_ENV: "development",
    STORAGE_DRIVER: "postgres",
    DATABASE_URL: "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame",
    AI_PROVIDER: "mock"
  });
  expect(postgresDevelopment.errors.length === 0, `Expected valid PostgreSQL config: ${postgresDevelopment.errors.join(", ")}`);

  const production = validateRuntimeConfig({
    NODE_ENV: "production",
    STORAGE_DRIVER: "json",
    AI_PROVIDER: "openai"
  });
  for (const expected of ["OPENAI_API_KEY", "SESSION_SECRET", "ALLOWED_ORIGINS", "AUTH_REQUIRED"]) {
    expect(production.errors.some((message) => message.includes(expected)), `Expected production error for ${expected}`);
  }

  const validProduction = validateRuntimeConfig({
    NODE_ENV: "production",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key",
    APIMART_BASE_URL: "https://example.com/v1",
    APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_PROVIDER: "apimart",
    FIDELITY_MODEL: "vision-model",
    SESSION_SECRET: "a-long-random-production-secret",
    ALLOWED_ORIGINS: "https://frame.heciai.net",
    AUTH_REQUIRED: "true",
    OBJECT_STORAGE_DRIVER: "oss",
    OSS_REGION: "oss-cn-heyuan",
    OSS_ENDPOINT: "https://oss-cn-heyuan-internal.aliyuncs.com",
    OSS_PUBLIC_ENDPOINT: "https://oss-cn-heyuan.aliyuncs.com",
    OSS_BUCKET: "heci-002",
    OSS_PREFIX: "frame/",
    OSS_SIGNED_URL_TTL_SECONDS: "300",
    UPLOAD_MAX_SIZE: "10485760",
    UPLOAD_MAX_FILES: "8",
    UPLOAD_MAX_PIXELS: "40000000",
    SESSION_TTL_MS: "28800000",
    SESSION_TABLE_NAME: "user_sessions",
    TRUST_PROXY_HOPS: "1",
    APP_VERSION: "0123456789abcdef0123456789abcdef01234567",
    DEFAULT_ADMIN_EMAIL: "release-admin@frame.heciai.net",
    DEFAULT_ADMIN_NAME: "Frame Release Admin",
    DEFAULT_ADMIN_PASSWORD: "Initial-Frame-Admin-2026!",
    BACKGROUND_REMOVAL_ENABLED: "false",
    APIMART_DOWNLOAD_IMAGES: "true"
  });
  expect(validProduction.errors.length === 0, `Expected valid production config: ${validProduction.errors.join(", ")}`);

  const productionBase = {
    NODE_ENV: "production",
    STORAGE_DRIVER: "postgres",
    DATABASE_URL: "postgresql://frame:secret@postgres:5432/frame",
    AUTH_REQUIRED: "true",
    SESSION_SECRET: "a-production-secret-longer-than-thirty-two-characters",
    ALLOWED_ORIGINS: "https://frame.heciai.net",
    OBJECT_STORAGE_DRIVER: "oss",
    OSS_REGION: "oss-cn-heyuan",
    OSS_ENDPOINT: "https://oss-cn-heyuan-internal.aliyuncs.com",
    OSS_PUBLIC_ENDPOINT: "https://oss-cn-heyuan.aliyuncs.com",
    OSS_BUCKET: "heci-002",
    OSS_PREFIX: "frame/",
    OSS_SIGNED_URL_TTL_SECONDS: "300",
    UPLOAD_MAX_SIZE: "10485760",
    UPLOAD_MAX_FILES: "8",
    UPLOAD_MAX_PIXELS: "40000000",
    SESSION_TTL_MS: "28800000",
    SESSION_TABLE_NAME: "user_sessions",
    TRUST_PROXY_HOPS: "1",
    APP_VERSION: "0123456789abcdef0123456789abcdef01234567",
    DEFAULT_ADMIN_EMAIL: "release-admin@frame.heciai.net",
    DEFAULT_ADMIN_NAME: "Frame Release Admin",
    DEFAULT_ADMIN_PASSWORD: "Initial-Frame-Admin-2026!",
    BACKGROUND_REMOVAL_ENABLED: "false",
    APIMART_DOWNLOAD_IMAGES: "true"
  };
  expect(validateRuntimeConfig(productionBase).errors.length === 0, "valid production configuration should pass");
  expect(validateRuntimeConfig({ ...productionBase, APIMART_DOWNLOAD_IMAGES: "false" }).errors.includes(
    "APIMART_DOWNLOAD_IMAGES=true is required in production"
  ), "production must persist APIMart bytes instead of temporary external URLs");
  expect(validateRuntimeConfig({ ...productionBase, ALLOWED_ORIGINS: "https://frame.example.com" }).errors.includes(
    "ALLOWED_ORIGINS=https://frame.heciai.net is required in production"
  ), "production should reject a different allowed origin");
  expect(validateRuntimeConfig({ ...productionBase, OBJECT_STORAGE_DRIVER: "local" }).errors.includes(
    "OBJECT_STORAGE_DRIVER=oss is required in production"
  ), "production should reject local object storage");
  expect(validateRuntimeConfig({ ...productionBase, OSS_REGION: "oss-cn-shanghai" }).errors.includes(
    "OSS_REGION=oss-cn-heyuan is required in production"
  ), "production should reject a different OSS region");
  expect(validateRuntimeConfig({ ...productionBase, OSS_REGION: "" }).errors.includes(
    "OSS_REGION=oss-cn-heyuan is required in production"
  ), "production should reject a missing OSS region");
  expect(validateRuntimeConfig({ ...productionBase, OSS_BUCKET: "other-bucket" }).errors.includes(
    "OSS_BUCKET=heci-002 is required in production"
  ), "production should reject a missing required OSS bucket");
  expect(validateRuntimeConfig({ ...productionBase, OSS_ENDPOINT: "https://oss-cn-shanghai.aliyuncs.com" }).errors.includes(
    "OSS_ENDPOINT must use the Heyuan internal endpoint in production"
  ), "production should reject an external or wrong-region OSS endpoint");
  expect(validateRuntimeConfig({ ...productionBase, OSS_PUBLIC_ENDPOINT: "https://oss-cn-heyuan-internal.aliyuncs.com" }).errors.includes(
    "OSS_PUBLIC_ENDPOINT must use the browser-reachable Heyuan endpoint in production"
  ), "production should reject a non-public OSS endpoint");
  expect(validateRuntimeConfig({ ...productionBase, OSS_PREFIX: "uploads/" }).errors.includes(
    "OSS_PREFIX=frame/ is required in production"
  ), "production should reject a different OSS prefix");
  expect(validateRuntimeConfig({ ...productionBase, SESSION_TTL_MS: "3600000" }).errors.includes(
    "SESSION_TTL_MS must be 28800000 in production"
  ), "production should reject a non-eight-hour session TTL");
  for (const key of ["DEFAULT_ADMIN_EMAIL", "DEFAULT_ADMIN_NAME", "DEFAULT_ADMIN_PASSWORD"]) {
    expect(validateRuntimeConfig({ ...productionBase, [key]: "" }).errors.includes(
      `${key} is required in production`
    ), `production should reject missing ${key}`);
  }
  for (const password of ["admin123", "short-password", "<set-on-ecs>"]) {
    expect(validateRuntimeConfig({ ...productionBase, DEFAULT_ADMIN_PASSWORD: password }).errors.includes(
      "DEFAULT_ADMIN_PASSWORD must be at least 16 characters and must not use a known default in production"
    ), `production should reject weak or placeholder bootstrap password ${password}`);
  }
  expect(validateRuntimeConfig({ ...productionBase, TRUST_PROXY_HOPS: "2" }).errors.includes(
    "TRUST_PROXY_HOPS must be 1 in production"
  ), "production should reject any proxy chain other than the single host Nginx hop");
  for (const [key, value] of [
    ["UPLOAD_MAX_SIZE", "0"],
    ["UPLOAD_MAX_FILES", "not-a-number"],
    ["UPLOAD_MAX_PIXELS", "40000001"]
  ]) {
    expect(validateRuntimeConfig({ ...productionBase, [key]: value }).errors.some((message) => message.startsWith(`${key} `)),
      `production should reject unsafe ${key}`);
  }
  expect(validateRuntimeConfig({ ...productionBase, OSS_SIGNED_URL_TTL_SECONDS: "301" }).errors.includes(
    "OSS_SIGNED_URL_TTL_SECONDS must be an integer between 1 and 300 in production"
  ), "production should cap signed read URLs at five minutes");
  expect(validateRuntimeConfig({ ...productionBase, APP_VERSION: "release-tag" }).errors.includes(
    "APP_VERSION must be a full lowercase 40-character Git SHA in production"
  ), "production should reject a non-SHA release identity");
  expect(validateRuntimeConfig({ ...productionBase, APP_VERSION: "" }).errors.includes(
    "APP_VERSION must be a full lowercase 40-character Git SHA in production"
  ), "production should require a release identity");
  expect(validateRuntimeConfig({ ...productionBase, SESSION_TABLE_NAME: "public.user_sessions;drop" }).errors.includes(
    "SESSION_TABLE_NAME must be a safe table name or schema.table name in production"
  ), "production should reject an unsafe session relation");
  expect(validateRuntimeConfig({ ...productionBase, BACKGROUND_REMOVAL_ENABLED: "true" }).errors.includes(
    "BACKGROUND_REMOVAL_ENABLED=false is required for this production release"
  ), "production should reject the deferred Python service");
  expect(validateRuntimeConfigRaw({ ...productionBase, STORAGE_DRIVER: "json" }).errors.some((message) => message.includes(
    "STORAGE_DRIVER must be one of: postgres"
  )), "production should reject non-PostgreSQL sessions");

  const validApimartEnv = {
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key",
    APIMART_BASE_URL: "https://example.com/v1",
    APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_PROVIDER: "apimart",
    FIDELITY_MODEL: "vision-model"
  };
  const paidWithoutFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model"
  });
  expect(paidWithoutFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Paid APIMart generation must reject missing fidelity configuration");
  const paidWithMockFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_PROVIDER: "mock"
  });
  expect(paidWithMockFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Paid APIMart generation must reject Mock fidelity");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_SUBMIT_MAX_ATTEMPTS: "0" }).errors.some((item) => item.includes("APIMART_SUBMIT_MAX_ATTEMPTS")), "Submit attempts must be positive");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_POLL_ERROR_RETRIES: "abc" }).errors.some((item) => item.includes("APIMART_POLL_ERROR_RETRIES")), "Poll retry count must be numeric");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_TASK_RECOVERY_WINDOW_MS: "30000" }).errors.some((item) => item.includes("APIMART_TASK_RECOVERY_WINDOW_MS")), "Recovery window must be at least one minute");
  expect(validateRuntimeConfig({ ...validApimartEnv, GENERATION_CONCURRENCY: "2", APIMART_SLOT_MAX_ATTEMPTS: "3" }).errors.length === 0, "Valid retry settings should pass");
  const unsupportedPrecisionModel = validateRuntimeConfig({
    ...validApimartEnv,
    APIMART_EXACT_EDIT_ENABLED: "true",
    APIMART_IMAGE_MODEL: "gemini-contract-image-model"
  });
  expect(unsupportedPrecisionModel.errors.some((item) => item.includes("verified precision region contract")), "Exact editing rejects models without a verified region contract");
  const supportedPrecisionModel = validateRuntimeConfig({
    ...validApimartEnv,
    APIMART_EXACT_EDIT_ENABLED: "true",
    APIMART_IMAGE_MODEL: "wan2.7-image"
  });
  expect(supportedPrecisionModel.errors.length === 0, `Expected valid precision model config: ${supportedPrecisionModel.errors.join(", ")}`);

  const missingPromptAgent = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock", PROMPT_AGENT_PROVIDER: "apimart"
  });
  expect(!missingPromptAgent.errors.some((item) => item.includes("PROMPT_AGENT_")), "Prompt configuration must not stop unrelated modules at startup");
  const promptReadiness = getPromptAgentReadiness({ PROMPT_AGENT_PROVIDER: "apimart" });
  expect(promptReadiness.status === "MISCONFIGURED", "Incomplete prompt provider should be module-locally misconfigured");
  expect(promptReadiness.missing.includes("PROMPT_AGENT_API_KEY"), "Readiness should name missing prompt API key without exposing a value");
  let readinessError;
  try {
    assertPromptAgentReady({ PROMPT_AGENT_PROVIDER: "apimart" });
  } catch (error) {
    readinessError = error;
  }
  expect(readinessError?.code === "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt use should reject incomplete provider configuration");
  const configurablePromptModel = getPromptAgentReadiness({
    PROMPT_AGENT_PROVIDER: "apimart", PROMPT_AGENT_BASE_URL: "https://example.test/v1",
    PROMPT_AGENT_API_KEY: "secret", CREATIVE_PLANNER_MODEL: "some-other-model"
  });
  expect(configurablePromptModel.status === "READY", "Prompt provider accepts the configured planner model");

  const visual = getPromptRoleConfig("visual_analyzer", {
    PROMPT_AGENT_PROVIDER: "apimart",
    PROMPT_AGENT_BASE_URL: "https://example.com/v1",
    PROMPT_AGENT_API_KEY: "secret",
    VISUAL_ANALYZER_MODEL: "qwen3.7-plus"
  });
  expect(visual.model === "qwen3.7-plus", "Visual analyzer uses its role model");
  expect(visual.requiresImages === true, "Visual analyzer declares image capability");

  const planner = getPromptRoleConfig("creative_planner", {
    PROMPT_AGENT_PROVIDER: "apimart",
    PROMPT_AGENT_BASE_URL: "https://example.com/v1",
    PROMPT_AGENT_API_KEY: "secret",
    CREATIVE_PLANNER_MODEL: "qwen3.6-flash"
  });
  expect(planner.model === "qwen3.6-flash", "Planner uses its role model");

  const missingVisual = getPromptRoleReadiness("visual_analyzer", {
    PROMPT_AGENT_PROVIDER: "apimart",
    PROMPT_AGENT_BASE_URL: "https://example.com/v1",
    PROMPT_AGENT_API_KEY: "secret"
  });
  expect(missingVisual.status === "MISCONFIGURED", "Missing role model is rejected");
  expect(missingVisual.missing.includes("VISUAL_ANALYZER_MODEL"), "Readiness names the missing role key");

  const retired = validateRuntimeConfig({
    STORAGE_DRIVER: "json",
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: "secret",
    GEMINI_IMAGE_MODEL: "gemini-3-pro-image-preview"
  });
  expect(retired.errors.some((item) => item.includes("retired preview image model")), "Retired preview is blocked");

  const apimartPreviewModel = validateRuntimeConfig({
    STORAGE_DRIVER: "json",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "secret",
    APIMART_BASE_URL: "https://api.example.test/v1",
    APIMART_IMAGE_MODEL: "gemini-3-pro-image-preview",
    FIDELITY_PROVIDER: "apimart",
    FIDELITY_MODEL: "vision-model"
  });
  expect(!apimartPreviewModel.errors.some((item) => item.includes("APIMART_IMAGE_MODEL uses a retired preview image model")), "APIMart gateway model names are not rejected by direct Gemini retirement rules");
  expect(resolveGeminiImageModel({ modelConfig: { quality: "preview" } }, { PREVIEW_IMAGE_MODEL: "gemini-preview-ga" }) === "gemini-preview-ga", "Preview generation uses its role model");
  expect(resolveGeminiImageModel({ modelConfig: { quality: "final" } }, { FINAL_IMAGE_MODEL: "gemini-final-ga" }) === "gemini-final-ga", "Final generation uses its role model");
  expect(resolveGeminiImageModel({}, {}) === "gemini-3.1-flash-image", "Direct Gemini fallback uses a GA model");

  const invalidFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock",
    FIDELITY_PROVIDER: "mock", FIDELITY_SCORE_THRESHOLD: "1.2"
  });
  expect(invalidFidelity.errors.some((item) => item.includes("FIDELITY_SCORE_THRESHOLD")), "Fidelity threshold must stay between zero and one");

  const invalidPromptPreview = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock", PROMPT_RESPONSE_PREVIEW_MAX_CHARS: "0"
  });
  expect(invalidPromptPreview.errors.some((item) => item.includes("PROMPT_RESPONSE_PREVIEW_MAX_CHARS")), "Prompt response preview limit must be positive");
  expect(validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock", PROMPT_RESPONSE_PREVIEW_MAX_CHARS: "4001"
  }).errors.some((item) => item.includes("must be at most 4000")), "Prompt response preview limit has a hard maximum");
  const invalidRepairAttempts = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock", PROMPT_SCHEMA_REPAIR_ATTEMPTS: "2"
  });
  expect(invalidRepairAttempts.errors.some((item) => item.includes("PROMPT_SCHEMA_REPAIR_ATTEMPTS must equal 1")), "Prompt schema repair is capped at one attempt");
  expect(validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock",
    PROMPT_RESPONSE_PREVIEW_MAX_CHARS: "4000", PROMPT_SCHEMA_REPAIR_ATTEMPTS: "1"
  }).errors.length === 0, "Supported prompt audit limits are valid");

  expect(validateRuntimeConfig({
    NODE_ENV: "development", AI_PROVIDER: "mock", BACKGROUND_REMOVAL_ENABLED: "true",
    BACKGROUND_REMOVAL_URL: "not-a-url"
  }).errors.some((item) => item.includes("BACKGROUND_REMOVAL_URL")), "Enabled background removal requires an HTTP URL");
  expect(validateRuntimeConfig({
    NODE_ENV: "development", AI_PROVIDER: "mock", BACKGROUND_REMOVAL_ENABLED: "true",
    BACKGROUND_REMOVAL_URL: "http://127.0.0.1:8001", BACKGROUND_REMOVAL_TIMEOUT_MS: "0"
  }).errors.some((item) => item.includes("BACKGROUND_REMOVAL_TIMEOUT_MS")), "Background removal timeout must be positive");
  expect(validateRuntimeConfig({
    NODE_ENV: "production", AI_PROVIDER: "mock", BACKGROUND_REMOVAL_ENABLED: "true",
    BACKGROUND_REMOVAL_URL: "http://background-removal:8001",
    SESSION_SECRET: "production-session-secret", ALLOWED_ORIGINS: "https://frame.example.com", AUTH_REQUIRED: "true"
  }).errors.some((item) => item.includes("BACKGROUND_REMOVAL_SERVICE_TOKEN")), "Production background removal requires a service token");
  expect(validateRuntimeConfig({
    NODE_ENV: "development", AI_PROVIDER: "mock", BACKGROUND_REMOVAL_ENABLED: "true",
    BACKGROUND_REMOVAL_URL: "http://127.0.0.1:8001", BACKGROUND_REMOVAL_TIMEOUT_MS: "120000",
    BACKGROUND_REMOVAL_CONCURRENCY: "1", BACKGROUND_REMOVAL_RESULT_MAX_BYTES: "31457280"
  }).errors.length === 0, "Valid local background removal configuration passes");

  console.log(JSON.stringify({ ok: true, cases: 33 }, null, 2));
}

verify();
