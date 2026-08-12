const fixtures = require("../fixtures/visual-ontology-pilot-fixtures.json");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { createPreparedManifestArtifact, partitionByListing, summarizeManifest, validatePreparedManifestArtifact, validateRealPilotManifest, validateSampleManifest } = require("../visualOntology/sampleManifest");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectError(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return;
  }
  throw new Error(`Expected ${code} to be rejected`);
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function realManifest() {
  const categories = ["face", "brow", "eye", "lip", "skincare"];
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion: "sample-manifest-verifier-v2",
    platform: "TEMU",
    provenanceRecords: [],
    samples: Array.from({ length: 30 }, (_, index) => {
      const listingIndex = Math.floor(index / 2);
      const category = categories[listingIndex % categories.length];
      const sampleId = `real_sample_${String(index + 1).padStart(3, "0")}`;
      return {
        sampleId,
        listingId: `real_listing_${String(listingIndex + 1).padStart(3, "0")}`,
        normalizedCategory: category,
        sourceType: "local_synthetic",
        assetRef: `local://synthetic/${sampleId}.png`,
        slot: index % 2 === 0 ? "hero" : "product_detail",
        evidenceLevel: "own_product",
        sha256: contentDigest({ sampleId }),
        perceptualHash: `${(index + 1).toString(2).padStart(5, "0").repeat(12)}0000`.match(/.{4}/g).map((bits) => Number.parseInt(bits, 2).toString(16)).join(""),
        productFamilyId: `family_${listingIndex + 1}`,
        sourceUrlOrInternalSource: `local://source/${sampleId}`,
        capturedAt: "2026-08-04T00:00:00.000Z",
        width: 1200,
        height: 1200,
        reviewStatus: "approved",
        rightsStatus: "owned",
        rightsReviewedBy: "rights_reviewer_001",
        rightsReviewedAt: "2026-08-04T00:00:00.000Z"
      };
    })
  };
}

const fixtureBeforeSummary = JSON.stringify(fixtures.manifest);
const manifest = validateSampleManifest(fixtures.manifest);
const arrayHash = copy(fixtures.manifest);
arrayHash.samples[0].sha256 = [fixtures.manifest.samples[0].sha256];
expectError(() => validateSampleManifest(arrayHash), "SAMPLE_HASH_INVALID");

const partitions = partitionByListing(manifest, fixtures.splitAssignments);
const listingSplits = new Map();
for (const [split, samples] of Object.entries(partitions)) {
  for (const sample of samples) {
    const previous = listingSplits.get(sample.listingId);
    expect(!previous || previous === split, "A listing cannot leak across splits");
    listingSplits.set(sample.listingId, split);
  }
}
expect(partitions.golden.length === 2 && partitions.discovery.length === 2 && partitions.validation.length === 2, "Fixtures partition by listing into governed splits");

const summary = summarizeManifest(fixtures.manifest);
expect(JSON.stringify(fixtures.manifest) === fixtureBeforeSummary, "Summaries must not mutate the manifest");
expect(summary.categoryCounts.cosmetics === 2 && summary.categoryCounts.home === 2, "Summary counts categories");
expect(summary.slotCounts.hero === 2 && summary.slotCounts.model === 1, "Summary counts slots");
expect(summary.singleSuiteCounts.single === 4 && summary.singleSuiteCounts.suite === 2, "Summary counts single and suite samples");
expect(Object.values(summary.evidenceLevelCounts).every((count) => count === 1), "Fixtures cover each evidence level exactly once");
expect(summary.nearDuplicateGroups.length === 1, "Near perceptual hashes form one near-duplicate group");
expect(
  summary.nearDuplicateGroups[0].sampleIds.join(",") === "sample_cosmetics_lip_detail_001,sample_cosmetics_lip_hero_001",
  "Near perceptual hashes group the expected samples deterministically"
);
expect(
  !summary.nearDuplicateGroups.some((group) => group.sampleIds.includes("sample_home_lifestyle_001")),
  "Distant perceptual hashes do not join a near-duplicate group"
);

