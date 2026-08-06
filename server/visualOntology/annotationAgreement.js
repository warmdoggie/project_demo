const { isDeepStrictEqual } = require("node:util");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { validateAnnotationBatchArtifact } = require("./annotationSchema");
const { deepFreeze } = require("./artifactSchema");

const RATIO_TOLERANCE = 0.05;
const STATES = new Set(["observed", "not_applicable", "not_observable", "unknown"]);
const DATA_TYPES = new Set(["enum", "string", "array", "number"]);
const REASONS = new Set(["state_mismatch", "value_mismatch", "numeric_tolerance_exceeded", "numeric_value_not_finite"]);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function indexValues(values) {
  if (!Array.isArray(values)) fail("VISUAL_ANNOTATION_AGREEMENT_VALUES_INVALID", "Annotation values must be an array");
  const indexed = new Map();
  values.forEach((entry) => {
    if (!isPlainObject(entry) || !Object.hasOwn(entry, "fieldId") || !isNonEmptyString(entry.fieldId)) fail("VISUAL_ANNOTATION_AGREEMENT_VALUES_INVALID", "Annotation values must contain a non-empty fieldId");
    if (!Object.hasOwn(entry, "state") || !STATES.has(entry.state)) fail("VISUAL_ANNOTATION_AGREEMENT_STATE_INVALID", "Annotation value state is invalid");
    if (entry.state === "observed" && (!Object.hasOwn(entry, "value") || entry.value === null)) fail("VISUAL_ANNOTATION_AGREEMENT_VALUE_REQUIRED", "Observed annotation values must be non-null");
    if (entry.state !== "observed" && entry.value !== null) fail("VISUAL_ANNOTATION_AGREEMENT_VALUE_FORBIDDEN", "Missing-state annotation values must be null");
    if (indexed.has(entry.fieldId)) fail("VISUAL_ANNOTATION_AGREEMENT_FIELD_SET_INVALID", "Annotation field IDs must be unique");
    indexed.set(entry.fieldId, entry);
  });
  return indexed;
}

function validatePair(record, side) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    fail("VISUAL_ANNOTATION_AGREEMENT_PAIR_INVALID", `${side} annotation must be an object`);
  }
  if (!isNonEmptyString(record.sampleId)) {
    fail("VISUAL_ANNOTATION_AGREEMENT_SAMPLE_ID_INVALID", `${side} annotation sampleId must be a non-empty string`);
  }
  return indexValues(record.values);
}

function requiresAdjudication(field) {
  return field.constraintStrength === "hard"
    || field.errorSeverity === "hard"
    || field.errorSeverity === "critical"
    || field.fidelity === true
    || /fidelity/i.test(String(field.evaluationMethod));
}

