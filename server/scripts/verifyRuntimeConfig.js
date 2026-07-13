const { validateRuntimeConfig } = require("../config/validateRuntimeConfig");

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

  console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
}

verify();
