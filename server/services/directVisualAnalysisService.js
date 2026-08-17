const { assertPromptRoleReady } = require("../config/promptModelRoles");
const referenceAssets = require("./referenceAssetService");
const { analyzeDirect } = require("../agents/promptVisualAnalyzer");
const { validateDirectVisualReport } = require("../directVisualAnalysis/reportSchema");
const { normalizeSafeText } = require("../directVisualAnalysis/safeText");
const { createHttpError } = require("../utils/errors");

const DEFAULT_QUESTION = "分析这些图片的构图、排版、视觉元素和可复用规律。";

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
  if (!Object.hasOwn(input || {}, "question") || input.question === null) return DEFAULT_QUESTION;
  try {
    const value = normalizeSafeText(input.question, { allowEmpty: true, maxLength: 2000 });
    return value || DEFAULT_QUESTION;
  } catch (error) {
    if (error?.code !== "SAFE_TEXT_INVALID") throw error;
    throw createHttpError(400, "VALIDATION_ERROR", "Question contains unsupported private data");
  }
}

function runtimeQuote(config, env, allowImplicitZero) {
  const rawMaximum = String(env?.DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST_CNY ?? "").trim();
  if (!rawMaximum && allowImplicitZero) {
    return { provider: text(config?.provider), model: text(config?.model), maxEstimatedCost: 0 };
  }
  const maximum = Number(rawMaximum);
  if (!rawMaximum || !Number.isFinite(maximum) || maximum < 0) {
    throw createHttpError(503, "DIRECT_VISUAL_ANALYSIS_PRICING_NOT_CONFIGURED", "Direct visual analysis provider pricing is not configured");
  }
  return {
    provider: text(config?.provider),
    model: text(config?.model),
    maxEstimatedCost: maximum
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

function createDirectVisualAnalysisService(options = {}) {
  const referenceAssetService = options.referenceAssetService || referenceAssets;
  const analyzer = options.analyzer || analyzeDirect;
  const runtimeConfig = options.runtimeConfig || (() => assertPromptRoleReady("visual_analyzer"));
  const env = options.env || process.env;
  const injectedAnalyzer = typeof options.analyzer === "function";

  async function resolve(input) {
    const ids = assetIds(input);
    const actor = input?.actor;
    const assets = await Promise.all(ids.map((id) => referenceAssetService.getReferenceAsset(id, actor)));
    return { assets, question: question(input) };
  }

  async function quote(input) {
    const resolved = await resolve(input);
    const config = runtimeConfig();
    const allowImplicitZero = text(config?.provider).toLowerCase() === "mock" || injectedAnalyzer;
    return { ...runtimeQuote(config, env, allowImplicitZero), imageCount: resolved.assets.length, callCount: 1 };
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
