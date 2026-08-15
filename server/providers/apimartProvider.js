const {
  generateWithConfig,
  normalizeAspectRatio,
  validatedRequestedCount
} = require("./openaiCompatibleProvider");
const {
  buildApimartGuidedEditFields,
  buildApimartPrecisionFields,
  getApimartPrecisionContract
} = require("./apimartPrecisionContract");

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const NANO_BANANA_PRO_MODELS = new Set([
  "gemini-3-pro-image-preview",
  "gemini-3-pro-image-preview-official",
  "nano-banana-pro-ext",
  "nano-banana-pro"
]);

function normalizedResolution(value) {
  const normalized = String(value || "").trim().toUpperCase();
  return new Set(["1K", "2K", "4K"]).has(normalized) ? normalized : "1K";
}

function isNanoBananaProModel(model) {
  return NANO_BANANA_PRO_MODELS.has(String(model || "").trim().toLowerCase());
}

function buildNanoBananaProFields(input) {
  return {
    size: normalizeAspectRatio(input.modelConfig?.size),
    resolution: normalizedResolution(input.modelConfig?.resolution)
  };
}

async function generate(input, dependencies = {}) {
  if (!process.env.APIMART_BASE_URL) {
    throw new Error("APIMART_BASE_URL is required when AI_PROVIDER=apimart");
  }
  validatedRequestedCount(input.requestedCount, Math.min(6, numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6)));

  // APIMart is the Provider/gateway. APIMART_IMAGE_MODEL may name a Gemini model served by that gateway.
  const precisionEdit = input.operationMode === "exact_edit";
  const guidedEdit = input.operationMode === "guided_edit";
  const specialEdit = precisionEdit || guidedEdit;
  const effectiveModel = String(input.modelConfig?.model || process.env.APIMART_IMAGE_MODEL || "").trim();
  const ordinaryFields = isNanoBananaProModel(effectiveModel) ? buildNanoBananaProFields : undefined;
  const startedAt = Date.now();
  let upstreamTaskId = String(input.upstreamTaskId || "").trim();
  const normalizedInput = specialEdit ? {
    ...input,
    requestedCount: 1,
    onTaskAccepted: async (task) => {
      upstreamTaskId = String(task?.upstreamTaskId || upstreamTaskId);
      await input.onTaskAccepted?.(task);
    }
  } : input;
  const result = await generateWithConfig(normalizedInput, {
    apiKey: process.env.APIMART_API_KEY || process.env.OPENAI_API_KEY,
    apiKeyName: "APIMART_API_KEY",
    baseURL: process.env.APIMART_BASE_URL,
    imageModel: process.env.APIMART_IMAGE_MODEL,
    proxyUrl: process.env.APIMART_PROXY_URL || process.env.OPENAI_PROXY_URL,
    timeoutMs: numberFromEnv("APIMART_TIMEOUT_MS", numberFromEnv("OPENAI_TIMEOUT_MS", 300000)),
    maxRetries: numberFromEnv("APIMART_MAX_RETRIES", numberFromEnv("OPENAI_MAX_RETRIES", 1)),
    submitMaxAttempts: numberFromEnv("APIMART_SUBMIT_MAX_ATTEMPTS", 3),
    pollErrorRetries: numberFromEnv("APIMART_POLL_ERROR_RETRIES", 5),
    recoveryWindowMs: numberFromEnv("APIMART_TASK_RECOVERY_WINDOW_MS", 30 * 60 * 1000),
    maxImagesPerRequest: numberFromEnv("APIMART_MAX_IMAGES_PER_REQUEST", 4),
    maxOutputCount: numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6),
    useFetch: true,
    downloadExternalImages: process.env.APIMART_DOWNLOAD_IMAGES !== "false",
    downloadFetchImpl: dependencies.downloadFetchImpl,
    imageGenerationPath: process.env.APIMART_IMAGE_GENERATION_PATH || "/images/generations",
    imageSizeParameter: process.env.APIMART_IMAGE_SIZE_PARAMETER || "aspect_ratio",
    referenceImagesParameter: process.env.APIMART_REFERENCE_IMAGES_PARAMETER || "image_urls",
    maxReferenceImages: numberFromEnv("APIMART_MAX_REFERENCE_IMAGES", 10),
    maxReferenceImageBytes: numberFromEnv("APIMART_MAX_REFERENCE_IMAGE_BYTES", 10 * 1024 * 1024),
    includeQuality: process.env.APIMART_INCLUDE_QUALITY === "true",
    pollTask: true,
    taskStatusPath: process.env.APIMART_TASK_STATUS_PATH || "/tasks/{task_id}",
    taskPollAttempts: numberFromEnv("APIMART_TASK_POLL_ATTEMPTS", 80),
    taskPollIntervalMs: numberFromEnv("APIMART_TASK_POLL_INTERVAL_MS", 3000),
    providerLabel: "apimart",
    filePrefix: "apimart",
    buildAdditionalBody: precisionEdit
      ? (generationInput, context) => buildApimartPrecisionFields(generationInput, context)
      : guidedEdit
        ? (generationInput, context) => buildApimartGuidedEditFields(generationInput, context)
        : ordinaryFields
  });
  if (!specialEdit) return result;
  const contract = precisionEdit ? getApimartPrecisionContract() : { modelFamily: "gemini" };
  return {
    outputs: result.outputs.map((output) => ({
      ...output,
      metadata: {
        ...output.metadata,
        modelFamily: contract.modelFamily,
        editMode: input.operationMode,
        upstreamTaskId: upstreamTaskId || undefined,
        providerLatencyMs: Date.now() - startedAt,
        storageType: output.storageType
      }
    }))
  };
}

module.exports = {
  generate
};
