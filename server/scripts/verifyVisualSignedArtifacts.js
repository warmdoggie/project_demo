const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const {
  createFabeApprovalArtifact,
  createFabeRegistry,
  selectApprovedFabe
} = require("../visualOntology/fabeRegistry");
const {
  createPatternSelectionArtifact,
  validatePatternSelectionArtifact
} = require("../visualOntology/patternCatalog");
const {
  createPreparedManifestArtifact,
  validatePreparedManifestArtifact
} = require("../visualOntology/sampleManifest");
const { buildFactRegistry } = require("../services/promptFactRegistry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectCode(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

function roundtrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function resign(artifact, signingAuthority, parentDigests = artifact.parentDigests) {
  return signingAuthority.sign({
    artifactType: artifact.artifactType,
    payloadSchemaVersion: artifact.payloadSchemaVersion,
    payload: artifact.payload,
    parentDigests,
    reviewerId: artifact.reviewerId,
    signedAt: artifact.signedAt
  });
}

function perceptualHash(index) {
  return `${index.toString(2).padStart(5, "0").repeat(12)}0000`
    .match(/.{4}/g)
    .map((bits) => Number.parseInt(bits, 2).toString(16))
    .join("");
}

function realManifest() {
  const categories = ["cosmetics", "home", "electronics", "apparel", "sports"];
  const evidenceLevels = ["verified_performance", "platform_signal", "curated_reference", "ordinary_competitor", "own_product", "generated_candidate"];
  const samples = [];
  for (let listingIndex = 0; listingIndex < 15; listingIndex += 1) {
    const category = categories[listingIndex % categories.length];
    const listingId = `listing_${category}_${String(listingIndex + 1).padStart(3, "0")}`;
    for (let imageIndex = 0; imageIndex < 2; imageIndex += 1) {
      const sampleIndex = listingIndex * 2 + imageIndex;
      const sampleId = `sample_${category}_${String(sampleIndex + 1).padStart(3, "0")}`;
      samples.push({
        sampleId,
        listingId,
        normalizedCategory: category,
        sourceType: "local_synthetic",
        assetRef: `local://synthetic/${sampleId}.png`,
        slot: imageIndex === 0 ? "hero" : "product_detail",
        evidenceLevel: evidenceLevels[sampleIndex % evidenceLevels.length],
        sha256: contentDigest({ sampleId }),
        perceptualHash: perceptualHash(sampleIndex + 1),
        productFamilyId: `family_${listingIndex + 1}`,
        sourceUrlOrInternalSource: `local://source/${sampleId}`,
        capturedAt: "2026-08-04T00:00:00.000Z",
        width: 1200,
        height: 1200,
        reviewStatus: "approved",
        rightsStatus: "owned",
        rightsReviewedBy: "rights_reviewer_001",
        rightsReviewedAt: "2026-08-04T00:00:00.000Z"
      });
    }
  }
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion: "temu-pilot-synthetic-v2",
    platform: "TEMU",
    provenanceRecords: [{
      refId: "reference_ppt_slide_12",
      source: "reviewed_cosmetics_patterns.pptx#slide=12",
      rightsStatus: "approved_internal_research",
      reviewStatus: "approved",
      reviewedBy: "rights_reviewer_001",
      reviewedAt: "2026-08-04T00:00:00.000Z"
    }],
    samples
  };
}

const authority = createHmacArtifactAuthority({ keyId: "signed-artifacts-test-key", secret: "test-only-signed-artifact-authority-secret" });
const factRegistry = buildFactRegistry({
  productName: "Velvet Lip Tint",
  brand: "Pilot Brand"
});
const registry = createFabeRegistry([
  {
    claimId: " claim_hero ",
    feature: " velvet applicator ",
    advantage: " controlled coverage ",
    benefit: " precise lip application ",
    evidence: [{ type: " product_fact ", ref: " product_name " }],
    claimType: "unique",
    priority: "primary"
  },
  {
    claimId: "claim_brand",
    feature: "verified brand",
    advantage: "consistent identity",
    benefit: "recognizable presentation",
    evidence: [{ type: "product_fact", ref: "brand_name" }],
    claimType: "assurance",
    priority: "secondary"
  }
]);
const fabeArtifact = roundtrip(createFabeApprovalArtifact(registry, {
  approvedClaimIds: ["claim_hero", "claim_brand"],
  factRegistry,
  productFactDigest: contentDigest(factRegistry),
  reviewId: "fabe_review_001",
  reviewerId: "reviewer_001",
  reviewedAt: "2026-08-04T01:00:00.000Z"
}, authority));
expect(selectApprovedFabe(fabeArtifact, authority).length === 2, "Signed FABE approval must survive a JSON roundtrip");

