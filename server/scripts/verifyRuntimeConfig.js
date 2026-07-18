const { validateRuntimeConfig } = require("../config/validateRuntimeConfig");
const { assertPromptAgentReady, getPromptAgentReadiness } = require("../config/providerReadiness");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function verify() {
  const development = validateRuntimeConfig({
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "mock"
  });
  expect(development.errors.length === 0, "Development mock configuration should be valid");

  const postgresWithoutUrl = validateRuntimeConfig({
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
  for (const expected of ["OPENAI_API_KEY", "SESSION_SECRET", "ALLOWED_ORIGINS", "AUTH_REQUIRED", "STORAGE_DRIVER=json"]) {
    expect(production.errors.some((message) => message.includes(expected)), `Expected production error for ${expected}`);
  }

  const validProduction = validateRuntimeConfig({
    NODE_ENV: "production",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key",
    APIMART_BASE_URL: "https://example.com/v1",
    APIMART_IMAGE_MODEL: "test-model",
    SESSION_SECRET: "a-long-random-production-secret",
    ALLOWED_ORIGINS: "https://frame.example.com",
    AUTH_REQUIRED: "true"
  });
  expect(validProduction.errors.length === 0, `Expected valid production config: ${validProduction.errors.join(", ")}`);

  const validApimartEnv = {
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key",
    APIMART_BASE_URL: "https://example.com/v1",
    APIMART_IMAGE_MODEL: "test-model"
  };
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_SUBMIT_MAX_ATTEMPTS: "0" }).errors.some((item) => item.includes("APIMART_SUBMIT_MAX_ATTEMPTS")), "Submit attempts must be positive");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_POLL_ERROR_RETRIES: "abc" }).errors.some((item) => item.includes("APIMART_POLL_ERROR_RETRIES")), "Poll retry count must be numeric");
  expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_TASK_RECOVERY_WINDOW_MS: "30000" }).errors.some((item) => item.includes("APIMART_TASK_RECOVERY_WINDOW_MS")), "Recovery window must be at least one minute");
  expect(validateRuntimeConfig({ ...validApimartEnv, GENERATION_CONCURRENCY: "2", APIMART_SLOT_MAX_ATTEMPTS: "3" }).errors.length === 0, "Valid retry settings should pass");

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
  const wrongPromptModel = getPromptAgentReadiness({
    PROMPT_AGENT_PROVIDER: "apimart", PROMPT_AGENT_BASE_URL: "https://example.test/v1",
    PROMPT_AGENT_API_KEY: "secret", PROMPT_AGENT_MODEL: "some-other-model"
  });
  expect(wrongPromptModel.status === "MISCONFIGURED" && wrongPromptModel.invalid?.includes("PROMPT_AGENT_MODEL"), "Prompt provider must be locked to qwen3.6-flash");

  const invalidFidelity = validateRuntimeConfig({
    NODE_ENV: "development", STORAGE_DRIVER: "sqlite", AI_PROVIDER: "mock",
    FIDELITY_PROVIDER: "mock", FIDELITY_SCORE_THRESHOLD: "1.2"
  });
  expect(invalidFidelity.errors.some((item) => item.includes("FIDELITY_SCORE_THRESHOLD")), "Fidelity threshold must stay between zero and one");

  console.log(JSON.stringify({ ok: true, cases: 16 }, null, 2));
}

verify();
