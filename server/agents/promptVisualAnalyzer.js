const mockAnalyzer = require("./mockPromptVisualAnalyzer");
const apimartAnalyzer = require("./apimartPromptVisualAnalyzer");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");

function getPromptVisualAnalyzer() {
  const provider = String(process.env.PROMPT_AGENT_PROVIDER || "mock").trim().toLowerCase();
  if (provider === "mock") return mockAnalyzer;
  if (provider === "apimart") {
    assertPromptRoleReady("visual_analyzer");
    return apimartAnalyzer;
  }
  throw createHttpError(500, "CONFIGURATION_ERROR", `Unsupported prompt visual analyzer provider: ${provider}`);
}

function analyzeProduct(input) {
  return getPromptVisualAnalyzer().analyzeProduct(input);
}

function analyzeStyle(input) {
  return getPromptVisualAnalyzer().analyzeStyle(input);
}

module.exports = { analyzeProduct, analyzeStyle, getPromptVisualAnalyzer };
