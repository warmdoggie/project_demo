const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function fixture() {
  const db = baseWorkspaceDatabase();
  db.assets = [
    { id: "asset_a", taskId: "task_a", type: "generated_output", objectKey: "frame/tasks/task_a/generated/a.png" },
    { id: "asset_a2", taskId: "task_a", type: "generated_output", objectKey: "frame/shared/generated.png" },
    { id: "asset_b", taskId: "task_b", type: "generated_output", objectKey: "frame/tasks/task_b/generated/b.png" }
  ];
  db.referenceAssets = [{ id: "reference_shared", ownerUserId: "user_a", objectKey: "frame/shared/generated.png" }];
  db.generatedVersions = [
    { id: "version_a", taskId: "task_a", jobId: "job_a", assetId: "asset_a", status: "generated", isSaved: true },
    { id: "version_a2", taskId: "task_a", jobId: "job_a", assetId: "asset_a2", status: "generated", isSaved: true },
    { id: "version_child", taskId: "task_a", jobId: "job_child", assetId: "asset_child", parentVersionId: "version_a", status: "generated", isSaved: true },
    { id: "version_b", taskId: "task_b", jobId: "job_b", assetId: "asset_b", status: "generated", isSaved: true }
  ];
  db.assets.push({ id: "asset_child", taskId: "task_a", type: "generated_output", objectKey: "frame/tasks/task_a/generated/child.png" });
  db.generationJobs = [
    { id: "job_a", taskId: "task_a", status: "succeeded", slots: [{ id: "slot_a", status: "succeeded", versionId: "version_a", assetId: "asset_a" }] },
    { id: "job_child", taskId: "task_a", status: "succeeded", parentVersionId: "version_a", repairOfVersionId: "version_a", slots: [{ id: "slot_child", status: "succeeded", versionId: "version_child", assetId: "asset_child" }] }
  ];
  db.generationOutcomes = [
    { id: "outcome_a", versionId: "version_a" },
    { id: "outcome_b", versionId: "version_b" }
  ];
  db.verificationReports = [
    { id: "report_a", versionId: "version_a" },
    { id: "report_b", versionId: "version_b" }
  ];
  db.reviewRecords = [
    { id: "review_a", versionId: "version_a" },
    { id: "review_b", versionId: "version_b" }
  ];
  db.revisionRequests = [
    { id: "revision_a", versionId: "version_a", resultVersionId: "version_a2" },
    { id: "revision_b", versionId: "version_b" }
  ];
  return db;
}

async function rejects(action, status, code) {
  await assert.rejects(action, (error) => error.status === status && error.code === code);
}