const duplicateId = copy(fixtures.manifest);
duplicateId.samples.push({ ...duplicateId.samples[0] });
expectError(() => validateSampleManifest(duplicateId), "SAMPLE_ID_DUPLICATE");

const invalidEvidence = copy(fixtures.manifest);
invalidEvidence.samples[0].evidenceLevel = "unreviewed";
expectError(() => validateSampleManifest(invalidEvidence), "SAMPLE_EVIDENCE_INVALID");

const invalidHash = copy(fixtures.manifest);
invalidHash.samples[0].sha256 = "not-a-sha256";
expectError(() => validateSampleManifest(invalidHash), "SAMPLE_HASH_INVALID");

const invalidPerceptualHash = copy(fixtures.manifest);
invalidPerceptualHash.samples[0].perceptualHash = "0123456789ABCDEf";
expectError(() => validateSampleManifest(invalidPerceptualHash), "SAMPLE_PERCEPTUAL_HASH_INVALID");

const invalidManifest = copy(fixtures.manifest);
invalidManifest.samples = {};
expectError(() => validateSampleManifest(invalidManifest), "SAMPLE_MANIFEST_SAMPLES_INVALID");
expectError(() => validateSampleManifest([]), "SAMPLE_MANIFEST_INVALID");

const invalidSample = copy(fixtures.manifest);
invalidSample.samples[0] = [];
expectError(() => validateSampleManifest(invalidSample), "SAMPLE_INVALID");

const missingIdentifier = copy(fixtures.manifest);
missingIdentifier.samples[0].slot = " ";
expectError(() => validateSampleManifest(missingIdentifier), "SAMPLE_METADATA_REQUIRED");

const undeclaredDuplicate = copy(fixtures.manifest);
undeclaredDuplicate.samples.push({
  ...undeclaredDuplicate.samples[0],
  sampleId: "sample_cosmetics_lip_hero_copy_001",
  perceptualHash: "1111111111111111"
});
expectError(() => validateSampleManifest(undeclaredDuplicate), "SAMPLE_SHA256_DUPLICATE_UNDECLARED");

const selfDuplicate = copy(fixtures.manifest);
selfDuplicate.samples[0].duplicateOf = selfDuplicate.samples[0].sampleId;
expectError(() => validateSampleManifest(selfDuplicate), "SAMPLE_DUPLICATE_SELF_REFERENCE");

const duplicateChain = copy(fixtures.manifest);
duplicateChain.samples.push({
  ...duplicateChain.samples[0],
  sampleId: "sample_cosmetics_lip_hero_copy_001",
  duplicateOf: "sample_cosmetics_lip_hero_001"
});
duplicateChain.samples.push({
  ...duplicateChain.samples[0],
  sampleId: "sample_cosmetics_lip_hero_copy_002",
  duplicateOf: "sample_cosmetics_lip_hero_copy_001"
});
expectError(() => validateSampleManifest(duplicateChain), "SAMPLE_DUPLICATE_CHAIN_INVALID");

const duplicateManifest = copy(fixtures.manifest);
duplicateManifest.samples.push({
  ...duplicateManifest.samples[0],
  sampleId: "sample_cosmetics_lip_hero_copy_001",
  duplicateOf: "sample_cosmetics_lip_hero_001",
  perceptualHash: "0123456789abcdef"
});
const duplicateSummary = summarizeManifest(duplicateManifest);
expect(duplicateSummary.nearDuplicateGroups.some((group) => group.sampleIds.includes("sample_cosmetics_lip_hero_001") && group.sampleIds.includes("sample_cosmetics_lip_hero_copy_001")), "Exact perceptual matches form near-duplicate groups");

