const source = require("../fixtures/visual-patterns-cosmetics-v0.1.json");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");
const { validatePreparedManifestArtifact } = require("./sampleManifest");
const { SHA256_PATTERN, contentDigest, freezeClone } = require("./artifactSchema");

const VISUAL_PATTERN_VERSION = "visual-patterns-cosmetics-v0.1";
const EVIDENCE_STRENGTHS = new Set(["verified_performance", "platform_signal", "curated_reference", "ordinary_competitor", "own_product", "generated_candidate"]);
const OPERATORS = new Set(["equals", "range", "includes", "excludes"]);
const CARD_KEYS = ["patternId", "categoryScope", "slotScope", "sampleRefs", "stablePatterns", "variationAxes", "forbiddenElements", "evidenceStrength", "knownBiases", "version"];
const OPTIONAL_CARD_KEYS = new Set(["businessEvidenceRef"]);
const PROVENANCE_KEYS = ["refId", "sourceDocument", "slideNumber", "evidenceKind"];
const REQUIRED_FORBIDDEN_ELEMENTS = ["competitor_identity", "unverified_claim", "incorrect_sku"];
const NO_PATTERN_CONTROL_VERSION = "no-pattern-control-v2";
const PATTERN_SELECTION_SCHEMA_VERSION = "signed-pattern-selection-v2";

