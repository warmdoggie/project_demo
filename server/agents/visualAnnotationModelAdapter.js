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
const MODEL_ENTRY_KEYS = Object.freeze(["fieldId", "state", "value", "confidence", "evidenceRegions", "note"]);
const SAFE_FAILURE_CODES = new Set(["INCOMPLETE_RESPONSE", "PROVIDER_CALL_BUDGET_EXHAUSTED"]);

function safeFailureDiagnostics(value) {
  const safe = {};
  if (SAFE_FAILURE_CODES.has(value?.code)) safe.code = value.code;
  if (value?.finishReason === null) safe.finishReason = null;
  else if (typeof value?.finishReason === "string") safe.finishReason = value.finishReason.slice(0, 64);
  if (value?.providerRequestId === null) safe.providerRequestId = null;
  else if (typeof value?.providerRequestId === "string") safe.providerRequestId = value.providerRequestId.slice(0, 256);
  if (Number.isInteger(value?.providerCallCount) && value.providerCallCount >= 0 && value.providerCallCount <= 2) {
    safe.providerCallCount = value.providerCallCount;
  }
  if (Array.isArray(value?.responseKeys)) {
    safe.responseKeys = value.responseKeys
      .filter((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
      .slice(0, 32);
  }
  return safe;
}

function exampleValueForField(field) {
  return { fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" };
}

function publicFieldPrompt(field) {
  return {
    fieldId: field.fieldId,
    nameZh: field.nameZh,
    definition: field.definition,
    evidenceType: field.evidenceType,
    errorSeverity: field.errorSeverity,
    dataType: field.dataType,
    allowedValues: field.allowedValues
  };
}

function validateModelValues(values, { sampleId, context, ontologyVersion = VISUAL_ONTOLOGY_VERSION }) {
  if (!Array.isArray(values)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Visual annotation values must be an array", {
      repairable: true,
      issues: [{ field: "values", issueType: "invalid_value", expected: "array", actual: typeof values }]
    });
  }
  const issues = [];
  values.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      issues.push({ field: `values[${index}]`, issueType: "invalid_value", expected: "object", actual: Array.isArray(entry) ? "array" : typeof entry });
      return;
    }
    const keys = Object.keys(entry);
    MODEL_ENTRY_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(entry, key))
      .forEach((key) => issues.push({ field: `values[${index}].${key}`, issueType: "missing" }));
    keys.filter((key) => !MODEL_ENTRY_KEYS.includes(key))
      .forEach((key) => issues.push({ field: `values[${index}].${key}`, issueType: "unknown" }));
  });
  if (issues.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Visual annotation entries must contain exactly the six model fields", { issues });
  }
  const record = validateAnnotationRecord({ sampleId, ontologyVersion, values }, context);
  const sourceByField = new Map(values.map((entry) => [entry.fieldId, entry]));
  const sourceInCanonicalOrder = record.values.map((entry) => sourceByField.get(entry.fieldId));
  if (!isDeepStrictEqual(record.values, sourceInCanonicalOrder)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_MODEL_NORMALIZATION_ANOMALY", "Visual annotation model values must already be canonical");
  }
  return record;
}

function validateModelPayload(payload, input) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 1 || !Object.prototype.hasOwnProperty.call(payload, "values")) {
    throw createHttpError(400, "VALIDATION_ERROR", "Visual annotation response must contain exactly values");
  }
  return validateModelValues(payload.values, { sampleId: input.sampleId, context: input.context });
}

function assertApplicableFields(input) {
  const applicableFields = selectApplicableFields(input.context);
  if (!Array.isArray(input.applicableFields) || !isDeepStrictEqual(input.applicableFields, applicableFields)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_APPLICABLE_FIELDS_INVALID", "Visual annotation applicable fields must match the public ontology catalog");
  }
  return applicableFields;
}

function sanitizeProvenance(meta) {
  const provenance = Object.fromEntries(Object.entries(meta || {}).filter(([key]) => ["provider", "requestedModel", "resolvedModel", "providerLatencyMs", "usage", "finishReason", "providerRequestId", "providerRequestIds", "providerCallCount", "contractVersion"].includes(key)));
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
  Object.assign(safe, safeFailureDiagnostics(error));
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

module.exports = { ANNOTATION_POLICY, MODEL_ENTRY_KEYS, analyzeVisualAnnotation, assertApplicableFields, exampleValueForField, publicFieldPrompt, sanitizeProvenance, sanitizeRequestError, validateModelPayload, validateModelValues };