const missingSplit = { ...fixtures.splitAssignments };
delete missingSplit.listing_home_storage_001;
expectError(() => partitionByListing(manifest, missingSplit), "SAMPLE_SPLIT_REQUIRED");
expectError(() => partitionByListing(manifest, []), "SAMPLE_SPLIT_ASSIGNMENTS_INVALID");
expectError(() => partitionByListing(manifest, { ...fixtures.splitAssignments, listing_home_storage_001: "training" }), "SAMPLE_SPLIT_INVALID");

const real = realManifest();
const realAssignments = Object.fromEntries([...new Set(real.samples.map((sample) => sample.listingId))]
  .map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
const authority = createHmacArtifactAuthority({ keyId: "manifest-test-key", secret: "test-only-manifest-artifact-secret" });
const review = { reviewId: "manifest_review_001", reviewerId: "reviewer_001", reviewedAt: "2026-08-04T01:00:00.000Z" };

const whitespaceFamilyLeakage = copy(real);
whitespaceFamilyLeakage.samples[0].productFamilyId = "shared_family";
whitespaceFamilyLeakage.samples[4].productFamilyId = " shared_family ";
expectError(
  () => createPreparedManifestArtifact(whitespaceFamilyLeakage, realAssignments, review, authority),
  "SAMPLE_SPLIT_COMPONENT_LEAKAGE"
);

const provenanceRecord = (refId) => ({
  refId,
  source: `local://provenance/${refId.trim()}`,
  rightsStatus: "owned",
  reviewStatus: "approved",
  reviewedBy: "rights_reviewer_001",
  reviewedAt: "2026-08-04T00:00:00.000Z"
});
const whitespaceProvenanceDuplicates = copy(real);
whitespaceProvenanceDuplicates.provenanceRecords = [provenanceRecord("prov_1"), provenanceRecord(" prov_1 ")];
expectError(
  () => createPreparedManifestArtifact(whitespaceProvenanceDuplicates, realAssignments, review, authority),
  "SAMPLE_REAL_PILOT_PROVENANCE_INVALID"
);

const canonicalIdentityManifest = copy(real);
canonicalIdentityManifest.samples[0].productFamilyId = " family_1 ";
canonicalIdentityManifest.provenanceRecords = [provenanceRecord(" canonical_ref ")];
const canonicalIdentityArtifact = createPreparedManifestArtifact(canonicalIdentityManifest, realAssignments, review, authority);
expect(canonicalIdentityArtifact.payload.samples[0].productFamilyId === "family_1", "Signed sample family ids must be canonical");
expect(canonicalIdentityArtifact.payload.provenanceRecords[0].refId === "canonical_ref", "Signed provenance ref ids must be canonical");
expect(canonicalIdentityArtifact.payload.rights.provenanceRecords[0].refId === "canonical_ref", "Signed rights refs must reuse the canonical provenance identity");

function resignPrepared(artifact) {
  return authority.sign({
    artifactType: artifact.artifactType,
    payloadSchemaVersion: artifact.payloadSchemaVersion,
    payload: artifact.payload,
    parentDigests: artifact.parentDigests,
    reviewerId: artifact.reviewerId,
    signedAt: artifact.signedAt
  });
}

const nonCanonicalSignedFamily = copy(canonicalIdentityArtifact);
nonCanonicalSignedFamily.payload.samples[0].productFamilyId = " family_1 ";
expectError(() => validatePreparedManifestArtifact(resignPrepared(nonCanonicalSignedFamily), authority), "VISUAL_PREPARED_MANIFEST_CONTENT_INVALID");

const nonCanonicalSignedProvenance = copy(canonicalIdentityArtifact);
nonCanonicalSignedProvenance.payload.provenanceRecords[0].refId = " canonical_ref ";
nonCanonicalSignedProvenance.payload.rights.provenanceRecords[0].refId = " canonical_ref ";
expectError(() => validatePreparedManifestArtifact(resignPrepared(nonCanonicalSignedProvenance), authority), "VISUAL_PREPARED_MANIFEST_CONTENT_INVALID");

const preparedArtifact = createPreparedManifestArtifact(real, realAssignments, review, authority);
const prepared = validatePreparedManifestArtifact(copy(preparedArtifact), authority);
expect(prepared.samples.length === 30 && prepared.platform === "TEMU", "Signed prepared manifest must preserve the complete real corpus");
expect(Object.isFrozen(prepared) && Object.isFrozen(prepared.samples[0]), "Verified prepared manifest payload must be deeply frozen");

const alteredSummary = copy(preparedArtifact);
alteredSummary.payload.summary.imageCount = 29;
const resignedSummary = authority.sign({
  artifactType: alteredSummary.artifactType,
  payloadSchemaVersion: alteredSummary.payloadSchemaVersion,
  payload: alteredSummary.payload,
  parentDigests: alteredSummary.parentDigests,
  reviewerId: alteredSummary.reviewerId,
  signedAt: alteredSummary.signedAt
});
expectError(() => validatePreparedManifestArtifact(resignedSummary, authority), "VISUAL_PREPARED_MANIFEST_CONTENT_INVALID");

function corpusWithCounts(listingCount, categoryCount) {
  const categories = ["face", "brow", "eye", "lip", "skincare", "hair"];
  const corpus = copy(real);
  corpus.samples.forEach((sample, index) => {
    const listingIndex = index % listingCount;
    sample.listingId = `boundary_listing_${String(listingIndex + 1).padStart(3, "0")}`;
    sample.productFamilyId = `boundary_family_${String(listingIndex + 1).padStart(3, "0")}`;
    sample.normalizedCategory = categories[listingIndex % categoryCount];
  });
  return corpus;
}
function oneSplitAssignments(corpus) {
  return Object.fromEntries([...new Set(corpus.samples.map((sample) => sample.listingId))].map((listingId) => [listingId, "discovery"]));
}

const boundaryCorpora = [[12, 4], [12, 5], [20, 4], [20, 5]].map(([listingCount, categoryCount]) => {
  const corpus = corpusWithCounts(listingCount, categoryCount);
  expect(validateRealPilotManifest(corpus).samples.length === 30, `${listingCount}-listing/${categoryCount}-category raw boundary must pass`);
  const artifact = createPreparedManifestArtifact(corpus, oneSplitAssignments(corpus), {
    ...review,
    reviewId: `boundary_review_${listingCount}_${categoryCount}`
  }, authority);
  const validated = validatePreparedManifestArtifact(artifact, authority);
  expect(validated.summary.listingCount === listingCount && validated.summary.categoryCount === categoryCount,
    `${listingCount}-listing/${categoryCount}-category signed boundary must pass`);
  return validated;
});

const tooFewCategories = corpusWithCounts(12, 3);
const tooManyListings = corpusWithCounts(21, 5);
const tooManyCategories = corpusWithCounts(20, 6);
expectError(() => validateRealPilotManifest(tooFewCategories), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
expectError(() => validateRealPilotManifest(tooManyListings), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
expectError(() => validateRealPilotManifest(tooManyCategories), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
const resignedTooManyListings = copy(preparedArtifact);
resignedTooManyListings.payload.samples = tooManyListings.samples;
expectError(() => validatePreparedManifestArtifact(resignPrepared(resignedTooManyListings), authority), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
const resignedTooManyCategories = copy(preparedArtifact);
resignedTooManyCategories.payload.samples = tooManyCategories.samples;
expectError(() => validatePreparedManifestArtifact(resignPrepared(resignedTooManyCategories), authority), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");

console.log(JSON.stringify({
  ok: true,
  samples: manifest.samples.length,
  signedSamples: prepared.samples.length,
  corpusBounds: {
    listings: [Math.min(...boundaryCorpora.map((item) => item.summary.listingCount)), Math.max(...boundaryCorpora.map((item) => item.summary.listingCount))],
    categories: [Math.min(...boundaryCorpora.map((item) => item.summary.categoryCount)), Math.max(...boundaryCorpora.map((item) => item.summary.categoryCount))],
    rejected: { listings: 21, categories: [3, 6] }
  }
}, null, 2));
