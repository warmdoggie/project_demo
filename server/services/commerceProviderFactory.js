const { createLingxingOpenApiProvider } = require("../providers/lingxingOpenApiProvider");

function modeOf(env) {
  return String(env?.COMMERCE_LINGXING_MODE || "disabled").trim().toLowerCase();
}

function createCommerceProvider({ env = process.env, fetchImpl, now } = {}) {
  const mode = modeOf(env);
  if (mode === "disabled") return { mode, provider: null, isTestData: false };
  if (mode === "fixture") {
    const { createLingxingFixtureProvider } = require("../providers/lingxingFixtureProvider");
    return { mode, provider: createLingxingFixtureProvider(), isTestData: true };
  }
  if (mode === "live") {
    return {
      mode,
      provider: createLingxingOpenApiProvider({ env, fetchImpl, now }),
      isTestData: false
    };
  }
  const error = new Error("COMMERCE_LINGXING_MODE must be disabled, fixture, or live");
  error.code = "LINGXING_CONFIGURATION_ERROR";
  throw error;
}

module.exports = {
  createCommerceProvider,
  modeOf
};
