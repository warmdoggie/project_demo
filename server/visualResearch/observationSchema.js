const { validateAnnotationRecord, selectApplicableFields } = require("../visualOntology/annotationSchema");
const { createHttpError } = require("../utils/errors");
const { deepFreeze } = require("../visualOntology/artifactSchema");

const OBSERVATION_SCHEMA_VERSION = "visual-research-observation-v1";
const ROOT_KEYS = ["schemaVersion", "sampleId", "ontologyVersion", "openDescription", "values", "anomalies", "modelMeta"];
const ANOMALY_KEYS = ["code", "fieldId", "note"];
const USAGE_KEYS = ["available", "promptTokens", "completionTokens", "totalTokens"];
const ATTEMPT_KEYS = ["repairAttempt", "providerRequestId", "providerLatencyMs"];
const FORBIDDEN_META_KEY = /apiKey|authorization|rawResponse|privateUrl|session/i;
const RESTRICTED_TEXT = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\b[A-Za-z]:[\\/]|(?:^|\s)\/[\w.-]+)|\b(causes?|drives?|increases?|improves?|boosts?|raises?|makes?|helps?|encourages?|persuades?)\b.{0,60}\b(conversion|ctr|click(?:-| )?through|gmv|sales|revenue|performance|buy|purchase|convert|click)\b|\b(conversion|ctr|click(?:-| )?through|gmv|sales|revenue|performance|buy|purchase|convert|click)\b.{0,60}\b(increases?|improves?|boosts?|raises?)\b|\bwill\s+sell\s+(?:better|more)\b/i;

function hasExactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function invalid(message, details) {
  return createHttpError(400, "VISUAL_RESEARCH_OBSERVATION_INVALID", message, details);
}

function rejectSensitiveMetadata(value) {
  if (!value || typeof value !== "object") return;
  Object.entries(value).forEach(([key, child]) => {
    if (FORBIDDEN_META_KEY.test(key)) throw invalid("Model metadata contains restricted material");
    rejectSensitiveMetadata(child);
  });
}

function cloneUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage) || Object.keys(usage).some((key) => !USAGE_KEYS.includes(key))) {
    throw invalid("Model metadata usage must contain only safe token counts");
  }
  const tokenCount = (key) => usage[key] === undefined || usage[key] === null ? null : usage[key];
  const promptTokens = tokenCount("promptTokens");
  const completionTokens = tokenCount("completionTokens");
  const totalTokens = tokenCount("totalTokens");
  if (![promptTokens, completionTokens, totalTokens].every((value) => value === null || (Number.isInteger(value) && value >= 0))
    || (usage.available !== undefined && typeof usage.available !== "boolean")) {
    throw invalid("Model metadata usage must contain valid token counts");
  }
  return { available: usage.available === undefined ? [promptTokens, completionTokens, totalTokens].some((value) => value !== null) : usage.available, promptTokens, completionTokens, totalTokens };
}

function cloneAttempts(attempts) {
  if (attempts === undefined) return [];
  if (!Array.isArray(attempts) || attempts.length > 2) throw invalid("Model metadata attempts are invalid");
  return attempts.map((attempt) => {
    if (!attempt || typeof attempt !== "object" || Array.isArray(attempt)
      || Object.keys(attempt).some((key) => !ATTEMPT_KEYS.includes(key))
      || typeof attempt.repairAttempt !== "boolean"
      || !(attempt.providerRequestId === null || (typeof attempt.providerRequestId === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(attempt.providerRequestId.trim())))
      || !(attempt.providerLatencyMs === null || (Number.isFinite(attempt.providerLatencyMs) && attempt.providerLatencyMs >= 0))) {
      throw invalid("Model metadata attempts are invalid");
    }
    return {
      repairAttempt: attempt.repairAttempt,
      providerRequestId: attempt.providerRequestId === null ? null : attempt.providerRequestId.trim(),
      providerLatencyMs: attempt.providerLatencyMs
    };
  });
}

function hasRestrictedText(value) { return RESTRICTED_TEXT.test(value); }

function sanitizeVisualResearchModelMeta(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw invalid("Model metadata is required");
  rejectSensitiveMetadata(meta);
  if (![meta.provider, meta.requestedModel, meta.resolvedModel].every((value) => typeof value === "string" && value.trim())
    || !Number.isFinite(meta.latencyMs) || meta.latencyMs < 0 || (meta.repaired !== undefined && typeof meta.repaired !== "boolean")) {
    throw invalid("Model metadata is invalid");
  }
  return deepFreeze({
    provider: meta.provider.trim(),
    requestedModel: meta.requestedModel.trim(),
    resolvedModel: meta.resolvedModel.trim(),
    latencyMs: meta.latencyMs,
    usage: cloneUsage(meta.usage),
    repaired: meta.repaired === true,
    attempts: cloneAttempts(meta.attempts)
  });
}

function validateAnomalies(anomalies, fieldIds) {
  if (!Array.isArray(anomalies)) throw invalid("Anomalies must be an array");
  return anomalies.map((anomaly) => {
    if (!hasExactKeys(anomaly, ANOMALY_KEYS) || typeof anomaly.code !== "string" || !anomaly.code.trim()
      || !(anomaly.fieldId === null || (typeof anomaly.fieldId === "string" && fieldIds.has(anomaly.fieldId)))
      || typeof anomaly.note !== "string" || !anomaly.note.trim() || hasRestrictedText(anomaly.note)) {
      throw invalid("Anomalies must contain a code, applicable field ID or null, and non-causal note");
    }
    return { code: anomaly.code.trim(), fieldId: anomaly.fieldId, note: anomaly.note.trim() };
  });
}

function validateVisualResearchObservation(input, { sampleId, context, modelMeta } = {}) {
  if (!hasExactKeys(input, ROOT_KEYS) || input.schemaVersion !== OBSERVATION_SCHEMA_VERSION
    || typeof input.openDescription !== "string" || !input.openDescription.trim() || hasRestrictedText(input.openDescription)) {
    throw invalid("Observation root contract is invalid");
  }
  if (typeof sampleId !== "string" || !sampleId.trim() || input.sampleId !== sampleId) {
    throw invalid("Observation sample ID does not match its context");
  }
  const annotation = validateAnnotationRecord({ sampleId: input.sampleId, ontologyVersion: input.ontologyVersion, values: input.values }, context);
  const applicableFieldIds = new Set(selectApplicableFields(context).map((field) => field.fieldId));
  const anomalies = validateAnomalies(input.anomalies, applicableFieldIds);
  const inputModelMeta = sanitizeVisualResearchModelMeta(input.modelMeta);
  const sanitizedMeta = modelMeta === undefined ? inputModelMeta : sanitizeVisualResearchModelMeta(modelMeta);
  return deepFreeze({
    schemaVersion: OBSERVATION_SCHEMA_VERSION,
    sampleId: annotation.sampleId,
    ontologyVersion: annotation.ontologyVersion,
    openDescription: input.openDescription.trim(),
    values: annotation.values,
    anomalies,
    modelMeta: sanitizedMeta
  });
}

module.exports = { OBSERVATION_SCHEMA_VERSION, sanitizeVisualResearchModelMeta, validateVisualResearchObservation };
