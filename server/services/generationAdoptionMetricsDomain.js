function selectionCountOf(version) {
  const stored = Number(version?.selectionCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return version?.isSelected === true ? 1 : 0;
}

function generatedAssetIdsOf(assets) {
  return new Set((Array.isArray(assets) ? assets : [])
    .filter((asset) => asset?.type === "generated_output")
    .map((asset) => asset.id));
}

function isCountableGeneratedVersion(version, generatedAssetIds) {
  if (version?.sourceType === "manual" || version?.sourceType === "external") return false;
  return generatedAssetIds instanceof Set && generatedAssetIds.has(version?.assetId);
}

module.exports = {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf
};
