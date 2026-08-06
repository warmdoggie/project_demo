const catalog = require("../fixtures/visual-ontology-v0.1.json");
const { createHttpError } = require("../utils/errors");
const { deepFreeze } = require("./artifactSchema");

const VERSION = "visual-ontology-v0.1";
const REQUIRED_FIELD_KEYS = ["fieldId", "ordinal", "domainId", "nameZh", "definition", "evidenceType", "dataType", "allowedValues", "applicableCategories", "applicableSlots", "activationTags", "notApplicableTags", "generationMapping", "constraintStrength", "evaluationMethod", "errorSeverity", "researchOnly", "version"];
const EVIDENCE_TYPES = new Set(["fact", "observation", "inference", "evaluation"]);
const CONSTRAINT_STRENGTHS = new Set(["hard", "target", "soft", "negative"]);
const MISSING_VALUE_STATES = ["not_applicable", "not_observable", "unknown"];
const APPLICABILITY_MODEL_VERSION = "visual-applicability-v2";
const ACTIVATION_TAGS = ["has_copy", "has_person", "has_props", "is_suite", "is_comparison", "is_sku_series"];
const CONTEXT_FLAGS = ["hasCopy", "hasPerson", "hasProps", "isSuite", "isComparison", "isSkuSeries"];
const CONTEXT_ACTIVATION_TAGS = Object.fromEntries(CONTEXT_FLAGS.map((flag, index) => [flag, ACTIVATION_TAGS[index]]));
const SUPPORTED_CATEGORIES = ["cosmetics", "home", "electronics", "apparel", "sports"];
const SUPPORTED_SLOTS = ["hero", "product_detail"];

function fail(message, details) { throw createHttpError(500, "VISUAL_ONTOLOGY_INVALID", message, details); }
function isNonEmptyString(value) { return typeof value === "string" && value.trim().length > 0; }
function isStringArray(value) { return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString); }
function isUniqueStringArray(value) { return isStringArray(value) && new Set(value).size === value.length; }
function isExactList(value, expected) { return Array.isArray(value) && value.length === expected.length && value.every((item, index) => item === expected[index]); }
function isSupportedScope(value, supported) { return isUniqueStringArray(value) && value.every((item) => item === "*" || supported.includes(item)); }
function matchesList(values, candidate) { return values.includes("*") || values.includes(candidate); }

function enumerateApplicabilityContexts(value) {
  if (!value || !isUniqueStringArray(value.supportedCategories) || !isUniqueStringArray(value.supportedSlots)) fail("Ontology supported applicability contexts are invalid");
  return value.supportedCategories.flatMap((category) => value.supportedSlots.flatMap((slotId) => (
    Array.from({ length: 64 }, (_, mask) => Object.fromEntries([
      ["category", category],
      ["slotId", slotId],
      ...CONTEXT_FLAGS.map((key, index) => [key, Boolean(mask & (1 << index))])
    ]))
  )));
}

function selectApplicableFieldsFromCatalog(context, value) {
  const tags = new Set(Object.entries(CONTEXT_ACTIVATION_TAGS).filter(([flag]) => context[flag]).map(([, tag]) => tag));
  const excluded = new Set(value.applicabilityProfiles.filter((profile) => (
    matchesList(profile.categories, context.category)
    && matchesList(profile.slots, context.slotId)
    && profile.whenAll.every((tag) => tags.has(tag))
    && profile.whenNone.every((tag) => !tags.has(tag))
  )).flatMap((profile) => profile.excludeFieldIds));
  return value.fields.filter((field) => (
    matchesList(field.applicableCategories, context.category)
    && matchesList(field.applicableSlots, context.slotId)
    && field.activationTags.every((tag) => tags.has(tag))
    && !field.notApplicableTags.some((tag) => tags.has(tag))
    && !excluded.has(field.fieldId)
  ));
}

