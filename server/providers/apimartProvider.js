const {
  generateWithConfig,
  normalizeAspectRatio,
  validatedRequestedCount
} = require("./openaiCompatibleProvider");
const { normalizeImageSize } = require("./gptImageRequestCompiler");
const {
  buildApimartGuidedEditFields,
  buildApimartPrecisionFields,
  getApimartPrecisionContract
} = require("./apimartPrecisionContract");
const { compileNanoBananaRequest } = require("./nanoBananaRequestCompiler");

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
const GPT_IMAGE_MODELS = new Set([
  "gpt-image-2",
  "gpt-image-2.5-flare"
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

function isGptImageModel(model) {
  return GPT_IMAGE_MODELS.has(String(model || "").trim().toLowerCase());
}

function buildMidjourneyFields(input) {
  const size = normalizeAspectRatio(input.modelConfig?.size);
  // The dedicated MJ endpoint injects the model and returns a fixed image batch;
  // omit the shared OpenAI model/count fields when serializing the request.
  return { model: undefined, n: undefined, size: size === "auto" ? undefined : size };
}

function buildGptImageFields(input) {
  // APIMart ignores resolution when size is an exact pixel value. GPT Image
  // text-to-image requests therefore use the aspect-ratio form of size.
  // The suite UI allows the user to choose the output ratio even when product
  // references are uploaded, so never let reference-image inference override
  // that explicit selection.
  return {
    size: normalizeAspectRatio(input.modelConfig?.size),
    resolution: normalizedResolution(input.modelConfig?.resolution).toLowerCase()
  };
}

async function generate(input, dependencies = {}) {
  if (!process.env.APIMART_BASE_URL) {
    throw new Error("APIMART_BASE_URL is required when AI_PROVIDER=apimart");
  }
  validatedRequestedCount(input.requestedCount, Math.min(6, numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6)));

  // APIMart is the Provider/gateway. APIMART_IMAGE_MODEL may name a Gemini model served by that gateway.
  const identityRequest = input.pipelineVersion === "identity_creative_v1";
  if (identityRequest && !input.providerRequest && !String(input.upstreamTaskId || "").trim()) {
    const error = new Error("identity_creative_v1 requires a persisted Nano Banana provider request before submission");
    error.code = "PROVIDER_REQUEST_SNAPSHOT_REQUIRED";
    error.failureCategory = "validation";
    throw error;
  }
  const effectiveOperationMode = input.providerRequest?.operationMode || input.operationMode;
  const effectiveModel = String(input.modelConfig?.model || process.env.APIMART_IMAGE_MODEL || "").trim();
  const midjourneyModel = effectiveModel.toLowerCase() === "midjourney";
  const precisionEdit = effectiveOperationMode === "exact_edit";
  const guidedEdit = effectiveOperationMode === "guided_edit" && !midjourneyModel;
  const specialEdit = precisionEdit || guidedEdit;
  const ordinaryFields = midjourneyModel
    ? buildMidjourneyFields
    : isNanoBananaProModel(effectiveModel)
      ? buildNanoBananaProFields
      : isGptImageModel(effectiveModel)
        ? buildGptImageFields
        : undefined;
  const startedAt = Date.now();
  let upstreamTaskId = String(input.upstreamTaskId || "").trim();
  const normalizedInput = specialEdit ? {
    ...input,
    requestedCount: 1,
    onTaskAccepted: async (task) => {
      upstreamTaskId = String(task?.upstreamTaskId || upstreamTaskId);
      await input.onTaskAccepted?.(task);
    }
  } : midjourneyModel ? {
    ...input,
    modelConfig: { ...input.modelConfig, outputFormat: undefined, background: undefined }
  } : input;
  const transparentBackground = String(normalizedInput.modelConfig?.background || "").trim().toLowerCase() === "transparent";
  const result = await generateWithConfig(normalizedInput, {
    apiKey: process.env.APIMART_API_KEY || process.env.OPENAI_API_KEY,
    apiKeyName: "APIMART_API_KEY",
    baseURL: process.env.APIMART_BASE_URL,
    imageModel: effectiveModel,
    proxyUrl: process.env.APIMART_PROXY_URL || process.env.OPENAI_PROXY_URL,
    timeoutMs: numberFromEnv("APIMART_TIMEOUT_MS", numberFromEnv("OPENAI_TIMEOUT_MS", 360000)),
    maxRetries: numberFromEnv("APIMART_MAX_RETRIES", numberFromEnv("OPENAI_MAX_RETRIES", 1)),
    submitMaxAttempts: identityRequest ? 1 : numberFromEnv("APIMART_SUBMIT_MAX_ATTEMPTS", 3),
    pollErrorRetries: numberFromEnv("APIMART_POLL_ERROR_RETRIES", 5),
    recoveryWindowMs: numberFromEnv("APIMART_TASK_RECOVERY_WINDOW_MS", 30 * 60 * 1000),
    maxImagesPerRequest: midjourneyModel ? 1 : numberFromEnv("APIMART_MAX_IMAGES_PER_REQUEST", 4),
    maxOutputCount: numberFromEnv("GENERATED_IMAGE_MAX_OUTPUTS", 6),
    useFetch: true,
    downloadExternalImages: process.env.APIMART_DOWNLOAD_IMAGES !== "false" || transparentBackground,
    downloadFetchImpl: dependencies.downloadFetchImpl,
    uploadFetchImpl: dependencies.uploadFetchImpl,
    imageGenerationPath: midjourneyModel ? "/midjourney/generations" : process.env.APIMART_IMAGE_GENERATION_PATH || "/images/generations",
    imageSizeParameter: process.env.APIMART_IMAGE_SIZE_PARAMETER || "aspect_ratio",
    referenceImagesParameter: midjourneyModel ? "image_urls" : process.env.APIMART_REFERENCE_IMAGES_PARAMETER || "image_urls",
    referenceImageTransport: isGptImageModel(effectiveModel) ? "upload" : undefined,
    referenceImageUploadPath: process.env.APIMART_IMAGE_UPLOAD_PATH || "/uploads/images",
    maxReferenceImages: numberFromEnv("APIMART_MAX_REFERENCE_IMAGES", 10),
    maxReferenceImageBytes: numberFromEnv("APIMART_MAX_REFERENCE_IMAGE_BYTES", 30 * 1024 * 1024),
    includeQuality: isGptImageModel(effectiveModel),
    pollTask: true,
    taskStatusPath: midjourneyModel ? "/tasks/{task_id}" : process.env.APIMART_TASK_STATUS_PATH || "/tasks/{task_id}",
    taskPollAttempts: numberFromEnv("APIMART_TASK_POLL_ATTEMPTS", 80),
    taskPollIntervalMs: numberFromEnv("APIMART_TASK_POLL_INTERVAL_MS", 3000),
    providerLabel: "apimart",
    filePrefix: "apimart",
    precompiledRequest: identityRequest ? input.providerRequest : undefined,
    buildAdditionalBody: precisionEdit
      ? (generationInput, context) => buildApimartPrecisionFields(generationInput, context)
      : guidedEdit
        ? (generationInput, context) => buildApimartGuidedEditFields(generationInput, context)
        : ordinaryFields
  });
  if (!specialEdit) return result;
  const contract = precisionEdit ? getApimartPrecisionContract(input) : { modelFamily: "gemini" };
  return {
    outputs: result.outputs.map((output) => ({
      ...output,
      metadata: {
        ...output.metadata,
        modelFamily: contract.modelFamily,
        editMode: effectiveOperationMode,
        upstreamTaskId: upstreamTaskId || undefined,
        providerLatencyMs: Date.now() - startedAt,
        storageType: output.storageType
      }
    }))
  };
}

async function compileRequest(input = {}) {
  if (input.pipelineVersion !== "identity_creative_v1") {
    const error = new Error("The Nano Banana request compiler is reserved for identity_creative_v1");
    error.code = "PROVIDER_CONTRACT_INVALID";
    error.failureCategory = "validation";
    throw error;
  }
  const model = String(input.modelConfig?.model || process.env.APIMART_IMAGE_MODEL || "").trim();
  return compileNanoBananaRequest({
    ...input,
    modelConfig: { ...input.modelConfig, model }
  });
}

module.exports = {
  compileRequest,
  generate
};
