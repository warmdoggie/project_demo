const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";
process.env.OBJECT_STORAGE_DRIVER = "local";

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-identity-fidelity-report-"));
  const storage = require("../repositories/storageRepository");
  await storage.ensureDatabase();
  const identity = {
    schemaVersion: "product-identity-ir-v2",
    canonicalPrimaryAssetId: "asset_product",
    referenceAssets: [{ assetId: "asset_product", role: "canonical_product_identity", order: 0, view: "front", confidence: 0.99 }],
    components: [{
      componentId: "neck_band", type: "band", name: "Neck band", parentComponentId: null,
      geometry: "narrow ring", proportions: "thin", material: "metal", color: "gold",
      evidence: [{ assetId: "asset_product", region: [0.2, 0.2, 0.8, 0.4], confidence: 0.96 }]
    }],
    relations: [], textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: [],
    verifiedFacts: {}, visualObservations: [], mustPreserve: ["asset_product", "neck_band"],
    allowedChanges: [], uncertainties: []
  };
  const resolvedCreative = {
    productCount: 1, grouping: "single", cameraView: "front", elevation: "eye_level",
    compositionFamily: "editorial", contactSurface: "none",
    copy: { source: "none", text: null, factRef: null }
  };
  const job = {
    id: "job_identity", taskId: "task_identity", pipelineVersion: "identity_creative_v1",
    promptOptimizationItemId: "item_identity", status: "verifying",
    operationMode: "guided_edit",
    slots: [{ id: "slot_identity", status: "verifying", versionId: "version_identity", assetId: "asset_generated" }]
  };
  await storage.updateDatabase((db) => ({
    ...db,
    tasks: [{ id: "task_identity", ownerUserId: "designer", status: "generating" }, ...db.tasks],
    assets: [
      { id: "asset_product", taskId: "task_identity", url: "/mock/product.png" },
      { id: "asset_generated", taskId: "task_identity", url: "/mock/generated.png" },
      ...db.assets
    ],
    promptOptimizationPlans: [{
      id: "plan_identity", taskId: "task_identity", pipelineVersion: "identity_creative_v1",
      status: "confirmed", productIdentityIr: identity
    }, ...db.promptOptimizationPlans],
    promptOptimizationItems: [{
      id: "item_identity", planId: "plan_identity", taskId: "task_identity",
      pipelineVersion: "identity_creative_v1", standardAssetIds: ["asset_product"],
      lockedFacts: ["neck_band"], englishAdCopy: "", resolvedCreative,
      hardRequirements: {}, copy: resolvedCreative.copy
    }, ...db.promptOptimizationItems],
    generationJobs: [job, ...db.generationJobs],
    generatedVersions: [{
      id: "version_identity", taskId: "task_identity", jobId: "job_identity",
      assetId: "asset_generated", promptOptimizationItemId: "item_identity",
      verificationStatus: "pending"
    }, ...db.generatedVersions]
  }));

  const provider = require("../providers/fidelityProvider");
  const originalVerify = provider.verifyProductFidelity;
  provider.verifyProductFidelity = async (input) => ({
    provider: "mock",
    checks: [{
      anchorId: "neck_band", required: false, expected: "provider overwrite", actual: "missing",
      status: "failed", confidence: 0.98,
      evidence: [{ assetId: input.generatedAsset.id, region: [0.2, 0.2, 0.8, 0.4], confidence: 0.98 }]
    }]
  });
  delete require.cache[require.resolve("../services/productFidelityService")];
  const fidelity = require("../services/productFidelityService");
  const jobsBefore = (await storage.readDatabase()).generationJobs.length;
  const result = await fidelity.verifyGeneratedVersion("version_identity", "system");
  assert.equal(result.report.status, "failed");
  assert.equal(result.report.failureCategory, "identity_fidelity");
  assert.deepEqual(Object.keys(result.report.checks[0]), [
    "anchorId", "required", "expected", "actual", "status", "confidence", "evidence"
  ]);
  assert.equal(result.report.checks[0].required, true);
  assert.equal(result.report.repairPlan.repairMode, "guided_edit");
  assert.deepEqual(result.report.repairPlan.failedAnchors, ["neck_band"]);
  assert.deepEqual(result.report.repairPlan.preservedCreative, { ...resolvedCreative, forbidden: [] });
  assert.equal((await storage.readDatabase()).generationJobs.length, jobsBefore,
    "Fidelity failure persists only the report and repair plan; it never creates paid work automatically");

  await storage.updateDatabase((db) => ({
    ...db,
    generatedVersions: [{
      ...db.generatedVersions.find((version) => version.id === "version_identity"),
      id: "version_passed", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((candidate) => candidate.id === "job_identity" ? {
      ...candidate,
      slots: [...candidate.slots, { id: "slot_passed", status: "verifying", versionId: "version_passed", assetId: "asset_generated" }]
    } : candidate)
  }));
  provider.verifyProductFidelity = async (input) => ({
    provider: "mock",
    checks: [{
      anchorId: "neck_band", required: true, expected: {}, actual: "exact match",
      status: "passed", confidence: 0.98,
      evidence: [{ assetId: input.generatedAsset.id, region: [0.2, 0.2, 0.8, 0.4], confidence: 0.98 }]
    }]
  });
  delete require.cache[require.resolve("../services/productFidelityService")];
  const passedFidelity = require("../services/productFidelityService");
  const passed = await passedFidelity.verifyGeneratedVersion("version_passed", "system");
  assert.equal(passed.report.status, "passed");
  assert.equal(passed.report.repairPlan, null, "A passed identity report never invents repair work");

  await storage.updateDatabase((db) => ({
    ...db,
    generatedVersions: [{
      ...db.generatedVersions.find((version) => version.id === "version_identity"),
      id: "version_unavailable", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((candidate) => candidate.id === "job_identity" ? {
      ...candidate,
      slots: [...candidate.slots, { id: "slot_unavailable", status: "verifying", versionId: "version_unavailable", assetId: "asset_generated" }]
    } : candidate)
  }));
  provider.verifyProductFidelity = async () => {
    const error = new Error("rate limited");
    error.code = "FIDELITY_PROVIDER_ERROR";
    error.failureCategory = "rate_limit";
    throw error;
  };
  delete require.cache[require.resolve("../services/productFidelityService")];
  const unavailableFidelity = require("../services/productFidelityService");
  const unavailable = await unavailableFidelity.verifyGeneratedVersion("version_unavailable", "system");
  assert.equal(unavailable.report.status, "manual_review_required");
  assert.equal(unavailable.report.failureCategory, "rate_limit");
  assert.equal(unavailable.report.repairPlan.repairMode, "manual_review");
  assert.deepEqual(unavailable.report.repairPlan.failedAnchors, []);
  assert.equal((await storage.readDatabase()).generationJobs.length, jobsBefore,
    "Provider failure classification never becomes an automatic identity retry");

  provider.verifyProductFidelity = originalVerify;
  console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
