const { getOntologyCatalog } = require("./ontologyCatalog");
const { validateAnnotationValuesForFields } = require("./annotationSchema");
const { selectTemplateFields, SUITE_OWNED_FIELD_IDS } = require("./slotTemplatePolicy");

/**
 * Turn a set of annotated sample images for one slot into a slot template.
 *
 * This is the offline half of the picture: N designer images of the same slot are annotated into
 * ontology fields, and the fields that keep the *same* value across those images become the slot's
 * locked content while the fields that scatter become the axes a generator is free to vary.
 *
 * The statistics are blind by construction, so the field set is filtered first: only fields that
 * describe how a slot is composed and shot may ever be locked (`slotTemplatePolicy`). Brand, product,
 * palette and style values are the current suite's own input and are never locked, no matter how
 * consistent the samples happen to look.
 *
 * Emitted `stablePatterns` rules use the exact `{fieldId, operator, value}` contract the existing
 * pattern catalog and `constraintCompiler` already consume, so a template feeds generation through
 * the same path without a translation layer.
 */

const SLOT_TEMPLATE_VERSION = "slot-template-v1";

/** Below this many samples a share is not a statistic, it is an anecdote. */
const MIN_SAMPLES_FOR_STATS = 3;
/** Below this many samples the template is emitted but marked as provisional. */
const RECOMMENDED_SAMPLES = 8;
/** A field must be observable in this share of samples before it can be locked or called variable. */
const MIN_OBSERVED_COVERAGE = 0.6;
/** The most common enum value must win this share of the observed samples. */
const ENUM_MODE_SHARE_THRESHOLD = 0.75;
/** Allowed relative spread of a numeric value before it becomes a range instead of a locked value. */
const NUMBER_RELATIVE_SPREAD_THRESHOLD = 0.25;
/** An array element must appear in this share of observed samples to become a locked element. */
const ARRAY_ELEMENT_SHARE_THRESHOLD = 0.8;

const FORBIDDEN_ELEMENTS = Object.freeze(["competitor_identity", "unverified_claim", "incorrect_sku"]);
const OPERATORS = Object.freeze(["equals", "range", "includes", "excludes"]);
const CARD_KEYS = Object.freeze([
  "patternId", "categoryScope", "slotScope", "sampleRefs", "stablePatterns",
  "variationAxes", "forbiddenElements", "evidenceStrength", "knownBiases", "version"
]);

/** Templates come from a designer's own produced images, so these biases are always true. */
const DEFAULT_KNOWN_BIASES = Object.freeze(["own_brand_samples_only", "no_controlled_conversion_data"]);

