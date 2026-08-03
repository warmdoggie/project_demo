const { createHttpError } = require("../utils/errors");
const { contentDigest, deepFreeze } = require("./artifactSchema");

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
const FABE_APPROVAL_SCHEMA_VERSION = "fabe-approval-v1";

function clean(value) { return typeof value === "string" ? value.trim() : ""; }
function isPlainObject(value) { return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype; }

function canonicalClaim(entry) {
  return {
    claimId: clean(entry.claimId),
    feature: clean(entry.feature),
    advantage: clean(entry.advantage),
    benefit: clean(entry.benefit),
    evidence: entry.evidence.map((item) => ({ type: clean(item.type), ref: clean(item.ref) }))
      .sort((left, right) => left.type.localeCompare(right.type) || left.ref.localeCompare(right.ref)),
    claimType: entry.claimType,
    priority: entry.priority
  };
}

function validateApprovalArtifact(entry) {
  const artifact = entry.approvalArtifact;
  if (!isPlainObject(artifact)) throw createHttpError(400, "FABE_APPROVAL_ARTIFACT_REQUIRED", "Approved FABE entries require a serializable approval artifact", { claimId: entry.claimId });
  const keys = ["schemaVersion", "reviewId", "reviewer", "reviewedAt", "claimDigest", "contentDigest"];
  if (Object.keys(artifact).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(artifact, key))
    || artifact.schemaVersion !== FABE_APPROVAL_SCHEMA_VERSION || ![artifact.reviewId, artifact.reviewer, artifact.reviewedAt, artifact.claimDigest, artifact.contentDigest].every(clean)) {
    throw createHttpError(400, "FABE_APPROVAL_ARTIFACT_INVALID", "FABE approval artifact schema is invalid", { claimId: entry.claimId });
  }
  if (Number.isNaN(Date.parse(artifact.reviewedAt))) throw createHttpError(400, "FABE_APPROVAL_ARTIFACT_INVALID", "FABE review timestamp is invalid", { claimId: entry.claimId });
  const expectedClaimDigest = contentDigest(canonicalClaim(entry));
  const expectedArtifactDigest = contentDigest({
    schemaVersion: artifact.schemaVersion,
    reviewId: artifact.reviewId,
    reviewer: artifact.reviewer,
    reviewedAt: artifact.reviewedAt,
    claimDigest: artifact.claimDigest
  });
  if (artifact.claimDigest !== expectedClaimDigest || artifact.contentDigest !== expectedArtifactDigest) {
    throw createHttpError(400, "FABE_APPROVAL_DIGEST_INVALID", "FABE approval artifact does not match approved content", { claimId: entry.claimId });
  }
}

function validateFabeRegistry(entries, state) {
  if (!Array.isArray(entries)) throw createHttpError(400, "FABE_ENTRIES_INVALID", "FABE entries must be an array");
  if (entries.length > 4) throw createHttpError(400, "FABE_LIMIT_EXCEEDED", "A pilot suite supports at most four active selling points");
  if (entries.filter((entry) => entry?.priority === "primary").length > 2) throw createHttpError(400, "FABE_PRIMARY_LIMIT_EXCEEDED", "A pilot suite supports at most two primary selling points");
  const claimIds = new Set();
  entries.forEach((entry) => {
    if (!entry || typeof entry !== "object" || !clean(entry.claimId) || !clean(entry.feature) || !clean(entry.advantage) || !clean(entry.benefit)) throw createHttpError(400, "FABE_REQUIRED_FIELD_MISSING", "FABE requires F, A, and B", { claimId: entry?.claimId });
    const claimId = clean(entry.claimId);
    if (claimIds.has(claimId)) throw createHttpError(400, "FABE_CLAIM_ID_DUPLICATE", "FABE claim IDs must be unique after canonicalization", { claimId });
    claimIds.add(claimId);
    if (!CLAIM_TYPES.has(entry.claimType) || !PRIORITIES.has(entry.priority)) throw createHttpError(400, "FABE_ENUM_INVALID", "FABE type or priority is invalid", { claimId: entry.claimId });
    if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.some((item) => !item || !clean(item.type) || !clean(item.ref))) throw createHttpError(400, "FABE_EVIDENCE_REQUIRED", "FABE requires traceable evidence", { claimId: entry.claimId });
    const controlledState = (entry.status === "pending" && entry.source === "user_submitted" && entry.approvalArtifact === undefined) || (entry.status === "approved" && entry.source === "user_verified");
    if (state === "pending" && (entry.status !== "pending" || entry.source !== "user_submitted")) throw createHttpError(400, "FABE_REGISTRY_STATE_INVALID", "FABE approval requires pending user-submitted entries", { claimId: entry.claimId });
    if (state === "controlled" && !controlledState) throw createHttpError(400, "FABE_REGISTRY_STATE_INVALID", "FABE registry entry state is not controlled", { claimId: entry.claimId });
    if (state === "controlled" && entry.status === "approved") validateApprovalArtifact(entry);
  });
}

function createFabeRegistry(entries) {
  validateFabeRegistry(entries);
  return deepFreeze(entries.map((entry) => ({ ...canonicalClaim(entry), status: "pending", source: "user_submitted" })));
}

function approveFabeEntries(registry, review) {
  validateFabeRegistry(registry, "pending");
  const reviewKeys = ["approvedClaimIds", "reviewId", "reviewer", "reviewedAt"];
  if (!isPlainObject(review) || Object.keys(review).length !== reviewKeys.length || reviewKeys.some((key) => !Object.prototype.hasOwnProperty.call(review, key)) || !Array.isArray(review.approvedClaimIds) || review.approvedClaimIds.some((claimId) => !clean(claimId)) || ![review.reviewId, review.reviewer, review.reviewedAt].every(clean) || Number.isNaN(Date.parse(review.reviewedAt))) throw createHttpError(400, "FABE_REVIEW_INVALID", "FABE review requires claim IDs and traceable review metadata");
  const normalizedApprovedIds = review.approvedClaimIds.map(clean);
  const approved = new Set(normalizedApprovedIds);
  if (approved.size !== normalizedApprovedIds.length) throw createHttpError(400, "FABE_REVIEW_DUPLICATE", "FABE review contains duplicate claim IDs");
  const known = new Set(registry.map((entry) => entry.claimId));
  const unknown = [...approved].filter((claimId) => !known.has(claimId));
  if (unknown.length) throw createHttpError(400, "FABE_APPROVED_CLAIM_UNKNOWN", "FABE review includes unknown claim IDs", { claimIds: unknown });
  return deepFreeze(registry.map((entry) => {
    if (!approved.has(entry.claimId)) return entry;
    const claimDigest = contentDigest(canonicalClaim(entry));
    const approvalPayload = {
      schemaVersion: FABE_APPROVAL_SCHEMA_VERSION,
      reviewId: clean(review.reviewId),
      reviewer: clean(review.reviewer),
      reviewedAt: clean(review.reviewedAt),
      claimDigest
    };
    return { ...entry, status: "approved", source: "user_verified", approvalArtifact: { ...approvalPayload, contentDigest: contentDigest(approvalPayload) } };
  }));
}

function selectApprovedFabe(registry = []) {
  validateFabeRegistry(registry, "controlled");
  return deepFreeze(registry.filter((entry) => entry.status === "approved" && entry.source === "user_verified").map((entry) => ({ ...entry, evidence: entry.evidence.map((item) => ({ ...item })), approvalArtifact: { ...entry.approvalArtifact } })));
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

module.exports = { FABE_APPROVAL_SCHEMA_VERSION, approveFabeEntries, createFabeRegistry, selectApprovedFabe, validateProductStrategy };