async function main() {
  const database = { current: fixture() };
  const restore = installStorageFixture(database);
  const deletedKeys = [];
  const loggedFailures = [];
  let failStorageDeletes = true;
  const objectStorage = {
    async deleteObject({ key }) {
      deletedKeys.push(key);
      if (failStorageDeletes && key.includes("fail")) throw new Error("OSS unavailable");
    }
  };
  const logger = { error(message, details) { loggedFailures.push({ message, details }); } };
  let cases = 0;
  const verify = async (action) => { await action(); cases += 1; };

  try {
    delete require.cache[require.resolve("../services/versionService")];
    const versionService = require("../services/versionService");
    const { userA, admin } = actorFixtures;

    await verify(async () => {
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions([], userA, { objectStorage, logger }), 400, "VALIDATION_ERROR");
      assert.deepEqual(database.current, before);
    });

    await verify(async () => {
      const before = clone(database.current);
      const tooManyIds = Array.from({ length: 101 }, (_, index) => `version_${index}`);
      await rejects(() => versionService.deleteVersions(tooManyIds, userA, { objectStorage, logger }), 400, "VALIDATION_ERROR");
      assert.deepEqual(database.current, before);
    });

    await verify(async () => {
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_a", "version_b"], userA, { objectStorage, logger }), 404, "NOT_FOUND");
      assert.deepEqual(database.current, before);
      assert.deepEqual(deletedKeys, []);
    });

    await verify(async () => {
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_b"], admin, { objectStorage, logger }), 403, "READ_ONLY_ADMIN_ACCESS");
      assert.deepEqual(database.current, before);
      assert.deepEqual(deletedKeys, []);
    });

    await verify(async () => {
      const before = clone(database.current);
      database.current.generatedVersions[0].selectionCount = 1;
      await rejects(() => versionService.deleteVersions(["version_a"], userA, { objectStorage, logger }), 409, "ADOPTED_VERSION_RETAINED");
      database.current = before;
    });

    await verify(async () => {
      database.current.generationJobs[0].slots[0].status = "verifying";
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_a"], userA, { objectStorage, logger }), 409, "VERSION_GENERATION_ACTIVE");
      assert.deepEqual(database.current, before);
      database.current.generationJobs[0].slots[0].status = "succeeded";
    });

    await verify(async () => {
      database.current.generationJobs[1].status = "running";
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_a"], userA, { objectStorage, logger }), 409, "VERSION_GENERATION_ACTIVE");
      assert.deepEqual(database.current, before);
      database.current.generationJobs[1].status = "succeeded";
    });

    await verify(async () => {
      database.current.generatedVersions[0].status = "revising";
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_a"], userA, { objectStorage, logger }), 409, "VERSION_NOT_DELETABLE");
      assert.deepEqual(database.current, before);
      database.current.generatedVersions[0].status = "generated";
    });

    await verify(async () => {
      database.current.generatedVersions[0] = {
        ...database.current.generatedVersions[0],
        status: "deletion_pending",
        deletionBatchId: "version_deletion_existing",
        deletionBatchVersionIds: ["version_a"]
      };
      const before = clone(database.current);
      await rejects(() => versionService.deleteVersions(["version_a", "version_a2"], userA, { objectStorage, logger }), 409, "VERSION_DELETION_OVERLAP");
      assert.deepEqual(database.current, before);
      database.current = fixture();
    });

    await verify(async () => {
      const result = await versionService.deleteVersions(["version_a", "version_a2", "version_a"], userA, { objectStorage, logger });
      assert.deepEqual(result, {
        deletedVersionIds: ["version_a", "version_a2"],
        deletedCount: 2,
        deletedAssetCount: 2,
        storageDeletedCount: 1,
        storageRetainedCount: 1,
        storageCleanupFailedCount: 0
      });
      assert.deepEqual(database.current.generatedVersions.map(({ id }) => id), ["version_child", "version_b"]);
      assert.equal(database.current.generatedVersions[0].parentVersionId, undefined);
      assert.deepEqual(database.current.assets.map(({ id }) => id), ["asset_b", "asset_child"]);
      assert.equal(database.current.generationJobs[0].slots[0].versionId, undefined);
      assert.equal(database.current.generationJobs[0].slots[0].assetId, undefined);
      assert.match(database.current.generationJobs[0].slots[0].resultDeletedAt, /^202\d-/);
      assert.equal(database.current.generationJobs[1].parentVersionId, undefined);
      assert.equal(database.current.generationJobs[1].repairOfVersionId, undefined);
      assert.deepEqual(database.current.generationOutcomes.map(({ id }) => id), ["outcome_b"]);
      assert.deepEqual(database.current.verificationReports.map(({ id }) => id), ["report_b"]);
      assert.deepEqual(database.current.reviewRecords.map(({ id }) => id), ["review_b"]);
      assert.deepEqual(database.current.revisionRequests.map(({ id }) => id), ["revision_b"]);
      assert.deepEqual(deletedKeys, ["frame/tasks/task_a/generated/a.png"]);
      assert.equal(database.current.auditLogs[0].action, "version.batch_deleted");
    });

    await verify(async () => {
      database.current = fixture();
      database.current.assets[0].objectKey = "frame/tasks/task_a/generated/fail.png";
      deletedKeys.length = 0;
      loggedFailures.length = 0;
      await rejects(() => versionService.deleteVersions(["version_a"], userA, { objectStorage, logger }), 503, "HISTORY_STORAGE_CLEANUP_FAILED");
      assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_a").status, "deletion_pending");
      assert.equal(database.current.assets.find(({ id }) => id === "asset_a").deletionPending, true);
      assert.equal(loggedFailures.length, 1);
      failStorageDeletes = false;
      const retried = await versionService.deleteVersions(["version_a"], userA, { objectStorage, logger });
      assert.equal(retried.deletedCount, 1);
      assert.equal(database.current.generatedVersions.some(({ id }) => id === "version_a"), false);
      failStorageDeletes = true;
    });

    await verify(async () => {
      database.current = fixture();
      database.current.generationJobs[1].inputAssetIds = ["asset_a"];
      deletedKeys.length = 0;
      const result = await versionService.deleteVersions(["version_a"], userA, { objectStorage, logger });
      assert.equal(result.deletedAssetCount, 0);
      assert.equal(result.storageRetainedCount, 1);
      assert.equal(database.current.assets.some(({ id }) => id === "asset_a"), true);
      assert.deepEqual(deletedKeys, []);
    });

    console.log(JSON.stringify({ ok: true, cases }, null, 2));
  } finally {
    restore();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
