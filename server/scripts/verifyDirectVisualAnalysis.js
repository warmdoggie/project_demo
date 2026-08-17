const assert = require("node:assert/strict");

const {
  extractAndValidateDirectVisualReport,
  validateDirectVisualReport
} = require("../directVisualAnalysis/reportSchema");
const { createDirectVisualAnalysisService } = require("../services/directVisualAnalysisService");
const { analyzeDirectWithConfig } = require("../agents/openaiCompatiblePromptVisualAnalyzer");
const { analyzeDirect: analyzeDirectThroughProvider } = require("../agents/promptVisualAnalyzer");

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

function englishReport() {
  return {
    summary: "The images use a centered subject and generous negative space.",
    composition: ["The subject is centered."],
    layout: ["The heading sits above the subject."],
    visualElements: ["The product contrasts with a plain background."],
    colorAndLighting: ["Soft light keeps the palette consistent."],
    copyAndTypography: ["The copy uses a bold sans serif typeface."],
    reusablePatterns: [{ pattern: "Centered subject with top copy", imageIndexes: [1], confidence: 0.8 }],
    differences: ["The subject scale varies slightly."],
    perImage: [{ imageIndex: 1, note: "The subject fills most of the frame." }]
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
  for (const unsafeSummary of [
    "这种构图让点击率会更高。",
    "这种版式带来转化率提升。",
    "这种层级会提高购买意愿。",
    "这种设计能提升销量。",
    "这种视觉方案会增加营收。",
    "这种布局能推动 GMV 增长。",
    "素材包含 accessKeyId=AKIA_TEST_ONLY。",
    "素材来自 storage key private/reference.png。",
    "素材包含 privateKey=TEST_ONLY。",
    "素材包含 private URL internal-object。"
  ]) {
    await rejects(async () => validateDirectVisualReport({ ...report(1), summary: unsafeSummary }, 1), `unsafe report text fails: ${unsafeSummary}`);
  }
  await rejects(async () => validateDirectVisualReport(englishReport(), 1), "an entirely English report fails");
  assert.equal(validateDirectVisualReport({
    ...report(1),
    copyAndTypography: ["可见的 SALE 文案采用 Nike Sans 粗体，并位于画面上方。"]
  }, 1).copyAndTypography[0], "可见的 SALE 文案采用 Nike Sans 粗体，并位于画面上方。", "neutral visible typography with embedded English terms remains valid");
  assert.equal(extractAndValidateDirectVisualReport(`\`\`\`json\n${JSON.stringify(report(1))}\n\`\`\``, 1).summary, report(1).summary);
  await rejects(async () => extractAndValidateDirectVisualReport("not JSON", 1), "malformed output fails locally");

  const assets = Array.from({ length: 12 }, (_, index) => ({
    id: `asset-${index + 1}`,
    ownerUserId: "owner-1",
    mimeType: "image/png",
    url: "data:image/png;base64,iVBORw0KGgo="
  }));
  const owner = { id: "owner-1", role: "operator" };
  const olderAuthorizedAsset = { ...assets[0], id: "asset-outside-first-page", createdAt: "2020-01-01T00:00:00.000Z" };
  let firstPageScans = 0;
  let authorizedLookups = 0;
  const authorizedReferenceAssets = {
    async listReferenceAssets() {
      firstPageScans += 1;
      return assets;
    },
    async getReferenceAsset(id, actor) {
      authorizedLookups += 1;
      assert.equal(actor, owner, "direct lookup receives the authenticated actor");
      if (id === olderAuthorizedAsset.id) return olderAuthorizedAsset;
      const asset = assets.find((candidate) => candidate.id === id);
      if (!asset) throw new Error("Reference asset was not found");
      return asset;
    }
  };
  const outsideFirstPageService = createDirectVisualAnalysisService({
    referenceAssetService: authorizedReferenceAssets,
    analyzer: async () => ({ data: report(1), meta: { provider: "fake", requestedModel: "fake" } }),
    runtimeConfig: () => ({ provider: "fake", model: "fake" })
  });
  const outsideFirstPageQuote = await outsideFirstPageService.quote({ assetIds: [olderAuthorizedAsset.id], actor: owner });
  assert.equal(outsideFirstPageQuote.imageCount, 1, "an authorized asset outside the first list page can be quoted");
  assert.equal(firstPageScans, 0, "direct analysis does not scan a capped reference-asset list");
  assert.equal(authorizedLookups, 1, "direct analysis resolves each requested id through authorized lookup");

  const realUnpricedService = createDirectVisualAnalysisService({
    referenceAssetService: authorizedReferenceAssets,
    runtimeConfig: () => ({ provider: "real-provider", model: "real-model" }),
    env: {}
  });
  await assert.rejects(
    () => realUnpricedService.quote({ assetIds: [assets[0].id], actor: owner }),
    (error) => error?.status === 503 && error?.code === "DIRECT_VISUAL_ANALYSIS_PRICING_NOT_CONFIGURED",
    "a real provider without configured CNY pricing fails closed"
  );
  const explicitlyPricedService = createDirectVisualAnalysisService({
    referenceAssetService: authorizedReferenceAssets,
    runtimeConfig: () => ({ provider: "real-provider", model: "real-model" }),
    env: { DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST_CNY: "1.75" }
  });
  assert.equal((await explicitlyPricedService.quote({ assetIds: [assets[0].id], actor: owner })).maxEstimatedCost, 1.75, "explicit finite non-negative CNY pricing is returned");
  for (const invalidPrice of ["not-a-number", "-0.01", "Infinity"]) {
    const invalidPriceService = createDirectVisualAnalysisService({
      referenceAssetService: authorizedReferenceAssets,
      runtimeConfig: () => ({ provider: "real-provider", model: "real-model" }),
      env: { DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST_CNY: invalidPrice }
    });
    await assert.rejects(
      () => invalidPriceService.quote({ assetIds: [assets[0].id], actor: owner }),
      (error) => error?.status === 503 && error?.code === "DIRECT_VISUAL_ANALYSIS_PRICING_NOT_CONFIGURED",
      `invalid real-provider pricing fails closed: ${invalidPrice}`
    );
  }
  const mockUnpricedService = createDirectVisualAnalysisService({
    referenceAssetService: authorizedReferenceAssets,
    runtimeConfig: () => ({ provider: "mock", model: "mock" }),
    env: {}
  });
  assert.equal((await mockUnpricedService.quote({ assetIds: [assets[0].id], actor: owner })).maxEstimatedCost, 0, "mock providers may use implicit zero pricing");

  let analyzerCalls = 0;
  let receivedAssets = [];
  let receivedQuestion = "";
  const service = createDirectVisualAnalysisService({
    referenceAssetService: { getReferenceAsset: async (id) => assets.find((asset) => asset.id === id) },
    analyzer: async ({ assets: suppliedAssets, question }) => {
      analyzerCalls += 1;
      receivedAssets = suppliedAssets;
      receivedQuestion = question;
      return { data: report(suppliedAssets.length), meta: { provider: "test-provider", requestedModel: "test-model", resolvedModel: "test-model", usage: { totalTokens: 23 }, providerRequestId: "request-safe" } };
    },
    runtimeConfig: () => ({ provider: "server-provider", model: "server-model" }),
    env: { DIRECT_VISUAL_ANALYSIS_MAX_ESTIMATED_COST_CNY: "3.5" }
  });
  const input = { assetIds: assets.map((asset) => asset.id), question: "分析这些图片", modelConfig: { apiKey: "client-secret" } };
  const quote = await service.quote({ ...input, actor: owner });
  assert.deepEqual(Object.keys(quote).sort(), ["callCount", "imageCount", "maxEstimatedCost", "model", "provider"]);
  assert.deepEqual(quote, { provider: "server-provider", model: "server-model", imageCount: 12, callCount: 1, maxEstimatedCost: 3.5 });
  assert.equal(analyzerCalls, 0, "quote makes no analyzer call");
  await rejects(() => service.analyze({ ...input, actor: owner, confirm: false }), "unconfirmed analysis fails");
  assert.equal(analyzerCalls, 0, "unconfirmed analysis makes no analyzer call");
  await rejects(() => service.analyze({ assetIds: [], question: "分析", actor: { id: "owner-1" }, confirm: true }), "confirmed zero assets fail before analyzer");
  await rejects(() => service.analyze({ assetIds: [...input.assetIds, "asset-13"], question: "分析", actor: { id: "owner-1" }, confirm: true }), "confirmed thirteen assets fail before analyzer");
  for (const privateQuestion of ["objectKey=private/reference.png", "storage key private/reference.png", "accessKeyId=AKIA_TEST_ONLY"]) {
    await rejects(() => service.analyze({ ...input, question: privateQuestion, actor: owner, confirm: true }), "private question fails before analyzer");
  }
  for (const nonStringQuestion of [undefined, 42, false, {}, []]) {
    await rejects(() => service.analyze({ ...input, question: nonStringQuestion, actor: owner, confirm: true }), "non-string question fails before analyzer");
  }
  assert.equal(analyzerCalls, 0, "invalid confirmed analyses make no analyzer calls");
  const analyzed = await service.analyze({ ...input, actor: owner, confirm: true });
  assert.equal(analyzerCalls, 1, "confirmed analysis makes exactly one call");
  assert.deepEqual(receivedAssets.map((asset) => asset.id), input.assetIds, "assets preserve requested ordering");
  assert.equal(receivedQuestion, input.question, "a string question reaches the analyzer unchanged");
  assert.equal(analyzed.report.perImage.length, 12);
  assert.deepEqual(analyzed.meta, { provider: "test-provider", model: "test-model", usage: { totalTokens: 23 }, providerRequestId: "request-safe" });
  await service.analyze({ assetIds: [assets[0].id], question: null, actor: owner, confirm: true });
  assert.equal(receivedQuestion, "分析这些图片的构图、排版、视觉元素和可复用规律。", "null question uses the default");
  await service.analyze({ assetIds: [assets[0].id], actor: owner, confirm: true });
  assert.equal(receivedQuestion, "分析这些图片的构图、排版、视觉元素和可复用规律。", "absent question uses the default");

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
  const directOutputContract = '{"summary":"中文总体结论","composition":["中文构图观察"],"layout":["中文排版观察"],"visualElements":["中文视觉元素观察"],"colorAndLighting":["中文色彩与光线观察"],"copyAndTypography":["中文文案与字体观察"],"reusablePatterns":[{"pattern":"中文可复用规律","imageIndexes":[1],"confidence":0.82}],"differences":["中文差异观察"],"perImage":[{"imageIndex":1,"note":"中文逐图观察"}]}';
  assert.equal(requestBody.messages[0].content.includes(directOutputContract), true, "trusted provider prompt includes the compact exact JSON output contract");
  assert.match(requestBody.messages[0].content, /exact root keys/i, "trusted provider prompt requires exact root keys");
  assert.match(requestBody.messages[0].content, /perImage[\s\S]*input order[\s\S]*imageIndex 1\.\.N/i, "trusted provider prompt requires ordered per-image indexes");
  assert.match(requestBody.messages[0].content, /Chinese[\s\S]*English brand/i, "trusted provider prompt requires a Chinese report while allowing embedded English terms");
  assert.deepEqual(requestBody.messages[1].content.filter((block) => block.type === "image_url").map((block) => block.image_url.url), assets.slice(0, 2).map((asset) => asset.url), "adapter sends ordered safe image blocks");
  assert.equal(adapter.data.perImage.length, 2);

  const originalVisualAnalyzerProvider = process.env.VISUAL_ANALYZER_PROVIDER;
  const originalVisualAnalyzerModel = process.env.VISUAL_ANALYZER_MODEL;
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  delete process.env.VISUAL_ANALYZER_MODEL;
  const mockAdapter = await analyzeDirectThroughProvider({ assets: assets.slice(0, 2), question: "分析可见画面" });
  if (originalVisualAnalyzerProvider === undefined) delete process.env.VISUAL_ANALYZER_PROVIDER;
  else process.env.VISUAL_ANALYZER_PROVIDER = originalVisualAnalyzerProvider;
  if (originalVisualAnalyzerModel === undefined) delete process.env.VISUAL_ANALYZER_MODEL;
  else process.env.VISUAL_ANALYZER_MODEL = originalVisualAnalyzerModel;
  assert.equal(mockAdapter.meta.provider, "mock", "VISUAL_ANALYZER_PROVIDER=mock uses deterministic direct analysis");
  assert.deepEqual(mockAdapter.data.perImage.map((item) => item.imageIndex), [1, 2], "mock direct analysis returns one ordered note per image");

  let dispatchedTransportCalls = 0;
  const dispatchedAdapter = await analyzeDirectThroughProvider({
    assets: assets.slice(0, 1),
    question: "分析可见画面",
    providerConfig: {
      provider: "test-provider",
      baseUrl: "https://example.test/v1",
      apiKey: "server-secret",
      model: "server-model",
      proxyPreflight: async () => undefined,
      fetchImpl: async () => {
        dispatchedTransportCalls += 1;
        return { ok: true, status: 200, headers: { get: () => "request-dispatch" }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(report(1)) } }] }) };
      }
    }
  });
  assert.equal(dispatchedTransportCalls, 1, "real provider dispatch makes exactly one injected fake transport call");
  assert.equal(dispatchedAdapter.data.summary, report(1).summary);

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
