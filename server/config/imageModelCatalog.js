const { createHttpError } = require("../utils/errors");

const NANO_BANANA_MODEL_ID = "gemini-3-pro-image-preview-official";
const GPT_IMAGE_MODEL_ID = "gpt-image-2";
const GPT_IMAGE_25_MODEL_ID = "gpt-image-2.5-flare";
const TOS_GPT_IMAGE_MODEL_ID = "tos:gpt-image-2";
const TOS_GPT_IMAGE_25_MODEL_ID = "tos:gpt-image-2.5-flare";
const TOS_NANO_BANANA_MODEL_IDS = Object.freeze([
  "tos:gemini-3.1-flash-image",
  "tos:gemini-3-pro-image",
  "tos:gemini-3.1-flash-lite-image"
]);
const DEFAULT_IMAGE_MODEL_ID = String(process.env.TOS_API_KEY || "").trim()
  ? TOS_GPT_IMAGE_25_MODEL_ID
  : GPT_IMAGE_MODEL_ID;
const PIPELINE_IMAGE_MODEL_IDS = Object.freeze({
  identity_creative_v1: NANO_BANANA_MODEL_ID
});
// Legacy Prompt suites only accept reviewed GPT Image 2 family routes. The Nano
// models carry a different request contract, so they stay out of this list.
const LEGACY_SUITE_IMAGE_MODEL_IDS = Object.freeze([
  GPT_IMAGE_MODEL_ID,
  GPT_IMAGE_25_MODEL_ID,
  TOS_GPT_IMAGE_MODEL_ID,
  TOS_GPT_IMAGE_25_MODEL_ID
]);
const IMAGE_MODELS = Object.freeze([
  Object.freeze({ id: NANO_BANANA_MODEL_ID, label: "Nano Banana Pro", provider: "apimart", supportsTransparentBackground: false }),
  Object.freeze({ id: GPT_IMAGE_MODEL_ID, label: "GPT Image 2", provider: "apimart", supportsTransparentBackground: true }),
  Object.freeze({ id: GPT_IMAGE_25_MODEL_ID, label: "GPT Image 2.5 Flare", provider: "apimart", supportsTransparentBackground: true }),
  Object.freeze({ id: TOS_GPT_IMAGE_MODEL_ID, label: "GPT Image 2 · tos.run", provider: "tos", supportsTransparentBackground: true }),
  Object.freeze({ id: TOS_GPT_IMAGE_25_MODEL_ID, label: "GPT Image 2.5 Flare · tos.run", provider: "tos", supportsTransparentBackground: true }),
  Object.freeze({ id: TOS_NANO_BANANA_MODEL_IDS[0], label: "Nano Banana 2 · tos.run", provider: "tos", supportsTransparentBackground: false }),
  Object.freeze({ id: TOS_NANO_BANANA_MODEL_IDS[1], label: "Nano Banana Pro · tos.run", provider: "tos", supportsTransparentBackground: false }),
  Object.freeze({ id: TOS_NANO_BANANA_MODEL_IDS[2], label: "Nano Banana 2 Lite · tos.run", provider: "tos", supportsTransparentBackground: false })
]);
const IMAGE_MODELS_BY_ID = new Map(IMAGE_MODELS.map((model) => [model.id, model]));

function isConfigured(model) {
  return model.provider !== "tos" || Boolean(String(process.env.TOS_API_KEY || "").trim());
}

function listPublicImageModels() {
  return IMAGE_MODELS.filter(isConfigured).map((model) => ({ ...model }));
}

function assertSelectableImageModel({ provider, model, pipelineVersion, background } = {}) {
  const normalizedModel = String(model || DEFAULT_IMAGE_MODEL_ID).trim();
  const selected = IMAGE_MODELS_BY_ID.get(normalizedModel);
  if (!selected) {
    throw createHttpError(400, "VALIDATION_ERROR", `Image model ${normalizedModel || "(empty)"} is not selectable`);
  }
  if (!isConfigured(selected)) {
    throw createHttpError(503, "PROVIDER_NOT_CONFIGURED", "tos.run image generation is not configured");
  }
  const normalizedProvider = String(provider || selected.provider).trim().toLowerCase();
  if (normalizedProvider !== selected.provider) {
    throw createHttpError(400, "VALIDATION_ERROR", `Image model ${normalizedModel} is not available from ${normalizedProvider}`);
  }
  if (String(background || "").trim().toLowerCase() === "transparent" && !selected.supportsTransparentBackground) {
    throw createHttpError(400, "IMAGE_MODEL_OPTION_UNSUPPORTED", `${selected.label} does not support transparent backgrounds`);
  }
  if (PIPELINE_IMAGE_MODEL_IDS[pipelineVersion] && selected.id !== PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]) {
    throw createHttpError(409, "IMAGE_MODEL_WORKFLOW_UNSUPPORTED", `${pipelineVersion} is fixed to ${PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]}`);
  }
  return { ...selected };
}

module.exports = {
  DEFAULT_IMAGE_MODEL_ID,
  GPT_IMAGE_25_MODEL_ID,
  GPT_IMAGE_MODEL_ID,
  LEGACY_SUITE_IMAGE_MODEL_IDS,
  NANO_BANANA_MODEL_ID,
  TOS_GPT_IMAGE_MODEL_ID,
  TOS_GPT_IMAGE_25_MODEL_ID,
  TOS_NANO_BANANA_MODEL_IDS,
  assertSelectableImageModel,
  listPublicImageModels
};
