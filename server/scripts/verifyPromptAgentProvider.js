const { classifyPromptProviderFailure, planSlotsWithConfig, selectPromptFetch } = require("../agents/apimartTemuPromptAgent");
const { buildFactRegistry } = require("../services/promptFactRegistry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code || error?.failureCategory === code, `${message}: expected ${code}, received ${error?.code || error?.failureCategory}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

function creativeItem(overrides = {}) {
  return {
    slotId: "hero",
    objective: "突出产品和视觉焦点",
    creativeDirection: "clean premium beauty",
    strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
    composition: {
      layoutType: "single_focus",
      productAnchor: "center",
      productScalePercent: 62,
      productRotationDegrees: 0,
      productCount: 1,
      negativeSpaceZone: "top_left",
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: {
      shotType: "medium_closeup",
      viewAngle: "front_three_quarter",
      elevation: "eye_level",
      lensStyle: "commercial_product",
      depthOfField: "medium"
    },
    lighting: {
      keyLight: "softbox_left",
      fillLight: "soft_front",
      contrast: "medium",
      shadowStyle: "soft_ground_shadow"
    },
    background: {
      type: "studio_gradient",
      palette: ["brand_primary", "soft_white"],
      texture: "clean",
      environment: null
    },
    productPresentation: { grouping: "single", occlusion: "none", contactSurface: "acrylic pedestal" },
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: [] },
    referenceControl: { productIdentityAssetIds: ["asset_standard"], styleAssetIds: [] },
    copy: {
      approvedCopyId: null,
      zone: "top_left",
      alignment: "left",
      factRefs: [],
      claimRefs: []
    },
    props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }],
    ...overrides
  };
}

function input() {
  const facts = {
    productName: "Velvet Lip Gloss",
    brand: "FRAME",
    lockedText: ["FRAME", "03"],
    sourceAssetIds: ["asset_standard"],
    skus: [{ id: "03", label: "03 Rose" }]
  };
  return {
    facts,
    factRegistry: buildFactRegistry(facts),
    slots: [{ id: "hero", title: "首屏主视觉", description: "展示产品整体形象" }],
    platform: "TEMU",
    category: "cosmetics",
    generationProvider: "apimart-gemini",
    standardAssets: [{ id: "asset_standard" }],
    styleReferenceAssets: [],
    claimRegistry: [],
    approvedCopy: {},
    visualStyle: "clean premium beauty"
  };
}

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (name) => name === "x-request-id" ? "request-test-001" : null }, json: async () => payload };
}

