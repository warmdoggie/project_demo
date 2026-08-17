const assert = require("node:assert/strict");
const express = require("express");

const { analyzeDirectWithConfig } = require("../agents/openaiCompatiblePromptVisualAnalyzer");
const promptVisualAnalyzer = require("../agents/promptVisualAnalyzer");
const generationService = require("../services/generationService");

let liveProviderCalls = 0;
let generationCalls = 0;
promptVisualAnalyzer.analyzeDirect = async () => {
  liveProviderCalls += 1;
  throw new Error("Acceptance test blocked a live provider path");
};
for (const method of Object.keys(generationService)) {
  if (typeof generationService[method] !== "function") continue;
  generationService[method] = async () => {
    generationCalls += 1;
    throw new Error(`Acceptance test blocked generation method ${method}`);
  };
}

const { createDirectVisualAnalysisRouter } = require("../routes/directVisualAnalysis");
const { createDirectVisualAnalysisService } = require("../services/directVisualAnalysisService");
const { sendError } = require("../utils/response");

const owner = { id: "owner-acceptance", role: "operator" };
const assets = [
  {
    id: "asset-private-1",
    ownerUserId: owner.id,
    mimeType: "image/png",
    url: "data:image/png;base64,Zmlyc3Q="
  },
  {
    id: "asset-private-2",
    ownerUserId: owner.id,
    mimeType: "image/png",
    url: "data:image/png;base64,c2Vjb25k"
  }
];

function report() {
  return {
    summary: "两张图片都以清晰主体和留白建立视觉层级。",
    composition: ["主体居中，周围保留稳定留白。"],
    layout: ["标题区位于主体上方。"],
    visualElements: ["产品与简洁背景形成对比。"],
    colorAndLighting: ["柔和光线保持色彩统一。"],
    copyAndTypography: ["文案区与主体之间保持清晰间距。"],
    reusablePatterns: [{ pattern: "居中主体搭配上方文案区", imageIndexes: [1, 2], confidence: 0.88 }],
    differences: ["图 1 的主体比例略大，图 2 的留白更多。"],
    perImage: [
      { imageIndex: 1, note: "图 1 主体更饱满。" },
      { imageIndex: 2, note: "图 2 留白更充足。" }
    ]
  };
}

function createApp({ analyzer }) {
  const service = createDirectVisualAnalysisService({
    referenceAssetService: {
      async getReferenceAsset(id, actor) {
        assert.equal(actor, owner, "the authenticated actor reaches reference-asset authorization");
        return assets.find((asset) => asset.id === id);
      }
    },
    analyzer,
    runtimeConfig: () => ({ provider: "fake-provider", model: "fake-vision" }),
    env: { DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST_CNY: "2.5" }
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = owner;
    next();
  });
  app.use("/api/direct-visual-analysis", createDirectVisualAnalysisRouter({ service }));
  app.use((error, req, res, next) => {
    if (error.status && error.code) {
      sendError(res, error.status, error.code, error.message, error.details);
      return;
    }
    sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
  });
  return app;
}

async function post(baseUrl, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { status: response.status, payload: await response.json() };
}

async function main() {
  let transportCalls = 0;
  let providerRequest;
  const analyzer = (input) => analyzeDirectWithConfig(input, {
    provider: "fake-provider",
    baseUrl: "https://fake-provider.invalid/v1",
    apiKey: "fake-api-key",
    model: "fake-vision",
    proxyPreflight: async () => undefined,
    fetchImpl: async (url, options) => {
      transportCalls += 1;
      providerRequest = { url, headers: options.headers, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => "fake-request-1" },
        json: async () => ({
          model: "fake-vision-resolved",
          usage: { prompt_tokens: 21, completion_tokens: 34, total_tokens: 55 },
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(report()) } }]
        })
      };
    }
  });
  const server = await new Promise((resolve) => {
    const listening = createApp({ analyzer }).listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const input = {
      assetIds: ["asset-private-2", "asset-private-1"],
      question: "比较两张图片的构图与版式"
    };
    const quote = await post(baseUrl, "/api/direct-visual-analysis/quote", input);
    assert.equal(quote.status, 200, "quote succeeds through the integrated HTTP path");
    assert.deepEqual(quote.payload.data.quote, {
      provider: "fake-provider",
      model: "fake-vision",
      imageCount: 2,
      callCount: 1,
      maxEstimatedCost: 2.5
    });
    assert.equal(transportCalls, 0, "quote never reaches analyzer transport");

    const analyzed = await post(baseUrl, "/api/direct-visual-analysis/analyze", { ...input, confirm: true });
    assert.equal(analyzed.status, 200, "confirmed analysis succeeds through the integrated HTTP path");
    assert.equal(transportCalls, 1, "quote plus confirmed analysis makes exactly one fake transport call");

    const imageUrls = providerRequest.body.messages[1].content
      .filter((block) => block.type === "image_url")
      .map((block) => block.image_url.url);
    assert.deepEqual(imageUrls, [assets[1].url, assets[0].url], "all images reach the provider in requested order");
    const serializedProviderBody = JSON.stringify(providerRequest.body);
    for (const privateIdentifier of [
      owner.id,
      ...assets.map((asset) => asset.id),
      "private/reference/first.png",
      "private/reference/second.png",
      "fake-api-key",
      "authorization",
      "storageKey",
      "objectKey",
      "ontology",
      "fieldState"
    ]) {
      assert.equal(serializedProviderBody.toLowerCase().includes(privateIdentifier.toLowerCase()), false, `provider body excludes ${privateIdentifier}`);
    }
    assert.equal(providerRequest.url, "https://fake-provider.invalid/v1/chat/completions");
    assert.equal(providerRequest.headers.Authorization, "Bearer fake-api-key", "the fake transport receives only the inert credential header");

    const analysis = analyzed.payload.data.analysis;
    assert.deepEqual(analysis.report.perImage.map((item) => item.imageIndex), [1, 2], "the report maps every ordered input image");
    assert.equal(analysis.report.perImage.length, input.assetIds.length);
    assert.deepEqual(analysis.meta, {
      provider: "fake-provider",
      model: "fake-vision-resolved",
      usage: { available: true, promptTokens: 21, completionTokens: 34, totalTokens: 55 },
      providerRequestId: "fake-request-1"
    });
    assert.equal(liveProviderCalls, 0, "the injected fake analyzer prevents every default/live provider call");
    assert.equal(generationCalls, 0, "direct analysis never enters a trapped generation service method");

    console.log(JSON.stringify({
      ok: true,
      cases: 12,
      transport: "injected-fake",
      transportCalls,
      orderedImages: imageUrls.length,
      reportImages: analysis.report.perImage.length,
      liveProviderCalls,
      generationCalls
    }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
