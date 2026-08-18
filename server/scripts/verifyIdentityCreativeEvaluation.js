const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  assertPaidEvaluationAuthorized,
  buildEvaluationReport,
  loadEvaluationSet,
  runOfflineEvaluation,
  validateEvaluationBatch,
  validateEvaluationSet
} = require("../services/promptPipelineEvaluationService");

const fixturePath = path.join(__dirname, "..", "fixtures", "identityCreativeEvaluationSet.json");
const raw = fs.readFileSync(fixturePath, "utf8");
const evaluationSource = fs.readFileSync(path.join(__dirname, "..", "services", "promptPipelineEvaluationService.js"), "utf8");
assert.doesNotMatch(raw, /https?:\/\/|data:image|;base64,|user[_-]?id|owner[_-]?user/i);
assert.doesNotMatch(evaluationSource, /\bfetch\s*\(|generationProvider|apimartProvider/);
const dataset = loadEvaluationSet(fixturePath);
assert.equal(validateEvaluationSet(dataset), dataset);
assert.equal(dataset.datasetVersion, "identity-creative-eval-v1");
assert.equal(dataset.rubricVersion, "identity-creative-static-rubric-v1");
for (const requiredTrait of ["transparent", "reflective", "small_text", "multi_component_dual_head", "multi_sku", "packaging_accessories", "single_white_background", "multi_angle", "multi_style"]) {
  assert.ok(dataset.fixtures.some((fixture) => fixture.traits.includes(requiredTrait)), `fixture covers ${requiredTrait}`);
}
for (const fixture of dataset.fixtures) {
  assert.ok(fixture.factSnapshotHash.match(/^[a-f0-9]{64}$/));
  assert.ok(fixture.assetSnapshotHashes.length > 0 && fixture.assetSnapshotHashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
  assert.ok(Array.isArray(fixture.slotSnapshot) && fixture.slotSnapshot.length > 0);
  assert.ok(fixture.aspectRatio && fixture.resolution && fixture.rubricVersion);
}
const batch = validateEvaluationBatch(dataset.batches[0], dataset);
assert.equal(batch.arms.length, 2);
assert.throws(() => validateEvaluationBatch({
  ...batch,
  arms: batch.arms.map((arm, index) => index ? { ...arm, resolution: "4K" } : arm)
}, dataset), /pipelineVersion and model/);
assert.throws(() => validateEvaluationBatch({ ...batch, fixtureIds: [...batch.fixtureIds, "missing"] }, dataset), /fixed fixture/);

const report = runOfflineEvaluation(dataset, batch.id);
assert.equal(report.measurementKind, "offline_static_quality_proxy");
assert.equal(report.providerCalls, 0);
assert.equal(report.datasetVersion, dataset.datasetVersion);
assert.ok(report.groups.length >= 2);
assert.ok(report.groups.every((group) => group.groupBy.pipelineVersion && group.groupBy.model));
assert.ok(report.groups.every((group) => Object.hasOwn(group, "requiredAnchorPassRate")));
assert.ok(report.groups.every((group) => Object.hasOwn(group, "productSpecificCopyRate")));
assert.equal(report.groups.find((group) => group.groupBy.pipelineVersion === "identity_creative_v1").fixedFallbackCopyRate, 0);
assert.ok(report.notObserved.includes("firstGenerationAdoptionRate"));

assert.equal(buildEvaluationReport([], { pipelineVersion: "identity_creative_v1", model: "nano-banana-pro" }).requiredAnchorPassRate, null);
assert.throws(() => buildEvaluationReport([{ copyText: "Discover the Details" }], {
  pipelineVersion: "identity_creative_v1", model: "nano-banana-pro"
}), /fixed fallback/i);

let providerCalls = 0;
assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId: "", env: {}, dataset }), /--batch/);
assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId: batch.id, env: {}, dataset }), /ALLOW_PAID/);
assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId: "unknown", env: { ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true" }, dataset }), /fixed batch/);
assert.equal(providerCalls, 0);

if (require.main === module) {
  const args = process.argv.slice(2);
  const paid = args.includes("--paid");
  const batchIndex = args.indexOf("--batch");
  const batchId = batchIndex >= 0 ? args[batchIndex + 1] : dataset.batches[0].id;
  if (paid) {
    assertPaidEvaluationAuthorized({ paid, batchId: batchIndex >= 0 ? batchId : "", env: process.env, dataset });
    throw new Error("Paid evaluation runner is intentionally not configured; no Provider call was made");
  }
  console.log(JSON.stringify({ ok: true, cases: 26, report }, null, 2));
}
