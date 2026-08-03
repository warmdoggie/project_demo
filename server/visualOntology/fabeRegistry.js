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

function clean(value) { return typeof value === "string" ? value.trim() : ""; }

function createFabeRegistry(entries) {
  if (!Array.isArray(entries)) throw createHttpError(400, "FABE_ENTRIES_INVALID", "FABE entries must be an array");
  if (entries.length > 4) throw createHttpError(400, "FABE_LIMIT_EXCEEDED", "A pilot suite supports at most four active selling points");
  if (entries.filter((entry) => entry?.priority === "primary").length > 2) throw createHttpError(400, "FABE_PRIMARY_LIMIT_EXCEEDED", "A pilot suite supports at most two primary selling points");
  const claimIds = new Set();
  return entries.map((entry) => {
    if (!entry || typeof entry !== "object" || !clean(entry.claimId) || !clean(entry.feature) || !clean(entry.advantage) || !clean(entry.benefit)) throw createHttpError(400, "FABE_REQUIRED_FIELD_MISSING", "FABE requires F, A, and B", { claimId: entry?.claimId });
    if (claimIds.has(entry.claimId)) throw createHttpError(400, "FABE_CLAIM_ID_DUPLICATE", "FABE claim IDs must be unique", { claimId: entry.claimId });
    claimIds.add(entry.claimId);
    if (!CLAIM_TYPES.has(entry.claimType) || !PRIORITIES.has(entry.priority)) throw createHttpError(400, "FABE_ENUM_INVALID", "FABE type or priority is invalid", { claimId: entry.claimId });
    if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.some((item) => !item || !clean(item.type) || !clean(item.ref))) throw createHttpError(400, "FABE_EVIDENCE_REQUIRED", "FABE requires traceable evidence", { claimId: entry.claimId });
    return { ...entry, status: "pending", source: "user_submitted" };
  });
}

function approveFabeEntries(registry, review = {}) {
  if (!Array.isArray(registry)) throw createHttpError(400, "FABE_REGISTRY_INVALID", "FABE registry must be an array");
  if (!review || typeof review !== "object" || Array.isArray(review) || (review.approvedClaimIds !== undefined && !Array.isArray(review.approvedClaimIds))) throw createHttpError(400, "FABE_REVIEW_INVALID", "FABE review must contain an approved claim ID array");
  const approved = new Set(review.approvedClaimIds || []);
  const known = new Set(registry.map((entry) => entry.claimId));
  const unknown = [...approved].filter((claimId) => !known.has(claimId));
  if (unknown.length) throw createHttpError(400, "FABE_APPROVED_CLAIM_UNKNOWN", "FABE review includes unknown claim IDs", { claimIds: unknown });
  return registry.map((entry) => approved.has(entry.claimId) ? { ...entry, status: "approved", source: "user_verified" } : entry);
}

function selectApprovedFabe(registry = []) {
  if (!Array.isArray(registry)) throw createHttpError(400, "FABE_REGISTRY_INVALID", "FABE registry must be an array");
  return registry.filter((entry) => entry.status === "approved");
}

function validateProductStrategy(strategy = {}) {
  const required = ["productFacts", "audiences", "useScenes", "advantages", "disadvantages", "fabe"];
  if (!strategy || typeof strategy !== "object" || Array.isArray(strategy)) throw createHttpError(400, "PRODUCT_STRATEGY_SCHEMA_INVALID", "Product strategy has invalid keys", { missing: required, unknown: [] });
  const keys = Object.keys(strategy);
  const missing = required.filter((key) => !(key in strategy));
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
