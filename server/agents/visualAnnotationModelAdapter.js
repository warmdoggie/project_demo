const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { requestStructuredVision } = require("./openaiCompatibleVisionContract");

const ANNOTATION_POLICY = [
  "Return only visual annotation JSON for the supplied image.",
  "Use only the supplied public ontology fields and do not invent product facts.",
  "For observed visual fields, cite normalized evidence regions when the field requires visual observation."
].join(" ");

function exampleValueForField(field) {
  return { fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" };
}

function publicFieldPrompt(field) {
  return {
    fieldId: field.fieldId,
    nameZh: field.nameZh,
    definition: field.definition,
    evidenceType: field.evidenceType,
    dataType: field.dataType,
    allowedValues: field.allowedValues
  };
}

function validateModelPayload(payload, input) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 1 || !Object.prototype.hasOwnProperty.call(payload, "values")) {
    throw createHttpError(400, "VALIDATION_ERROR", "Visual annotation response must contain exactly values");
  }
  return validateAnnotationRecord({ sampleId: input.sampleId, ontologyVersion: VISUAL_ONTOLOGY_VERSION, values: payload.values }, input.context);
}

function sanitizeProvenance(meta) {
  const provenance = Object.fromEntries(Object.entries(meta || {}).filter(([key]) => ["provider", "requestedModel", "resolvedModel", "providerLatencyMs", "usage", "finishReason", "providerRequestId", "providerRequestIds", "contractVersion"].includes(key)));
  provenance.attempts = Array.isArray(meta?.attempts) ? meta.attempts.map((attempt) => Object.fromEntries(Object.entries(attempt).filter(([key]) => ["attemptId", "recordedAt", "attemptNumber", "repairAttempt", "status", "contractVersion", "responseHash", "responseKeys", "validationIssues", "providerRequestId", "providerLatencyMs"].includes(key)))) : [];
  return provenance;
}

async function analyzeVisualAnnotation(input, options = {}) {
  const config = options.config || assertPromptRoleReady("visual_analyzer");
  const request = options.requestStructuredVision || requestStructuredVision;
  const result = await request({
    assets: [input.asset],
    config,
    contractName: "visual_annotation_v2",
    contractExample: { values: input.applicableFields.map(exampleValueForField) },
    policy: ANNOTATION_POLICY,
    task: { kind: "visual_annotation", sampleId: input.sampleId, context: input.context, fields: input.applicableFields.map(publicFieldPrompt) },
    validate: (payload) => validateModelPayload(payload, input)
  });
  return { values: result.data.values, repaired: result.meta.attempts.length > 1, provenance: sanitizeProvenance(result.meta) };
}

module.exports = { ANNOTATION_POLICY, analyzeVisualAnnotation, exampleValueForField, publicFieldPrompt, sanitizeProvenance, validateModelPayload };
