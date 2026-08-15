const { assertPromptRoleReady } = require("../config/promptModelRoles");
const referenceAssets = require("./referenceAssetService");
const { analyzeDirect } = require("../agents/openaiCompatiblePromptVisualAnalyzer");
const { validateDirectVisualReport } = require("../directVisualAnalysis/reportSchema");
const { createHttpError } = require("../utils/errors");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function assetIds(input) {
  const ids = Array.isArray(input?.assetIds) ? input.assetIds.map(text) : [];
  if (ids.length < 1 || ids.length > 12 || ids.some((id) => !id)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Select between 1 and 12 reference assets");
  }
  return ids;
}

function question(input) {
  const value = text(input?.question);
  if (value.length > 2000 || /https?:\/\/|\b(?:api[_ -]?key|authorization|bearer\s+\S+|secret|password|object[_ -]?key|storage[_ -]?key|access[_ -]?key(?:[_ -]?id)?|accesskeyid)\b/i.test(value)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Question contains unsupported private data");
  }
  return value || "分析这些图片的构图、排版、视觉元素和可复用规律。";
}

function runtimeQuote(config) {
  const maximum = Number(config?.maxEstimatedCost ?? config?.maxEstimatedCostCny ?? process.env.DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST);
  return {
    provider: text(config?.provider),
    model: text(config?.model),
    maxEstimatedCost: Number.isFinite(maximum) && maximum >= 0 ? maximum : 0
  };
}

function safeMeta(meta) {
  const usage = meta?.usage && typeof meta.usage === "object" && !Array.isArray(meta.usage)
    ? Object.fromEntries(["available", "promptTokens", "completionTokens", "totalTokens"].filter((key) => Object.hasOwn(meta.usage, key)).map((key) => [key, meta.usage[key]]))
    : undefined;
  return {
    provider: text(meta?.provider),
    model: text(meta?.resolvedModel || meta?.model || meta?.requestedModel),
    ...(usage ? { usage } : {}),
    ...(text(meta?.providerRequestId) ? { providerRequestId: text(meta.providerRequestId) } : {})
  };
}

function createDirectVisualAnalysisService({ referenceAssetService = referenceAssets, analyzer = analyzeDirect, runtimeConfig = () => assertPromptRoleReady("visual_analyzer") } = {}) {
  async function resolve(input) {
    const ids = assetIds(input);
    const actor = input?.actor;
    const available = await referenceAssetService.listReferenceAssets({ limit: 200 }, actor);
    const byId = new Map(available.map((asset) => [asset.id, asset]));
    return { assets: ids.map((id) => {
      const asset = byId.get(id);
      if (!asset) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
      return asset;
    }), question: question(input) };
  }

  async function quote(input) {
    const resolved = await resolve(input);
    const config = runtimeConfig();
    return { ...runtimeQuote(config), imageCount: resolved.assets.length, callCount: 1 };
  }

  async function analyze(input) {
    if (input?.confirm !== true) throw createHttpError(400, "CONFIRMATION_REQUIRED", "Analysis requires confirmation");
    const resolved = await resolve(input);
    const result = await analyzer({ assets: resolved.assets, question: resolved.question });
    const report = validateDirectVisualReport(result?.data || result?.report, resolved.assets.length);
    return { report, meta: safeMeta(result?.meta) };
  }

  return { quote, analyze };
}

module.exports = { createDirectVisualAnalysisService };
