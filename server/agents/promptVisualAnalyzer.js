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

module.exports = { analyzeProduct, analyzeStyle, getPromptVisualAnalyzer };