function compareAnnotationPair(left, right, catalog = getOntologyCatalog()) {
  const leftById = validatePair(left, "Left");
  const rightById = validatePair(right, "Right");
  if (left.sampleId !== right.sampleId) fail("VISUAL_ANNOTATION_AGREEMENT_SAMPLE_MISMATCH", "Annotation pair must reference one sample");
  if (leftById.size !== rightById.size || [...leftById].some(([fieldId]) => !rightById.has(fieldId))) {
    fail("VISUAL_ANNOTATION_AGREEMENT_FIELD_SET_INVALID", "Annotation pairs must contain the same field IDs");
  }
  if (!isPlainObject(catalog) || !Array.isArray(catalog.fields)) fail("VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID", "Ontology catalog must contain fields");
  const fieldsById = new Map();
  catalog.fields.forEach((field) => {
    if (!isPlainObject(field) || !isNonEmptyString(field.fieldId) || !DATA_TYPES.has(field.dataType) || fieldsById.has(field.fieldId)) {
      fail("VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID", "Ontology catalog fields must have unique IDs and supported data types");
    }
    fieldsById.set(field.fieldId, field);
  });
  const comparisons = [...leftById.keys()].sort().map((fieldId) => {
    const field = fieldsById.get(fieldId);
    if (!field) fail("VISUAL_ANNOTATION_AGREEMENT_FIELD_UNKNOWN", `Ontology field is unknown: ${fieldId}`);
    const leftValue = leftById.get(fieldId);
    const rightValue = rightById.get(fieldId);
    const stateMatch = leftValue.state === rightValue.state;
    const numeric = field.dataType === "number";
    const observedTogether = stateMatch && leftValue.state === "observed";
    const finiteNumbers = Number.isFinite(leftValue.value) && Number.isFinite(rightValue.value);
    const valueComparable = observedTogether && (!numeric || finiteNumbers);
    const valueMatch = !valueComparable ? null : (numeric
      ? Math.abs(leftValue.value - rightValue.value) - RATIO_TOLERANCE <= Number.EPSILON
      : isDeepStrictEqual(leftValue.value, rightValue.value));
    const reason = !stateMatch ? "state_mismatch"
      : numeric && observedTogether && !finiteNumbers ? "numeric_value_not_finite"
      : valueComparable && !valueMatch ? (numeric ? "numeric_tolerance_exceeded" : "value_mismatch")
      : null;
    return {
      fieldId,
      numeric,
      stateMatch,
      valueComparable,
      valueMatch,
      reason,
      leftState: leftValue.state,
      rightState: rightValue.state,
      requiresAdjudication: requiresAdjudication(field),
      left: { state: leftValue.state, value: leftValue.value, confidence: leftValue.confidence ?? null, evidenceRegions: leftValue.evidenceRegions || [], note: leftValue.note || "" },
      right: { state: rightValue.state, value: rightValue.value, confidence: rightValue.confidence ?? null, evidenceRegions: rightValue.evidenceRegions || [], note: rightValue.note || "" }
    };
  });
  return { sampleId: left.sampleId, comparisons };
}

function validateReport(report) {
  if (!isPlainObject(report) || !isNonEmptyString(report.sampleId) || !Array.isArray(report.comparisons)) {
    fail("VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID", "Agreement report must contain a sampleId and comparisons array");
  }
  const fieldIds = new Set();
  report.comparisons.forEach((comparison) => {
    if (!isPlainObject(comparison) || !isNonEmptyString(comparison.fieldId) || fieldIds.has(comparison.fieldId)
      || typeof comparison.numeric !== "boolean" || typeof comparison.stateMatch !== "boolean"
      || typeof comparison.valueComparable !== "boolean" || ![true, false, null].includes(comparison.valueMatch)
      || !REASONS.has(comparison.reason) && comparison.reason !== null
      || !STATES.has(comparison.leftState) || !STATES.has(comparison.rightState)
      || typeof comparison.requiresAdjudication !== "boolean") {
      fail("VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID", "Agreement report comparison is invalid");
    }
    fieldIds.add(comparison.fieldId);
    const observedTogether = comparison.stateMatch && comparison.leftState === "observed";
    if (comparison.stateMatch !== (comparison.leftState === comparison.rightState)
      || !comparison.stateMatch && (comparison.valueComparable || comparison.valueMatch !== null || comparison.reason !== "state_mismatch")
      || comparison.stateMatch && !observedTogether && (comparison.valueComparable || comparison.valueMatch !== null || comparison.reason !== null)
      || observedTogether && comparison.numeric && !comparison.valueComparable && (comparison.valueMatch !== null || comparison.reason !== "numeric_value_not_finite")
      || observedTogether && !comparison.numeric && !comparison.valueComparable
      || comparison.valueComparable && typeof comparison.valueMatch !== "boolean"
      || comparison.valueComparable && comparison.valueMatch && comparison.reason !== null
      || comparison.valueComparable && !comparison.valueMatch && comparison.reason !== (comparison.numeric ? "numeric_tolerance_exceeded" : "value_mismatch")) {
      fail("VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID", "Agreement report comparison invariants are invalid");
    }
  });
}

function ratio(matches, denominator) {
  return denominator === 0 ? 0 : matches / denominator;
}

function sortDisagreements(left, right) {
  return left.sampleId.localeCompare(right.sampleId)
    || left.fieldId.localeCompare(right.fieldId)
    || left.reason.localeCompare(right.reason);
}

