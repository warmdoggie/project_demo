const GENERATION_OUTCOMES = Object.freeze([
  "accepted",
  "product_fidelity",
  "copy_error",
  "layout_quality",
  "creative_repetition",
  "style_mismatch",
  "human_or_hand_error",
  "other"
]);

function selectionCountOf(version) {
  const stored = Number(version?.selectionCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return version?.isSelected === true ? 1 : 0;
}

function downloadCountOf(version) {
  const stored = Number(version?.downloadCount);
  return Number.isInteger(stored) && stored >= 0 ? stored : 0;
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

function eligibleFirstGenerationSamples(samples) {
  return (Array.isArray(samples) ? samples : []).filter((sample) => (
    sample?.firstValidVersion === true
    && sample.providerRejected !== true
    && sample.cancelled !== true
    && sample.manual !== true
    && sample.invalid !== true
  ));
}

function calculateFirstGenerationAdoptionRate(samples) {
  const eligible = eligibleFirstGenerationSamples(samples);
  if (!eligible.length) return null;
  const accepted = eligible.filter((sample) => (
    sample.adopted === true
    && Number(sample.repairCount || 0) === 0
    && Number(sample.regenerationCount || 0) === 0
  ));
  return accepted.length / eligible.length;
}

function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}

function average(values) {
  const finite = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value));
  return finite.length ? finite.reduce((total, value) => total + value, 0) / finite.length : null;
}

function calculateExtendedMetrics(samples) {
  const source = Array.isArray(samples) ? samples : [];
  const firstValid = source.filter((sample) => sample.firstValidVersion === true);
  const anchorTotals = firstValid.reduce((totals, sample) => ({
    passed: totals.passed + Number(sample.requiredAnchorsPassed || 0),
    required: totals.required + Number(sample.requiredAnchorCount || 0)
  }), { passed: 0, required: 0 });
  const repetitionEligible = source.filter((sample) => sample.outcome);
  const copyEligible = source.filter((sample) => sample.hasCopy === true);
  const outcomeCounts = {};
  for (const sample of source) {
    if (GENERATION_OUTCOMES.includes(sample.outcome)) {
      outcomeCounts[sample.outcome] = (outcomeCounts[sample.outcome] || 0) + 1;
    }
  }
  return {
    firstGenerationAdoptionRate: calculateFirstGenerationAdoptionRate(source),
    requiredAnchorPassRate: ratio(anchorTotals.passed, anchorTotals.required),
    obviousSuiteRepetitionRate: ratio(
      repetitionEligible.filter((sample) => sample.outcome === "creative_repetition").length,
      repetitionEligible.length
    ),
    productSpecificCopyRate: ratio(
      copyEligible.filter((sample) => sample.productSpecificCopy === true).length,
      copyEligible.length
    ),
    averageRetries: average(source.map((sample) => sample.retryCount).filter(Number.isFinite)),
    averageCost: average(source.map((sample) => sample.cost).filter(Number.isFinite)),
    endToEndLatencyMs: average(source.map((sample) => sample.latencyMs).filter(Number.isFinite)),
    outcomeCounts
  };
}

module.exports = {
  GENERATION_OUTCOMES,
  calculateExtendedMetrics,
  calculateFirstGenerationAdoptionRate,
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf,
  downloadCountOf
};
