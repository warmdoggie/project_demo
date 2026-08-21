const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function fixture() {
  const db = baseWorkspaceDatabase();
  db.tasks = db.tasks.map((task) => ({ ...task, workflowType: "single", imageTypes: ["main"], status: "generated" }));
  db.tasks.push({
    id: "task_admin", title: "Admin Task", workflowType: "single", imageTypes: ["main"], status: "generated",
    ownerUserId: "user_admin", ownershipState: "owned", createdBy: "user_admin"
  });
  db.referenceAssets = db.referenceAssets.map((asset) => ({
    ...asset, fileName: `${asset.id}.png`, mimeType: "image/png", size: 1,
    storageType: "oss", bucket: "heci-002", objectKey: `frame/reference-assets/${asset.id}/source.png`,
    url: `/api/stored-objects/reference-assets/${asset.id}`
  }));
  db.assets = [
    { id: "asset_a", taskId: "task_a", type: "product_standard", fileName: "a.png", url: "/a.png", createdBy: "user_a" },
    { id: "asset_b", taskId: "task_b", type: "product_standard", fileName: "b.png", url: "/b.png", createdBy: "user_b" }
  ];
  db.generationJobs = [
    { id: "job_a", taskId: "task_a", createdBy: "user_a", status: "failed", slots: [{ id: "slot_a", index: 0, status: "failed", versionId: "version_a", assetId: "asset_a" }] },
    { id: "job_b", taskId: "task_b", createdBy: "user_b", status: "failed", slots: [{ id: "slot_b", index: 0, status: "failed", versionId: "version_b", assetId: "asset_b" }] }
  ];
  db.generatedVersions = [
    { id: "version_a", taskId: "task_a", jobId: "job_a", slotId: "slot_a", assetId: "asset_a", imageType: "main", status: "generated", verificationStatus: "passed", promptOptimizationItemId: "prompt_a", isSelected: false },
    { id: "version_b", taskId: "task_b", jobId: "job_b", slotId: "slot_b", assetId: "asset_b", imageType: "main", status: "generated", verificationStatus: "passed", promptOptimizationItemId: "prompt_b", isSelected: false }
  ];
  db.promptOptimizationItems = [
    { id: "prompt_a", taskId: "task_a", standardAssetIds: ["asset_a"] },
    { id: "prompt_b", taskId: "task_b", standardAssetIds: ["asset_b"] }
  ];
  db.verificationReports = [
    { id: "report_a", versionId: "version_a", status: "manual_review_required", score: 0.5, checks: [{ required: true, state: "unknown" }] },
    { id: "report_b", versionId: "version_b", status: "manual_review_required", score: 0.5, checks: [{ required: true, state: "unknown" }] }
  ];
  return db;
}

const assetInput = {
  type: "product_standard", fileName: "new.png", mimeType: "image/png", url: "/new.png",
  createdBy: "user_b", actorId: "user_b", reviewerId: "user_b", deletedBy: "user_b"
};
const generationInput = {
  requestedCount: 1, imageType: "main", inputAssetIds: [],
  prompt: { userPrompt: "workspace isolation" }, modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }, createdBy: "user_b"
};

async function rejects(action, status, code) {
  await assert.rejects(action, (error) => error.status === status && error.code === code);
}