function fail(code, message, details) {
  throw createHttpError(500, code, message, details);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function isScalar(value) {
  return (typeof value === "string" && value.trim().length > 0) || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
}

function hasExactKeys(value, requiredKeys, optionalKeys = new Set()) {
  const keys = Object.keys(value);
  return requiredKeys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && keys.every((key) => requiredKeys.includes(key) || optionalKeys.has(key));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function validateProvenanceManifest(manifest) {
  if (!isPlainObject(manifest) || !hasExactKeys(manifest, ["sourceRoot", "version", "provenanceRecords", "patterns"]) || !isNonEmptyString(manifest.sourceRoot) || manifest.version !== VISUAL_PATTERN_VERSION || !Array.isArray(manifest.patterns) || manifest.patterns.length !== 8 || !Array.isArray(manifest.provenanceRecords) || !manifest.provenanceRecords.length) {
    fail("VISUAL_PATTERN_CATALOG_INVALID", "Pattern catalog root is invalid");
  }
  const provenanceIds = new Set();
  manifest.provenanceRecords.forEach((record) => {
    if (!isPlainObject(record) || !hasExactKeys(record, PROVENANCE_KEYS) || !isNonEmptyString(record.refId) || !isNonEmptyString(record.sourceDocument) || !Number.isInteger(record.slideNumber) || record.slideNumber < 1 || !isNonEmptyString(record.evidenceKind) || provenanceIds.has(record.refId)) {
      fail("VISUAL_PATTERN_PROVENANCE_INVALID", "Pattern provenance records are invalid", { refId: record?.refId });
    }
    provenanceIds.add(record.refId);
  });
  const patternIds = new Set();
  manifest.patterns.forEach((pattern) => {
    if (!isPlainObject(pattern) || !isNonEmptyString(pattern.patternId) || patternIds.has(pattern.patternId)) fail("VISUAL_PATTERN_CATALOG_INVALID", "Pattern ids must be unique", { patternId: pattern?.patternId });
    patternIds.add(pattern.patternId);
  });
  return manifest;
}

function validateRule(rule, fieldIds, patternId) {
  if (!isPlainObject(rule) || !hasExactKeys(rule, ["fieldId", "operator", "value"]) || !fieldIds.has(rule.fieldId) || !OPERATORS.has(rule.operator)) {
    fail("VISUAL_PATTERN_RULE_INVALID", "Pattern rule is invalid", { patternId, rule });
  }
  if (rule.operator === "equals" && !isScalar(rule.value)) fail("VISUAL_PATTERN_RULE_INVALID", "Equals rules require a scalar value", { patternId, rule });
  if (rule.operator === "range" && (!Array.isArray(rule.value) || rule.value.length !== 2 || !rule.value.every((value) => typeof value === "number" && Number.isFinite(value)) || rule.value[0] >= rule.value[1])) fail("VISUAL_PATTERN_RULE_INVALID", "Range rules require two ascending finite numbers", { patternId, rule });
  if ((rule.operator === "includes" || rule.operator === "excludes") && (!Array.isArray(rule.value) || !rule.value.length || !rule.value.every(isScalar))) fail("VISUAL_PATTERN_RULE_INVALID", "Includes and excludes rules require non-empty scalar arrays", { patternId, rule });
}

function validatePatternCard(pattern, ontology = getOntologyCatalog(), manifest = source) {
  const normalizedManifest = validateProvenanceManifest(manifest);
  const fieldIds = new Set(ontology?.fields?.map((field) => field.fieldId));
  if (!fieldIds.size) fail("VISUAL_PATTERN_ONTOLOGY_INVALID", "Pattern validation requires an ontology catalog");
  if (!isPlainObject(pattern) || !hasExactKeys(pattern, CARD_KEYS, OPTIONAL_CARD_KEYS) || !isNonEmptyString(pattern.patternId) || !isStringArray(pattern.categoryScope) || !isStringArray(pattern.slotScope) || !isStringArray(pattern.sampleRefs) || !Array.isArray(pattern.stablePatterns) || !pattern.stablePatterns.length || !isStringArray(pattern.variationAxes) || !isStringArray(pattern.forbiddenElements) || !isStringArray(pattern.knownBiases) || !EVIDENCE_STRENGTHS.has(pattern.evidenceStrength) || pattern.version !== normalizedManifest.version) {
    fail("VISUAL_PATTERN_SCHEMA_INVALID", "Pattern card schema is invalid", { patternId: pattern?.patternId });
  }
  const provenance = new Map(normalizedManifest.provenanceRecords.map((record) => [record.refId, record]));
  if (pattern.sampleRefs.some((refId) => !provenance.has(refId))) fail("VISUAL_PATTERN_PROVENANCE_INVALID", "Pattern sample reference is unresolved", { patternId: pattern.patternId });
  if (pattern.variationAxes.some((fieldId) => !fieldIds.has(fieldId))) fail("VISUAL_PATTERN_RULE_INVALID", "Pattern variation axis is invalid", { patternId: pattern.patternId });
  if (REQUIRED_FORBIDDEN_ELEMENTS.some((element) => !pattern.forbiddenElements.includes(element))) fail("VISUAL_PATTERN_SCHEMA_INVALID", "Pattern forbidden elements are incomplete", { patternId: pattern.patternId });
  pattern.stablePatterns.forEach((rule) => validateRule(rule, fieldIds, pattern.patternId));
  if (pattern.evidenceStrength === "verified_performance") {
    if (!isNonEmptyString(pattern.businessEvidenceRef)) fail("VISUAL_PATTERN_BUSINESS_EVIDENCE_REQUIRED", "Verified performance requires business evidence", { patternId: pattern.patternId });
    const businessEvidence = provenance.get(pattern.businessEvidenceRef);
    if (!businessEvidence || businessEvidence.evidenceKind !== "business_evidence") fail("VISUAL_PATTERN_BUSINESS_EVIDENCE_REQUIRED", "Verified performance requires traceable business evidence", { patternId: pattern.patternId });
  } else if (Object.prototype.hasOwnProperty.call(pattern, "businessEvidenceRef") && !isNonEmptyString(pattern.businessEvidenceRef)) {
    fail("VISUAL_PATTERN_SCHEMA_INVALID", "Business evidence references must be non-empty strings", { patternId: pattern.patternId });
  }
  return true;
}

function validateCatalog() {
  validateProvenanceManifest(source);
  source.patterns.forEach((pattern) => validatePatternCard(pattern));
}

validateCatalog();
freeze(source);

function listPatterns(query) {
  if (!isPlainObject(query) || !hasExactKeys(query, ["category", "slotId"]) || !isNonEmptyString(query.category) || !isNonEmptyString(query.slotId)) {
    throw createHttpError(400, "VISUAL_PATTERN_QUERY_INVALID", "Pattern query requires category and slot id");
  }
  return source.patterns
    .filter((pattern) => (pattern.categoryScope.includes("*") || pattern.categoryScope.includes(query.category)) && (pattern.slotScope.includes("*") || pattern.slotScope.includes(query.slotId)))
    .sort((left, right) => left.patternId.localeCompare(right.patternId))
    .map(clone);
}

function getPattern(patternId) {
  if (!isNonEmptyString(patternId)) throw createHttpError(400, "VISUAL_PATTERN_NOT_FOUND", "Pattern does not exist", { patternId });
  const pattern = source.patterns.find((item) => item.patternId === patternId);
  if (!pattern) throw createHttpError(400, "VISUAL_PATTERN_NOT_FOUND", "Pattern does not exist", { patternId });
  return clone(pattern);
}

function createNoPatternControl(input) {
  const keys = ["category", "slotId", "provenanceRef", "knownBiases"];
  if (!isPlainObject(input) || !hasExactKeys(input, keys) || ![input.category, input.slotId, input.provenanceRef].every(isNonEmptyString) || !isStringArray(input.knownBiases)
    || listPatterns({ category: input.category, slotId: input.slotId }).length > 0) {
    throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "No-pattern control requires an unsupported category-slot with provenance and known bias", { category: input?.category, slotId: input?.slotId });
  }
  return freeze({
    mode: "no_pattern_control",
    version: NO_PATTERN_CONTROL_VERSION,
    category: input.category.trim(),
    slotId: input.slotId.trim(),
    provenanceRef: input.provenanceRef.trim(),
    knownBiases: [...input.knownBiases].map((value) => value.trim()).sort()
  });
}

function createPatternControl(patternId) {
  return freeze({ mode: "pattern", card: getPattern(patternId) });
}

function validatePatternControl(control, context) {
  if (!isPlainObject(context) || !isNonEmptyString(context.category) || !isNonEmptyString(context.slotId)) throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "Pattern control validation requires category and slot");
  const prepared = validatePreparedManifestArtifact(context.preparedManifest);
  if (control?.mode === "no_pattern_control") {
    const normalized = createNoPatternControl({ category: control.category, slotId: control.slotId, provenanceRef: control.provenanceRef, knownBiases: control.knownBiases });
    if (normalized.category !== context.category || normalized.slotId !== context.slotId || normalized.version !== control.version) throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "No-pattern control does not match compile task");
    return normalized;
  }
  if (!isPlainObject(control) || !hasExactKeys(control, ["mode", "card"]) || control.mode !== "pattern") throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "Pattern control must select an approved card or explicit no-pattern control");
  validatePatternCard(control.card);
  if (!control.card.categoryScope.includes(context.category) || !control.card.slotScope.includes(context.slotId)) throw createHttpError(400, "VISUAL_PATTERN_SCOPE_INVALID", "Pattern card category or slot does not match compile task", { patternId: control.card.patternId });
  const approvedRefs = new Set([
    ...prepared.samples.filter((sample) => ["approved_internal_research", "owned"].includes(sample.rightsStatus) && sample.reviewStatus === "approved").map((sample) => sample.sampleId),
    ...prepared.provenanceRecords.filter((record) => ["approved_internal_research", "owned"].includes(record.rightsStatus) && record.reviewStatus === "approved").map((record) => record.refId)
  ]);
  const unresolved = control.card.sampleRefs.filter((refId) => !approvedRefs.has(refId));
  if (unresolved.length) throw createHttpError(400, "VISUAL_PATTERN_SAMPLE_UNRESOLVED", "Pattern sample references must resolve to rights-approved prepared provenance", { patternId: control.card.patternId, sampleRefs: unresolved });
  return freeze({ mode: "pattern", card: clone(control.card) });
}

