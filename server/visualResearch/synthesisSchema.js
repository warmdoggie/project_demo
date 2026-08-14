const { createHttpError } = require("../utils/errors");

const SYNTHESIS_SCHEMA_VERSION = "visual-research-synthesis-v1";
const SECTIONS = new Set([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules",
  "negativeConstraints", "evaluationRules", "manualReviewTriggers"
]);
const EVIDENCE_STRENGTHS = new Set(["curated_correlation", "verified_performance"]);
const PRIVATE_LOCATION = /(?:\b(?:https?|file):\/\/|\b[A-Za-z]:[\\/]|(?:^|\s)\/[\w.-]+)/i;
const RESTRICTED_CREDENTIAL_VALUE = /\bauthorization\s*:\s*bearer\b|\bbearer\s+[A-Za-z0-9._~+\/-]{4,}/i;
const UNSUPPORTED_CAUSALITY = /\b(?:causes?|drives?|increases?|improves?|boosts?|raises?|makes?)\b.{0,60}\b(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue|buy|purchase)\b|\bleads?\s+to\s+(?:(?:higher|increased|more)\s+)?(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue|purchases?)\b|\bwill\s+sell\s+(?:better|more)\b|\b(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue)\b.{0,60}\b(?:increases?|improves?|boosts?|raises?)\b|(?:这种|该|此)?(?:构图|布局|图像|图片|设计).{0,30}(?:会|将|能够|可以)?(?:提高|提升|增加|促进|带来).{0,20}(?:转化率|点击率|销量|销售额|成交率|营收|购买率)|(?:转化率|点击率|销量|销售额|成交率|营收|购买率).{0,30}(?:提高|提升|增加|改善|增长)/i;