async function main() {
  const { userA, userB, admin } = actorFixtures;
  const database = { current: fixture() };
  const restore = installStorageFixture(database);
  let cases = 0;
  const verify = async (action) => { await action(); cases += 1; };
  const reset = () => { database.current = fixture(); };
  const unchanged = async (action, status, code) => {
    const before = clone(database.current);
    await rejects(action, status, code);
    assert.deepEqual(database.current, before);
  };

  try {
    for (const path of ["../services/assetService", "../services/storedImageService", "../services/generationService", "../services/generationRunner", "../services/versionService", "../services/revisionBatchService", "../services/productFidelityService"]) {
      delete require.cache[require.resolve(path)];
    }
    const assetService = require("../services/assetService");
    const { createStoredImageService } = require("../services/storedImageService");
    const generationService = require("../services/generationService");
    const generationRunner = require("../services/generationRunner");
    const versionService = require("../services/versionService");
    const revisionBatchService = require("../services/revisionBatchService");
    const fidelityService = require("../services/productFidelityService");

    await verify(() => unchanged(() => assetService.createAsset("task_b", assetInput, { actor: userA }), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => assetService.createAsset("task_b", assetInput, { actor: admin }), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await assetService.createAsset("task_a", assetInput, { actor: userA })).taskId, "task_a"));
    await verify(async () => assert.equal(database.current.assets[0].createdBy, "user_a"));

    reset();
    await verify(() => unchanged(() => assetService.createAssetsFromReferenceLibrary("task_b", { referenceAssetIds: ["reference_b"], type: "product_standard" }, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => assetService.createAssetsFromReferenceLibrary("task_a", { referenceAssetIds: ["reference_b"], type: "product_standard" }, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => assetService.createAssetsFromReferenceLibrary("task_b", { referenceAssetIds: ["reference_b"], type: "product_standard" }, admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => {
      const sourceBefore = clone(database.current.referenceAssets.find((asset) => asset.id === "reference_b"));
      const [copied] = await assetService.createAssetsFromReferenceLibrary("task_admin", { referenceAssetIds: ["reference_b"], type: "product_standard" }, admin);
      assert.equal(copied.createdBy, "user_admin");
      assert.equal(copied.metadata.referenceAssetId, "reference_b");
      assert.deepEqual(database.current.referenceAssets.find((asset) => asset.id === "reference_b"), sourceBefore);
    });
    await verify(async () => assert.equal((await assetService.createAssetsFromReferenceLibrary("task_a", { referenceAssetIds: ["reference_a"], type: "product_standard" }, userA))[0].createdBy, "user_a"));

    reset();
    const storageCalls = [];
    const stored = createStoredImageService({
      readDatabase: async () => clone(database.current),
      createAsset: assetService.createAsset,
      createId: () => "asset_upload",
      objectStorage: {
        async putObject(input) { storageCalls.push(["put", input.key]); },
        async deleteObject(input) { storageCalls.push(["delete", input.key]); }
      },
      bucket: "heci-002", storageType: "oss"
    });
    const upload = (taskId, actor) => stored.persistTaskUpload({ taskId, type: "product_standard", file: { originalname: "pixel.png", mimetype: "image/png", size: PNG.length, buffer: PNG }, actor });
    await verify(async () => { await unchanged(() => upload("task_b", userA), 404, "NOT_FOUND"); assert.equal(storageCalls.length, 0); });
    await verify(async () => { await unchanged(() => upload("task_b", admin), 403, "READ_ONLY_ADMIN_ACCESS"); assert.equal(storageCalls.length, 0); });
    await verify(async () => { const asset = await upload("task_a", userA); assert.equal(asset.createdBy, "user_a"); assert.equal(storageCalls[0][0], "put"); });

    reset();
    await verify(() => unchanged(() => generationService.createGenerationJob("task_b", generationInput, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => generationService.createGenerationJob("task_b", generationInput, admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await generationService.createGenerationJob("task_a", generationInput, userA)).job.taskId, "task_a"));
    await verify(async () => assert.equal(database.current.generationJobs[0].createdBy, "user_a"));

    reset();
    await verify(() => unchanged(() => generationRunner.retryGenerationSlot("job_b", "slot_b", userA), 404, "NOT_FOUND"));
    await verify(async () => {
      await unchanged(() => generationRunner.retryGenerationSlot("job_b", "slot_b", admin), 403, "READ_ONLY_ADMIN_ACCESS");
      database.current.generationJobs.push({ id: "job_orphan", taskId: "task_missing", slots: [{ id: "slot_orphan", status: "failed" }] });
      await unchanged(() => generationRunner.retryGenerationSlot("job_orphan", "slot_orphan", admin), 409, "OWNERSHIP_INCONSISTENT");
    });

    reset();
    await verify(() => unchanged(() => versionService.selectVersion("version_b", userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => versionService.selectVersion("version_b", admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await versionService.selectVersion("version_a", userA)).version.isSelected, true));
    reset();
    await verify(() => unchanged(() => versionService.selectVersions(["version_a", "version_b"], userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => versionService.createRevision("version_b", { instruction: "change", createdBy: "user_b" }, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => versionService.createRevision("version_b", { instruction: "change" }, admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(() => unchanged(() => versionService.createReview("version_b", { decision: "reject", reviewerId: "user_b" }, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => versionService.deleteVersion("version_b", userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => versionService.deleteVersion("version_b", admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await versionService.deleteVersion("version_a", userA)).version.deletedBy, "user_a"));

    reset();
    const batchInput = { versionIds: ["version_a", "version_b"], instruction: "revise", targetScopes: ["background"], createdBy: "user_b", modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" } };
    await verify(() => unchanged(() => revisionBatchService.createRevisionBatch(batchInput, userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => revisionBatchService.createRevisionBatch({ ...batchInput, versionIds: ["version_b"] }, admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await revisionBatchService.createRevisionBatch({ ...batchInput, versionIds: ["version_a"] }, userA)).batch.createdBy, "user_a"));

    reset();
    await verify(() => unchanged(() => fidelityService.manualApproveVerification("version_b", "checked", userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => fidelityService.manualApproveVerification("version_b", "checked", admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => assert.equal((await fidelityService.manualApproveVerification("version_a", "checked", userA)).manualApproval.actorId, "user_a"));
    reset();
    await verify(() => unchanged(() => generationService.retryPromptVerification("version_b", userA), 404, "NOT_FOUND"));
    await verify(() => unchanged(() => generationService.retryPromptVerification("version_b", admin), 403, "READ_ONLY_ADMIN_ACCESS"));

    reset();
    let jobs;
    await verify(async () => { jobs = await Promise.all([
      generationService.createGenerationJob("task_a", generationInput, userA),
      generationService.createGenerationJob("task_b", generationInput, userB)
    ]); assert.deepEqual(jobs.map((entry) => entry.job.taskId).sort(), ["task_a", "task_b"]); });
    await verify(async () => assert.equal(new Set(jobs.map((entry) => entry.job.id)).size, 2));
    await verify(async () => {
      const beforeB = clone(database.current.generatedVersions.find((version) => version.id === "version_b"));
      const results = await Promise.allSettled([
        versionService.deleteVersion("version_b", userA),
        versionService.selectVersion("version_a", userA)
      ]);
      assert.equal(results[0].status, "rejected");
      assert.equal(results[1].status, "fulfilled");
      assert.deepEqual(database.current.generatedVersions.find((version) => version.id === "version_b"), beforeB);
    });
    await verify(async () => {
      const actorIds = database.current.auditLogs.map((entry) => entry.actorId).filter(Boolean);
      assert.equal(actorIds.includes("user_b"), true);
      assert.equal(actorIds.includes("user_a"), true);
    });

    assert.equal(cases, 40);
    console.log(JSON.stringify({ ok: true, cases }, null, 2));
  } finally {
    restore();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
