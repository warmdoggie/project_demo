const { getOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");

const STATES = new Set(["observed", "not_applicable", "not_observable", "unknown"]);
const CONTEXT_ACTIVATION_TAGS = {
  hasCopy: "has_copy",
  hasPerson: "has_person",
  hasProps: "has_props",
  isSuite: "is_suite",
  isComparison: "is_comparison",
  isSkuSeries: "is_sku_series"
};

function matchesList(values, candidate) {
  return values.includes("*") || values.includes(candidate);
}

function activeTags(context) {
  return new Set(Object.entries(CONTEXT_ACTIVATION_TAGS).filter(([key]) => context[key] === true).map(([, tag]) => tag));
}

function selectApplicableFields(context) {
  const tags = activeTags(context);
  return getOntologyCatalog().fields.filter((field) => (
    matchesList(field.applicableCategories, context.category)
    && matchesList(field.applicableSlots, context.slotId)
    && field.activationTags.every((tag) => tags.has(tag))
    && !field.notApplicableTags.some((tag) => tags.has(tag))
  ));
}

function validateAnnotationRecord(record, context) {
  const catalog = getOntologyCatalog();
  if (typeof record.sampleId !== "string" || record.sampleId.trim().length === 0) {
    throw createHttpError(400, "VISUAL_ANNOTATION_SAMPLE_ID_INVALID", "Sample ID must be a non-empty string");
  }
  if (record.ontologyVersion !== catalog.version) {
    throw createHttpError(400, "VISUAL_ANNOTATION_ONTOLOGY_VERSION_INVALID", "Annotation ontology version does not match catalog", { expected: catalog.version, actual: record.ontologyVersion });
  }
  const applicable = selectApplicableFields(context);
  const expected = new Set(applicable.map((field) => field.fieldId));
  const values = Array.isArray(record.values) ? record.values : [];
  const actual = new Set(values.map((entry) => entry.fieldId));
  if (values.length !== actual.size || expected.size !== actual.size || [...expected].some((fieldId) => !actual.has(fieldId))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_FIELD_SET_INVALID", "Annotation fields do not match applicability", { expected: [...expected], actual: [...actual] });
  }
  const normalized = values.map((entry) => {
    if (!STATES.has(entry.state)) throw createHttpError(400, "VISUAL_ANNOTATION_STATE_INVALID", "Unknown annotation state", { fieldId: entry.fieldId });
    if (entry.state === "observed" && entry.value == null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_REQUIRED", "Observed fields require a value", { fieldId: entry.fieldId });
    if (entry.state !== "observed" && entry.value != null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_FORBIDDEN", "Missing-value states cannot carry a value", { fieldId: entry.fieldId });
    const confidence = entry.confidence;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw createHttpError(400, "VISUAL_ANNOTATION_CONFIDENCE_INVALID", "Confidence must be 0-1", { fieldId: entry.fieldId });
    if (!Array.isArray(entry.evidenceRegions)) throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Evidence regions must be an array", { fieldId: entry.fieldId });
    if (entry.note !== undefined && typeof entry.note !== "string") throw createHttpError(400, "VISUAL_ANNOTATION_NOTE_INVALID", "Note must be a string", { fieldId: entry.fieldId });
    return { fieldId: entry.fieldId, state: entry.state, value: entry.value, confidence, evidenceRegions: entry.evidenceRegions, note: entry.note === undefined ? "" : entry.note };
  });
  return { sampleId: record.sampleId, ontologyVersion: String(record.ontologyVersion), values: normalized };
}

module.exports = { selectApplicableFields, validateAnnotationRecord };
