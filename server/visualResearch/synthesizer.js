const {
  SYNTHESIS_SCHEMA_VERSION,
  buildVisualResearchEvidenceIndex,
  validateVisualResearchSynthesis
} = require("./synthesisSchema");
const { getFieldDefinition, VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

const SYNTHESIS_INSTRUCTIONS = [
  "Synthesize cross-image visual rules from the supplied observations only.",
  "Every rule must cite supporting sample IDs and field IDs from the supplied evidence.",
  "Treat curated repetition as correlation, not verified business performance or causality."
].join(" ");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const PRIVATE_TEXT = /(?:\b(?:https?|file):\/\/|\b[A-Za-z]:[\\/]|(?:^|\s)\/[\w.-]+|\b(?:api[_-]?key|authorization|bearer|secret)\b)/i;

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

function fieldSemanticsFor(observations) {
  const fieldIds = [...new Set(observations.flatMap((observation) => observation.values.map(({ fieldId }) => fieldId)))].sort();
  return fieldIds.map((fieldId) => {
    const field = getFieldDefinition(fieldId);
    return {
      fieldId,
      ...(field.nameZh === undefined ? {} : { nameZh: field.nameZh }),
      ...(field.nameEn === undefined ? {} : { nameEn: field.nameEn }),
      definition: field.definition,
      dataType: field.dataType,
      ...(field.allowedValues === undefined ? {} : { allowedValues: clone(field.allowedValues) })
    };
  });
}

function safeProductFacts(records) {
  if (!Array.isArray(records)) throw new TypeError("approved product facts must be an array");
  return records.map((record) => ({
    factId: String(record?.factId || "").trim(),
    name: String(record?.name || "").trim(),
    value: clone(record?.value)
  })).filter((record) => record.factId && record.name
    && !PRIVATE_TEXT.test(record.factId) && !PRIVATE_TEXT.test(record.name)
    && ["string", "number", "boolean"].includes(typeof record.value)
    && (typeof record.value !== "string" || !PRIVATE_TEXT.test(record.value)));
}

function safeBusinessEvidence(records) {
  if (!Array.isArray(records)) throw new TypeError("authorized business evidence must be an array");
  return records.map((record) => ({
    evidenceId: String(record?.evidenceId || "").trim(),
    evidenceType: String(record?.evidenceType || "").trim(),
    measuredAt: String(record?.measuredAt || "").trim()
  })).filter((record) => /^[A-Za-z0-9._:-]+$/.test(record.evidenceId) && /^[A-Za-z0-9._:-]+$/.test(record.evidenceType)
    && !Number.isNaN(Date.parse(record.measuredAt)) && new Date(record.measuredAt).toISOString() === record.measuredAt);
}

function createVisualResearchSynthesizer({
  requestStructuredText,
  resolveApprovedProductFacts = async () => [],
  resolveAuthorizedBusinessEvidence = async () => []
} = {}) {
  if (typeof requestStructuredText !== "function") throw new TypeError("requestStructuredText must be a function");
  if (typeof resolveApprovedProductFacts !== "function" || typeof resolveAuthorizedBusinessEvidence !== "function") {
    throw new TypeError("visual research evidence resolvers must be functions");
  }

  async function synthesizeVisualResearch({ run, samples, observations } = {}) {
    if (!Array.isArray(samples) || !Array.isArray(observations)) throw new TypeError("samples and observations must be arrays");
    const denominators = denominatorsFor(run, samples, observations);
    const approvedProductFacts = safeProductFacts(await resolveApprovedProductFacts({ projectId: run?.projectId, ownerUserId: run?.ownerUserId }));
    const authorizedBusinessEvidence = safeBusinessEvidence(await resolveAuthorizedBusinessEvidence({ projectId: run?.projectId, ownerUserId: run?.ownerUserId }));
    const evidenceIndex = buildVisualResearchEvidenceIndex({ samples, observations, denominators, authorizedBusinessEvidence });
    const samplesById = new Map(samples.map((sample) => [sampleIdFor(sample), sample]));
    const taskSamples = observations.map((observation) => requestSample(samplesById.get(sampleIdFor(observation)), observation));
    const response = await requestStructuredText({
      task: {
        kind: "visual_research_synthesis",
        schemaVersion: SYNTHESIS_SCHEMA_VERSION,
        instructions: SYNTHESIS_INSTRUCTIONS,
        researchQuestion: String(run?.researchQuestion || "").trim(),
        ontologyVersion: VISUAL_ONTOLOGY_VERSION,
        fieldSemantics: fieldSemanticsFor(observations),
        approvedProductFacts,
        authorizedBusinessEvidence,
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
