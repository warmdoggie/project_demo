const { createHttpError } = require("../utils/errors");

const CLAIM_TYPES = new Set(["unique", "common", "assurance"]);
const PRIORITIES = new Set(["primary", "secondary"]);
const OWN_PRODUCT_ROLES = new Set([
  "product_identity",
  "product_brand",
  "product_copy",
  "product_ingredient",
  "product_claim",
  "product_certification",
  "product_sku",
  "product_accessory"
]);
const REFERENCE_SOURCE_ROLES = new Set(["style_reference", "competitor_reference"]);
const approvedEntries = new WeakSet();

function clean(value) { return typeof value === "string" ? value.trim() : ""; }
function isPlainObject(value) { return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype; }

function validateFabeRegistry(entries, state) {
  if (!Array.isArray(entries)) throw createHttpError(400, "FABE_ENTRIES_INVALID", "FABE entries must be an array");
  if (entries.length > 4) throw createHttpError(400, "FABE_LIMIT_EXCEEDED", "A pilot suite supports at most four active selling points");
  if (entries.filter((entry) => entry?.priority === "primary").length > 2) throw createHttpError(400, "FABE_PRIMARY_LIMIT_EXCEEDED", "A pilot suite supports at most two primary selling points");
  const claimIds = new Set();
  entries.forEach((entry) => {
    if (!entry || typeof entry !== "object" || !clean(entry.claimId) || !clean(entry.feature) || !clean(entry.advantage) || !clean(entry.benefit)) throw createHttpError(400, "FABE_REQUIRED_FIELD_MISSING", "FABE requires F, A, and B", { claimId: entry?.claimId });
    if (claimIds.has(entry.claimId)) throw createHttpError(400, "FABE_CLAIM_ID_DUPLICATE", "FABE claim IDs must be unique", { claimId: entry.claimId });
    claimIds.add(entry.claimId);
    if (!CLAIM_TYPES.has(entry.claimType) || !PRIORITIES.has(entry.priority)) throw createHttpError(400, "FABE_ENUM_INVALID", "FABE type or priority is invalid", { claimId: entry.claimId });
    if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.some((item) => !item || !clean(item.type) || !clean(item.ref))) throw createHttpError(400, "FABE_EVIDENCE_REQUIRED", "FABE requires traceable evidence", { claimId: entry.claimId });
    const controlledState = (entry.status === "pending" && entry.source === "user_submitted") || (entry.status === "approved" && entry.source === "user_verified");
    if (state === "pending" && (entry.status !== "pending" || entry.source !== "user_submitted")) throw createHttpError(400, "FABE_REGISTRY_STATE_INVALID", "FABE approval requires pending user-submitted entries", { claimId: entry.claimId });
    if (state === "controlled" && !controlledState) throw createHttpError(400, "FABE_REGISTRY_STATE_INVALID", "FABE registry entry state is not controlled", { claimId: entry.claimId });
  });
}

function createFabeRegistry(entries) {
  validateFabeRegistry(entries);
  return entries.map((entry) => ({ ...entry, status: "pending", source: "user_submitted" }));
}

function approveFabeEntries(registry, review) {
  validateFabeRegistry(registry, "pending");
  if (!isPlainObject(review) || Object.keys(review).length !== 1 || !Object.prototype.hasOwnProperty.call(review, "approvedClaimIds") || !Array.isArray(review.approvedClaimIds) || review.approvedClaimIds.some((claimId) => !clean(claimId))) throw createHttpError(400, "FABE_REVIEW_INVALID", "FABE review must contain only non-empty approved claim IDs");
  const approved = new Set(review.approvedClaimIds);
  if (approved.size !== review.approvedClaimIds.length) throw createHttpError(400, "FABE_REVIEW_DUPLICATE", "FABE review contains duplicate claim IDs");
  const known = new Set(registry.map((entry) => entry.claimId));
  const unknown = [...approved].filter((claimId) => !known.has(claimId));
  if (unknown.length) throw createHttpError(400, "FABE_APPROVED_CLAIM_UNKNOWN", "FABE review includes unknown claim IDs", { claimIds: unknown });
  return registry.map((entry) => {
    if (!approved.has(entry.claimId)) return entry;
    const reviewed = { ...entry, status: "approved", source: "user_verified" };
    approvedEntries.add(reviewed);
    return reviewed;
  });
}

function selectApprovedFabe(registry = []) {
  validateFabeRegistry(registry, "controlled");
  registry.filter((entry) => entry.status === "approved" && entry.source === "user_verified").forEach((entry) => {
    if (!approvedEntries.has(entry)) throw createHttpError(400, "FABE_REGISTRY_ENTRY_UNCONTROLLED", "Approved FABE entries must originate from user review", { claimId: entry.claimId });
  });
  return registry.filter((entry) => entry.status === "approved" && entry.source === "user_verified");
}

function validateProductStrategy(strategy = {}) {
  const required = ["productFacts", "audiences", "useScenes", "advantages", "disadvantages", "fabe"];
  if (!isPlainObject(strategy)) throw createHttpError(400, "PRODUCT_STRATEGY_SCHEMA_INVALID", "Product strategy has invalid keys", { missing: required, unknown: [] });
  const keys = Object.keys(strategy);
  const missing = required.filter((key) => !Object.prototype.hasOwnProperty.call(strategy, key));
  const unknown = keys.filter((key) => !required.includes(key));
  if (missing.length || unknown.length) throw createHttpError(400, "PRODUCT_STRATEGY_SCHEMA_INVALID", "Product strategy has invalid keys", { missing, unknown });
  const nonArrays = required.filter((key) => !Array.isArray(strategy[key]));
  if (nonArrays.length) throw createHttpError(400, "PRODUCT_STRATEGY_ARRAY_INVALID", "Product strategy values must be arrays", { keys: nonArrays });
  const polluted = strategy.productFacts.filter((fact) => (
    fact && OWN_PRODUCT_ROLES.has(fact.targetRole)
    && REFERENCE_SOURCE_ROLES.has(fact.sourceRole)
  ));
  if (polluted.length) throw createHttpError(400, "PRODUCT_STRATEGY_REFERENCE_POLLUTION", "Reference facts cannot define own-product constraints", { factIds: polluted.map((fact) => fact.factId) });
  return { ...strategy, fabe: createFabeRegistry(strategy.fabe) };
}

module.exports = { approveFabeEntries, createFabeRegistry, selectApprovedFabe, validateProductStrategy };
