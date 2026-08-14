const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { requestStructuredVision } = require("./openaiCompatibleVisionContract");
const { isDeepStrictEqual } = require("node:util");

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

function assertApplicableFields(input) {
  const applicableFields = selectApplicableFields(input.context);
  if (!Array.isArray(input.applicableFields) || !isDeepStrictEqual(input.applicableFields, applicableFields)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_APPLICABLE_FIELDS_INVALID", "Visual annotation applicable fields must match the public ontology catalog");
  }
  return applicableFields;
}

function sanitizeProvenance(meta) {
  const provenance = Object.fromEntries(Object.entries(meta || {}).filter(([key]) => ["provider", "requestedModel", "resolvedModel", "providerLatencyMs", "usage", "finishReason", "providerRequestId", "providerRequestIds", "contractVersion"].includes(key)));
  provenance.attempts = Array.isArray(meta?.attempts) ? meta.attempts.map((attempt) => Object.fromEntries(Object.entries(attempt).filter(([key]) => ["attemptId", "recordedAt", "attemptNumber", "repairAttempt", "status", "contractVersion", "responseHash", "responseKeys", "validationIssues", "providerRequestId", "providerLatencyMs"].includes(key)))) : [];
  return provenance;
}

function sanitizeRequestError(error) {
  const safe = createHttpError(Number.isInteger(error?.status) ? error.status : 502,
    typeof error?.code === "string" ? error.code : "VISUAL_ANNOTATION_REQUEST_FAILED",
    "Visual annotation request failed");
  ["failureCategory", "provider", "model", "providerRequestId", "providerLatencyMs"].forEach((key) => {
    if (error?.[key] !== undefined) safe[key] = error[key];
  });
  safe.promptAttempts = sanitizeProvenance({ attempts: error?.promptAttempts }).attempts;
  return safe;
}

async function analyzeVisualAnnotation(input, options = {}) {
  const config = options.config || assertPromptRoleReady("visual_analyzer");
  const request = options.requestStructuredVision || requestStructuredVision;
  const applicableFields = assertApplicableFields(input);
  let result;
  try {
    result = await request({
      assets: [input.asset],
      config,
      contractName: "visual_annotation_v2",
      contractExample: { values: applicableFields.map(exampleValueForField) },
      policy: ANNOTATION_POLICY,
      task: { kind: "visual_annotation", sampleId: input.sampleId, context: input.context, fields: applicableFields.map(publicFieldPrompt) },
      validate: (payload) => validateModelPayload(payload, input)
    });
  } catch (error) {
    throw sanitizeRequestError(error);
  }
  return { values: result.data.values, repaired: result.meta.attempts.length > 1, provenance: sanitizeProvenance(result.meta) };
}

module.exports = { ANNOTATION_POLICY, analyzeVisualAnnotation, assertApplicableFields, exampleValueForField, publicFieldPrompt, sanitizeProvenance, sanitizeRequestError, validateModelPayload };
