const { validateStyleIr } = require("../agents/visualIrValidator");
const { createHttpError } = require("../utils/errors");

function languageOnly(error) {
  const issues = error?.details?.issues;
  return error?.code === "VALIDATION_ERROR"
    && Array.isArray(issues)
    && issues.length > 0
    && issues.every((issue) => issue?.issueType === "language");
}

function sameAssetIds(styleIr, styleAssets) {
  const actual = [...new Set(styleIr.sourceAssetIds || [])].sort();
  const expected = [...new Set(styleAssets.map((asset) => asset.id))].sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function assetMismatch() {
  return createHttpError(400, "VALIDATION_ERROR", "Style IR must reference every supplied style asset", {
    field: "styleIr.sourceAssetIds",
    issues: [{ field: "styleIr.sourceAssetIds", issueType: "asset_mismatch" }]
  });
}

async function resolvePlanningStyleIr({ styleIr, styleAssets, analyzeStyle }) {
  try {
    return { styleIr: validateStyleIr(styleIr, styleAssets), recovered: false, analyzerMeta: null };
  } catch (error) {
    if (styleIr?.sourceType !== "image_reference" || !languageOnly(error)) throw error;
  }

  validateStyleIr({ ...styleIr, sourceType: "user_text", sourceAssetIds: [] }, styleAssets);
  if (!sameAssetIds(styleIr, styleAssets)) throw assetMismatch();

  const result = await analyzeStyle({ assets: styleAssets });
  const recovered = validateStyleIr(result.data, styleAssets);
  if (!sameAssetIds(recovered, styleAssets)) throw assetMismatch();
  return { styleIr: recovered, recovered: true, analyzerMeta: result.meta || null };
}

module.exports = { resolvePlanningStyleIr };
