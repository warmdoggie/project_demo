const { createHttpError } = require("../utils/errors");

const NANO_BANANA_MODEL_ID = "gemini-3-pro-image-preview-official";
const GPT_IMAGE_MODEL_ID = "gpt-image-2";
const DEFAULT_IMAGE_MODEL_ID = GPT_IMAGE_MODEL_ID;
const PIPELINE_IMAGE_MODEL_IDS = Object.freeze({
  identity_creative_v1: NANO_BANANA_MODEL_ID
});
const IMAGE_MODELS = Object.freeze([
  Object.freeze({ id: NANO_BANANA_MODEL_ID, label: "Nano Banana Pro", provider: "apimart" }),
  Object.freeze({ id: GPT_IMAGE_MODEL_ID, label: "GPT Image 2", provider: "apimart" })
]);
const IMAGE_MODELS_BY_ID = new Map(IMAGE_MODELS.map((model) => [model.id, model]));

function listPublicImageModels() {
  return IMAGE_MODELS.map((model) => ({ ...model }));
}

function assertSelectableImageModel({ provider, model, pipelineVersion } = {}) {
  const normalizedProvider = String(provider || "apimart").trim().toLowerCase();
  const normalizedModel = String(model || DEFAULT_IMAGE_MODEL_ID).trim();
  if (normalizedProvider !== "apimart") {
    throw createHttpError(400, "VALIDATION_ERROR", "Image model provider must be apimart");
  }
  const selected = IMAGE_MODELS_BY_ID.get(normalizedModel);
  if (!selected) {
    throw createHttpError(400, "VALIDATION_ERROR", `Image model ${normalizedModel || "(empty)"} is not selectable`);
  }
  if (PIPELINE_IMAGE_MODEL_IDS[pipelineVersion] && selected.id !== PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]) {
    throw createHttpError(409, "IMAGE_MODEL_WORKFLOW_UNSUPPORTED", `${pipelineVersion} is fixed to ${PIPELINE_IMAGE_MODEL_IDS[pipelineVersion]}`);
  }
  return { ...selected };
}

module.exports = {
  DEFAULT_IMAGE_MODEL_ID,
  GPT_IMAGE_MODEL_ID,
  NANO_BANANA_MODEL_ID,
  assertSelectableImageModel,
  listPublicImageModels
};
