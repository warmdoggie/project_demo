const fs = require("fs/promises");
const os = require("os");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => payload
  };
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-provider-contracts-"));
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  try {
    const generationProvider = require("../providers/generationProvider");
    const geminiProvider = require("../providers/geminiProvider");
    const apimartProvider = require("../providers/apimartProvider");

    process.env.AI_PROVIDER = "mock";
    const mockResult = await generationProvider.generate({
      requestedCount: 2,
      imageType: "main",
      prompt: { userPrompt: "contract test" },
      modelConfig: { size: "1:1" }
    });
    expect(mockResult.outputs.length === 2, "Mock provider should honor requestedCount");

    process.env.AI_PROVIDER = "unsupported";
    await generationProvider.generate({}).then(
      () => { throw new Error("Unsupported provider should fail"); },
      (error) => expect(error.code === "VALIDATION_ERROR" && error.status === 400, "Unsupported provider should return a validation error")
    );

    process.env.AI_PROVIDER = "gemini";
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    await geminiProvider.generate({ modelConfig: {}, prompt: {} }).then(
      () => { throw new Error("Gemini without a key should fail"); },
      (error) => expect(error.message.includes("GEMINI_API_KEY"), "Gemini should explain the missing key")
    );

    let geminiRequest;
    process.env.GEMINI_API_KEY = "contract-key";
    process.env.GEMINI_BASE_URL = "https://gemini.example.test/v1beta";
    global.fetch = async (url, options) => {
      geminiRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("png").toString("base64") } }] } }]
      });
    };
    const geminiResult = await geminiProvider.generate({
      task: { productName: "Contract Product" },
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "Keep the package recognizable" },
      modelConfig: { model: "contract-image-model" }
    });
    expect(geminiRequest.url.includes("contract-image-model:generateContent"), "Gemini should address the selected model");
    expect(geminiRequest.body.contents[0].parts[0].text.includes("Contract Product"), "Gemini prompt should include product context");
    expect(geminiResult.outputs[0].storageType === "local", "Gemini base64 output should be persisted locally");

    let apimartRequest;
    process.env.APIMART_API_KEY = "contract-key";
    process.env.APIMART_BASE_URL = "https://api.example.test/v1";
    process.env.APIMART_IMAGE_MODEL = "contract-image-model";
    process.env.APIMART_DOWNLOAD_IMAGES = "false";
    process.env.APIMART_REFERENCE_IMAGES_PARAMETER = "image_urls";
    global.fetch = async (url, options) => {
      apimartRequest = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({ data: [{ url: "https://cdn.example.test/generated.png" }] });
    };
    const apimartResult = await apimartProvider.generate({
      task: { productName: "Contract Product" },
      assets: [{ type: "product", fileName: "product.png", mimeType: "image/png", url: "https://cdn.example.test/product.png" }],
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "Create a clean product hero" },
      modelConfig: { size: "16:9" }
    });
    expect(apimartRequest.url === "https://api.example.test/v1/images/generations", "APIMart endpoint should preserve the /v1 base path");
    expect(apimartRequest.options.headers.Authorization === "Bearer contract-key", "APIMart should send bearer authentication");
    expect(apimartRequest.body.aspect_ratio === "16:9", "APIMart should normalize the aspect ratio parameter");
    expect(apimartRequest.body.image_urls[0].includes("product.png"), "APIMart should include reference images");
    expect(apimartResult.outputs[0].storageType === "external", "APIMart URL output should remain external when downloads are disabled");

    global.fetch = async () => jsonResponse({ error: { message: "contract rejection" } }, 429);
    await apimartProvider.generate({ prompt: { userPrompt: "fail" }, modelConfig: {}, requestedCount: 1 }).then(
      () => { throw new Error("APIMart HTTP failure should fail"); },
      (error) => expect(error.message.includes("contract rejection"), "Provider errors should retain the upstream message")
    );

    console.log(JSON.stringify({ ok: true, cases: 7, storageDir: process.env.STORAGE_DIR }, null, 2));
  } finally {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
