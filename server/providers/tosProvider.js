const { generateWithConfig, normalizeAspectRatio } = require("./openaiCompatibleProvider");
const { normalizeImageSize } = require("./gptImageRequestCompiler");

const MODEL_ALIASES = Object.freeze({
  "tos:gpt-image-2": "gpt-image-2",
  "tos:gpt-image-2.5-flare": "gpt-image-2.5-flare",
  "tos:gemini-3.1-flash-image": "gemini-3.1-flash-image",
  "tos:gemini-3-pro-image": "gemini-3-pro-image",
  "tos:gemini-3.1-flash-lite-image": "gemini-3.1-flash-lite-image"
});

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function upstreamModel(model) {
  return MODEL_ALIASES[String(model || "").trim()];
}

function hasReferenceImages(input = {}) {
  return Array.isArray(input.assets) && input.assets.some((asset) => (
    String(asset?.mimeType || "").toLowerCase().startsWith("image/")
      || /\.(?:jpe?g|png|webp)$/i.test(String(asset?.fileName || asset?.url || ""))
  ));
}

function normalizedResolution(input, model) {
  if (model === "gemini-3.1-flash-lite-image") return "1K";
  const value = String(input.modelConfig?.resolution || "").trim().toUpperCase();
  return new Set(["1K", "2K", "4K"]).has(value) ? value : "1K";
}

async function generate(input = {}, dependencies = {}) {
  const apiKey = String(process.env.TOS_API_KEY || "").trim();
  if (!apiKey) throw new Error("TOS_API_KEY is required for tos.run image generation");
  const model = upstreamModel(input.modelConfig?.model);
  if (!model) throw new Error(`Unsupported tos.run image model: ${input.modelConfig?.model || "(empty)"}`);
  const gemini = model.startsWith("gemini-");
  const referenceEdit = hasReferenceImages(input);

  return generateWithConfig({
    ...input,
    modelConfig: { ...input.modelConfig, model }
  }, {
    apiKey,
    apiKeyName: "TOS_API_KEY",
    baseURL: process.env.TOS_BASE_URL || "https://api.tos.run/v1",
    imageModel: model,
    proxyUrl: process.env.TOS_PROXY_URL || process.env.OPENAI_PROXY_URL,
    timeoutMs: numberFromEnv("TOS_TIMEOUT_MS", 600000),
    submitMaxAttempts: 1,
    maxImagesPerRequest: 1,
    maxOutputCount: numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6),
    useFetch: true,
    downloadExternalImages: process.env.TOS_DOWNLOAD_IMAGES !== "false",
    downloadFetchImpl: dependencies.downloadFetchImpl,
    imageGenerationPath: referenceEdit ? "/images/edits" : "/images/generations",
    referenceImagesParameter: "input_images",
    maxReferenceImages: model === "gpt-image-2" ? 16 : 6,
    maxReferenceImageBytes: numberFromEnv("TOS_MAX_REFERENCE_IMAGE_BYTES", 20 * 1024 * 1024),
    includeQuality: !gemini,
    pollTask: false,
    providerLabel: "tos",
    filePrefix: "tos",
    buildAdditionalBody: (generationInput) => gemini
      ? {
        size: normalizedResolution(generationInput, model),
        aspectRatio: normalizeAspectRatio(generationInput.modelConfig?.size)
      }
      : { size: normalizeImageSize(generationInput.modelConfig?.size) }
  });
}

module.exports = { generate };