const manifest = realManifest();
const assignments = Object.fromEntries([...new Set(manifest.samples.map((sample) => sample.listingId))]
  .map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
const preparedArtifact = roundtrip(createPreparedManifestArtifact(manifest, assignments, {
  reviewId: "manifest_review_001",
  reviewerId: "reviewer_002",
  reviewedAt: "2026-08-04T02:00:00.000Z"
}, authority));
expect(preparedArtifact.artifactVersion === "visual-pilot-artifact-v2", "Prepared manifest must be an authenticated v2 envelope");
const prepared = validatePreparedManifestArtifact(preparedArtifact, authority);
expect(prepared.samples.length === 30, "Signed prepared manifest must retain all 30 samples");

const patternArtifact = roundtrip(createPatternSelectionArtifact({
  patternId: "cosmetics.hero.product_effect.v0",
  category: "cosmetics",
  slotId: "hero",
  preparedManifestArtifact: preparedArtifact,
  preparedManifestDigest: preparedArtifact.payloadDigest
}, {
  reviewId: "pattern_review_001",
  reviewerId: "reviewer_003",
  reviewedAt: "2026-08-04T03:00:00.000Z"
}, authority));
const context = {
  category: "cosmetics",
  slotId: "hero",
  sampleId: "sample_cosmetics_001",
  preparedManifestArtifact: preparedArtifact
};
expect(validatePatternSelectionArtifact(patternArtifact, context, authority).mode === "pattern", "Approved pattern selection must validate");

const noPatternArtifact = roundtrip(createPatternSelectionArtifact({
  category: "home",
  slotId: "hero",
  reason: "No approved home hero pattern exists",
  knownBiases: ["cosmetics-only reference catalog"],
  preparedManifestArtifact: preparedArtifact,
  preparedManifestDigest: preparedArtifact.payloadDigest
}, {
  reviewId: "pattern_review_002",
  reviewerId: "reviewer_003",
  reviewedAt: "2026-08-04T03:05:00.000Z"
}, authority));
expect(validatePatternSelectionArtifact(noPatternArtifact, {
  category: "home",
  slotId: "hero",
  sampleId: "sample_home_003",
  preparedManifestArtifact: preparedArtifact
}, authority).mode === "no_pattern_control", "Unsupported home hero selection must use the explicit no-pattern control");

const forged = roundtrip(fabeArtifact);
forged.payload.claims[0].benefit = "cures disease";
expectCode(() => selectApprovedFabe(forged, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const inventedPattern = roundtrip(patternArtifact);
inventedPattern.payload.patternId = "home.hero.invented.v0";
expectCode(() => validatePatternSelectionArtifact(inventedPattern, context, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const wrongAuthority = createHmacArtifactAuthority({ keyId: "wrong-key", secret: "wrong-test-secret" });
expectCode(() => selectApprovedFabe(fabeArtifact, wrongAuthority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const forgedReviewer = roundtrip(fabeArtifact);
forgedReviewer.reviewerId = "forged_reviewer";
expectCode(() => selectApprovedFabe(forgedReviewer, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const wrongFabeParent = roundtrip(fabeArtifact);
wrongFabeParent.parentDigests = [preparedArtifact.payloadDigest];
expectCode(() => selectApprovedFabe(resign(wrongFabeParent, authority), authority), "VISUAL_ARTIFACT_PARENT_INVALID");

const alteredRights = roundtrip(preparedArtifact);
alteredRights.payload.rights.samples[0].rightsStatus = "approved_internal_research";
expectCode(() => validatePreparedManifestArtifact(resign(alteredRights, authority), authority), "VISUAL_PREPARED_MANIFEST_CONTENT_INVALID");

const firstSample = prepared.samples[0];
const undersizedPayload = {
  ...roundtrip(prepared),
  samples: [roundtrip(firstSample)],
  assignments: { [firstSample.listingId]: "discovery" },
  summary: {
    imageCount: 1,
    listingCount: 1,
    categoryCount: 1,
    datasetVersion: prepared.datasetVersion,
    categoryCounts: { [firstSample.normalizedCategory]: 1 },
    slotCounts: { [firstSample.slot]: 1 },
    singleSuiteCounts: { single: 1, suite: 0 },
    evidenceLevelCounts: { [firstSample.evidenceLevel]: 1 },
    nearDuplicateGroups: []
  },
  partitionCounts: { discovery: 1, validation: 0, golden: 0 },
  duplicateComponents: { exact: [], perceptual: [] },
  rights: { samples: [roundtrip(prepared.rights.samples[0])], provenanceRecords: roundtrip(prepared.rights.provenanceRecords) }
};
const undersizedArtifact = authority.sign({
  artifactType: preparedArtifact.artifactType,
  payloadSchemaVersion: preparedArtifact.payloadSchemaVersion,
  payload: undersizedPayload,
  parentDigests: [],
  reviewerId: preparedArtifact.reviewerId,
  signedAt: preparedArtifact.signedAt
});
expectCode(() => validatePreparedManifestArtifact(undersizedArtifact, authority), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");

const signedInventedPattern = roundtrip(patternArtifact);
signedInventedPattern.payload.patternId = "home.hero.invented.v0";
signedInventedPattern.payload.patternDigest = contentDigest({ invented: true });
expectCode(() => validatePatternSelectionArtifact(resign(signedInventedPattern, authority), context, authority), "VISUAL_PATTERN_NOT_FOUND");

expectCode(() => validatePatternSelectionArtifact(patternArtifact, {
  category: "cosmetics",
  slotId: "product_detail",
  sampleId: "sample_cosmetics_002",
  preparedManifestArtifact: preparedArtifact
}, authority), "VISUAL_PATTERN_SELECTION_INVALID");

const wrongScopePattern = roundtrip(patternArtifact);
wrongScopePattern.payload.category = "home";
expectCode(() => validatePatternSelectionArtifact(resign(wrongScopePattern, authority), {
  category: "home",
  slotId: "hero",
  sampleId: "sample_home_003",
  preparedManifestArtifact: preparedArtifact
}, authority), "VISUAL_PATTERN_SCOPE_INVALID");

const wrongPatternParent = roundtrip(patternArtifact);
wrongPatternParent.parentDigests = [fabeArtifact.payloadDigest];
expectCode(() => validatePatternSelectionArtifact(resign(wrongPatternParent, authority), context, authority), "VISUAL_ARTIFACT_PARENT_INVALID");

const alteredPatternRights = roundtrip(patternArtifact);
alteredPatternRights.payload.rightsRefs = [];
expectCode(() => validatePatternSelectionArtifact(resign(alteredPatternRights, authority), context, authority), "VISUAL_PATTERN_RIGHTS_INVALID");

expectCode(() => createFabeRegistry([
  { ...registry[0], claimId: "duplicate_claim" },
  { ...registry[1], claimId: " duplicate_claim " }
]), "FABE_CLAIM_ID_DUPLICATE");
expectCode(() => selectApprovedFabe([{ ...registry[0], status: "approved", source: "user_verified" }], authority), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expectCode(() => validatePatternSelectionArtifact(patternArtifact, {
  category: "cosmetics",
  slotId: "hero",
  sampleId: "sample_home_003",
  preparedManifestArtifact: preparedArtifact
}, authority), "VISUAL_PATTERN_TASK_SAMPLE_MISMATCH");

expectCode(() => createPatternSelectionArtifact({
  category: "cosmetics",
  slotId: "hero",
  reason: "Force unsupported control",
  knownBiases: ["invalid control"],
  preparedManifestArtifact: preparedArtifact,
  preparedManifestDigest: preparedArtifact.payloadDigest
}, {
  reviewId: "pattern_review_003",
  reviewerId: "reviewer_003",
  reviewedAt: "2026-08-04T03:10:00.000Z"
}, authority), "VISUAL_PATTERN_CONTROL_INVALID");

expectCode(() => createPatternSelectionArtifact({
  patternId: "   ",
  category: "home",
  slotId: "hero",
  reason: "Do not reinterpret an invalid pattern id as a control",
  knownBiases: ["invalid pattern id"],
  preparedManifestArtifact: preparedArtifact,
  preparedManifestDigest: preparedArtifact.payloadDigest
}, {
  reviewId: "pattern_review_004",
  reviewerId: "reviewer_003",
  reviewedAt: "2026-08-04T03:15:00.000Z"
}, authority), "VISUAL_PATTERN_SELECTION_INVALID");

console.log(JSON.stringify({ ok: true, claims: 2, samples: 30, selections: 2 }, null, 2));
