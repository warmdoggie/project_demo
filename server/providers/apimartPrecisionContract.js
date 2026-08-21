function enabled(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

const REGION_AWARE_MODELS = Object.freeze([
  Object.freeze({ test: /^gemini-3-pro-image-preview-official$/i, modelFamily: "gemini", regionMode: "bbox_list" }),
  Object.freeze({ test: /^wan2\.7-image(?:-pro)?$/i, modelFamily: "wan2.7", regionMode: "bbox_list" })
]);

function resolveModelContract(modelName) {
  const model = String(modelName || "").trim();
  return REGION_AWARE_MODELS.find((entry) => entry.test.test(model)) || null;
}

function getApimartPrecisionContract(input = {}, env = process.env) {
  if (input && typeof input === "object" && !input.modelConfig && Object.prototype.hasOwnProperty.call(input, "APIMART_IMAGE_MODEL")) {
    env = input;
    input = {};
  }
  const selectedModel = String(input?.modelConfig?.model || env.APIMART_IMAGE_MODEL || "").trim();
  const match = resolveModelContract(selectedModel);
  const available = enabled(env.APIMART_EXACT_EDIT_ENABLED) && Boolean(match);
  return Object.freeze({
    enabled: available,
    modelFamily: match?.modelFamily || "unsupported",
    multipleReferences: available,
    roleAwareInputs: available,
    editRegion: available,
    regionMode: match?.regionMode || null
  });
}

function dimension(asset, key) {
  const value = Number(asset?.metadata?.[key] ?? asset?.[key]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function buildApimartPrecisionFields(input, context = {}, env = process.env) {
  const contract = getApimartPrecisionContract(input, env);
  if (!contract.enabled) {
    const error = new Error("Configured APIMart model does not support a verified precision region contract");
    error.code = "PROVIDER_CAPABILITY_UNSUPPORTED";
    throw error;
  }

  const imageUrls = Array.isArray(context.referenceImageUrls) ? context.referenceImageUrls : [];
  const assets = Array.isArray(context.referenceAssets) ? context.referenceAssets : [];
  const source = assets[0];
  const width = dimension(source, "width");
  const height = dimension(source, "height");
  const region = input.editRegion;
  if (!region || !width || !height || imageUrls.length < 2) {
    const error = new Error("APIMart precision edit requires source dimensions, an edit region, and a replacement reference");
    error.code = "VALIDATION_ERROR";
    throw error;
  }

  if (contract.regionMode === "bbox_list") {
    const x1 = Math.round(region.x * width);
    const y1 = Math.round(region.y * height);
    const x2 = Math.round((region.x + region.width) * width);
    const y2 = Math.round((region.y + region.height) * height);
    return {
      size: String(env.APIMART_PRECISION_SIZE || "2K").trim(),
      bbox_list: [[[x1, y1, x2, y2]], ...imageUrls.slice(1).map(() => [])]
    };
  }

  const error = new Error("APIMart precision region strategy is not implemented");
  error.code = "PROVIDER_CAPABILITY_UNSUPPORTED";
  throw error;
}

function buildApimartGuidedEditFields(input, context = {}, env = process.env) {
  if (!Array.isArray(context.referenceImageUrls) || context.referenceImageUrls.length < 1) {
    const error = new Error("APIMart guided edit requires a source image");
    error.code = "VALIDATION_ERROR";
    throw error;
  }
  return {
    size: String(input.modelConfig?.size || env.APIMART_GUIDED_EDIT_SIZE || "1:1").trim(),
    resolution: String(env.APIMART_GUIDED_EDIT_RESOLUTION || "1K").trim()
  };
}

module.exports = {
  buildApimartGuidedEditFields,
  buildApimartPrecisionFields,
  getApimartPrecisionContract,
  resolveModelContract
};
