const { verifyWithConfig } = require("../providers/fidelityProvider");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  let captured;
  const result = await verifyWithConfig({
    standardAssets: [{ id: "standard", url: "https://example.com/standard.png", mimeType: "image/png" }],
    generatedAsset: { id: "generated", url: "https://example.com/generated.png", mimeType: "image/png" },
    lockedFacts: ["FRAME", "03"],
    englishAdCopy: "Beauty That Speaks for Itself"
  }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
    fetchImpl: async (url, options) => {
      captured = { url, body: JSON.parse(options.body) };
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ checks: [
          { key: "logo", required: true, state: "match", score: 0.98, reason: "visible" }
        ] }) } }] })
      };
    }
  });
  expect(captured.url === "https://example.com/v1/chat/completions", "Fidelity provider uses configured endpoint");
  expect(captured.body.response_format.type === "json_object", "Fidelity provider requests JSON output");
  const userContent = captured.body.messages[1].content;
  expect(userContent.filter((part) => part.type === "image_url").length === 2, "Standard and generated images are both submitted");
  expect(userContent.some((part) => part.type === "text" && part.text.includes("FRAME")), "Locked facts are included");
  expect(result.checks[0].key === "logo", "Fidelity checks are parsed");

  let boundedRequest;
  await verifyWithConfig({
    standardAssets: Array.from({ length: 6 }, (_, index) => ({
      id: `standard-${index + 1}`,
      url: `https://example.com/standard-${index + 1}.png`,
      mimeType: "image/png"
    })),
    generatedAsset: { id: "generated", url: "https://example.com/generated.png", mimeType: "image/png" },
    lockedFacts: [],
    englishAdCopy: ""
  }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
    maxStandardImages: 4,
    fetchImpl: async (url, options) => {
      boundedRequest = JSON.parse(options.body);
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ checks: [] }) } }] })
      };
    }
  });
  expect(
    boundedRequest.messages[1].content.filter((part) => part.type === "image_url").length === 5,
    "Fidelity requests reserve one image block for the generated result"
  );
  const { normalizeChecks } = require("../services/productFidelityService");
  const { resolveStatus } = require("../services/productFidelityService");
  const normalized = normalizeChecks([{ key: "logo", required: false, state: "mismatch", score: 0.1 }]);
  expect(normalized.find((check) => check.key === "logo").required === true, "Server keeps every fidelity check mandatory");
  const matching = normalizeChecks(normalized.map((check) => ({ ...check, state: "match", score: 0.99 })));
  expect(resolveStatus(matching) === "passed", "All required visual matches pass fidelity");
  expect(resolveStatus(matching.map((check, index) => index === 0 ? { ...check, state: "mismatch" } : check)) === "failed", "Any required mismatch fails fidelity");
  expect(resolveStatus(matching.map((check, index) => index === 0 ? { ...check, state: "unknown" } : check)) === "manual_review_required", "Unclear required evidence needs manual review");

  let structuredError;
  try {
    await verifyWithConfig({ standardAssets: [], generatedAsset: { url: "https://example.com/generated.png" } }, {
      baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: "rate limited" } }) })
    });
  } catch (error) {
    structuredError = error;
  }
  expect(structuredError?.statusCode === 429, "Fidelity provider retains HTTP status");
  expect(structuredError?.failureCategory === "rate_limit", "Fidelity rate limits are categorized");

  console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
