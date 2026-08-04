const { createHttpError } = require("../utils/errors");
const { validateFactRegistry } = require("../services/promptFactRegistry");
const { SHA256_PATTERN, contentDigest, deepFreeze } = require("./artifactSchema");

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
const FABE_APPROVAL_SCHEMA_VERSION = "signed-fabe-approval-v2";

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
    claimType: clean(entry.claimType),
    priority: clean(entry.priority)
  };
}

function validateFabeRegistry(entries, state) {
  if (!Array.isArray(entries)) throw createHttpError(400, "FABE_ENTRIES_INVALID", "FABE entries must be an array");
  if (entries.length > 4) throw createHttpError(400, "FABE_LIMIT_EXCEEDED", "A pilot suite supports at most four active selling points");
  if (entries.filter((entry) => clean(entry?.priority) === "primary").length > 2) throw createHttpError(400, "FABE_PRIMARY_LIMIT_EXCEEDED", "A pilot suite supports at most two primary selling points");
  const claimIds = new Set();
  entries.forEach((entry) => {
    if (!entry || typeof entry !== "object" || !clean(entry.claimId) || !clean(entry.feature) || !clean(entry.advantage) || !clean(entry.benefit)) throw createHttpError(400, "FABE_REQUIRED_FIELD_MISSING", "FABE requires F, A, and B", { claimId: entry?.claimId });
    const claimId = clean(entry.claimId);
    if (claimIds.has(claimId)) throw createHttpError(400, "FABE_CLAIM_ID_DUPLICATE", "FABE claim IDs must be unique after canonicalization", { claimId });
    claimIds.add(claimId);
    if (!CLAIM_TYPES.has(clean(entry.claimType)) || !PRIORITIES.has(clean(entry.priority))) throw createHttpError(400, "FABE_ENUM_INVALID", "FABE type or priority is invalid", { claimId: entry.claimId });
    if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.some((item) => !item || !clean(item.type) || !clean(item.ref))) throw createHttpError(400, "FABE_EVIDENCE_REQUIRED", "FABE requires traceable evidence", { claimId: entry.claimId });
    if (state === "pending" && (entry.status !== "pending" || entry.source !== "user_submitted")) throw createHttpError(400, "FABE_REGISTRY_STATE_INVALID", "FABE approval requires pending user-submitted entries", { claimId: entry.claimId });
  });
  return entries;
}

function createFabeRegistry(entries) {
  validateFabeRegistry(entries);
  return deepFreeze(entries.map((entry) => ({ ...canonicalClaim(entry), status: "pending", source: "user_submitted" })));
}

function validateReview(review) {
  if (!isPlainObject(review) || !clean(review.productFactDigest) || !SHA256_PATTERN.test(review.productFactDigest)
    || !clean(review.reviewId) || !clean(review.reviewerId) || !clean(review.reviewedAt)
    || Number.isNaN(Date.parse(review.reviewedAt))) {
    throw createHttpError(400, "FABE_REVIEW_INVALID", "FABE approval requires canonical facts and traceable review metadata");
  }
  try {
    validateFactRegistry(review.factRegistry);
  } catch (error) {
    throw createHttpError(400, "FABE_FACT_REGISTRY_INVALID", error.message);
  }
  if (contentDigest(review.factRegistry) !== review.productFactDigest) {
    throw createHttpError(400, "FABE_FACT_DIGEST_INVALID", "FABE product fact digest does not match the canonical fact registry");
  }
  return review;
}

function createFabeApprovalArtifact(registry, review, authority) {
  const claims = validateFabeRegistry(registry, "pending").map(canonicalClaim);
  validateReview(review);
  const knownFactIds = new Set(Object.keys(review.factRegistry.byId));
  const unresolved = claims.flatMap((claim) => claim.evidence
    .filter((evidence) => !knownFactIds.has(evidence.ref))
    .map((evidence) => ({ claimId: claim.claimId, ...evidence })));
  if (unresolved.length) throw createHttpError(400, "FABE_EVIDENCE_UNRESOLVED", "FABE evidence must resolve to the canonical fact registry", { evidence: unresolved });
  const payload = deepFreeze({
    schemaVersion: FABE_APPROVAL_SCHEMA_VERSION,
    productFactDigest: review.productFactDigest,
    claims,
    reviewId: clean(review.reviewId),
    reviewedAt: clean(review.reviewedAt)
  });
  return authority.sign({
    artifactType: FABE_APPROVAL_SCHEMA_VERSION,
    payloadSchemaVersion: payload.schemaVersion,
    payload,
    parentDigests: [payload.productFactDigest],
    reviewerId: clean(review.reviewerId),
    signedAt: payload.reviewedAt
  });
}

function approveFabeEntries(registry, review, authority) {
  validateFabeRegistry(registry, "pending");
  if (!Array.isArray(review?.approvedClaimIds) || review.approvedClaimIds.some((claimId) => !clean(claimId))) {
    throw createHttpError(400, "FABE_REVIEW_INVALID", "FABE review requires claim IDs and traceable review metadata");
  }
  const approvedClaimIds = review.approvedClaimIds.map(clean);
  const approved = new Set(approvedClaimIds);
  if (approved.size !== approvedClaimIds.length) throw createHttpError(400, "FABE_REVIEW_DUPLICATE", "FABE review contains duplicate claim IDs");
  const known = new Set(registry.map((entry) => clean(entry.claimId)));
  const unknown = approvedClaimIds.filter((claimId) => !known.has(claimId));
  if (unknown.length) throw createHttpError(400, "FABE_APPROVED_CLAIM_UNKNOWN", "FABE review includes unknown claim IDs", { claimIds: unknown });
  return createFabeApprovalArtifact(registry.filter((entry) => approved.has(clean(entry.claimId))), review, authority);
}

function selectApprovedFabe(artifact, authority) {
  const payload = authority.verify(artifact, {
    artifactType: FABE_APPROVAL_SCHEMA_VERSION,
    payloadSchemaVersion: FABE_APPROVAL_SCHEMA_VERSION
  });
  const keys = ["schemaVersion", "productFactDigest", "claims", "reviewId", "reviewedAt"];
  if (!isPlainObject(payload) || Object.keys(payload).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(payload, key))
    || payload.schemaVersion !== FABE_APPROVAL_SCHEMA_VERSION || !SHA256_PATTERN.test(payload.productFactDigest)
    || !Array.isArray(payload.claims) || !clean(payload.reviewId) || !clean(payload.reviewedAt) || payload.reviewedAt !== artifact.signedAt) {
    throw createHttpError(400, "FABE_APPROVAL_ARTIFACT_INVALID", "Signed FABE approval payload is invalid");
  }
  if (artifact.parentDigests.length !== 1 || artifact.parentDigests[0] !== payload.productFactDigest) {
    throw createHttpError(400, "VISUAL_ARTIFACT_PARENT_INVALID", "Signed FABE approval must be bound to its canonical product facts");
  }
  const claims = payload.claims.map(canonicalClaim);
  validateFabeRegistry(claims.map((claim) => ({ ...claim, status: "pending", source: "user_submitted" })), "pending");
  if (contentDigest(claims) !== contentDigest(payload.claims)) {
    throw createHttpError(400, "FABE_APPROVAL_ARTIFACT_INVALID", "Signed FABE claims are not canonical");
  }
  return deepFreeze(claims);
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

module.exports = { FABE_APPROVAL_SCHEMA_VERSION, approveFabeEntries, createFabeApprovalArtifact, createFabeRegistry, selectApprovedFabe, validateProductStrategy };
