function endpoint(baseUrl, path = "/chat/completions") {
  return `${String(baseUrl || "").replace(/\/$/, "")}/${String(path).replace(/^\//, "")}`;
}

function failureCategory(status) {
  if (status === 429) return "rate_limit";
  if ([401, 402, 403].includes(status)) return "authentication";
  if ([400, 422].includes(status)) return "validation";
  if (status >= 500) return "upstream";
  return "unknown";
}

function providerError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function parseJsonContent(value) {
  const content = String(value || "").trim().replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  return JSON.parse(content);
}

function buildAgentInput(input) {
  return {
    platform: "TEMU",
    languageRules: {
      promptLanguage: "zh-CN",
      imageAdvertisingCopyLanguage: "en-US"
    },
    lockedFacts: input.facts,
    selectedSlots: input.slots,
    visualStyle: input.visualStyle || "",
    styleReferenceAssetIds: input.styleReferenceAssetIds || [],
    outputContract: {
      items: [{
        slotId: "selected slot id", objective: "string", composition: "string",
        englishAdCopy: "ASCII English copy only", chinesePrompt: "Chinese image prompt",
        negativePrompt: "string", lockedFacts: ["string"], standardAssetIds: ["string"],
        styleReferenceAssetIds: ["string"]
      }]
    }
  };
}

async function assetImageUrl(asset) {
  const url = String(asset?.url || "").trim();
  if (/^(data:image\/|https?:\/\/)/i.test(url)) return url;
  if (!url.startsWith("/uploads/")) return url;
  const buffer = await fs.readFile(path.join(uploadsDir, path.basename(url)));
  return `data:${String(asset.mimeType || "image/png")};base64,${buffer.toString("base64")}`;
}

async function buildUserContent(input) {
  const standardUrls = await Promise.all((input.standardAssets || []).map(assetImageUrl));
  const styleUrls = await Promise.all((input.styleReferenceAssets || []).map(assetImageUrl));
  return [
    { type: "text", text: JSON.stringify(buildAgentInput(input)) },
    { type: "text", text: "以下是必须严格保真的产品标准图：" },
    ...standardUrls.filter(Boolean).map((url) => ({ type: "image_url", image_url: { url } })),
    { type: "text", text: "以下是仅用于构图、光影与氛围分析的风格参考图，不得复制其中商品：" },
    ...styleUrls.filter(Boolean).map((url) => ({ type: "image_url", image_url: { url } }))
  ];
}

async function planSlotsWithConfig(input, config = {}) {
  const fetchImpl = config.fetchImpl || fetch;
  const userContent = await buildUserContent(input);
  let response;
  try {
    response = await fetchImpl(endpoint(config.baseUrl, config.path), {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: [
              "You plan TEMU ecommerce image sets for cosmetics designers.",
              "Return strict JSON only. Produce exactly one item per selected slot.",
              "ChinesePrompt must be Chinese. englishAdCopy must contain English ASCII text only.",
              "Never change, omit, translate, or invent locked product facts, SKU, color, logo, packaging text, dimensions, or claims."
            ].join(" ")
          },
          { role: "user", content: userContent }
        ]
      }),
      signal: AbortSignal.timeout(Number(config.timeoutMs || 120000))
    });
  } catch (error) {
    throw providerError(`Prompt agent request failed: ${error.message}`, { failureCategory: "transport" });
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw providerError(payload?.error?.message || `Prompt agent returned ${response.status}`, {
      statusCode: response.status,
      failureCategory: failureCategory(response.status)
    });
  }
  try {
    return parseJsonContent(payload?.choices?.[0]?.message?.content);
  } catch (error) {
    throw providerError(`Prompt agent returned invalid JSON: ${error.message}`, { failureCategory: "invalid_response" });
  }
}

async function planSlots(input) {
  return planSlotsWithConfig(input, {
    baseUrl: process.env.PROMPT_AGENT_BASE_URL,
    apiKey: process.env.PROMPT_AGENT_API_KEY,
    model: process.env.PROMPT_AGENT_MODEL,
    path: process.env.PROMPT_AGENT_PATH || "/chat/completions",
    timeoutMs: process.env.PROMPT_AGENT_TIMEOUT_MS
  });
}

module.exports = {
  planSlots,
  planSlotsWithConfig
};
const fs = require("fs/promises");
const path = require("path");
const { uploadsDir } = require("../config/storagePaths");
