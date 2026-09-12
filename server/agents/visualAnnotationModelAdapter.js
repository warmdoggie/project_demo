const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields, validateAnnotationRecord, validateAnnotationValuesForFields } = require("../visualOntology/annotationSchema");
const { requestStructuredVision } = require("./openaiCompatibleVisionContract");
const { isDeepStrictEqual } = require("node:util");

// The output contract demonstrates one entry per applicable field, so the example's VALUES are what
// the model mirrors. An all-`unknown` example teaches the model to answer nothing: measured against a
// real image it returned 66/66 unknown, even though the same image produced rich observations on the
// direct-analysis path. The example therefore demonstrates the `observed` branch together with a real
// normalized evidence rectangle, and uses self-describing placeholders that must not be copied.
const EXAMPLE_VALUE_PLACEHOLDER = "<按本字段 allowedValues 或 dataType 给出真实取值>";
const EXAMPLE_NOTE_PLACEHOLDER = "<一句话中文依据>";
const EXAMPLE_MISSING_NOTE_PLACEHOLDER = "<为什么这张图答不了这个字段>";

const ANNOTATION_POLICY = [
  "Return only visual annotation JSON for the supplied image.",
  "Answer every fieldId listed in task.fields, in the same order, with exactly one value entry per field and no omissions.",
  "The JSON example is deliberately short: it contains only two entries to demonstrate the observed and the missing-value branches. It does not enumerate your answer; derive the entry list from task.fields.",
  "Prefer state \"observed\": every field the image actually lets you judge must be observed, including composition, camera, lighting, color, background, material, style and technical-quality fields.",
  "Use \"unknown\", \"not_observable\" or \"not_applicable\" only when the image genuinely cannot answer that field, never to avoid committing to an answer.",
  "For enum fields the value must be exactly one of that field's allowedValues.",
  "For every other dataType follow the field's valueShape literally: a number field takes a JSON number (not a string), an array field takes a JSON array of strings, a string field takes free text.",
  "The value and note in the JSON example are placeholders: never copy them, always derive the real value from the image.",
  "Cite at least one normalized evidenceRegions rectangle for observed fields that require visual observation; coordinates are 0-1 fractions of the image.",
  "Set confidence to the honest certainty: 0.9 or above when the image is unambiguous, 0.7-0.9 when inferred, below 0.5 when guessing.",
  "Use only the supplied public ontology fields and do not invent product facts."
].join(" ");
const EXAMPLE_EVIDENCE_REGION = Object.freeze({ x: 0.08, y: 0.08, width: 0.4, height: 0.4 });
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
  return {
    fieldId: field.fieldId,
    state: "observed",
    value: EXAMPLE_VALUE_PLACEHOLDER,
    confidence: 0.9,
    evidenceRegions: [{ ...EXAMPLE_EVIDENCE_REGION }],
    note: EXAMPLE_NOTE_PLACEHOLDER
  };
}

function exampleMissingValueForField(field) {
  return {
    fieldId: field.fieldId,
    state: "not_applicable",
    value: null,
    confidence: 0,
    evidenceRegions: [],
    note: EXAMPLE_MISSING_NOTE_PLACEHOLDER
  };
}

// Every other contract in this codebase demonstrates its shape with a single entry and lets the task
// payload drive the real count. An annotation example built from all 66 applicable fields deviated
// from that and caused two measured failures: the model mirrored the demonstrated `unknown` state,
// and the pipeline paid for 66 repeated example entries on every request.
function buildContractExample(applicableFields = []) {
  const first = applicableFields[0];
  const second = applicableFields[1] || applicableFields[0];
  if (!first) return { values: [] };
  return { values: [exampleValueForField(first), exampleMissingValueForField(second)] };
}

// `allowedValues` is overloaded in the ontology: for enum fields it holds the legal values, but for
// number/array fields it holds range and cardinality constraints such as "0_to_1" or
// "positive_integer". Passing it through verbatim taught the model to emit those tokens as values,
// which the same ontology then rejected with VISUAL_ANNOTATION_VALUE_TYPE_INVALID. Non-enum fields
// therefore advertise an explicit value shape instead of a value list.
function valueShapeForField(field) {
  if (field.dataType === "number") {
    if (field.allowedValues.includes("0_to_1")) return "JSON number between 0 and 1";
    if (field.allowedValues.includes("positive_integer")) return "JSON integer greater than 0";
    if (field.allowedValues.includes("nonnegative_integer")) return "JSON integer greater than or equal to 0";
    return "JSON number";
  }
  if (field.dataType === "array") {
    return field.allowedValues.length > 1
      ? `JSON array of one or more strings, each taken from: ${field.allowedValues.join(", ")}`
      : "JSON array of one or more strings";
  }
  return "free-form string";
}

function publicFieldPrompt(field) {
  const base = {
    fieldId: field.fieldId,
    nameZh: field.nameZh,
    definition: field.definition,
    evidenceType: field.evidenceType,
    errorSeverity: field.errorSeverity,
    dataType: field.dataType
  };
  return field.dataType === "enum"
    ? { ...base, allowedValues: field.allowedValues }
    : { ...base, valueShape: valueShapeForField(field) };
}

