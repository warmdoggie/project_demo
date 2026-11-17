const sharp = require("sharp");
const { readImageAsset } = require("../services/imageContentService");
const { createHttpError } = require("../utils/errors");
const { requestStructuredChatCompletionWithConfig, selectPromptFetch, getProxyDispatcher, classifyPromptProviderFailure } = require("./openaiCompatibleTemuPromptAgent");
const { assertLocalProxyAvailable } = require("../providers/providerTransport");

// This transport belongs exclusively to the new suite chain. Keep shared planners unchanged.
async function buildSuiteVisualContext({ productAssets = [], styleAssets = [], stepReferenceAssetIds = [], readImage = readImageAsset } = {}) {
  const references = [];
  for (const [role, assets] of [["product_identity", productAssets], ["style_reference", styleAssets]]) {
    for (const asset of assets) {
      try {
        const image = await readImage(asset);
        const pipeline = sharp(image.body, { limitInputPixels: 40000000 });
        const { hasAlpha } = await pipeline.metadata();
        const preview = pipeline.rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true });
        const buffer = await (hasAlpha ? preview.png() : preview.jpeg({ quality: 90, chromaSubsampling: "4:4:4" })).toBuffer();
        const mimeType = hasAlpha ? "image/png" : "image/jpeg";
        references.push({ role: role === "style_reference" && stepReferenceAssetIds.includes(asset.id) ? "step_reference" : role, assetId: asset.id, url: `data:${mimeType};base64,${buffer.toString("base64")}` });
      } catch {
        throw createHttpError(400, "SUITE_REFERENCE_UNAVAILABLE", "套图参考图无法读取，请重新上传该图片。", { assetId: asset.id, role });
      }
    }
  }
  return { references };
}

function suiteUserMessage(task, context) {
  const references = context?.references || [];
  if (!references.length) return { role: "user", content: JSON.stringify(task) };
  return { role: "user", content: [
    { type: "text", text: JSON.stringify(task) },
    ...references.flatMap((reference, index) => [
      { type: "text", text: `Image ${index + 1}: ${reference.role}. ${reference.role === "product_identity" ? "Exact product appearance; do not redesign. Different views describe the same supplied product, not extra products to add." : reference.role === "step_reference" ? "User-designated operation reference: only demonstrated actions and order may be referenced. The current product identity photos still define all parts and connections. Never copy another product's anatomy or invent missing steps." : "Art direction only; never copy its product, logo, claims or operating sequence."}` },
      { type: "image_url", image_url: { url: reference.url, detail: "high" } }
    ])
  ] };
}

async function requestSuiteCompletion(messages, config = {}) {
  if (config.apiStyle !== "responses") {
    try {
      return await requestStructuredChatCompletionWithConfig(messages, config);
    } catch (error) {
      if (error?.code !== "INCOMPLETE_RESPONSE") throw error;
      throw Object.assign(createHttpError(503, error.code, "套图提示词模型返回不完整，请稍后重试。", {
        provider: error.provider, model: error.model, finishReason: error.finishReason
      }), { provider: error.provider, model: error.model, finishReason: error.finishReason, failureCategory: error.failureCategory });
    }
  }
  const input = messages.map((message) => ({ role: message.role, content: (Array.isArray(message.content)
    ? message.content : [{ type: "text", text: message.content }]).map((block) => block.type === "image_url"
    ? { type: "input_image", image_url: block.image_url.url, detail: block.image_url.detail || "high" }
    : { type: "input_text", text: block.text }) }));
  await (config.proxyPreflight || assertLocalProxyAvailable)(config.proxyUrl);
  const fetchImpl = config.fetchImpl || selectPromptFetch(config);
  const response = await fetchImpl(`${String(config.baseUrl || "").replace(/\/$/, "")}/${String(config.path || "/responses").replace(/^\//, "")}`, {
    method: "POST", headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: config.model, input, max_output_tokens: Number(config.maxTokens || 8000), text: { format: { type: "json_object" } } }),
    signal: AbortSignal.timeout(Number(config.timeoutMs || 120000)), dispatcher: getProxyDispatcher(config.proxyUrl, config.dispatcherFactory)
  });
  const payload = await response.json().catch(() => null);
  const data = payload?.data || payload;
  if (!response.ok) {
    const message = data?.error?.message || `Suite planner returned ${response.status}`;
    throw Object.assign(new Error(message), classifyPromptProviderFailure(response.status, message));
  }
  if (data?.status !== "completed") {
    throw Object.assign(createHttpError(503, "INCOMPLETE_RESPONSE", "Suite planner response was incomplete"), {
      finishReason: data?.incomplete_details?.reason === "max_output_tokens" ? "length" : data?.status || "unknown"
    });
  }
  const rawContent = typeof data.output_text === "string" ? data.output_text : (data.output || []).flatMap((entry) => entry.content || [])
    .filter((entry) => entry.type === "output_text").map((entry) => entry.text).join("");
  if (!rawContent.trim()) throw createHttpError(503, "INCOMPLETE_RESPONSE", "Suite planner returned no content");
  return { rawContent, data };
}

module.exports = { buildSuiteVisualContext, suiteUserMessage, requestSuiteCompletion };
