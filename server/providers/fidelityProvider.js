const { createHttpError } = require("../utils/errors");
const { assetToDataUrl } = require("../services/imageContentService");
const { identityAnchorCatalog } = require("../services/fidelityRepairPlanner");

const REQUIRED_CHECK_KEYS = [
  "package_text", "logo", "sku", "product_count", "package_shape",
  "primary_color", "material_transparency", "structure_proportion",
  "english_ad_copy", "unapproved_text", "image_quality"
];
const PRECISION_REQUIRED_CHECK_KEYS = [
  "source_preservation", "product_facts", "replacement_match", "local_blend"
];

function mockChecks(generatedAsset, pipelineVersion) {
  const evidence = pipelineVersion === "identity_creative_v1"
    ? generatedAsset?.metadata?.identityFidelityChecks
    : generatedAsset?.metadata?.fidelityChecks;
  if (Array.isArray(evidence) && evidence.length) return evidence;
  return REQUIRED_CHECK_KEYS.map((key) => ({
    key,
    required: true,
    state: "unknown",
    score: 0,
    reason: "Mock provider cannot inspect image pixels"
  }));
}

function identityInspectorText(input) {
  const anchors = identityAnchorCatalog(input.productIdentityIr);
  return [
    "Compare the server-owned product identity evidence with the generated ecommerce image.",
    "Return strict JSON: {\"checks\":[{\"anchorId\":string,\"required\":true,\"expected\":object,\"actual\":object|string|null,\"status\":\"passed\"|\"failed\"|\"unknown\",\"confidence\":number,\"evidence\":[{\"assetId\":string,\"region\":[number,number,number,number],\"confidence\":number}]}]}.",
    `Use exactly this server-owned anchor catalog: ${JSON.stringify(anchors.map((anchor) => ({ anchorId: anchor.anchorId, expected: anchor.expected, referenceEvidence: anchor.evidence })))}.`,
    "Do not invent, rename, omit, or add anchor IDs. Every catalog anchor is required regardless of any model preference.",
    `Every generated-image evidence entry must use assetId ${JSON.stringify(String(input.generatedAsset?.id || ""))} and normalized [x1,y1,x2,y2] coordinates.`,
    "Use status unknown whenever the generated evidence is missing, occluded, ambiguous, or below 0.8 confidence. Never infer a pass or failure without visible evidence.",
    "Only assess immutable product identity. Do not grade scene, layout, advertising copy, style, or suite diversity.",
    "Write actual observations in concise Simplified Chinese.",
    "The following images are product identity standards, followed by the generated image."
  ].join("\n");
}

function legacyInspectorText(input) {
  return [
    "Compare the standard product images with the generated ecommerce image.",
    "Return strict JSON: {\"checks\":[{\"key\":string,\"required\":boolean,\"state\":\"match\"|\"mismatch\"|\"unknown\",\"score\":number,\"reason\":string}]}",
    `Required keys: ${REQUIRED_CHECK_KEYS.join(", ")}.`,
    `Locked facts: ${JSON.stringify(input.lockedFacts)}.`,
    `Expected English ad copy: ${input.englishAdCopy}.`,
    "For english_ad_copy, require the expected English ad copy to appear exactly without translation or rewriting.",
    "For unapproved_text, mark mismatch: No Chinese advertising text or text other than the expected English ad copy may be added to the generated image.",
    "Original brand, logo, SKU, color number, and package text visible in the standard product images are allowed original package text, not unapproved added text.",
    "Use unknown whenever text or visual evidence is not clear enough. Never infer a match without visible evidence.",
    "Write every check reason in Simplified Chinese.",
    "The following images are standards, followed by the generated image."
  ].join("\n");
}

function extractJson(value) {
  const raw = String(value || "").trim().replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  return JSON.parse(raw);
}

function failureCategory(status) {
  if (status === 429) return "rate_limit";
  if ([401, 402, 403].includes(status)) return "authentication";
  if ([400, 422].includes(status)) return "validation";
  if (status >= 500) return "upstream";
  return "unknown";
}

