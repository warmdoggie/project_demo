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

  const safePipelineDefaults = validateRuntimeConfig({
    NODE_ENV: "development",
    AI_PROVIDER: "mock",
    PROMPT_PIPELINE_DEFAULT: "legacy_v5",
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false"
  });
  expect(safePipelineDefaults.errors.length === 0, "Safe prompt pipeline defaults should be valid");
  const unsupportedPipelineDefault = validateRuntimeConfig({
    NODE_ENV: "development",
    AI_PROVIDER: "mock",
    PROMPT_PIPELINE_DEFAULT: "unknown_pipeline"
  });
  expect(unsupportedPipelineDefault.errors.includes(
    "PROMPT_PIPELINE_DEFAULT must be one of: legacy_v5, identity_creative_v1"
  ), "Prompt pipeline default should reject unregistered versions");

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
    FIDELITY_VERIFICATION_ENABLED: "true",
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
    UPLOAD_MAX_SIZE: "31457280",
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
    UPLOAD_MAX_SIZE: "31457280",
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
    FIDELITY_VERIFICATION_ENABLED: "true",
    FIDELITY_PROVIDER: "apimart",
    FIDELITY_MODEL: "vision-model"
  };
  const paidWithoutFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_VERIFICATION_ENABLED: "true"
  });
  expect(paidWithoutFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Paid APIMart generation must reject missing fidelity configuration");
  const paidWithMockFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_VERIFICATION_ENABLED: "true", FIDELITY_PROVIDER: "mock"
  });
  expect(paidWithMockFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Paid APIMart generation must reject Mock fidelity");
  for (const value of [undefined, "", "false", "yes"]) {
    const pausedPaidGeneration = validateRuntimeConfig({
      NODE_ENV: "development", AI_PROVIDER: "apimart",
      APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model",
      FIDELITY_VERIFICATION_ENABLED: value
    });
    expect(!pausedPaidGeneration.errors.some((item) => item.includes("FIDELITY_")), `Paused fidelity value ${String(value)} must not require a fidelity provider`);
  }
  const normalizedEnabledFidelity = validateRuntimeConfig({
    NODE_ENV: "development", AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key", APIMART_BASE_URL: "https://example.com/v1", APIMART_IMAGE_MODEL: "test-model",
    FIDELITY_VERIFICATION_ENABLED: " TRUE "
  });
  expect(normalizedEnabledFidelity.errors.some((item) => item.includes("FIDELITY_PROVIDER")), "Trimmed true must enable fidelity validation");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_SUBMIT_MAX_ATTEMPTS: "0" }).errors.some((item) => item.includes("APIMART_SUBMIT_MAX_ATTEMPTS")), "Submit attempts must be positive");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_POLL_ERROR_RETRIES: "abc" }).errors.some((item) => item.includes("APIMART_POLL_ERROR_RETRIES")), "Poll retry count must be numeric");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_TASK_RECOVERY_WINDOW_MS: "30000" }).errors.some((item) => item.includes("APIMART_TASK_RECOVERY_WINDOW_MS")), "Recovery window must be at least one minute");
  expect(validateRuntimeConfig({
    ...validApimartEnv,
    GENERATION_GLOBAL_CONCURRENCY: "12",
    GENERATION_TASK_CONCURRENCY: "6",
    APIMART_SLOT_MAX_ATTEMPTS: "3"
  }).errors.length === 0, "Valid retry and concurrency settings should pass");
  expect(validateRuntimeConfig({
    ...productionBase,
    GENERATION_GLOBAL_CONCURRENCY: "12",
    GENERATION_TASK_CONCURRENCY: "6"
  }).errors.length === 0, "Production accepts the 12/6 generation baseline");
  expect(validateRuntimeConfig({
    ...productionBase,
    GENERATION_GLOBAL_CONCURRENCY: "1",
    GENERATION_TASK_CONCURRENCY: "1"
  }).errors.length === 0, "Production retains a valid 1/1 low-concurrency setting");
  for (const [globalValue, taskValue, rejectedKey] of [
    ["13", "6", "GENERATION_GLOBAL_CONCURRENCY"],
    ["12", "7", "GENERATION_TASK_CONCURRENCY"],
    ["4", "6", "GENERATION_TASK_CONCURRENCY"],
    ["12", "0", "GENERATION_TASK_CONCURRENCY"]
  ]) {
    const errors = validateRuntimeConfig({
      ...productionBase,
      GENERATION_GLOBAL_CONCURRENCY: globalValue,
      GENERATION_TASK_CONCURRENCY: taskValue
    }).errors;
    expect(errors.some((item) => item.includes(rejectedKey)), `${globalValue}/${taskValue} must reject ${rejectedKey}`);
  }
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
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock"
  });
  expect(!missingPromptAgent.errors.some((item) => item.includes("PROMPT_PROVIDER_")), "Prompt configuration must not stop unrelated modules at startup");
  const promptReadiness = getPromptAgentReadiness({});
  expect(promptReadiness.status === "MISCONFIGURED", "An empty planner role should be module-locally misconfigured");
  expect(promptReadiness.missing.includes("CREATIVE_PLANNER_PROVIDER"), "Readiness should name the missing role provider");
  let readinessError;
  try {
    assertPromptAgentReady({});
  } catch (error) {
    readinessError = error;
  }
  expect(readinessError?.code === "PROMPT_AGENT_CONFIGURATION_ERROR", "Prompt use should reject incomplete provider configuration");

  const mixedPromptEnv = {
    VISUAL_ANALYZER_PROVIDER: "apimart",
    VISUAL_ANALYZER_MODEL: "apimart-vision-model",
    CREATIVE_PLANNER_PROVIDER: "qwen",
    CREATIVE_PLANNER_MODEL: "qwen-planner-model",
    COPY_AGENT_PROVIDER: "mock",
    PROMPT_PROVIDER_APIMART_BASE_URL: "https://apimart.example.test/v1",
    PROMPT_PROVIDER_APIMART_API_KEY: "apimart-secret",
    PROMPT_PROVIDER_QWEN_BASE_URL: "https://qwen.example.test/v1",
    PROMPT_PROVIDER_QWEN_API_KEY: "qwen-secret"
  };
  const visual = getPromptRoleConfig("visual_analyzer", mixedPromptEnv);
  expect(visual.provider === "apimart", "Visual analyzer selects APIMart independently");
  expect(visual.baseUrl === mixedPromptEnv.PROMPT_PROVIDER_APIMART_BASE_URL, "Visual analyzer resolves the APIMart profile");
  expect(visual.model === "apimart-vision-model", "Visual analyzer uses its role model");
  expect(visual.requiresImages === true, "Visual analyzer declares image capability");

  const planner = getPromptRoleConfig("creative_planner", mixedPromptEnv);
  expect(planner.provider === "qwen", "Creative planner selects Qwen independently");
  expect(planner.baseUrl === mixedPromptEnv.PROMPT_PROVIDER_QWEN_BASE_URL, "Creative planner resolves the Qwen profile");
  expect(planner.model === "qwen-planner-model", "Planner uses its role model");
  expect(getPromptAgentReadiness(mixedPromptEnv).status === "READY", "Configured planner profile is ready");

  const custom = getPromptRoleConfig("creative_planner", {
    CREATIVE_PLANNER_PROVIDER: "future-gateway",
    CREATIVE_PLANNER_MODEL: "future-model",
    PROMPT_PROVIDER_FUTURE_GATEWAY_BASE_URL: "https://future.example.test/v1",
    PROMPT_PROVIDER_FUTURE_GATEWAY_API_KEY: "future-secret"
  });
  expect(custom.provider === "future-gateway", "A future compatible provider needs no code registration");
  expect(custom.baseUrl === "https://future.example.test/v1", "A hyphenated provider resolves its environment prefix");
  expect(custom.path === "/chat/completions", "Compatible profiles default the chat path");

  const mockCopy = getPromptRoleReadiness("copy_agent", { COPY_AGENT_PROVIDER: "mock" });
  expect(mockCopy.status === "MOCK" && mockCopy.missing.length === 0, "Mock copy needs no profile or model");

  const missingVisual = getPromptRoleReadiness("visual_analyzer", {
    VISUAL_ANALYZER_PROVIDER: "apimart",
    PROMPT_PROVIDER_APIMART_BASE_URL: "https://example.com/v1",
    PROMPT_PROVIDER_APIMART_API_KEY: "secret"
  });
  expect(missingVisual.status === "MISCONFIGURED", "Missing role model is rejected");
  expect(missingVisual.missing.includes("VISUAL_ANALYZER_MODEL"), "Readiness names the missing role key");

  const missingQwenKey = getPromptRoleReadiness("creative_planner", {
    CREATIVE_PLANNER_PROVIDER: "qwen",
    CREATIVE_PLANNER_MODEL: "qwen-planner-model",
    PROMPT_PROVIDER_QWEN_BASE_URL: "https://qwen.example.test/v1"
  });
  expect(missingQwenKey.missing.includes("PROMPT_PROVIDER_QWEN_API_KEY"), "Readiness names the resolved profile key");

  const invalidProvider = getPromptRoleReadiness("creative_planner", {
    CREATIVE_PLANNER_PROVIDER: "qwen official"
  });
  expect(invalidProvider.invalid.includes("CREATIVE_PLANNER_PROVIDER"), "Invalid provider identifiers are rejected");

  let removedRoleError;
  try {
    getPromptRoleConfig("patch_agent", {});
  } catch (error) {
    removedRoleError = error;
  }
  expect(removedRoleError?.code === "CONFIGURATION_ERROR", "Unused patch role is removed");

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
    FIDELITY_VERIFICATION_ENABLED: "true", FIDELITY_PROVIDER: "mock", FIDELITY_SCORE_THRESHOLD: "1.2"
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

  console.log(JSON.stringify({ ok: true, cases: 38 }, null, 2));
}

verify();
