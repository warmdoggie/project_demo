const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => payload
  };
}

function loadSelectionController(catalog) {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "imageModelSelection.js"), "utf8");
  const window = {};
  vm.runInNewContext(source, {
    window,
    document: { createElement: () => ({ value: "", textContent: "", disabled: false }) }
  }, { filename: "imageModelSelection.js" });
  return window.FrameImageModelSelection.create({
    request: async () => ({ models: catalog, defaultModelId: "tos:gpt-image-2.5-flare" }),
    getCurrentUser: () => ({ id: "tos-contract-user", isLocalDemo: true })
  });
}

async function main() {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };
  try {
    process.env.TOS_API_KEY = "tos-contract-key";
    delete process.env.TOS_BASE_URL;
    delete process.env.TOS_PROXY_URL;
    delete process.env.OPENAI_PROXY_URL;

    const { assertSelectableImageModel, listPublicImageModels } = require("../config/imageModelCatalog");
    const catalog = listPublicImageModels();
    assert.deepEqual(catalog.slice(0, 3), [
      { id: "gemini-3-pro-image-preview-official", label: "Nano Banana Pro", provider: "apimart", supportsTransparentBackground: false },
      { id: "gpt-image-2", label: "GPT Image 2", provider: "apimart", supportsTransparentBackground: true },
      { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart", supportsTransparentBackground: true }
    ], "existing APIMart choices and their order remain unchanged");
    assert.deepEqual(catalog.slice(3), [
      { id: "tos:gpt-image-2", label: "GPT Image 2 · tos.run", provider: "tos", supportsTransparentBackground: true },
      { id: "tos:gpt-image-2.5-flare", label: "GPT Image 2.5 Flare · tos.run", provider: "tos", supportsTransparentBackground: true },
      { id: "tos:gemini-3.1-flash-image", label: "Nano Banana 2 · tos.run", provider: "tos", supportsTransparentBackground: false },
      { id: "tos:gemini-3-pro-image", label: "Nano Banana Pro · tos.run", provider: "tos", supportsTransparentBackground: false },
      { id: "tos:gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite · tos.run", provider: "tos", supportsTransparentBackground: false }
    ], "tos.run choices are additive and uniquely selectable");
    assert.equal(assertSelectableImageModel({ model: "tos:gpt-image-2" }).provider, "tos");
    assert.throws(
      () => assertSelectableImageModel({ provider: "apimart", model: "tos:gpt-image-2" }),
      (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
      "a tos.run selection cannot be forged onto the APIMart provider"
    );
    delete process.env.TOS_API_KEY;
    assert.deepEqual(listPublicImageModels(), catalog.slice(0, 3),
      "an unconfigured optional provider is not advertised");
    assert.throws(
      () => assertSelectableImageModel({ provider: "tos", model: "tos:gpt-image-2" }),
      (error) => error.status === 503 && error.code === "PROVIDER_NOT_CONFIGURED",
      "an unconfigured tos.run selection fails before job creation"
    );
    await assert.rejects(
      () => require("../providers/tosProvider").generate({ modelConfig: { model: "tos:gpt-image-2" } }),
      /TOS_API_KEY is required for tos\.run image generation/
    );
    process.env.TOS_API_KEY = "tos-contract-key";

    const controller = loadSelectionController(catalog);
    await controller.load();
    assert.equal(controller.getDefaultModelId(), "tos:gpt-image-2.5-flare",
      "the browser adopts TOS GPT Image 2.5 Flare as the configured default");
    assert.equal(
      JSON.stringify(controller.resolveModelConfig("tos:gpt-image-2")),
      JSON.stringify({ provider: "tos", model: "tos:gpt-image-2" }),
      "the browser submits the selected tos.run provider without changing the default"
    );
    assert.equal(
      JSON.stringify(controller.resolveModelConfig("gpt-image-2")),
      JSON.stringify({ provider: "apimart", model: "gpt-image-2" }),
      "the existing GPT Image 2 option still submits APIMart"
    );
    assert.equal(
      JSON.stringify(controller.resolveModelConfig("tos:gpt-image-2", "legacy_v5")),
      JSON.stringify({ provider: "tos", model: "tos:gpt-image-2" }),
      "the legacy pipeline submits TOS GPT Image 2 when selected"
    );
    assert.equal(
      JSON.stringify(controller.resolveModelConfig("tos:gpt-image-2.5-flare", "legacy_v5")),
      JSON.stringify({ provider: "tos", model: "tos:gpt-image-2.5-flare" }),
      "the legacy pipeline submits TOS GPT Image 2.5 Flare when selected"
    );
    assert.equal(
      JSON.stringify(controller.resolveModelConfig("tos:gpt-image-2", "identity_creative_v1")),
      JSON.stringify({ provider: "apimart", model: "gemini-3-pro-image-preview-official" }),
      "the identity pipeline remains locked to APIMart Nano Banana Pro"
    );

    const generationProvider = require("../providers/generationProvider");
    const requests = [];
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), body: JSON.parse(options.body) });
      return jsonResponse({ data: [{ b64_json: Buffer.from("png").toString("base64") }] });
    };
    const generated = await generationProvider.generate({
      requestedCount: 2,
      prompt: { userPrompt: "cinematic product image", renderedPromptText: "cinematic product image" },
      modelConfig: { provider: "tos", model: "tos:gpt-image-2", size: "16:9", quality: "high" }
    });
    assert.equal(generated.outputs.length, 2);
    assert.equal(requests.length, 2, "tos.run synchronous generation is split into single-image calls");
    assert.equal(requests.every((request) => request.url === "https://api.tos.run/v1/images/generations"), true,
      "the default route uses the tos.run gateway compatible with TOS_API_KEY");
    assert.deepEqual(requests[0].body, {
      model: "gpt-image-2",
      prompt: "cinematic product image",
      n: 1,
      quality: "high",
      size: "1536x1024"
    });
    assert.equal(generated.outputs[0].metadata.provider, "tos");
    assert.equal(generated.outputs[0].metadata.model, "gpt-image-2");

    requests.length = 0;
    await generationProvider.generate({
      requestedCount: 1,
      prompt: { userPrompt: "cinematic product image", renderedPromptText: "cinematic product image" },
      modelConfig: { provider: "tos", model: "tos:gpt-image-2.5-flare", size: "16:9", quality: "high" }
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://api.tos.run/v1/images/generations");
    assert.deepEqual(requests[0].body, {
      model: "gpt-image-2.5-flare",
      prompt: "cinematic product image",
      n: 1,
      quality: "high",
      size: "1536x1024"
    }, "TOS GPT Image 2.5 Flare uses the GPT Image generation contract");

    requests.length = 0;
    const referenceUrl = `data:image/png;base64,${Buffer.from("reference").toString("base64")}`;
    await generationProvider.generate({
      requestedCount: 1,
      prompt: {
        userPrompt: "keep the product and replace the background",
        renderedPromptText: "keep the product and replace the background"
      },
      assets: [{ id: "reference", type: "product", fileName: "reference.png", mimeType: "image/png", url: referenceUrl }],
      modelConfig: {
        provider: "tos",
        model: "tos:gemini-3.1-flash-image",
        size: "16:9",
        resolution: "2K",
        quality: "high"
      }
    });
    assert.equal(requests[0].url, "https://api.tos.run/v1/images/edits");
    assert.deepEqual(requests[0].body, {
      model: "gemini-3.1-flash-image",
      prompt: "keep the product and replace the background",
      n: 1,
      input_images: [referenceUrl],
      size: "2K",
      aspectRatio: "16:9"
    }, "Nano Banana uses tos.run's documented OpenAI-compatible edit fields");

    requests.length = 0;
    await generationProvider.generate({
      requestedCount: 1,
      prompt: { userPrompt: "fast sticker", renderedPromptText: "fast sticker" },
      modelConfig: {
        provider: "tos",
        model: "tos:gemini-3.1-flash-lite-image",
        size: "21:9",
        resolution: "4K"
      }
    });
    assert.equal(requests[0].url, "https://api.tos.run/v1/images/generations");
    assert.deepEqual(requests[0].body, {
      model: "gemini-3.1-flash-lite-image",
      prompt: "fast sticker",
      n: 1,
      size: "1K",
      aspectRatio: "21:9"
    }, "Nano Banana 2 Lite is forced to its documented 1K limit");

    console.log(JSON.stringify({ ok: true, cases: 22, providerCalls: 0 }));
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
