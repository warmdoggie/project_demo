const fs = require("fs/promises");
const os = require("os");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

function response(content, model = "qwen-visual-resolved") {
  return {
    ok: true,
    status: 200,
    json: async () => ({ model, choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }] })
  };
}

function errorResponse(message, status) {
  return { ok: false, status, headers: { get: () => "request-test" }, json: async () => ({ error: { message } }) };
}

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-prompt-visual-provider-"));
  process.env.STORAGE_DIR = storageDir;
  const uploadsDir = path.join(storageDir, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  const objectStorage = require("../storage/objectStorage").createObjectStorage();
  await objectStorage.putObject({
    key: "frame/tasks/prompt-visual/sources/product.png",
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    contentType: "image/png"
  });
  await objectStorage.putObject({
    key: "frame/tasks/prompt-visual/sources/style.png",
    body: Buffer.from("style"),
    contentType: "image/png"
  });

  const { assetImageBlock } = require("../services/promptAssetContent");
  const { analyzeProductWithConfig, analyzeStyleWithConfig } = require("../agents/openaiCompatiblePromptVisualAnalyzer");
  const localAsset = {
    id: "asset_product",
    storageType: "local",
    objectKey: "frame/tasks/prompt-visual/sources/product.png",
    mimeType: "image/png"
  };
  let captured;
  const product = {
    productCount: 1,
    geometry: { containerShape: "wave bottle", capShape: "cylinder", proportions: "tall compact" },
    materials: ["clear glass"], colors: [], identityAnchors: [], uncertainties: []
  };
  const result = await analyzeProductWithConfig({ assets: [localAsset] }, {
    provider: "qwen", baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return response(product);
    }
  });

  expect(Array.isArray(captured.body.messages[1].content), "Visual request uses multimodal content blocks");
  expect(captured.body.messages[1].content[0].type === "text", "Text instruction is first");
  expect(captured.body.messages[1].content[1].type === "image_url", "Product image is included");
  expect(captured.body.messages[1].content[1].image_url.url.startsWith("data:image/png;base64,"), "Local image is encoded safely");
  expect(captured.body.messages[0].content.includes("observations are candidates"), "System policy prevents automatic facts");
  expect(captured.body.messages[0].content.includes("product_visual_ir.v1"), "Visual request sends the versioned Product IR contract");
  expect(!captured.body.messages[0].content.includes("style reference may define product identity"), "Style cannot donate identity");
  expect(result.data.productCount === 1 && result.meta.resolvedModel === "qwen-visual-resolved", "Product response is validated with provenance");
  expect(result.meta.provider === "qwen", "Visual metadata retains the configured provider");
  expect(result.meta.contractVersion === "product_visual_ir.v1" && result.meta.attempts.length === 1, "Visual result retains contract and attempt provenance");

  const repairBodies = [];
  const repairResponses = [{ ...product, shape: "round" }, product];
  const repaired = await analyzeProductWithConfig({ assets: [localAsset] }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repairBodies.push(JSON.parse(options.body));
      return response(repairResponses.shift());
    }
  });
  expect(repairBodies.length === 2, "Schema-invalid visual response is repaired exactly once");
  expect(repairBodies[1].messages.at(-1).content.includes("unknown"), "Repair request contains schema differences");
  expect(repaired.meta.attempts.length === 2 && repaired.meta.attempts[1].repairAttempt, "Repair attempt is auditable");

  let forbiddenCalls = 0;
  const forbidden = await expectReject(() => analyzeProductWithConfig({ assets: [localAsset] }, {
    provider: "qwen", baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => { forbiddenCalls += 1; return errorResponse("model access denied", 403); }
  }), "MODEL_NOT_AUTHORIZED", "Provider authorization failure is classified");
  expect(forbiddenCalls === 1 && forbidden.failureCategory === "authentication", "Authorization failure bypasses schema repair");
  expect(forbidden.provider === "qwen", "Visual errors retain the configured provider");

  await expectReject(() => assetImageBlock({ id: "asset_bad", url: "/uploads/../secret", mimeType: "image/png" }), "VALIDATION_ERROR", "Traversal URL is rejected");
  const styleAsset = {
    id: "asset_style",
    storageType: "local",
    objectKey: "frame/tasks/prompt-visual/sources/style.png",
    mimeType: "image/png"
  };
  const storedStyle = await assetImageBlock(styleAsset);
  expect(storedStyle.image_url.url === "data:image/png;base64,c3R5bGU=", "Stored style image is encoded from object bytes");

  let styleCaptured;
  const style = {
    sourceType: "image_reference",
    composition: { layoutFamily: "clean commercial", visualDensity: "low", negativeSpace: "top_left" },
    camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
    lighting: { key: "soft upper left", contrast: "medium", shadow: "soft grounded" },
    palette: { dominant: ["soft white"], accent: [], relationship: "neutral" },
    materials: [], typography: { hierarchy: "single headline", character: "modern sans serif" },
    graphicMotifs: [], sourceAssetIds: ["asset_style"],
    excludedIdentity: ["reference product", "reference logo", "reference package text"]
  };
  await analyzeStyleWithConfig({ assets: [styleAsset] }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      styleCaptured = JSON.parse(options.body);
      return response(style);
    }
  });
  expect(styleCaptured.messages[0].content.includes("Never copy or describe the reference product identity"), "Style policy excludes reference identity");
  expect(styleCaptured.messages[1].content[1].image_url.url === "data:image/png;base64,c3R5bGU=", "Style image uses stored object bytes");

  console.log(JSON.stringify({ ok: true, cases: 18, storageDir }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
