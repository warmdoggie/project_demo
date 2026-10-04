const assert = require("node:assert/strict");

const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function main() {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;
  const requests = [];
  try {
    Object.assign(process.env, {
      AI_PROVIDER: "pixai",
      PIXAI_API_KEY: "test-pixai-key",
      PIXAI_BASE_URL: "https://pixai.pw/v1",
      PIXAI_IMAGE_MODEL: "gpt-image-2",
      PIXAI_DOWNLOAD_IMAGES: "false"
    });
    global.fetch = async (url, options = {}) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ data: [{ b64_json: ONE_PIXEL_PNG, mime_type: "image/png" }] })
      };
    };

    const pixaiProvider = require("../providers/pixaiProvider");
    const result = await pixaiProvider.generate({
      prompt: { userPrompt: "A clean product image", renderedPromptText: "A clean product image" },
      modelConfig: { provider: "pixai", model: "gpt-image-2", size: "1:1", quality: "high" },
      requestedCount: 1,
      imageType: "main"
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://pixai.pw/v1/images/generations");
    assert.equal(requests[0].options.headers.Authorization, "Bearer test-pixai-key");
    assert.deepEqual(requests[0].body, {
      model: "gpt-image-2",
      prompt: "A clean product image",
      n: 1,
      size: "1024x1024",
      quality: "high"
    });
    assert.equal(result.outputs.length, 1);
    assert.equal(result.outputs[0].metadata.provider, "pixai");
    assert.equal(result.outputs[0].metadata.model, "gpt-image-2");

    console.log(JSON.stringify({ ok: true, requests: requests.length, provider: "pixai" }, null, 2));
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
  process.exitCode = 1;
});
