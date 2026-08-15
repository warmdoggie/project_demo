const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function fixture() {
  const db = baseWorkspaceDatabase();
  db.assets = [
    { id: "asset_new", taskId: "task_a", type: "generated_output" },
    { id: "asset_replacement", taskId: "task_a", type: "generated_output" },
    { id: "asset_legacy", taskId: "task_a", type: "generated_output" },
    { id: "asset_review", taskId: "task_a", type: "generated_output" },
    { id: "asset_manual", taskId: "task_a", type: "manual_upload" },
    { id: "asset_external", taskId: "task_a", type: "external_import" }
  ];
  db.generatedVersions = [
    {
      id: "version_new", taskId: "task_a", jobId: "job_new", slotId: "slot_main", assetId: "asset_new",
      imageType: "main", status: "generated", verificationStatus: "passed", isSelected: false, isSaved: true
    },
    {
      id: "version_replacement", taskId: "task_a", jobId: "job_replacement", slotId: "slot_main", assetId: "asset_replacement",
      imageType: "main", status: "generated", verificationStatus: "passed", isSelected: false, isSaved: true
    },
    {
      id: "version_legacy_selected", taskId: "task_a", jobId: "job_legacy", slotId: "slot_legacy", assetId: "asset_legacy",
      imageType: "main", status: "generated", verificationStatus: "passed", isSelected: true, isSaved: true
    },
    {
      id: "version_review", taskId: "task_a", jobId: "job_review", slotId: "slot_review", assetId: "asset_review",
      imageType: "main", status: "generated", verificationStatus: "passed", isSelected: false, isSaved: true
    },
    {
      id: "version_manual", taskId: "task_a", jobId: "job_manual", slotId: "slot_manual", assetId: "asset_manual",
      sourceType: "manual", imageType: "main", status: "generated", verificationStatus: "manual_review_required", isSelected: false, isSaved: true
    },
    {
      id: "version_external", taskId: "task_a", jobId: "job_external", slotId: "slot_external", assetId: "asset_external",
      sourceType: "external", imageType: "main", status: "generated", verificationStatus: "passed", isSelected: false, isSaved: true
    },
    {
      id: "version_missing_asset", taskId: "task_a", jobId: "job_missing", slotId: "slot_missing", assetId: "asset_missing",
      imageType: "main", status: "generated", verificationStatus: "passed", isSelected: false, isSaved: true
    },
    {
      id: "version_manual_review", taskId: "task_a", jobId: "job_manual_review", slotId: "slot_manual_review", assetId: "asset_manual",
      sourceType: "manual", imageType: "main", status: "generated", verificationStatus: "manual_review_required", isSelected: false, isSaved: true
    }
  ];
  return db;
}

async function main() {
  const { userA } = actorFixtures;
  const database = { current: fixture() };
  const restoreStorage = installStorageFixture(database);
  const versionService = require("../services/versionService");

  try {
    const first = await versionService.selectVersion("version_new", userA);
    assert.equal(first.version.selectionCount, 1);
    assert.equal(database.current.auditLogs[0].action, "version.selection_changed");
    assert.deepEqual(database.current.auditLogs[0].metadata.newlySelectedVersionIds, ["version_new"]);

    const auditCount = database.current.auditLogs.length;
    await versionService.selectVersion("version_new", userA);
    assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_new").selectionCount, 1);
    assert.equal(database.current.auditLogs.length, auditCount);

    await versionService.selectVersion("version_replacement", userA);
    assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_new").isSelected, false);
    assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_replacement").selectionCount, 1);

    await versionService.selectVersion("version_legacy_selected", userA);
    assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_legacy_selected").selectionCount, 1);

    await versionService.createReview("version_review", { decision: "approve" }, userA);
    assert.equal(database.current.generatedVersions.find(({ id }) => id === "version_review").selectionCount, 1);

    const nonCountAuditCount = database.current.auditLogs.length;
    for (const id of ["version_manual", "version_external", "version_missing_asset"]) {
      await versionService.selectVersion(id, userA);
      const version = database.current.generatedVersions.find((item) => item.id === id);
      assert.equal(version.isSelected, true);
      assert.equal(version.selectionCount, undefined);
      assert.equal(database.current.auditLogs.length, nonCountAuditCount);
    }

    const manualReview = await versionService.createReview("version_manual_review", { decision: "approve" }, userA);
    assert.equal(manualReview.version.isSelected, true);
    assert.equal(manualReview.version.selectionCount, undefined);
    assert.equal(database.current.auditLogs[0].action, "review.created");
    assert.equal(database.current.auditLogs.length, nonCountAuditCount + 1);

    console.log(JSON.stringify({ ok: true, cases: 22 }, null, 2));
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
