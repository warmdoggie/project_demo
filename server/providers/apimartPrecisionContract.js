function enabled(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

const REGION_AWARE_MODELS = Object.freeze([
  Object.freeze({ test: /^wan2\.7-image(?:-pro)?$/i, modelFamily: "wan2.7", regionMode: "bbox_list" })
]);

function resolveModelContract(modelName) {
  const model = String(modelName || "").trim();
  return REGION_AWARE_MODELS.find((entry) => entry.test.test(model)) || null;
}

function getApimartPrecisionContract(env = process.env) {
  const match = resolveModelContract(env.APIMART_IMAGE_MODEL);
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

module.exports = { getApimartPrecisionContract, resolveModelContract };