async function verifyWithConfig(input, config = {}) {
  const baseUrl = String(config.baseUrl || "").replace(/\/$/, "");
  const apiKey = String(config.apiKey || "");
  const model = String(config.model || "");
  if (!baseUrl || !apiKey || !model) {
    throw createHttpError(500, "CONFIGURATION_ERROR", "Fidelity provider configuration is incomplete");
  }
  // The configured visual analyzer is proven with five image blocks. Keep one
  // block for the generated result and bound the product standards so a suite
  // with many uploaded views does not make every verification request invalid.
  const maxStandardImages = Math.max(1, Number(config.maxStandardImages) || 4);
  const selectedStandardAssets = (Array.isArray(input.standardAssets) ? input.standardAssets : [])
    .slice(0, maxStandardImages);
  const standardUrls = await Promise.all(selectedStandardAssets.map((asset) => assetToDataUrl(asset)));
  const generatedUrl = await assetToDataUrl(input.generatedAsset);
  const content = [
    {
      type: "text",
      text: input.pipelineVersion === "identity_creative_v1"
        ? identityInspectorText(input)
        : legacyInspectorText(input)
    },
    ...standardUrls.filter(Boolean).map((url) => ({ type: "image_url", image_url: { url } })),
    { type: "text", text: "Generated image:" },
    { type: "image_url", image_url: { url: generatedUrl } }
  ];
  const fetchImpl = config.fetchImpl || fetch;
  const response = await fetchImpl(`${baseUrl}${config.path || "/chat/completions"}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      response_format: { type: "json_object" },
      temperature: 0,
      messages: [
        { role: "system", content: "You are a strict ecommerce product fidelity inspector." },
        { role: "user", content }
      ]
    }),
    signal: AbortSignal.timeout(Number(config.timeoutMs || 120000))
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = createHttpError(502, "FIDELITY_PROVIDER_ERROR", payload?.error?.message || `Fidelity provider returned ${response.status}`);
    error.statusCode = response.status;
    error.failureCategory = failureCategory(response.status);
    throw error;
  }
  return {
    ...extractJson(payload?.choices?.[0]?.message?.content),
    executionId: payload?.id || null
  };
}

async function verifyWithOpenAICompatible(input) {
  return verifyWithConfig(input, {
    baseUrl: process.env.FIDELITY_BASE_URL || process.env.APIMART_BASE_URL,
    apiKey: process.env.FIDELITY_API_KEY || process.env.APIMART_API_KEY,
    model: process.env.FIDELITY_MODEL,
    path: process.env.FIDELITY_PATH || "/chat/completions",
    timeoutMs: process.env.FIDELITY_TIMEOUT_MS,
    maxStandardImages: process.env.FIDELITY_MAX_STANDARD_IMAGES
  });
}

async function verifyProductFidelity(input) {
  const provider = String(process.env.FIDELITY_PROVIDER || "mock").toLowerCase();
  if (provider === "mock") return { provider, checks: mockChecks(input.generatedAsset, input.pipelineVersion) };
  if (provider === "apimart" || provider === "openai-compatible") {
    const startedAt = Date.now();
    const result = await verifyWithOpenAICompatible(input);
    return {
      provider,
      model: process.env.FIDELITY_MODEL,
      executionId: result.executionId,
      elapsedMs: Date.now() - startedAt,
      checks: result.checks
    };
  }
  throw createHttpError(500, "CONFIGURATION_ERROR", `Unsupported fidelity provider: ${provider}`);
}

async function verifyPrecisionFidelity(input) {
  const provider = String(process.env.PRECISION_FIDELITY_PROVIDER || "mock").toLowerCase();
  if (provider === "mock") {
    const evidence = input.generatedAsset?.metadata?.precisionFidelityChecks;
    const checks = Array.isArray(evidence) && evidence.length
      ? evidence
      : PRECISION_REQUIRED_CHECK_KEYS.map((key) => ({
          key, required: true, state: "unknown", score: 0,
          reason: "Mock provider cannot inspect image pixels"
        }));
    return { provider, checks };
  }
  if (!["apimart", "openai-compatible"].includes(provider)) {
    throw createHttpError(500, "CONFIGURATION_ERROR", `Unsupported precision fidelity provider: ${provider}`);
  }
  const standards = [input.sourceAsset, ...input.productStandardAssets, ...input.replacementAssets].filter(Boolean);
  const result = await verifyWithConfig({
    standardAssets: standards,
    generatedAsset: input.generatedAsset,
    lockedFacts: {
      requiredChecks: PRECISION_REQUIRED_CHECK_KEYS,
      editRegion: input.editRegion,
      lockedElements: input.lockedElements,
      allowedChanges: input.allowedChanges
    },
    englishAdCopy: "Preserve the source outside the edit region and match replacement references."
  }, {
    baseUrl: process.env.FIDELITY_BASE_URL || process.env.APIMART_BASE_URL,
    apiKey: process.env.FIDELITY_API_KEY || process.env.APIMART_API_KEY,
    model: process.env.FIDELITY_MODEL,
    path: process.env.FIDELITY_PATH || "/chat/completions",
    timeoutMs: process.env.FIDELITY_TIMEOUT_MS,
    maxStandardImages: process.env.FIDELITY_MAX_STANDARD_IMAGES
  });
  return { provider, model: process.env.FIDELITY_MODEL, checks: result.checks };
}

module.exports = {
  REQUIRED_CHECK_KEYS,
  PRECISION_REQUIRED_CHECK_KEYS,
  verifyPrecisionFidelity,
  verifyProductFidelity,
  verifyWithConfig,
  verifyWithOpenAICompatible
};
