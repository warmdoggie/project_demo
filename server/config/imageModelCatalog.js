const { createHttpError } = require("../utils/errors");

const NANO_BANANA_MODEL_ID = "gemini-3-pro-image-preview-official";
const GPT_IMAGE_MODEL_ID = "gpt-image-2";
const GPT_IMAGE_25_MODEL_ID = "gpt-image-2.5-flare";
const DEFAULT_IMAGE_MODEL_ID = GPT_IMAGE_25_MODEL_ID;
const IMAGE_PROVIDERS = Object.freeze([
  Object.freeze({ id: "apimart", label: "APIMart" }),
  Object.freeze({ id: "pixai", label: "PixAI" })
]);
const PIPELINE_IMAGE_MODEL_IDS = Object.freeze({
  identity_creative_v1: NANO_BANANA_MODEL_ID
});
// Legacy Prompt suites only accept reviewed GPT Image 2 family routes. The Nano
// model carries a different request contract, so it stays out of this list.
const LEGACY_SUITE_IMAGE_MODEL_IDS = Object.freeze([
  GPT_IMAGE_MODEL_ID,
  GPT_IMAGE_25_MODEL_ID
]);
const IMAGE_MODELS = Object.freeze([
  Object.freeze({ id: NANO_BANANA_MODEL_ID, label: "Nano Banana Pro", provider: "apimart", providers: Object.freeze(["apimart"]), supportsTransparentBackground: false }),
  Object.freeze({ id: GPT_IMAGE_MODEL_ID, label: "GPT Image 2", provider: "apimart", providers: Object.freeze(["apimart", "pixai"]), supportsTransparentBackground: true }),
  Object.freeze({ id: GPT_IMAGE_25_MODEL_ID, label: "GPT Image 2.5 Flare", provider: "apimart", providers: Object.freeze(["apimart", "pixai"]), supportsTransparentBackground: true }),
  Object.freeze({ id: "midjourney", label: "MidJourney", provider: "apimart", providers: Object.freeze(["apimart"]), supportsTransparentBackground: false })
]);
const IMAGE_MODELS_BY_ID = new Map(IMAGE_MODELS.map((model) => [model.id, model]));

function activeImageProvider() {
  return String(process.env.AI_PROVIDER || "apimart").trim().toLowerCase() === "pixai"
    ? "pixai"
    : "apimart";
}

function listPublicImageModels() {
  const provider = activeImageProvider();
  return IMAGE_MODELS.map(({ providers, ...model }) => ({ ...model, provider }));
}

function listPublicImageProviders() {
  return IMAGE_PROVIDERS.map((provider) => ({ ...provider }));
}

function assertSelectableImageModel({ provider, model, pipelineVersion, background } = {}) {
  const normalizedModel = String(model || DEFAULT_IMAGE_MODEL_ID).trim();
  const selected = IMAGE_MODELS_BY_ID.get(normalizedModel);
  if (!selected) {
    throw createHttpError(400, "VALIDATION_ERROR", `Image model ${normalizedModel || "(empty)"} is not selectable`);
  }
  const normalizedProvider = String(provider || activeImageProvider()).trim().toLowerCase();
  if (!IMAGE_PROVIDERS.some((item) => item.id === normalizedProvider)
    || !selected.providers.includes(normalizedProvider)) {
    throw createHttpError(400, "VALIDATION_ERROR", `Image model ${normalizedModel} is not available from ${normalizedProvider}`);
  }
  if (String(background || "").trim().toLowerCase() === "transparent" && !selected.supportsTransparentBackground) {
    throw createHttpError(400, "IMAGE_MODEL_OPTION_UNSUPPORTED", `${selected.label} does not support transparent backgrounds`);
  }
  if (PIPELINE_IMAGE_MODEL_IDS[pipelineVersion] && selected.id !== PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]) {
    throw createHttpError(409, "IMAGE_MODEL_WORKFLOW_UNSUPPORTED", `${pipelineVersion} is fixed to ${PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]}`);
  }
  return { ...selected, provider: normalizedProvider };
}

module.exports = {
  DEFAULT_IMAGE_MODEL_ID,
  GPT_IMAGE_25_MODEL_ID,
  GPT_IMAGE_MODEL_ID,
  LEGACY_SUITE_IMAGE_MODEL_IDS,
  NANO_BANANA_MODEL_ID,
  assertSelectableImageModel,
  listPublicImageModels,
  listPublicImageProviders
};