function observedFor(records, fieldId) {
  const found = [];
  for (const record of records) {
    const entry = record?.values?.find((value) => value.fieldId === fieldId);
    if (entry && entry.state === "observed") found.push(entry.value);
  }
  return found;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function summarizeField(field, records) {
  const values = observedFor(records, field.fieldId);
  const summary = {
    fieldId: field.fieldId,
    nameZh: field.nameZh,
    dataType: field.dataType,
    sampleCount: records.length,
    observedCount: values.length,
    coverage: records.length ? round(values.length / records.length) : 0
  };
  if (field.dataType === "number") {
    const numbers = values.filter((value) => typeof value === "number" && Number.isFinite(value));
    if (numbers.length) {
      const minimum = Math.min(...numbers);
      const maximum = Math.max(...numbers);
      summary.minimum = minimum;
      summary.maximum = maximum;
      summary.relativeSpread = maximum === minimum
        ? 0
        : round((maximum - minimum) / (Math.abs(maximum) || 1));
    }
    return summary;
  }
  if (field.dataType === "array") {
    const counts = new Map();
    values.forEach((list) => new Set(Array.isArray(list) ? list : []).forEach((item) => counts.set(item, (counts.get(item) || 0) + 1)));
    const share = values.length || 1;
    summary.commonElements = [...counts.entries()]
      .filter(([, count]) => count / share >= ARRAY_ELEMENT_SHARE_THRESHOLD)
      .map(([item]) => item)
      .sort();
    return summary;
  }
  const counts = new Map();
  values.forEach((value) => counts.set(String(value), (counts.get(String(value)) || 0) + 1));
  const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  if (ranked.length) {
    summary.mode = ranked[0][0];
    summary.modeShare = round(ranked[0][1] / values.length);
  }
  return summary;
}

function decideField(field, summary) {
  if (summary.observedCount === 0) return { decision: "unobserved", reason: "no_observed_samples" };
  if (summary.coverage < MIN_OBSERVED_COVERAGE) return { decision: "unobserved", reason: "coverage_below_threshold" };
  if (field.dataType === "enum") {
    return summary.modeShare >= ENUM_MODE_SHARE_THRESHOLD
      ? { decision: "locked", operator: "equals", value: summary.mode }
      : { decision: "variation", reason: "enum_values_scatter" };
  }
  if (field.dataType === "number") {
    if (summary.minimum === summary.maximum) return { decision: "locked", operator: "equals", value: summary.minimum };
    if (summary.relativeSpread <= NUMBER_RELATIVE_SPREAD_THRESHOLD) {
      return { decision: "locked", operator: "range", value: [summary.minimum, summary.maximum] };
    }
    return { decision: "variation", reason: "numeric_values_scatter" };
  }
  if (field.dataType === "array") {
    return summary.commonElements.length
      ? { decision: "locked", operator: "includes", value: summary.commonElements }
      : { decision: "variation", reason: "array_elements_scatter" };
  }
  return { decision: "variation", reason: "free_text_cannot_be_locked" };
}

function ruleViolation(rule, fieldIds) {
  if (!fieldIds.has(rule.fieldId)) return "unknown_field";
  if (!OPERATORS.includes(rule.operator)) return "unknown_operator";
  if (rule.operator === "equals" && (typeof rule.value === "string" ? !rule.value.trim() : !Number.isFinite(rule.value) && typeof rule.value !== "boolean")) return "equals_requires_scalar";
  if (rule.operator === "range" && (!Array.isArray(rule.value) || rule.value.length !== 2 || !rule.value.every((value) => Number.isFinite(value)) || rule.value[0] >= rule.value[1])) return "range_requires_ascending_pair";
  if ((rule.operator === "includes" || rule.operator === "excludes") && (!Array.isArray(rule.value) || !rule.value.length)) return "set_operator_requires_non_empty_array";
  return null;
}

function assertRules(patterns, fieldIds) {
  patterns.forEach((rule) => {
    const violation = ruleViolation(rule, fieldIds);
    if (violation) {
      throw Object.assign(new Error(`Slot template rule is invalid: ${violation}`), { code: "SLOT_TEMPLATE_RULE_INVALID", fieldId: rule.fieldId });
    }
  });
}

function probeEntry(fieldId, value) {
  return { fieldId, state: "observed", value, confidence: 0.9, evidenceRegions: [], note: "" };
}

/**
 * A locked value must be legal for its ontology field, otherwise the template would push a generator
 * toward a value the ontology forbids. The check reuses the ontology's own per-field value rules
 * instead of restating them, so the two can never drift apart.
 */
function assertLockedValuesLegal(locked, fieldById) {
  locked.forEach((entry) => {
    const field = fieldById.get(entry.fieldId);
    const probes = entry.operator === "range"
      ? entry.value.map((bound) => probeEntry(entry.fieldId, bound))
      : [probeEntry(entry.fieldId, entry.value)];
    probes.forEach((probe) => {
      try {
        validateAnnotationValuesForFields([probe], [field]);
      } catch (error) {
        throw Object.assign(new Error(`Slot template locked an illegal value for ${entry.fieldId}: ${JSON.stringify(entry.value)}`), {
          code: "SLOT_TEMPLATE_ILLEGAL_LOCKED_VALUE",
          fieldId: entry.fieldId
        });
      }
    });
  });
}

/**
 * @param {object} input
 * @param {object} input.context    applicability context, e.g. { category, slotId, hasCopy, ... }
 * @param {Array}  input.records    validated annotation records for samples of this slot
 * @param {string} [input.evidenceStrength]
 * @param {string} [input.patternId]
 * @param {string[]} [input.knownBiases]
 */
function extractSlotTemplate(input = {}) {
  const context = input.context;
  if (!context || typeof context !== "object") {
    throw Object.assign(new Error("Slot template extraction requires an applicability context"), { code: "SLOT_TEMPLATE_CONTEXT_REQUIRED" });
  }
  const records = Array.isArray(input.records) ? input.records : [];
  if (records.length < MIN_SAMPLES_FOR_STATS) {
    throw Object.assign(new Error(`Slot template extraction needs at least ${MIN_SAMPLES_FOR_STATS} samples, got ${records.length}`), {
      code: "SLOT_TEMPLATE_SAMPLE_TOO_SMALL",
      sampleCount: records.length
    });
  }
  const ontology = getOntologyCatalog();
  const fieldById = new Map(ontology.fields.map((field) => [field.fieldId, field]));
  const fieldIds = new Set(ontology.fields.map((field) => field.fieldId));
  const templateFields = selectTemplateFields(context);
  if (!templateFields.length) {
    throw Object.assign(new Error("No template-eligible fields apply to this context"), { code: "SLOT_TEMPLATE_NO_FIELDS" });
  }

  const stats = templateFields.map((field) => {
    const summary = summarizeField(field, records);
    return { ...summary, ...decideField(field, summary) };
  });
  const locked = stats.filter((entry) => entry.decision === "locked");
  const variationAxes = stats.filter((entry) => entry.decision === "variation").map((entry) => entry.fieldId);
  const unobserved = stats.filter((entry) => entry.decision === "unobserved").map((entry) => entry.fieldId);
  const stablePatterns = locked.map((entry) => ({ fieldId: entry.fieldId, operator: entry.operator, value: entry.value }));
  if (!stablePatterns.length) {
    throw Object.assign(new Error("No field stayed consistent enough to lock; the samples share no slot pattern"), { code: "SLOT_TEMPLATE_EMPTY" });
  }
  assertRules(stablePatterns, fieldIds);
  assertLockedValuesLegal(locked, fieldById);

  const slotId = String(context.slotId || "");
  const card = {
    patternId: input.patternId || `cosmetics.${slotId}.designer_extracted.v1`,
    categoryScope: [String(context.category || "*")],
    slotScope: [slotId],
    sampleRefs: records.map((record, index) => String(record?.sampleId || `sample_${index + 1}`)),
    stablePatterns,
    // A field that carries no signal at all is neither locked nor an axis; it is simply unmeasured.
    variationAxes: [...variationAxes].sort(),
    forbiddenElements: [...FORBIDDEN_ELEMENTS],
    evidenceStrength: input.evidenceStrength || "own_product",
    knownBiases: Array.isArray(input.knownBiases) && input.knownBiases.length ? [...input.knownBiases] : [...DEFAULT_KNOWN_BIASES],
    version: SLOT_TEMPLATE_VERSION
  };
  const kept = new Set([...stablePatterns.map((rule) => rule.fieldId), ...variationAxes]);
  const warnings = [];
  if (records.length < RECOMMENDED_SAMPLES) {
    warnings.push({ code: "SLOT_TEMPLATE_PROVISIONAL_SAMPLE", message: `${records.length} samples is below the recommended ${RECOMMENDED_SAMPLES}; treat locked fields as provisional` });
  }
  stats.filter((entry) => entry.decision === "locked" && entry.coverage < 1).forEach((entry) => {
    warnings.push({ code: "SLOT_TEMPLATE_PARTIAL_COVERAGE", fieldId: entry.fieldId, message: `${entry.nameZh} was observable in only ${entry.observedCount}/${entry.sampleCount} samples` });
  });
  if (unobserved.length) {
    warnings.push({ code: "SLOT_TEMPLATE_UNMEASURED_FIELDS", fieldIds: unobserved, message: `${unobserved.length} template fields carried no usable observation and were left undecided` });
  }
  if (SUITE_OWNED_FIELD_IDS.some((fieldId) => kept.has(fieldId))) {
    throw Object.assign(new Error("Slot template leaked a suite-owned field"), { code: "SLOT_TEMPLATE_LEAKED_SUITE_FIELD" });
  }
  // fixedRatio is measured here rather than estimated: locked fields over fields that got a verdict.
  const decided = locked.length + variationAxes.length;
  return {
    card,
    stats,
    locked,
    variationAxes,
    unobserved,
    fixedRatio: decided ? round(locked.length / decided) : 0,
    warnings,
    // Which images the numbers came from. Without this a template is an anonymous claim, and a caller
    // cannot tell whether the samples were this product line at all — which is exactly how eighteen
    // "measured" values from four unrelated images ended up asserted inside every hero prompt as
    // "measured from the brand's own images".
    samples: records.map((record) => record.sampleId || record.fileName || "unknown"),
    keys: [...CARD_KEYS]
  };
}

module.exports = {
  ARRAY_ELEMENT_SHARE_THRESHOLD,
  CARD_KEYS,
  DEFAULT_KNOWN_BIASES,
  ENUM_MODE_SHARE_THRESHOLD,
  FORBIDDEN_ELEMENTS,
  MIN_OBSERVED_COVERAGE,
  MIN_SAMPLES_FOR_STATS,
  NUMBER_RELATIVE_SPREAD_THRESHOLD,
  RECOMMENDED_SAMPLES,
  SLOT_TEMPLATE_VERSION,
  decideField,
  extractSlotTemplate,
  ruleViolation,
  summarizeField
};
