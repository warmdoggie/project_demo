const { isDeepStrictEqual } = require("node:util");
const { getOntologyCatalog } = require("./ontologyCatalog");

const RATIO_TOLERANCE = 0.05;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function indexValues(values) {
  if (!Array.isArray(values)) fail("VISUAL_ANNOTATION_AGREEMENT_VALUES_INVALID", "Annotation values must be an array");
  const indexed = new Map();
  values.forEach((entry) => {
    if (!entry || typeof entry !== "object" || !isNonEmptyString(entry.fieldId) || typeof entry.state !== "string") {
      fail("VISUAL_ANNOTATION_AGREEMENT_VALUES_INVALID", "Annotation values must contain fieldId and state");
    }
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
  if (!catalog || !Array.isArray(catalog.fields)) fail("VISUAL_ANNOTATION_AGREEMENT_CATALOG_INVALID", "Ontology catalog must contain fields");
  const fieldsById = new Map(catalog.fields.map((field) => [field.fieldId, field]));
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
      requiresAdjudication: requiresAdjudication(field)
    };
  });
  return { sampleId: left.sampleId, comparisons };
}

function validateReport(report) {
  if (!report || typeof report !== "object" || !isNonEmptyString(report.sampleId) || !Array.isArray(report.comparisons)) {
    fail("VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID", "Agreement report must contain a sampleId and comparisons array");
  }
  report.comparisons.forEach((comparison) => {
    if (!comparison || typeof comparison !== "object" || !isNonEmptyString(comparison.fieldId)
      || typeof comparison.numeric !== "boolean" || typeof comparison.stateMatch !== "boolean"
      || typeof comparison.valueComparable !== "boolean" || ![true, false, null].includes(comparison.valueMatch)
      || (comparison.reason !== null && typeof comparison.reason !== "string")
      || typeof comparison.requiresAdjudication !== "boolean") {
      fail("VISUAL_ANNOTATION_AGREEMENT_REPORT_INVALID", "Agreement report comparison is invalid");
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
        requiresAdjudication: comparison.requiresAdjudication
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

module.exports = { RATIO_TOLERANCE, compareAnnotationPair, summarizeAgreement };
