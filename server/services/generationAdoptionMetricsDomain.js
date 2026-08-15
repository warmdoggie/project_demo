function selectionCountOf(version) {
  const stored = Number(version?.selectionCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return version?.isSelected === true ? 1 : 0;
}

function isCountableGeneratedVersion(version, assets) {
  if (version?.sourceType === "manual" || version?.sourceType === "external") return false;
  return Array.isArray(assets) && assets.some((asset) => (
    asset?.id === version?.assetId && asset.type === "generated_output"
  ));
}

module.exports = {
  isCountableGeneratedVersion,
  selectionCountOf
};
