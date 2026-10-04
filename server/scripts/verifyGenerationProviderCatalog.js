const assert = require("node:assert/strict");

async function main() {
  const originalProvider = process.env.AI_PROVIDER;
  try {
    delete process.env.AI_PROVIDER;

    const generationProvider = require("../providers/generationProvider");
    const catalog = require("../config/imageModelCatalog");

    assert.equal(generationProvider.resolveProviderName({}), "apimart",
      "APIMart is the only default image-generation provider");
    assert.equal(generationProvider.resolveProviderName({ modelConfig: { provider: "apimart" } }), "apimart");
    assert.equal(generationProvider.resolveProviderName({ modelConfig: { provider: "pixai" } }), "pixai");

    for (const provider of ["mock", "openai", "gemini", "tos"]) {
      await assert.rejects(
        () => generationProvider.generate({ modelConfig: { provider } }),
        (error) => error.code === "VALIDATION_ERROR" && /not supported/.test(error.message),
        `${provider} is not an image-generation provider`
      );
    }

    assert.equal(catalog.DEFAULT_IMAGE_MODEL_ID, "gpt-image-2.5-flare",
      "the APIMart GPT Image 2.5 Flare route is the default");
    assert.deepEqual(catalog.listPublicImageProviders(), [
      { id: "apimart", label: "APIMart" },
      { id: "pixai", label: "PixAI" }
    ], "both configured generation channels are exposed to the UI");
    assert.equal(catalog.assertSelectableImageModel({ provider: "pixai", model: "gpt-image-2" }).provider, "pixai",
      "PixAI can be selected independently of the process default");
    assert.throws(
      () => catalog.assertSelectableImageModel({ provider: "pixai", model: "gemini-3-pro-image-preview-official" }),
      (error) => error.code === "VALIDATION_ERROR" && /not available/.test(error.message),
      "PixAI must reject the APIMart-only Nano Banana route"
    );
    assert.ok(catalog.listPublicImageModels().length > 0);
    assert.ok(catalog.listPublicImageModels().every((model) => model.provider === "apimart"),
      "the public image model catalog contains APIMart models only");

    process.env.AI_PROVIDER = "pixai";
    assert.ok(catalog.listPublicImageModels().every((model) => model.provider === "pixai"),
      "the public image model catalog switches to PixAI when PixAI is active");

    console.log(JSON.stringify({ ok: true, providers: ["apimart"], models: catalog.listPublicImageModels().length }, null, 2));
  } finally {
    if (originalProvider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = originalProvider;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
