const assert = require("node:assert/strict");

const {
  extractAndValidateDirectVisualReport,
  validateDirectVisualReport
} = require("../directVisualAnalysis/reportSchema");
const { createDirectVisualAnalysisService } = require("../services/directVisualAnalysisService");
const { analyzeDirectWithConfig } = require("../agents/openaiCompatiblePromptVisualAnalyzer");

function report(imageCount) {
  return {
    summary: "这组图片以清晰的主体层级和留白建立统一视觉。",
    composition: ["主体位于画面中央。"],
    layout: ["标题留在上方区域。"],
    visualElements: ["产品与浅色背景形成对比。"],
    colorAndLighting: ["使用柔和的浅色光线。"],
    copyAndTypography: ["文案与主体保持清楚间距。"],
    reusablePatterns: [{ pattern: "居中主体搭配上方留白", imageIndexes: [1], confidence: 0.82 }],
    differences: ["个别图片的主体比例更大。"],
    perImage: Array.from({ length: imageCount }, (_, index) => ({ imageIndex: index + 1, note: `图${index + 1}保持主体清晰。` }))
  };
}

async function rejects(action, message) {
  await assert.rejects(action, undefined, message);
}

async function main() {
  assert.equal(validateDirectVisualReport(report(1), 1).perImage.length, 1);
  assert.equal(validateDirectVisualReport(report(12), 12).perImage.length, 12);
  await rejects(async () => validateDirectVisualReport({ ...report(2), perImage: [{ imageIndex: 1, note: "重复。" }, { imageIndex: 1, note: "重复。" }] }, 2), "duplicate image indexes fail");
  await rejects(async () => validateDirectVisualReport({ ...report(2), perImage: [{ imageIndex: 1, note: "正常。" }, { imageIndex: 3, note: "越界。" }] }, 2), "out-of-range image indexes fail");
  await rejects(async () => validateDirectVisualReport({ ...report(2), perImage: [{ imageIndex: 2, note: "倒序。" }, { imageIndex: 1, note: "倒序。" }] }, 2), "per-image notes preserve input order");
  await rejects(async () => validateDirectVisualReport({ ...report(1), reusablePatterns: [{ pattern: "居中", imageIndexes: [1], confidence: 1.1 }] }, 1), "invalid confidence fails");
  await rejects(async () => validateDirectVisualReport({ ...report(1), summary: "这种构图会提高转化率。" }, 1), "commercial causality fails");
  assert.equal(extractAndValidateDirectVisualReport(`\`\`\`json\n${JSON.stringify(report(1))}\n\`\`\``, 1).summary, report(1).summary);
  await rejects(async () => extractAndValidateDirectVisualReport("not JSON", 1), "malformed output fails locally");

  const assets = Array.from({ length: 12 }, (_, index) => ({
    id: `asset-${index + 1}`,
    ownerUserId: "owner-1",
    mimeType: "image/png",
    url: "data:image/png;base64,iVBORw0KGgo="
  }));
  let analyzerCalls = 0;
  let receivedAssets = [];
  const service = createDirectVisualAnalysisService({
    referenceAssetService: { listReferenceAssets: async () => assets },
    analyzer: async ({ assets: suppliedAssets }) => {
      analyzerCalls += 1;
      receivedAssets = suppliedAssets;
      return { data: report(suppliedAssets.length), meta: { provider: "test-provider", requestedModel: "test-model", resolvedModel: "test-model", usage: { totalTokens: 23 }, providerRequestId: "request-safe" } };
    },
    runtimeConfig: () => ({ provider: "server-provider", model: "server-model", maxEstimatedCost: 3.5 })
  });
  const input = { assetIds: assets.map((asset) => asset.id), question: "分析这些图片", modelConfig: { apiKey: "client-secret" } };
  const quote = await service.quote({ ...input, actor: { id: "owner-1", role: "operator" } });
  assert.deepEqual(Object.keys(quote).sort(), ["callCount", "imageCount", "maxEstimatedCost", "model", "provider"]);
  assert.deepEqual(quote, { provider: "server-provider", model: "server-model", imageCount: 12, callCount: 1, maxEstimatedCost: 3.5 });
  assert.equal(analyzerCalls, 0, "quote makes no analyzer call");
  await rejects(() => service.analyze({ ...input, actor: { id: "owner-1", role: "operator" }, confirm: false }), "unconfirmed analysis fails");
  assert.equal(analyzerCalls, 0, "unconfirmed analysis makes no analyzer call");
  await rejects(() => service.analyze({ assetIds: [], question: "分析", actor: { id: "owner-1" }, confirm: true }), "confirmed zero assets fail before analyzer");
  await rejects(() => service.analyze({ assetIds: [...input.assetIds, "asset-13"], question: "分析", actor: { id: "owner-1" }, confirm: true }), "confirmed thirteen assets fail before analyzer");
  for (const privateQuestion of ["objectKey=private/reference.png", "storage key private/reference.png", "accessKeyId=AKIA_TEST_ONLY"]) {
    await rejects(() => service.analyze({ ...input, question: privateQuestion, actor: { id: "owner-1", role: "operator" }, confirm: true }), "private question fails before analyzer");
  }
  assert.equal(analyzerCalls, 0, "invalid confirmed analyses make no analyzer calls");
  const analyzed = await service.analyze({ ...input, actor: { id: "owner-1", role: "operator" }, confirm: true });
  assert.equal(analyzerCalls, 1, "confirmed analysis makes exactly one call");
  assert.deepEqual(receivedAssets.map((asset) => asset.id), input.assetIds, "assets preserve requested ordering");
  assert.equal(analyzed.report.perImage.length, 12);
  assert.deepEqual(analyzed.meta, { provider: "test-provider", model: "test-model", usage: { totalTokens: 23 }, providerRequestId: "request-safe" });

  let transportCalls = 0;
  let requestBody;
  const adapter = await analyzeDirectWithConfig({ assets: assets.slice(0, 2), question: "只分析画面中可见的内容。" }, {
    provider: "test-provider", baseUrl: "https://example.test/v1", apiKey: "server-secret", model: "server-model",
    proxyPreflight: async () => undefined,
    fetchImpl: async (url, options) => {
      transportCalls += 1;
      requestBody = JSON.parse(options.body);
      return { ok: true, status: 200, headers: { get: () => "request-adapter" }, json: async () => ({ model: "resolved-model", usage: { total_tokens: 34 }, choices: [{ finish_reason: "stop", message: { content: `\`\`\`json\n${JSON.stringify(report(2))}\n\`\`\`` } }] }) };
    }
  });
  assert.equal(transportCalls, 1, "adapter makes exactly one transport call");
  assert.equal(requestBody.messages.length, 2, "adapter sends one system and one user message");
  assert.deepEqual(requestBody.messages[1].content.filter((block) => block.type === "image_url").map((block) => block.image_url.url), assets.slice(0, 2).map((asset) => asset.url), "adapter sends ordered safe image blocks");
  assert.equal(adapter.data.perImage.length, 2);

  let malformedCalls = 0;
  await rejects(() => analyzeDirectWithConfig({ assets: assets.slice(0, 1), question: "分析" }, {
    provider: "test-provider", baseUrl: "https://example.test/v1", apiKey: "server-secret", model: "server-model", proxyPreflight: async () => undefined,
    fetchImpl: async () => {
      malformedCalls += 1;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "not json" } }] }) };
    }
  }), "malformed adapter output fails");
  assert.equal(malformedCalls, 1, "malformed output never triggers a second call");

  console.log(JSON.stringify({ ok: true, cases: 22, analyzerCalls, transportCalls, malformedCalls }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