function validateOntologyStructure(value) {
  if (!value || typeof value !== "object") fail("Ontology must be an object");
  if (value.version !== VERSION || value.platform !== "TEMU") fail("Unexpected ontology root contract");
  if (value.applicabilityModelVersion !== APPLICABILITY_MODEL_VERSION
    || !isExactList(value.supportedCategories, SUPPORTED_CATEGORIES)
    || !isExactList(value.supportedSlots, SUPPORTED_SLOTS)
    || !value.genericFallback || typeof value.genericFallback !== "object" || Array.isArray(value.genericFallback)
    || Object.keys(value.genericFallback).length !== 2 || value.genericFallback.categories?.join(",") !== "*" || value.genericFallback.slots?.join(",") !== "*") fail("Ontology applicability root contract is invalid");
  if (!Array.isArray(value.missingValueStates) || value.missingValueStates.length !== MISSING_VALUE_STATES.length || MISSING_VALUE_STATES.some((state, index) => value.missingValueStates[index] !== state)) fail("Missing-value states are invalid");
  if (!Array.isArray(value.applicabilityProfiles)) fail("Applicability profiles are invalid");
  if (!Array.isArray(value.domains) || !Array.isArray(value.fields) || value.domains.length !== 15 || value.fields.length !== 120) fail("Ontology cardinality is invalid");
  const domainIds = value.domains.map((domain) => domain.domainId);
  if (new Set(domainIds).size !== 15 || value.domains.some((domain) => !isNonEmptyString(domain.domainId) || !isNonEmptyString(domain.nameZh) || !Array.isArray(domain.fieldOrdinals))) fail("Ontology domains are invalid");
  const ids = new Set();
  value.fields.forEach((field, index) => {
    if (!field || typeof field !== "object" || REQUIRED_FIELD_KEYS.some((key) => !(key in field))) fail("Field metadata is incomplete", { ordinal: index + 1 });
    if (field.ordinal !== index + 1 || !/^D\d{2}\.F\d{3}$/.test(field.fieldId) || field.fieldId !== `${field.domainId}.F${String(field.ordinal).padStart(3, "0")}`) fail("Ontology field identity is invalid", { fieldId: field.fieldId });
    if (!domainIds.includes(field.domainId) || !isNonEmptyString(field.nameZh) || !isNonEmptyString(field.definition) || !isNonEmptyString(field.dataType) || !isNonEmptyString(field.generationMapping) || !isNonEmptyString(field.evaluationMethod) || !isNonEmptyString(field.errorSeverity) || typeof field.researchOnly !== "boolean" || field.version !== VERSION) fail("Ontology field metadata is invalid", { fieldId: field.fieldId });
    if (!isStringArray(field.allowedValues) || !isSupportedScope(field.applicableCategories, SUPPORTED_CATEGORIES) || !isSupportedScope(field.applicableSlots, SUPPORTED_SLOTS) || !Array.isArray(field.activationTags) || !Array.isArray(field.notApplicableTags) || !field.activationTags.every(isNonEmptyString) || !field.notApplicableTags.every(isNonEmptyString)) fail("Ontology field arrays are invalid", { fieldId: field.fieldId });
    if ([...field.activationTags, ...field.notApplicableTags].some((tag) => !ACTIVATION_TAGS.includes(tag)) || field.activationTags.some((tag) => field.notApplicableTags.includes(tag))) fail("Ontology field activation metadata is invalid", { fieldId: field.fieldId });
    if (!EVIDENCE_TYPES.has(field.evidenceType) || !CONSTRAINT_STRENGTHS.has(field.constraintStrength) || ids.has(field.fieldId)) fail("Ontology field enum or uniqueness is invalid", { fieldId: field.fieldId });
    ids.add(field.fieldId);
  });
  value.domains.forEach((domain) => {
    const actual = value.fields.filter((field) => field.domainId === domain.domainId).map((field) => field.ordinal);
    if (domain.fieldOrdinals.length !== actual.length || domain.fieldOrdinals.some((ordinal, index) => ordinal !== actual[index])) fail("Domain field ordinals are invalid", { domainId: domain.domainId });
  });
  const profileIds = new Set();
  const suppressedFieldIds = new Set();
  value.applicabilityProfiles.forEach((profile) => {
    const keys = ["profileId", "categories", "slots", "whenAll", "whenNone", "excludeFieldIds"];
    if (!profile || typeof profile !== "object" || Object.keys(profile).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(profile, key))
      || !isNonEmptyString(profile.profileId) || profileIds.has(profile.profileId) || !isSupportedScope(profile.categories, SUPPORTED_CATEGORIES) || !isSupportedScope(profile.slots, SUPPORTED_SLOTS)
      || !Array.isArray(profile.whenAll) || !profile.whenAll.length || !profile.whenAll.every((tag) => ACTIVATION_TAGS.includes(tag))
      || !Array.isArray(profile.whenNone) || !profile.whenNone.every((tag) => ACTIVATION_TAGS.includes(tag)) || profile.whenAll.some((tag) => profile.whenNone.includes(tag))
      || !isStringArray(profile.excludeFieldIds) || new Set(profile.excludeFieldIds).size !== profile.excludeFieldIds.length
      || profile.excludeFieldIds.some((fieldId) => !ids.has(fieldId) || suppressedFieldIds.has(fieldId))) fail("Applicability profile metadata is invalid", { profileId: profile?.profileId });
    profileIds.add(profile.profileId);
    profile.excludeFieldIds.forEach((fieldId) => suppressedFieldIds.add(fieldId));
  });
  return true;
}

function validateApplicabilitySemantics(value) {
  const reachedFields = new Set();
  const reachedTags = new Set();
  for (const context of enumerateApplicabilityContexts(value)) {
    const applicable = selectApplicableFieldsFromCatalog(context, value);
    if (applicable.length < 35 || applicable.length > 70) fail("Ontology applicability profile is outside 35-70", { context, count: applicable.length });
    applicable.forEach((field) => {
      reachedFields.add(field.fieldId);
      field.activationTags.forEach((tag) => reachedTags.add(tag));
    });
  }
  if (ACTIVATION_TAGS.some((tag) => !reachedTags.has(tag))) fail("Ontology activation tag is unreachable", { reachedTags: [...reachedTags] });
  const unreachable = value.fields.filter((field) => !reachedFields.has(field.fieldId) && field.researchOnly !== true).map((field) => field.fieldId);
  if (unreachable.length) fail("Ontology field is unreachable without research-only status", { fieldIds: unreachable });
  return true;
}

function validateOntologyCatalog(value) {
  validateOntologyStructure(value);
  validateApplicabilitySemantics(value);
  return true;
}

validateOntologyCatalog(catalog);
deepFreeze(catalog);
const byId = deepFreeze(Object.fromEntries(catalog.fields.map((field) => [field.fieldId, field])));
function getOntologyCatalog() { return catalog; }
function getFieldDefinition(fieldId) { const field = byId[fieldId]; if (!field) fail("Unknown ontology field", { fieldId }); return field; }
module.exports = { APPLICABILITY_MODEL_VERSION, VISUAL_ONTOLOGY_VERSION: catalog.version, enumerateApplicabilityContexts, getFieldDefinition, getOntologyCatalog, selectApplicableFieldsFromCatalog, validateOntologyCatalog };
