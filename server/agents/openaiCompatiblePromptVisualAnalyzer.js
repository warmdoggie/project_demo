const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { validateProductVisualIr, validateStyleIr } = require("./visualIrValidator");
const { requestStructuredVision } = require("./openaiCompatibleVisionContract");

const PRODUCT_POLICY = [
  "Return JSON observations only. Image observations are candidates, not verified product facts.",
  "Never invent claims, dimensions, certifications, ingredients, accessories, package text, or SKU values.",
  "Write artist-facing observation descriptions in Simplified Chinese",
  "Every identity anchor must cite one supplied product asset id and normalized evidence coordinates."
].join(" ");

const STYLE_POLICY = [
  "Return JSON style observations only.",
  "Extract transferable composition, camera, lighting, palette, material rendering, typography, visual density, and graphic motifs.",
  "Write artist-facing observation descriptions in Simplified Chinese",
  "Never copy or describe the reference product identity, logo, package text, claims, people identity, or brand.",
  "Include excludedIdentity and every supplied style asset id."
].join(" ");

function requestVisualAnalysis(kind, input, config) {
  const assets = Array.isArray(input?.assets) ? input.assets : [];
  const contractName = kind === "product" ? "product_visual_ir" : "style_ir";
  return requestStructuredVision({
    assets,
    config,
    contractName,
    policy: kind === "product" ? PRODUCT_POLICY : STYLE_POLICY,
    task: `${kind}_visual_ir`,
    validate: (value) => kind === "product" ? validateProductVisualIr(value, assets) : validateStyleIr(value, assets)
  });
}

function analyzeProductWithConfig(input, config) {
  return requestVisualAnalysis("product", input, config);
}

function analyzeStyleWithConfig(input, config) {
  return requestVisualAnalysis("style", input, config);
}

function runtimeConfig() {
  const role = assertPromptRoleReady("visual_analyzer");
  return {
    ...role,
    timeoutMs: process.env.PROMPT_AGENT_TIMEOUT_MS,
    maxTokens: process.env.PROMPT_AGENT_MAX_TOKENS
  };
}

function analyzeProduct(input) {
  return analyzeProductWithConfig(input, runtimeConfig());
}

function analyzeStyle(input) {
  return analyzeStyleWithConfig(input, runtimeConfig());
}

module.exports = { PRODUCT_POLICY, STYLE_POLICY, analyzeProduct, analyzeProductWithConfig, analyzeStyle, analyzeStyleWithConfig };
