const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function fixture() {
  const db = baseWorkspaceDatabase();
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

    console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
