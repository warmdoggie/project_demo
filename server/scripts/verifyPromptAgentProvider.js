const { planSlotsWithConfig } = require("../agents/apimartTemuPromptAgent");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  let captured;
  const result = await planSlotsWithConfig({
    facts: {
      productName: "Velvet Lip Gloss", brand: "FRAME", lockedText: ["FRAME", "03"],
      sourceAssetIds: ["asset_standard"], skus: [{ id: "03", label: "03 Rose" }]
    },
    slots: [{ id: "hero", title: "首屏主视觉", description: "展示产品整体形象" }],
    standardAssets: [{ id: "asset_standard", url: "https://example.com/standard.png", mimeType: "image/png" }],
    styleReferenceAssets: [{ id: "asset_style", url: "https://example.com/style.png", mimeType: "image/png" }],
    styleReferenceAssetIds: ["asset_style"],
    visualStyle: "clean premium beauty"
  }, {
    baseUrl: "https://example.com/v1",
    apiKey: "secret-test-key",
    model: "text-model",
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({
            items: [{
              slotId: "hero", objective: "展示产品整体形象", composition: "产品居中",
              englishAdCopy: "Beauty That Speaks for Itself",
              chinesePrompt: "产品 FRAME，03 色号，包装文字不得改写，不得新增 SKU、色号或功效。",
              negativePrompt: "错误 Logo",
              lockedFacts: ["FRAME", "03"], standardAssetIds: ["asset_standard"],
              styleReferenceAssetIds: ["asset_style"]
            }]
          }) } }]
        })
      };
    }
  });
  expect(captured.url === "https://example.com/v1/chat/completions", "Agent uses the configured chat endpoint");
  expect(captured.body.response_format.type === "json_object", "Agent requests JSON output");
  expect(captured.body.temperature === 0, "Agent uses deterministic temperature");
  const userContent = captured.body.messages[1].content;
  expect(Array.isArray(userContent), "Agent uses multimodal message content");
  expect(userContent.some((part) => part.type === "text" && part.text.includes("lockedFacts")), "Agent request includes immutable facts");
  expect(userContent.filter((part) => part.type === "image_url").length === 2, "Agent receives product and style reference pixels");
  expect(!captured.options.headers.Authorization.includes("undefined"), "Authorization header is configured");
  expect(result.items.length === 1 && result.items[0].slotId === "hero", "Agent parses one item per slot");

  let structuredError;
  try {
    await planSlotsWithConfig({ facts: {}, slots: [] }, {
      baseUrl: "https://example.com/v1", apiKey: "secret", model: "text-model",
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: "rate limited" } }) })
    });
  } catch (error) {
    structuredError = error;
  }
  expect(structuredError?.statusCode === 429, "HTTP status is retained");
  expect(structuredError?.failureCategory === "rate_limit", "Rate limit has a structured category");
  expect(!structuredError.message.includes("secret"), "Provider error does not expose the API key");

  console.log(JSON.stringify({ ok: true, cases: 11 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
