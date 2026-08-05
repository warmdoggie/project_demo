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
const SUPPORTED_CATEGORIES = ["cosmetics", "home", "electronics", "apparel", "sports"];
const SUPPORTED_SLOTS = ["hero", "product_detail"];

function fail(message, details) { throw createHttpError(500, "VISUAL_ONTOLOGY_INVALID", message, details); }
function isNonEmptyString(value) { return typeof value === "string" && value.trim().length > 0; }
function isStringArray(value) { return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString); }
function isUniqueStringArray(value) { return isStringArray(value) && new Set(value).size === value.length; }
function isExactList(value, expected) { return Array.isArray(value) && value.length === expected.length && value.every((item, index) => item === expected[index]); }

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

function validateOntologyCatalog(value) {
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
    if (!isStringArray(field.allowedValues) || !isStringArray(field.applicableCategories) || !isStringArray(field.applicableSlots) || !Array.isArray(field.activationTags) || !Array.isArray(field.notApplicableTags) || !field.activationTags.every(isNonEmptyString) || !field.notApplicableTags.every(isNonEmptyString)) fail("Ontology field arrays are invalid", { fieldId: field.fieldId });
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
      || !isNonEmptyString(profile.profileId) || profileIds.has(profile.profileId) || !isStringArray(profile.categories) || !isStringArray(profile.slots)
      || !Array.isArray(profile.whenAll) || !profile.whenAll.length || !profile.whenAll.every((tag) => ACTIVATION_TAGS.includes(tag))
      || !Array.isArray(profile.whenNone) || !profile.whenNone.every((tag) => ACTIVATION_TAGS.includes(tag)) || profile.whenAll.some((tag) => profile.whenNone.includes(tag))
      || !isStringArray(profile.excludeFieldIds) || new Set(profile.excludeFieldIds).size !== profile.excludeFieldIds.length
      || profile.excludeFieldIds.some((fieldId) => !ids.has(fieldId) || suppressedFieldIds.has(fieldId))) fail("Applicability profile metadata is invalid", { profileId: profile?.profileId });
    profileIds.add(profile.profileId);
    profile.excludeFieldIds.forEach((fieldId) => suppressedFieldIds.add(fieldId));
  });
  return true;
}

validateOntologyCatalog(catalog);
deepFreeze(catalog);
const byId = deepFreeze(Object.fromEntries(catalog.fields.map((field) => [field.fieldId, field])));
function getOntologyCatalog() { return catalog; }
function getFieldDefinition(fieldId) { const field = byId[fieldId]; if (!field) fail("Unknown ontology field", { fieldId }); return field; }
module.exports = { APPLICABILITY_MODEL_VERSION, VISUAL_ONTOLOGY_VERSION: catalog.version, enumerateApplicabilityContexts, getFieldDefinition, getOntologyCatalog, validateOntologyCatalog };