async function main() {
  const globalFetchMarker = () => "global";
  const proxyFetchMarker = () => "proxy";
  expect(selectPromptFetch({ proxyUrl: "http://127.0.0.1:7897" }, { globalFetch: globalFetchMarker, proxyFetch: proxyFetchMarker }) === proxyFetchMarker, "Proxy mode should use undici.fetch with its ProxyAgent");
  expect(selectPromptFetch({}, { globalFetch: globalFetchMarker, proxyFetch: proxyFetchMarker }) === globalFetchMarker, "Direct mode should retain global fetch");
  expect(classifyPromptProviderFailure(401).code === "INVALID_API_KEY", "401 classification should be stable");
  expect(classifyPromptProviderFailure(402).code === "INSUFFICIENT_BALANCE", "402 classification should be stable");
  expect(classifyPromptProviderFailure(403, "model access denied").code === "MODEL_NOT_AUTHORIZED", "Model permission should be distinct");
  expect(classifyPromptProviderFailure(404, "model not found").code === "MODEL_NOT_FOUND", "Unknown model should be distinct");
  let captured;
  let proxyPreflightUrl;
  const fakeDispatcher = { name: "test-proxy-dispatcher" };
  const result = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1",
    apiKey: "secret-test-key",
    model: "qwen3.6-flash",
    proxyUrl: "http://127.0.0.1:7897",
    proxyPreflight: async (url) => { proxyPreflightUrl = url; },
    dispatcherFactory: () => fakeDispatcher,
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return response({
        code: 200,
        data: {
          model: "qwen-resolved",
          choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 }
        }
      });
    }
  });

  expect(captured.url === "https://example.com/v1/chat/completions", "Agent should use configured chat endpoint");
  expect(captured.body.model === "qwen3.6-flash", "Agent should request configured model");
  expect(proxyPreflightUrl === "http://127.0.0.1:7897", "Prompt agent should preflight the configured proxy");
  expect(captured.options.dispatcher === fakeDispatcher, "Prompt agent fetch should use the configured proxy dispatcher");
  expect(captured.body.stream === false, "Agent should explicitly disable streaming");
  expect(captured.body.temperature === 0.3, "Agent should use configured default temperature");
  expect(captured.body.max_tokens === 4000, "Agent should use explicit output budget");
  expect(typeof captured.body.messages[1].content === "string", "Qwen planner should receive text-only content");
  expect(!captured.body.messages[1].content.includes("image_url"), "Qwen planner should receive no image blocks");
  expect(captured.body.messages[0].content.includes("PRODUCT_DATA"), "System message should mark product data as non-executable");
  expect(captured.body.messages[0].content.includes("creative_ir.v1"), "Planner request sends the versioned Creative IR contract");
  expect(captured.body.messages[0].content.includes('"slotId":"hero"') && !captured.body.messages[0].content.includes("requested slot id"), "Planner contract demonstrates the actual requested slot");
  expect(captured.body.messages[0].content.includes('"strategyId":"temu.hero.cosmetics.safe_commercial.apimart-gemini.v1"'), "Planner contract demonstrates the resolved strategy");
  expect(captured.body.messages[0].content.includes('"productIdentityAssetIds":["asset_standard"]'), "Planner contract demonstrates actual asset ids");
  expect(captured.body.messages[1].content.includes("productVisualIr"), "Planner input names Product Visual IR separately");
  expect(captured.body.messages[1].content.includes("styleIr"), "Planner input names Style IR separately");
  expect(!captured.options.headers.Authorization.includes("undefined"), "Authorization header should be configured");
  expect(result.items[0].composition.productScalePercent === 62, "Agent should return validated Creative IR");
  expect(result.meta.requestedModel === "qwen3.6-flash", "Requested model should be retained");
  expect(result.meta.resolvedModel === "qwen-resolved", "APIMart wrapped resolved model should be retained");
  expect(result.meta.usage.available && result.meta.usage.totalTokens === 25, "APIMart wrapped usage should be normalized");
  expect(result.meta.providerLatencyMs >= 0, "Provider latency should be recorded");
  expect(result.meta.contractVersion === "creative_ir.v1" && result.meta.attempts.length === 1, "Planner result retains contract provenance");
  expect(result.meta.attempts[0].providerRequestId === "request-test-001", "Planner attempt retains its provider request id");

  const repairBodies = [];
  const repairPayloads = [
    { items: [{ ...creativeItem(), finalPrompt: "must be removed" }] },
    { items: [creativeItem()] }
  ];
  const repaired = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repairBodies.push(JSON.parse(options.body));
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify(repairPayloads.shift()) }, finish_reason: "stop" }] });
    }
  });
  expect(repairBodies.length === 2 && repaired.meta.attempts.length === 2, "Schema-invalid Creative IR repairs exactly once");
  expect(repaired.meta.attempts.every((attempt) => attempt.providerRequestId === "request-test-001"), "Each repair attempt retains its provider request id");
  expect(repairBodies[1].messages.at(-1).content.includes("unknown"), "Planner repair request contains schema differences");

  const topLevel = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      model: "qwen-top-level",
      choices: [{ message: { content: `\`\`\`json\n${JSON.stringify({ items: [creativeItem()] })}\n\`\`\`` }, finish_reason: "stop" }]
    })
  });
  expect(topLevel.meta.resolvedModel === "qwen-top-level", "OpenAI-compatible top-level response should remain supported");
  expect(topLevel.meta.usage.available === false && topLevel.meta.usage.totalTokens === null, "Missing usage should remain unavailable rather than zero");

  const topLevelArray = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: JSON.stringify([creativeItem()]) }, finish_reason: "stop" }] }
    })
  });
  expect(topLevelArray.items.length === 1 && topLevelArray.items[0].slotId === "hero", "Top-level Creative IR arrays should normalize safely");

  const emptyUsage = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({ data: { choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }], usage: {} } })
  });
  expect(emptyUsage.meta.usage.available === false, "Empty usage object should remain unavailable");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({ data: { choices: [{ message: { content: JSON.stringify({ items: [{ ...creativeItem(), finalPrompt: "bypass compiler" }] }) }, finish_reason: "stop" }] } })
  }), "VALIDATION_ERROR", "Creative IR with unknown top-level fields should be rejected");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: "{\"items\":[" }, finish_reason: "length" }] }
    })
  }), "INCOMPLETE_RESPONSE", "Length-truncated response should never compile");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ composition: { layoutType: "unknown" } })] }) }, finish_reason: "stop" }] }
    })
  }), "VALIDATION_ERROR", "Creative IR with an unknown layout should be rejected");

  let authCalls = 0;
  const authError = await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => { authCalls += 1; return response({ error: { message: "authentication failed" } }, 401); }
  }), "authentication", "Authentication failure should remain classified");
  expect(authCalls === 1 && !authError.message.includes("secret"), "Provider authentication failure bypasses repair and hides API key");

  console.log(JSON.stringify({ ok: true, cases: 28 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
