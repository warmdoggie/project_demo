const { ProxyAgent, fetch: undiciFetch } = require("undici");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { assetImageBlock } = require("../services/promptAssetContent");
const { assertLocalProxyAvailable, classifyTransportError } = require("../providers/providerTransport");
const { validateProductVisualIr, validateStyleIr } = require("./visualIrValidator");
const { classifyPromptProviderFailure, selectPromptFetch } = require("./apimartTemuPromptAgent");

const PRODUCT_POLICY = [
  "Return JSON observations only. Image observations are candidates, not verified product facts.",
  "Never invent claims, dimensions, certifications, ingredients, accessories, package text, or SKU values.",
  "Every identity anchor must cite one supplied product asset id and normalized evidence coordinates."
].join(" ");

const STYLE_POLICY = [
  "Return JSON style observations only.",
  "Extract transferable composition, camera, lighting, palette, material rendering, typography, visual density, and graphic motifs.",
  "Never copy or describe the reference product identity, logo, package text, claims, people identity, or brand.",
  "Include excludedIdentity and every supplied style asset id."
].join(" ");

function endpoint(baseUrl, requestPath = "/chat/completions") {
  return `${String(baseUrl || "").replace(/\/$/, "")}/${String(requestPath).replace(/^\//, "")}`;
}

function providerError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function usageMeta(usage) {
  const number = (value) => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const promptTokens = number(usage?.prompt_tokens);
  const completionTokens = number(usage?.completion_tokens);
  const totalTokens = number(usage?.total_tokens);
  return { available: [promptTokens, completionTokens, totalTokens].some((value) => value !== null), promptTokens, completionTokens, totalTokens };
}

async function requestVisualAnalysis(kind, input, config) {
  const assets = Array.isArray(input?.assets) ? input.assets : [];
  if (!assets.length) throw providerError("Visual analysis requires at least one asset", { code: "VALIDATION_ERROR", failureCategory: "validation" });
  const imageBlocks = await Promise.all(assets.map(assetImageBlock));
  const fetchImpl = config.fetchImpl || selectPromptFetch(config);
  const startedAt = Date.now();
  let response;
  try {
    await (config.proxyPreflight || assertLocalProxyAvailable)(config.proxyUrl);
    const dispatcher = String(config.proxyUrl || "").trim()
      ? (config.dispatcherFactory ? config.dispatcherFactory(config.proxyUrl) : new ProxyAgent(config.proxyUrl))
      : undefined;
    response = await fetchImpl(endpoint(config.baseUrl, config.path), {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        temperature: 0,
        max_tokens: Number(config.maxTokens || 3000),
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: kind === "product" ? PRODUCT_POLICY : STYLE_POLICY },
          {
            role: "user",
            content: [
              { type: "text", text: JSON.stringify({ task: `${kind}_visual_ir`, suppliedAssetIds: assets.map((asset) => asset.id) }) },
              ...imageBlocks
            ]
          }
        ]
      }),
      signal: AbortSignal.timeout(Number(config.timeoutMs || 120000)),
      dispatcher
    });
  } catch (error) {
    if (error?.code === "VALIDATION_ERROR") throw error;
    const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
    throw providerError(`Visual analyzer request failed: ${diagnostic.userMessage}`, { failureCategory: diagnostic.failureCategory });
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const providerMessage = payload?.error?.message || payload?.data?.error?.message || `Visual analyzer returned ${response.status}`;
    throw providerError(providerMessage, { statusCode: response.status, ...classifyPromptProviderFailure(response.status, providerMessage) });
  }
  const data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
  const choice = data?.choices?.[0];
  if (!choice || choice.finish_reason !== "stop") {
    throw providerError("Visual analyzer response was incomplete", { code: "INCOMPLETE_RESPONSE", failureCategory: "invalid_response" });
  }
  let parsed;
  try {
    parsed = JSON.parse(String(choice.message?.content || ""));
  } catch (error) {
    throw providerError(`Visual analyzer returned invalid JSON: ${error.message}`, { failureCategory: "invalid_response" });
  }
  const validated = kind === "product" ? validateProductVisualIr(parsed, assets) : validateStyleIr(parsed, assets);
  return {
    data: validated,
    meta: {
      provider: "apimart",
      requestedModel: config.model,
      resolvedModel: data?.model || config.model,
      providerLatencyMs: Date.now() - startedAt,
      usage: usageMeta(data?.usage),
      finishReason: choice.finish_reason
    }
  };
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