function summarizeAgreement(reports) {
  if (!Array.isArray(reports)) fail("VISUAL_ANNOTATION_AGREEMENT_REPORTS_INVALID", "Agreement reports must be an array");
  reports.forEach(validateReport);
  const denominators = { categorical: 0, numeric: 0, state: 0 };
  const matches = { categorical: 0, numeric: 0, state: 0 };
  const fieldDisagreements = [];
  reports.forEach((report) => report.comparisons.forEach((comparison) => {
    denominators.state += 1;
    if (comparison.stateMatch) matches.state += 1;
    if (comparison.valueComparable) {
      const kind = comparison.numeric ? "numeric" : "categorical";
      denominators[kind] += 1;
      if (comparison.valueMatch) matches[kind] += 1;
    }
    if (comparison.reason) {
      fieldDisagreements.push({
        sampleId: report.sampleId,
        fieldId: comparison.fieldId,
        reason: comparison.reason,
        leftState: comparison.leftState,
        rightState: comparison.rightState,
        requiresAdjudication: comparison.requiresAdjudication,
        left: comparison.left,
        right: comparison.right
      });
    }
  }));
  fieldDisagreements.sort(sortDisagreements);
  const adjudicationQueue = fieldDisagreements.filter((item) => item.requiresAdjudication).map((item) => ({ ...item })).sort(sortDisagreements);
  return {
    categoricalAgreement: ratio(matches.categorical, denominators.categorical),
    numericToleranceAgreement: ratio(matches.numeric, denominators.numeric),
    stateAgreement: ratio(matches.state, denominators.state),
    denominators,
    fieldDisagreements,
    adjudicationQueue
  };
}

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  if (!ordered.length) return null;
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function assertSameSamplesAndContexts(leftRecords, rightRecords) {
  const leftById = new Map(leftRecords.map((record) => [record.sampleId, record]));
  const rightById = new Map(rightRecords.map((record) => [record.sampleId, record]));
  if (leftById.size !== rightById.size || [...leftById.keys()].some((sampleId) => !rightById.has(sampleId))) {
    fail("VISUAL_ANNOTATION_BATCH_SAMPLE_SET_INVALID", "Annotation batches must contain exactly paired sample sets");
  }
  const sampleIds = [...leftById.keys()].sort();
  sampleIds.forEach((sampleId) => {
    if (!isDeepStrictEqual(leftById.get(sampleId).context, rightById.get(sampleId).context)) {
      fail("VISUAL_ANNOTATION_CONTEXT_MISMATCH", "Paired annotations must use identical normalized contexts");
    }
  });
  return { leftById, rightById, sampleIds };
}

function compareAnnotationBatches(leftArtifact, rightArtifact, { authority, preparedManifestArtifact } = {}) {
  const left = validateAnnotationBatchArtifact(leftArtifact, preparedManifestArtifact, authority);
  const right = validateAnnotationBatchArtifact(rightArtifact, preparedManifestArtifact, authority);
  if (left.ontologyVersion !== right.ontologyVersion || left.mode !== right.mode) fail("VISUAL_ANNOTATION_BATCH_PAIR_INVALID", "Annotation batches must share ontology version and mode");
  if (left.annotatorId === right.annotatorId) fail("VISUAL_ANNOTATION_ANNOTATOR_DUPLICATE", "Independent annotators are required");
  const { leftById, rightById, sampleIds } = assertSameSamplesAndContexts(left.records, right.records);
  const reports = sampleIds.map((sampleId) => compareAnnotationPair(leftById.get(sampleId), rightById.get(sampleId)));
  const summary = summarizeAgreement(reports);
  const coverage = (records) => {
    const values = records.flatMap((record) => record.values);
    return values.length ? values.filter((entry) => entry.state === "observed").length / values.length : 0;
  };
  const durations = (records) => records.map((record) => (Date.parse(record.completedAt) - Date.parse(record.startedAt)) / 60000);
  return deepFreeze({
    reports,
    summary: {
      ...summary,
      sampleCoverage: reports.length / new Set([...leftById.keys(), ...rightById.keys()]).size,
      annotationCoverage: { left: coverage(left.records), right: coverage(right.records) },
      medianReviewMinutes: { left: median(durations(left.records)), right: median(durations(right.records)), combined: median([...durations(left.records), ...durations(right.records)]) }
    }
  });
}

module.exports = { RATIO_TOLERANCE, compareAnnotationBatches, compareAnnotationPair, summarizeAgreement };
