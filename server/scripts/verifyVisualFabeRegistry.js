const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const {
  approveFabeEntries,
  createFabeApprovalArtifact,
  createFabeRegistry,
  selectApprovedFabe,
  validateProductStrategy
} = require("../visualOntology/fabeRegistry");
const { buildFactRegistry } = require("../services/promptFactRegistry");

function expect(condition, message) { if (!condition) throw new Error(message); }
function expectError(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

const entries = [
  { claimId: " fabe_001 ", feature: " 45-degree silicone tip ", advantage: " fits the lip edge ", benefit: " easier controlled application ", evidence: [{ type: " product_fact ", ref: " product_name " }], claimType: " unique ", priority: " primary " },
  { claimId: "fabe_002", feature: "verified brand", advantage: "consistent identity", benefit: "recognizable presentation", evidence: [{ type: "product_fact", ref: "brand_name" }], claimType: "assurance", priority: "secondary" }
];
const factRegistry = buildFactRegistry({ productName: "Velvet Lip Tint", brand: "Pilot Brand" });
const authority = createHmacArtifactAuthority({ keyId: "fabe-test-key", secret: "test-only-fabe-artifact-secret" });
const review = (approvedClaimIds = ["fabe_001", "fabe_002"]) => ({
  approvedClaimIds,
  factRegistry,
  productFactDigest: contentDigest(factRegistry),
  reviewId: "review_001",
  reviewerId: "operator_001",
  reviewedAt: "2026-08-04T00:00:00.000Z"
});

const pending = createFabeRegistry(entries);
expect(pending.every((entry) => entry.status === "pending" && entry.source === "user_submitted"), "New FABE entries must await user review");
expect(pending[0].claimId === "fabe_001" && pending[0].feature === "45-degree silicone tip", "FABE text must be canonical before approval");
const artifact = approveFabeEntries(pending, review(), authority);
const approved = selectApprovedFabe(JSON.parse(JSON.stringify(artifact)), authority);
expect(approved.length === 2, "Signed FABE approval must survive a JSON roundtrip");
expect(Object.isFrozen(approved) && Object.isFrozen(approved[0].evidence), "Verified FABE claims must be deeply frozen");
expect(artifact.parentDigests.join("") === contentDigest(factRegistry), "FABE approval must bind the canonical fact digest as its sole parent");

const directArtifact = createFabeApprovalArtifact(pending, review(), authority);
expect(selectApprovedFabe(directArtifact, authority).length === 2, "Direct signed approval must authorize every validated claim");
const oneClaimArtifact = approveFabeEntries(pending, review(["fabe_001"]), authority);
expect(selectApprovedFabe(oneClaimArtifact, authority).map((claim) => claim.claimId).join("") === "fabe_001", "Compatibility approval must retain selected-claim behavior");

expectError(() => createFabeRegistry(), "FABE_ENTRIES_INVALID");
expectError(() => createFabeRegistry("entries"), "FABE_ENTRIES_INVALID");
expectError(() => createFabeRegistry([{ ...entries[0], evidence: [] }]), "FABE_EVIDENCE_REQUIRED");
expectError(() => createFabeRegistry([...entries, { ...entries[0], claimId: "fabe_003" }, { ...entries[1], claimId: "fabe_004" }, { ...entries[1], claimId: "fabe_005" }]), "FABE_LIMIT_EXCEEDED");
expectError(() => createFabeRegistry([{ ...entries[0], claimId: "fabe_003" }, { ...entries[0], claimId: "fabe_004" }, { ...entries[0], claimId: "fabe_005" }]), "FABE_PRIMARY_LIMIT_EXCEEDED");
expectError(() => createFabeRegistry([entries[0], { ...entries[1], claimId: " fabe_001 " }]), "FABE_CLAIM_ID_DUPLICATE");
expectError(() => approveFabeEntries(pending, review(["unknown"]), authority), "FABE_APPROVED_CLAIM_UNKNOWN");
expectError(() => approveFabeEntries(pending, review(["fabe_001", " fabe_001 "]), authority), "FABE_REVIEW_DUPLICATE");
expectError(() => createFabeApprovalArtifact(pending, { ...review(), productFactDigest: "a".repeat(64) }, authority), "FABE_FACT_DIGEST_INVALID");
const unresolved = createFabeRegistry([{ ...entries[0], evidence: [{ type: "product_fact", ref: "missing_fact" }] }]);
expectError(() => createFabeApprovalArtifact(unresolved, review(), authority), "FABE_EVIDENCE_UNRESOLVED");

const forged = JSON.parse(JSON.stringify(artifact));
forged.payload.claims[0].benefit = "cures disease";
expectError(() => selectApprovedFabe(forged, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectError(() => selectApprovedFabe(pending, authority), "VISUAL_ARTIFACT_SCHEMA_INVALID");

const strategy = {
  productFacts: [{ factId: "fact_tip_shape", targetRole: "product_identity", sourceRole: "product_fact" }],
  audiences: [],
  useScenes: [],
  advantages: [],
  disadvantages: [],
  fabe: entries
};
expect(validateProductStrategy(strategy).fabe.every((entry) => entry.status === "pending"), "Product strategy FABE entries must remain pending");
expectError(() => validateProductStrategy({ ...strategy, audiences: "all" }), "PRODUCT_STRATEGY_ARRAY_INVALID");
expectError(() => validateProductStrategy({ ...strategy, extra: [] }), "PRODUCT_STRATEGY_SCHEMA_INVALID");
expectError(() => validateProductStrategy({ ...strategy, productFacts: [{ factId: "competitor_brand", targetRole: "product_brand", sourceRole: "competitor_reference" }] }), "PRODUCT_STRATEGY_REFERENCE_POLLUTION");

console.log(JSON.stringify({ ok: true, approved: approved.length }, null, 2));
