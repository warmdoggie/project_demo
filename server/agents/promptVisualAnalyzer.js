const mockAnalyzer = require("./mockPromptVisualAnalyzer");
const openaiCompatibleAnalyzer = require("./openaiCompatiblePromptVisualAnalyzer");
const { assertPromptRoleReady } = require("../config/promptModelRoles");

function getPromptVisualAnalyzer() {
  const config = assertPromptRoleReady("visual_analyzer");
  return config.provider === "mock" ? mockAnalyzer : openaiCompatibleAnalyzer;
}

function analyzeProduct(input) {
  return getPromptVisualAnalyzer().analyzeProduct(input);
}

function analyzeStyle(input) {
  return getPromptVisualAnalyzer().analyzeStyle(input);
}

function analyzeResearchImage(input) {
  const config = input?.providerConfig || assertPromptRoleReady("visual_analyzer");
  if (config.provider === "mock") {
    if (typeof input.deterministicAnalyzer !== "function") throw new TypeError("Mock visual research analysis requires a deterministic analyzer");
    return input.deterministicAnalyzer(input);
  }
  return openaiCompatibleAnalyzer.analyzeResearchImageWithConfig(input, config);
}

module.exports = { analyzeProduct, analyzeResearchImage, analyzeStyle, getPromptVisualAnalyzer };
