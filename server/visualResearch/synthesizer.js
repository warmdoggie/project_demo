const {
  SYNTHESIS_SCHEMA_VERSION,
  buildVisualResearchEvidenceIndex,
  validateVisualResearchSynthesis
} = require("./synthesisSchema");

const SYNTHESIS_INSTRUCTIONS = [
  "Synthesize cross-image visual rules from the supplied observations only.",
  "Every rule must cite supporting sample IDs and field IDs from the supplied evidence.",
  "Treat curated repetition as correlation, not verified business performance or causality."
].join(" ");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sampleIdFor(value) {
  if (typeof value?.sampleId === "string" && value.sampleId.trim()) return value.sampleId.trim();
  return typeof value?.id === "string" ? value.id.trim() : "";
}

function denominatorsFor(run, samples, observations) {
  if (run?.denominators) return clone(run.denominators);
  const runSamples = Array.isArray(run?.samples) ? run.samples : samples;
  const counts = { curated: runSamples.length, ready: observations.length, failed: 0, excluded: 0 };
  runSamples.forEach((sample) => {
    if (sample.status === "failed") counts.failed += 1;
    if (sample.status === "excluded") counts.excluded += 1;
  });
  return { ...counts, included: counts.curated - counts.excluded };
}

function metadataFor(sample) {
  const manifest = sample?.manifestSample || {};
  return {
    category: sample?.category ?? sample?.normalizedCategory ?? manifest.normalizedCategory ?? null,
    slot: sample?.slot ?? manifest.slot ?? null,
    productFamily: sample?.productFamily ?? manifest.productFamily ?? null,
    suiteRole: sample?.suiteRole ?? manifest.suiteRole ?? null
  };
}

function requestSample(sample, observation) {
  return {
    sampleId: sampleIdFor(observation),
    metadata: metadataFor(sample),
    openDescription: observation.openDescription,
    fields: observation.values.map(({ fieldId, state, value, confidence, evidenceRegions }) => ({
      fieldId,
      state,
      value: clone(value),
      confidence,
      evidenceRegions: clone(evidenceRegions)
    }))
  };
}

function createVisualResearchSynthesizer({ requestStructuredText } = {}) {
  if (typeof requestStructuredText !== "function") throw new TypeError("requestStructuredText must be a function");

  async function synthesizeVisualResearch({ run, samples, observations } = {}) {
    if (!Array.isArray(samples) || !Array.isArray(observations)) throw new TypeError("samples and observations must be arrays");
    const denominators = denominatorsFor(run, samples, observations);
    const evidenceIndex = buildVisualResearchEvidenceIndex({ samples, observations, denominators });
    const samplesById = new Map(samples.map((sample) => [sampleIdFor(sample), sample]));
    const taskSamples = observations.map((observation) => requestSample(samplesById.get(sampleIdFor(observation)), observation));
    const response = await requestStructuredText({
      task: {
        kind: "visual_research_synthesis",
        schemaVersion: SYNTHESIS_SCHEMA_VERSION,
        instructions: SYNTHESIS_INSTRUCTIONS,
        denominators,
        samples: taskSamples
      }
    });
    const proposed = response?.data ?? response;
    return validateVisualResearchSynthesis({
      ...proposed,
      denominators: proposed?.denominators ?? denominators
    }, evidenceIndex);
  }

  return { synthesizeVisualResearch };
}

module.exports = { SYNTHESIS_INSTRUCTIONS, createVisualResearchSynthesizer };