function invalid(message) {
  throw createHttpError(400, "VISUAL_RESEARCH_SYNTHESIS_INVALID", message);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function plainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function allowedShape(value, allowed, required, label) {
  if (!plainObject(value)
    || Object.keys(value).some((key) => !allowed.includes(key))
    || required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    invalid(`${label} has an invalid shape`);
  }
}

function safeText(value, label) {
  const normalized = text(value);
  if (!normalized || UNSUPPORTED_CAUSALITY.test(normalized)) {
    invalid(`${label} is invalid or makes an unsupported causal claim`);
  }
  if (PRIVATE_LOCATION.test(normalized) || RESTRICTED_CREDENTIAL_VALUE.test(normalized)) {
    throw createHttpError(400, "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED", "Private provider or storage data is not allowed");
  }
  return normalized;
}

function validateVisualResearchText(value, label = "Visual research text") {
  return safeText(value, label);
}

function stringList(value, label, { nonEmpty = false } = {}) {
  if (!Array.isArray(value) || (nonEmpty && !value.length) || value.some((item) => !text(item))) {
    invalid(`${label} must be ${nonEmpty ? "a non-empty" : "a"} string array`);
  }
  const normalized = value.map((item) => safeText(item, label));
  if (new Set(normalized).size !== normalized.length) invalid(`${label} must not contain duplicates`);
  return normalized;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sampleIdFor(value) {
  return text(value?.sampleId) || text(value?.id);
}

function buildVisualResearchEvidenceIndex({ samples = [], observations = [], denominators } = {}) {
  if (!Array.isArray(samples) || !Array.isArray(observations)) invalid("Evidence inputs must be arrays");
  const metadataBySampleId = new Map(samples.map((sample) => [sampleIdFor(sample), sample]));
  const evidenceSamples = {};
  observations.forEach((observation) => {
    const sampleId = sampleIdFor(observation);
    if (!sampleId || !metadataBySampleId.has(sampleId) || evidenceSamples[sampleId] || !Array.isArray(observation?.values)) {
      invalid("Every observation must map once to known sample metadata");
    }
    const fields = observation.values.map((field) => ({ fieldId: text(field?.fieldId), state: text(field?.state) }));
    const fieldIds = fields.map(({ fieldId }) => fieldId);
    if (fieldIds.some((fieldId) => !fieldId) || new Set(fieldIds).size !== fieldIds.length) {
      invalid("Observation evidence field IDs are invalid");
    }
    evidenceSamples[sampleId] = { fields };
  });
  return { samples: evidenceSamples, ...(denominators === undefined ? {} : { denominators: clone(denominators) }) };
}

function normalizeEvidence(value, evidenceIndex, label) {
  if (!Array.isArray(value)) invalid(`${label} must be an evidence array`);
  return value.map((citation) => {
    allowedShape(citation, ["sampleId", "fieldIds"], ["sampleId", "fieldIds"], label);
    const sampleId = text(citation.sampleId);
    const fieldIds = stringList(citation.fieldIds, `${label} field IDs`, { nonEmpty: true });
    const knownFields = new Map((evidenceIndex?.samples?.[sampleId]?.fields || []).map((field) => [field.fieldId, field.state]));
    if (!knownFields.size || fieldIds.some((fieldId) => knownFields.get(fieldId) !== "observed")) {
      invalid(`${label} must cite ready observations and observed fields`);
    }
    return { sampleId, fieldIds };
  });
}

function normalizeDenominators(value, expected) {
  const keys = ["curated", "included", "ready", "failed", "excluded"];
  allowedShape(value, keys, keys, "Synthesis denominators");
  if (keys.some((key) => !Number.isInteger(value[key]) || value[key] < 0)
    || value.included !== value.ready + value.failed
    || value.curated !== value.included + value.excluded
    || (expected && keys.some((key) => value[key] !== expected[key]))) {
    invalid("Synthesis denominators do not match the evidence set");
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function validateVisualResearchSynthesis(input, evidenceIndex) {
  allowedShape(
    input,
    ["schemaVersion", "summary", "clusters", "outliers", "rules", "denominators"],
    ["schemaVersion", "summary", "clusters", "outliers", "rules", "denominators"],
    "Synthesis"
  );
  if (input.schemaVersion !== SYNTHESIS_SCHEMA_VERSION || !Array.isArray(input.rules)) {
    invalid("Synthesis version and rules are invalid");
  }

  const rules = input.rules.map((rule) => {
    allowedShape(rule, [
      "ruleId", "section", "statement", "appliesTo", "supportingEvidence", "contradictingEvidence",
      "confidence", "evidenceStrength", "businessEvidenceRef", "rationale"
    ], [
      "ruleId", "section", "statement", "appliesTo", "supportingEvidence",
      "contradictingEvidence", "confidence", "evidenceStrength", "rationale"
    ], "Synthesis rule");
    const normalized = {
      ruleId: safeText(rule.ruleId, "Rule ID"),
      statement: safeText(rule.statement, "Rule statement"),
      supportingEvidence: normalizeEvidence(rule.supportingEvidence, evidenceIndex, "Supporting evidence")
    };
    if (!normalized.supportingEvidence.length) invalid("Every rule requires supporting evidence");
    if (rule.section !== undefined) {
      if (!SECTIONS.has(rule.section)) invalid("Rule section is unsupported");
      normalized.section = rule.section;
    }
    if (rule.appliesTo !== undefined) {
      allowedShape(rule.appliesTo, ["categories", "slots"], ["categories", "slots"], "Rule applicability");
      normalized.appliesTo = {
        categories: stringList(rule.appliesTo.categories, "Rule categories", { nonEmpty: true }),
        slots: stringList(rule.appliesTo.slots, "Rule slots", { nonEmpty: true })
      };
    }
    if (rule.contradictingEvidence !== undefined) {
      normalized.contradictingEvidence = normalizeEvidence(rule.contradictingEvidence, evidenceIndex, "Contradicting evidence");
    }
    if (rule.confidence !== undefined) {
      if (!Number.isFinite(rule.confidence) || rule.confidence < 0 || rule.confidence > 1) invalid("Rule confidence is invalid");
      normalized.confidence = rule.confidence;
    }
    if (rule.evidenceStrength !== undefined) {
      if (!EVIDENCE_STRENGTHS.has(rule.evidenceStrength)) invalid("Rule evidence strength is unsupported");
      normalized.evidenceStrength = rule.evidenceStrength;
    }
    if (rule.businessEvidenceRef !== undefined) normalized.businessEvidenceRef = safeText(rule.businessEvidenceRef, "Business evidence reference");
    if (rule.evidenceStrength === "verified_performance" && !normalized.businessEvidenceRef) {
      invalid("Verified performance requires a business-evidence reference");
    }
    if (rule.rationale !== undefined) normalized.rationale = safeText(rule.rationale, "Rule rationale");
    return normalized;
  });
  if (new Set(rules.map((rule) => rule.ruleId)).size !== rules.length) invalid("Rule IDs must be unique");

  const normalized = {
    schemaVersion: SYNTHESIS_SCHEMA_VERSION,
    summary: safeText(input.summary, "Synthesis summary"),
    rules
  };
  if (input.clusters !== undefined) {
    if (!Array.isArray(input.clusters)) invalid("Clusters must be an array");
    normalized.clusters = input.clusters.map((cluster) => {
      allowedShape(cluster, ["id", "label", "sampleIds"], ["id", "label", "sampleIds"], "Synthesis cluster");
      const sampleIds = stringList(cluster.sampleIds, "Cluster sample IDs", { nonEmpty: true });
      if (sampleIds.some((sampleId) => !evidenceIndex?.samples?.[sampleId])) invalid("Cluster sample IDs are unknown");
      return { id: safeText(cluster.id, "Cluster ID"), label: safeText(cluster.label, "Cluster label"), sampleIds };
    });
  }
  if (input.outliers !== undefined) {
    if (!Array.isArray(input.outliers)) invalid("Outliers must be an array");
    normalized.outliers = input.outliers.map((outlier) => {
      allowedShape(outlier, ["sampleId", "note"], ["sampleId", "note"], "Synthesis outlier");
      const sampleId = text(outlier.sampleId);
      if (!evidenceIndex?.samples?.[sampleId]) invalid("Outlier sample ID is unknown");
      return { sampleId, note: safeText(outlier.note, "Outlier note") };
    });
  }
  if (input.denominators !== undefined) normalized.denominators = normalizeDenominators(input.denominators, evidenceIndex?.denominators);
  return normalized;
}

module.exports = {
  EVIDENCE_STRENGTHS,
  SECTIONS,
  SYNTHESIS_SCHEMA_VERSION,
  buildVisualResearchEvidenceIndex,
  validateVisualResearchText,
  validateVisualResearchSynthesis
};