function validatePatternReview(review) {
  if (!isPlainObject(review) || !isNonEmptyString(review.reviewId) || !isNonEmptyString(review.reviewerId) || !isNonEmptyString(review.reviewedAt)
    || Number.isNaN(Date.parse(review.reviewedAt)) || new Date(review.reviewedAt).toISOString() !== review.reviewedAt) {
    throw createHttpError(400, "VISUAL_PATTERN_REVIEW_INVALID", "Pattern selection requires traceable review metadata");
  }
}

function preparedSelectionInput(input, authority) {
  if (!isPlainObject(input) || !isNonEmptyString(input.category) || !isNonEmptyString(input.slotId)
    || !isPlainObject(input.preparedManifestArtifact) || !SHA256_PATTERN.test(input.preparedManifestDigest)) {
    throw createHttpError(400, "VISUAL_PATTERN_SELECTION_INVALID", "Pattern selection requires category, slot, and a signed prepared manifest");
  }
  const prepared = validatePreparedManifestArtifact(input.preparedManifestArtifact, authority);
  if (input.preparedManifestDigest !== input.preparedManifestArtifact.payloadDigest) {
    throw createHttpError(400, "VISUAL_PATTERN_MANIFEST_MISMATCH", "Pattern selection manifest digest does not match its signed prepared manifest");
  }
  return { prepared, preparedManifestDigest: input.preparedManifestDigest };
}

