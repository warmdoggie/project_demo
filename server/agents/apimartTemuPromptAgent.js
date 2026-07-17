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

async function planSlotsWithConfig(input, config = {}) {
  const fetchImpl = config.fetchImpl || fetch;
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
          { role: "user", content: JSON.stringify(buildAgentInput(input)) }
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
