const { generateWithConfig } = require("./openaiCompatibleProvider");

const DEFAULT_PIXAI_BASE_URL = "https://pixai.pw/v1";
const DEFAULT_PIXAI_IMAGE_MODEL = "gpt-image-2.5-flare";

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function generate(input, dependencies = {}) {
  const apiKey = String(process.env.PIXAI_API_KEY || "").trim();
  if (!apiKey) throw new Error("PIXAI_API_KEY is required when AI_PROVIDER=pixai");

  return generateWithConfig(input, {
    apiKey,
    apiKeyName: "PIXAI_API_KEY",
    baseURL: process.env.PIXAI_BASE_URL || DEFAULT_PIXAI_BASE_URL,
    imageModel: process.env.PIXAI_IMAGE_MODEL || DEFAULT_PIXAI_IMAGE_MODEL,
    timeoutMs: numberFromEnv("PIXAI_TIMEOUT_MS", 360000),
    maxRetries: numberFromEnv("PIXAI_MAX_RETRIES", 1),
    submitMaxAttempts: numberFromEnv("PIXAI_SUBMIT_MAX_ATTEMPTS", 3),
    maxImagesPerRequest: numberFromEnv("PIXAI_MAX_IMAGES_PER_REQUEST", 1),
    maxOutputCount: numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6),
    imageGenerationPath: process.env.PIXAI_IMAGE_GENERATION_PATH || "/images/generations",
    imageSizeParameter: process.env.PIXAI_IMAGE_SIZE_PARAMETER || "size",
    referenceImagesParameter: process.env.PIXAI_REFERENCE_IMAGES_PARAMETER || "image_urls",
    maxReferenceImages: numberFromEnv("PIXAI_MAX_REFERENCE_IMAGES", 10),
    maxReferenceImageBytes: numberFromEnv("PIXAI_MAX_REFERENCE_IMAGE_BYTES", 30 * 1024 * 1024),
    includeQuality: process.env.PIXAI_INCLUDE_QUALITY !== "false",
    downloadExternalImages: process.env.PIXAI_DOWNLOAD_IMAGES !== "false",
    downloadFetchImpl: dependencies.downloadFetchImpl,
    uploadFetchImpl: dependencies.uploadFetchImpl,
    useFetch: true,
    pollTask: false,
    providerLabel: "pixai",
    filePrefix: "pixai"
  });
}

module.exports = { generate };