function approvedPatternRefs(card, prepared) {
  const approvedRefs = new Set([
    ...prepared.samples
      .filter((sample) => ["approved_internal_research", "owned"].includes(sample.rightsStatus) && sample.reviewStatus === "approved")
      .map((sample) => sample.sampleId),
    ...prepared.provenanceRecords
      .filter((record) => ["approved_internal_research", "owned"].includes(record.rightsStatus) && record.reviewStatus === "approved")
      .map((record) => record.refId)
  ]);
  const unresolved = card.sampleRefs.filter((refId) => !approvedRefs.has(refId));
  if (unresolved.length) {
    throw createHttpError(400, "VISUAL_PATTERN_SAMPLE_UNRESOLVED", "Pattern sample references must resolve to rights-approved prepared provenance", { patternId: card.patternId, sampleRefs: unresolved });
  }
  return [...card.sampleRefs].sort();
}

function createPatternSelectionArtifact(input, review, authority) {
  validatePatternReview(review);
  const { prepared, preparedManifestDigest } = preparedSelectionInput(input, authority);
  const category = input.category.trim();
  const slotId = input.slotId.trim();
  if (Object.prototype.hasOwnProperty.call(input, "patternId") && !isNonEmptyString(input.patternId)) {
    throw createHttpError(400, "VISUAL_PATTERN_SELECTION_INVALID", "Pattern IDs must be non-empty when supplied");
  }
  let selection;
  if (isNonEmptyString(input.patternId)) {
    const card = getPattern(input.patternId.trim());
    if (!card.categoryScope.includes(category) || !card.slotScope.includes(slotId)) {
      throw createHttpError(400, "VISUAL_PATTERN_SCOPE_INVALID", "Pattern card category or slot does not match selection", { patternId: card.patternId });
    }
    const resolvedProvenanceRefs = approvedPatternRefs(card, prepared);
    selection = {
      mode: "pattern",
      patternId: card.patternId,
      patternDigest: contentDigest(card),
      category,
      slotId,
      preparedManifestDigest,
      resolvedProvenanceRefs,
      rightsRefs: [...resolvedProvenanceRefs]
    };
  } else {
    if (listPatterns({ category, slotId }).length > 0 || !isNonEmptyString(input.reason) || !isStringArray(input.knownBiases)) {
      throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "No-pattern control requires an unsupported category-slot, reason, and known biases", { category, slotId });
    }
    selection = {
      mode: "no_pattern_control",
      controlVersion: NO_PATTERN_CONTROL_VERSION,
      category,
      slotId,
      reason: input.reason.trim(),
      knownBiases: input.knownBiases.map((value) => value.trim()).sort(),
      preparedManifestDigest
    };
  }
  const payload = freezeClone({
    schemaVersion: PATTERN_SELECTION_SCHEMA_VERSION,
    ...selection,
    reviewId: review.reviewId.trim(),
    reviewerId: review.reviewerId.trim(),
    reviewedAt: review.reviewedAt
  });
  return authority.sign({
    artifactType: PATTERN_SELECTION_SCHEMA_VERSION,
    payloadSchemaVersion: payload.schemaVersion,
    payload,
    parentDigests: [preparedManifestDigest],
    reviewerId: payload.reviewerId,
    signedAt: payload.reviewedAt
  });
}

function validatePatternContext(context, authority) {
  if (!isPlainObject(context) || !isNonEmptyString(context.category) || !isNonEmptyString(context.slotId)
    || !isNonEmptyString(context.sampleId) || !isPlainObject(context.preparedManifestArtifact)) {
    throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "Pattern selection validation requires category, slot, sample, and signed prepared manifest");
  }
  const prepared = validatePreparedManifestArtifact(context.preparedManifestArtifact, authority);
  const sample = prepared.samples.find((item) => item.sampleId === context.sampleId);
  if (!sample || sample.normalizedCategory !== context.category || sample.slot !== context.slotId) {
    throw createHttpError(400, "VISUAL_PATTERN_TASK_SAMPLE_MISMATCH", "Pattern task category and slot must match its prepared sample", { sampleId: context.sampleId });
  }
  return prepared;
}