function validateModelValues(values, { sampleId, context, ontologyVersion = VISUAL_ONTOLOGY_VERSION }) {
  assertModelEntryKeys(values);
  const record = validateAnnotationRecord({ sampleId, ontologyVersion, values }, context);
  const sourceByField = new Map(values.map((entry) => [entry.fieldId, entry]));
  const sourceInCanonicalOrder = record.values.map((entry) => sourceByField.get(entry.fieldId));
  if (!isDeepStrictEqual(record.values, sourceInCanonicalOrder)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_MODEL_NORMALIZATION_ANOMALY", "Visual annotation model values must already be canonical");
  }
  return record;
}

function validateModelPayload(payload, input) {
  return validateModelValues(assertValuesEnvelope(payload), { sampleId: input.sampleId, context: input.context });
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

// One request cannot carry every applicable field. Measured on a 1600x1600 product image at
// `category=face, slotId=hero` (66 applicable fields): a single 66-entry request either truncated
// (`finishReason="length"`), hit the 120s deadline, or died mid-transport, while 22-entry requests
// returned 22/22 valid entries every time. The adapter therefore splits the field list itself, so
// callers keep passing the full applicable set and still receive one complete, fully validated record.
const ANNOTATION_FIELDS_PER_BATCH = 22;

function chunkFields(fields, size) {
  const chunkSize = Number.isInteger(size) && size >= 1 ? size : ANNOTATION_FIELDS_PER_BATCH;
  const batches = [];
  for (let index = 0; index < fields.length; index += chunkSize) batches.push(fields.slice(index, index + chunkSize));
  return batches;
}

function assertModelEntryKeys(values) {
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
}

function assertValuesEnvelope(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 1 || !Object.prototype.hasOwnProperty.call(payload, "values")) {
    throw createHttpError(400, "VALIDATION_ERROR", "Visual annotation response must contain exactly values");
  }
  return payload.values;
}

function validateBatchModelPayload(payload, fields) {
  const values = assertValuesEnvelope(payload);
  // The six-key rule has to be enforced per batch too, otherwise a batch could drop or smuggle a key
  // and only the merged record would notice — after a full round of provider calls had been paid for.
  assertModelEntryKeys(values);
  return { values: validateAnnotationValuesForFields(values, fields) };
}

function mergeBatchMeta(metadatas) {
  const [first = {}] = metadatas;
  const sum = (pick) => metadatas.reduce((total, meta) => total + (Number(pick(meta)) || 0), 0);
  const usageKeys = ["promptTokens", "completionTokens", "totalTokens"];
  return {
    provider: first.provider,
    requestedModel: first.requestedModel,
    resolvedModel: first.resolvedModel,
    providerLatencyMs: sum((meta) => meta?.providerLatencyMs),
    providerCallCount: sum((meta) => meta?.providerCallCount),
    contractVersion: first.contractVersion,
    usage: {
      available: metadatas.some((meta) => meta?.usage?.available),
      ...Object.fromEntries(usageKeys.map((key) => [key, sum((meta) => meta?.usage?.[key])]))
    },
    attempts: metadatas.flatMap((meta) => (Array.isArray(meta?.attempts) ? meta.attempts : []))
  };
}

async function analyzeVisualAnnotation(input, options = {}) {
  const config = options.config || assertPromptRoleReady("visual_analyzer");
  const request = options.requestStructuredVision || requestStructuredVision;
  const applicableFields = assertApplicableFields(input);
  const batches = chunkFields(applicableFields, options.fieldsPerBatch);
  const metadatas = [];
  const values = [];
  try {
    for (const batch of batches) {
      const result = await request({
        assets: [input.asset],
        config,
        contractName: "visual_annotation_v2",
        contractExample: buildContractExample(batch),
        policy: ANNOTATION_POLICY,
        task: { kind: "visual_annotation", sampleId: input.sampleId, context: input.context, fields: batch.map(publicFieldPrompt) },
        validate: (payload) => validateBatchModelPayload(payload, batch)
      });
      values.push(...result.data.values);
      metadatas.push(result.meta);
    }
  } catch (error) {
    throw sanitizeRequestError(error);
  }
  // The merged batches go through the same whole-record validation the single-call path used, so the
  // ontology rules are still enforced exactly once against the complete applicable field set.
  const record = validateModelValues(values, { sampleId: input.sampleId, context: input.context });
  return {
    values: record.values,
    repaired: metadatas.some((meta) => Array.isArray(meta?.attempts) && meta.attempts.length > 1),
    batchCount: batches.length,
    provenance: sanitizeProvenance(mergeBatchMeta(metadatas))
  };
}

module.exports = {
  ANNOTATION_FIELDS_PER_BATCH,
  ANNOTATION_POLICY,
  EXAMPLE_EVIDENCE_REGION,
  EXAMPLE_MISSING_NOTE_PLACEHOLDER,
  EXAMPLE_NOTE_PLACEHOLDER,
  EXAMPLE_VALUE_PLACEHOLDER,
  MODEL_ENTRY_KEYS,
  analyzeVisualAnnotation,
  assertApplicableFields,
  assertModelEntryKeys,
  buildContractExample,
  chunkFields,
  exampleMissingValueForField,
  exampleValueForField,
  mergeBatchMeta,
  publicFieldPrompt,
  sanitizeProvenance,
  sanitizeRequestError,
  validateBatchModelPayload,
  validateModelPayload,
  validateModelValues,
  valueShapeForField
};
