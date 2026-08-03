const fixtures = require("../fixtures/visual-ontology-pilot-fixtures.json");
const { partitionByListing, summarizeManifest, validateSampleManifest } = require("../visualOntology/sampleManifest");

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

console.log(JSON.stringify({ ok: true, samples: manifest.samples.length }, null, 2));