function validatePatternSelectionArtifact(artifact, context, authority) {
  const prepared = validatePatternContext(context, authority);
  const preparedManifestDigest = context.preparedManifestArtifact.payloadDigest;
  const payload = authority.verify(artifact, {
    artifactType: PATTERN_SELECTION_SCHEMA_VERSION,
    payloadSchemaVersion: PATTERN_SELECTION_SCHEMA_VERSION,
    parentDigests: [preparedManifestDigest]
  });
  if (!isPlainObject(payload)) {
    throw createHttpError(400, "VISUAL_PATTERN_SELECTION_INVALID", "Signed pattern selection payload is invalid");
  }
  const commonKeys = ["schemaVersion", "mode", "category", "slotId", "preparedManifestDigest", "reviewId", "reviewerId", "reviewedAt"];
  const modeKeys = payload.mode === "pattern"
    ? ["patternId", "patternDigest", "resolvedProvenanceRefs", "rightsRefs"]
    : ["controlVersion", "reason", "knownBiases"];
  if (!hasExactKeys(payload, [...commonKeys, ...modeKeys]) || payload.schemaVersion !== PATTERN_SELECTION_SCHEMA_VERSION
    || payload.preparedManifestDigest !== preparedManifestDigest || payload.category !== context.category || payload.slotId !== context.slotId
    || !isNonEmptyString(payload.reviewId) || payload.reviewerId !== artifact.reviewerId || payload.reviewedAt !== artifact.signedAt) {
    throw createHttpError(400, "VISUAL_PATTERN_SELECTION_INVALID", "Signed pattern selection payload is invalid");
  }
  validatePatternReview(payload);
  if (payload.mode === "pattern") {
    const card = getPattern(payload.patternId);
    if (!card.categoryScope.includes(payload.category) || !card.slotScope.includes(payload.slotId)) {
      throw createHttpError(400, "VISUAL_PATTERN_SCOPE_INVALID", "Pattern card category or slot does not match compile task", { patternId: payload.patternId });
    }
    if (payload.patternDigest !== contentDigest(card)) {
      throw createHttpError(400, "VISUAL_PATTERN_DIGEST_INVALID", "Pattern selection does not match the authoritative catalog card", { patternId: payload.patternId });
    }
    const resolvedRefs = approvedPatternRefs(card, prepared);
    if (!isDeepEqual(payload.resolvedProvenanceRefs, resolvedRefs) || !isDeepEqual(payload.rightsRefs, resolvedRefs)) {
      throw createHttpError(400, "VISUAL_PATTERN_RIGHTS_INVALID", "Pattern selection rights and provenance references do not match the prepared manifest", { patternId: payload.patternId });
    }
  } else {
    if (payload.mode !== "no_pattern_control" || payload.controlVersion !== NO_PATTERN_CONTROL_VERSION || !isNonEmptyString(payload.reason)
      || !isStringArray(payload.knownBiases) || listPatterns({ category: payload.category, slotId: payload.slotId }).length > 0) {
      throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "No-pattern control is invalid when an approved catalog card exists");
    }
    const canonicalBiases = payload.knownBiases.map((value) => value.trim()).sort();
    if (!isDeepEqual(payload.knownBiases, canonicalBiases) || payload.reason !== payload.reason.trim()) {
      throw createHttpError(400, "VISUAL_PATTERN_CONTROL_INVALID", "No-pattern control text must be canonical");
    }
  }
  return freezeClone(payload);
}

function isDeepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

module.exports = {
  NO_PATTERN_CONTROL_VERSION,
  PATTERN_SELECTION_SCHEMA_VERSION,
  VISUAL_PATTERN_VERSION,
  createNoPatternControl,
  createPatternControl,
  createPatternSelectionArtifact,
  getPattern,
  listPatterns,
  validatePatternCard,
  validatePatternControl,
  validatePatternSelectionArtifact
};
