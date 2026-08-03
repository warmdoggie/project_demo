const { approveFabeEntries, createFabeRegistry, selectApprovedFabe, validateProductStrategy } = require("../visualOntology/fabeRegistry");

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
  { claimId: "fabe_001", feature: "45-degree silicone tip", advantage: "fits the lip edge", benefit: "easier controlled application", evidence: [{ type: "product_fact", ref: "fact_tip_shape" }], claimType: "unique", priority: "primary" },
  { claimId: "fabe_002", feature: "portable tube", advantage: "small package", benefit: "easy to carry", evidence: [{ type: "product_image", ref: "sample_001" }], claimType: "common", priority: "secondary" }
];
const strategy = {
  productFacts: [{ factId: "fact_tip_shape", targetRole: "product_identity", sourceRole: "product_fact" }],
  audiences: [],
  useScenes: [],
  advantages: [],
  disadvantages: [],
  fabe: entries
};

const pending = createFabeRegistry(entries);
expect(selectApprovedFabe(pending).length === 0, "Pending FABE entries must not compile");
expect(pending.every((entry) => entry.status === "pending" && entry.source === "user_submitted"), "New FABE entries must await user review");
const review = (approvedClaimIds) => ({ approvedClaimIds, reviewId: "review_001", reviewer: "operator_001", reviewedAt: "2026-08-03T00:00:00.000Z" });
const approved = approveFabeEntries(pending, review(["fabe_001", "fabe_002"]));
expect(selectApprovedFabe(approved).length === 2, "Reviewed FABE entries must compile");
expect(approved.every((entry) => entry.status === "approved" && entry.source === "user_verified"), "Approval must mark reviewed entries as user verified");

expectError(() => createFabeRegistry(), "FABE_ENTRIES_INVALID");
expectError(() => createFabeRegistry("entries"), "FABE_ENTRIES_INVALID");
expectError(() => createFabeRegistry([{ ...entries[0], evidence: [] }]), "FABE_EVIDENCE_REQUIRED");
expectError(() => createFabeRegistry([...entries, { ...entries[0], claimId: "fabe_003" }, { ...entries[1], claimId: "fabe_004" }, { ...entries[1], claimId: "fabe_005" }]), "FABE_LIMIT_EXCEEDED");
expectError(() => createFabeRegistry([{ ...entries[0], claimId: "fabe_003" }, { ...entries[0], claimId: "fabe_004" }, { ...entries[0], claimId: "fabe_005" }]), "FABE_PRIMARY_LIMIT_EXCEEDED");
expectError(() => createFabeRegistry([entries[0], { ...entries[1], claimId: "fabe_001" }]), "FABE_CLAIM_ID_DUPLICATE");
expectError(() => approveFabeEntries(pending, "approved"), "FABE_REVIEW_INVALID");
expectError(() => approveFabeEntries(pending, { approvedClaimIds: "fabe_001" }), "FABE_REVIEW_INVALID");
expectError(() => approveFabeEntries(pending, review(["unknown"])), "FABE_APPROVED_CLAIM_UNKNOWN");
expectError(() => approveFabeEntries(pending, review(["fabe_001", "fabe_001"])), "FABE_REVIEW_DUPLICATE");
expectError(() => approveFabeEntries(pending, { approvedClaimIds: [], reviewer: "operator" }), "FABE_REVIEW_INVALID");
expectError(() => approveFabeEntries(pending, { approvedClaimIds: [""] }), "FABE_REVIEW_INVALID");
expectError(() => approveFabeEntries(pending, { approvedClaimIds: [1] }), "FABE_REVIEW_INVALID");
expectError(() => approveFabeEntries([pending[0], { ...pending[0] }], review(["fabe_001"])), "FABE_CLAIM_ID_DUPLICATE");
expectError(() => approveFabeEntries([{ ...pending[0], status: "approved", source: "user_verified" }], review(["fabe_001"])), "FABE_REGISTRY_STATE_INVALID");
expectError(() => selectApprovedFabe([{ ...pending[0], status: "approved" }]), "FABE_REGISTRY_STATE_INVALID");
expectError(() => selectApprovedFabe([{ ...approved[0], evidence: [] }]), "FABE_EVIDENCE_REQUIRED");
expectError(() => selectApprovedFabe([{ ...approved[0], approvalArtifact: undefined }]), "FABE_APPROVAL_ARTIFACT_REQUIRED");

const callerStatus = createFabeRegistry([{ ...entries[0], status: "approved", source: "user_verified" }]);
expect(callerStatus[0].status === "pending" && callerStatus[0].source === "user_submitted", "Callers cannot bypass FABE review state");
expect(validateProductStrategy(strategy).fabe.every((entry) => entry.status === "pending"), "Product strategy FABE entries must be pending");
expectError(() => validateProductStrategy({ ...strategy, audiences: "all" }), "PRODUCT_STRATEGY_ARRAY_INVALID");
expectError(() => validateProductStrategy({ ...strategy, extra: [] }), "PRODUCT_STRATEGY_SCHEMA_INVALID");
expectError(() => validateProductStrategy({ ...strategy, productFacts: [{ factId: "competitor_brand", targetRole: "product_brand", sourceRole: "competitor_reference" }] }), "PRODUCT_STRATEGY_REFERENCE_POLLUTION");
expectError(() => validateProductStrategy({ ...strategy, productFacts: [{ factId: "reference_copy", targetRole: "product_copy", sourceRole: "style_reference" }] }), "PRODUCT_STRATEGY_REFERENCE_POLLUTION");
const inheritedStrategy = Object.create(strategy);
expectError(() => validateProductStrategy(inheritedStrategy), "PRODUCT_STRATEGY_SCHEMA_INVALID");

console.log(JSON.stringify({ ok: true, approved: 2 }, null, 2));
