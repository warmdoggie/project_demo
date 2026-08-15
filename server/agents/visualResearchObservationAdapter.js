const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { validateVisualResearchObservation } = require("../visualResearch/observationSchema");
const { createHttpError } = require("../utils/errors");
const { analyzeResearchImage } = require("./promptVisualAnalyzer");

const OBSERVATION_INSTRUCTIONS = [
  "Record direct visual observations only; do not infer hidden facts or commercial outcomes.",
  "For every applicable ontology field, use observed, not_applicable, not_observable, or unknown and supply normalized evidenceRegions rectangles with x, y, width, and height in the 0..1 image coordinate system.",
  "Do not make commercial-causality, conversion, sales, revenue, click, purchase, or performance claims."
].join(" ");

function sampleIdFor(sample) {
  return typeof sample?.sampleId === "string" ? sample.sampleId : sample?.id;
}

function canonicalModelMeta(meta) {
  return {
    provider: meta?.provider,
    requestedModel: meta?.requestedModel,
    resolvedModel: meta?.resolvedModel,
    latencyMs: meta?.latencyMs ?? meta?.providerLatencyMs,
    usage: meta?.usage,
    repaired: meta?.repaired === true || (Array.isArray(meta?.attempts) && meta.attempts.length > 1),
    attempts: Array.isArray(meta?.attempts) ? meta.attempts.map((attempt) => ({
      repairAttempt: attempt?.repairAttempt === true,
      providerRequestId: attempt?.providerRequestId || null,
      providerLatencyMs: attempt?.providerLatencyMs ?? null
    })) : []
  };
}

function createVisualResearchObservationAdapter({ requestVisionContract = analyzeResearchImage, clock = () => new Date() } = {}) {
  if (typeof requestVisionContract !== "function") throw new TypeError("requestVisionContract must be a function");
  if (typeof clock !== "function") throw new TypeError("clock must be a function");

  async function analyzeVisualResearchImage({ sample, asset, context, providerConfig }) {
    const sampleId = sampleIdFor(sample);
    const fields = selectApplicableFields(context).map(({ fieldId, nameZh, definition, evidenceType, dataType, allowedValues }) => ({
      fieldId,
      nameZh,
      definition,
      evidenceType,
      dataType,
      allowedValues
    }));
    let response;
    try {
      response = await requestVisionContract({
        assets: [asset],
        task: {
          kind: "visual_research_observation",
          sampleId,
          ontologyVersion: VISUAL_ONTOLOGY_VERSION,
          context,
          fields,
          instructions: OBSERVATION_INSTRUCTIONS,
          requestedAt: clock().toISOString()
        },
        validateData: (value) => {
          try {
            return validateVisualResearchObservation(value, { sampleId, context });
          } catch (error) {
            if (error?.code === "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" || error?.status !== 400) throw error;
            throw createHttpError(400, "VALIDATION_ERROR", "Visual research observation structure is invalid", {
              field: "observation",
              issues: [{ field: "observation", issueType: "invalid_value" }],
              repairable: true
            });
          }
        },
        providerConfig
      });
    } catch (error) {
      if (!["VALIDATION_ERROR", "INVALID_JSON"].includes(error?.code)) throw error;
      throw createHttpError(400, "VISUAL_RESEARCH_OBSERVATION_INVALID", "Visual research observation does not satisfy its contract");
    }
    try {
      return validateVisualResearchObservation(response?.data, { sampleId, context, modelMeta: canonicalModelMeta(response?.meta) });
    } catch (error) {
      if (error?.code === "VISUAL_RESEARCH_OBSERVATION_INVALID") throw error;
      throw createHttpError(400, "VISUAL_RESEARCH_OBSERVATION_INVALID", "Visual research observation does not satisfy its contract");
    }
  }

  return { analyzeVisualResearchImage };
}

const defaultAdapter = createVisualResearchObservationAdapter();

module.exports = { OBSERVATION_INSTRUCTIONS, analyzeVisualResearchImage: defaultAdapter.analyzeVisualResearchImage, canonicalModelMeta, createVisualResearchObservationAdapter };
