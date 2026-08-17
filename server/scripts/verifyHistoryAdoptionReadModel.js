const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function historyDatabase() {
  const db = baseWorkspaceDatabase();
  db.assets = [
    { id: "generated_new", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/generated_new" },
    { id: "generated_adopted", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/generated_adopted" },
    { id: "generated_legacy", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/generated_legacy" },
    { id: "manual_asset", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/manual_asset" },
    { id: "external_asset", taskId: "task_a", type: "generated_output", url: "/api/stored-objects/assets/external_asset" },
    { id: "source_asset", taskId: "task_a", type: "product_standard", url: "/api/stored-objects/assets/source_asset" }
  ];
  db.generatedVersions = [
    { id: "version_new", taskId: "task_a", assetId: "generated_new", status: "generated", isSaved: true, selectionCount: 0, createdAt: "2026-08-17T01:00:00.000Z" },
    { id: "version_adopted", taskId: "task_a", assetId: "generated_adopted", status: "generated", isSaved: true, selectionCount: 2, createdAt: "2026-08-17T02:00:00.000Z" },
    { id: "version_legacy", taskId: "task_a", assetId: "generated_legacy", status: "generated", isSaved: true, isSelected: true, createdAt: "2026-08-17T03:00:00.000Z" },
    { id: "version_manual", taskId: "task_a", assetId: "manual_asset", sourceType: "manual", status: "generated", isSaved: true, selectionCount: 1, createdAt: "2026-08-17T04:00:00.000Z" },
    { id: "version_source", taskId: "task_a", assetId: "source_asset", status: "generated", isSaved: true, createdAt: "2026-08-17T05:00:00.000Z" },
    { id: "version_missing", taskId: "task_a", assetId: "missing_asset", status: "generated", isSaved: true, createdAt: "2026-08-17T06:00:00.000Z" },
    { id: "version_external", taskId: "task_a", assetId: "external_asset", sourceType: "external", status: "generated", isSaved: true, createdAt: "2026-08-17T07:00:00.000Z" }
  ];
  return db;
}

function adoptionFields(items, versionId) {
  const item = items.find((candidate) => candidate.versionId === versionId);
  return item && {
    hasEverBeenAdopted: item.hasEverBeenAdopted,
    adoptionEligible: item.adoptionEligible,
    adoptionBlockedReason: item.adoptionBlockedReason
  };
}

async function main() {
  const database = { current: historyDatabase() };
  const restoreStorage = installStorageFixture(database);
  try {
    delete require.cache[require.resolve("../services/historyService")];
    const historyService = require("../services/historyService");
    const items = await historyService.listHistory({}, actorFixtures.userA);

    assert.deepEqual(adoptionFields(items, "version_new"), {
      hasEverBeenAdopted: false,
      adoptionEligible: true,
      adoptionBlockedReason: ""
    });
    assert.deepEqual(adoptionFields(items, "version_adopted"), {
      hasEverBeenAdopted: true,
      adoptionEligible: true,
      adoptionBlockedReason: ""
    });
    assert.deepEqual(adoptionFields(items, "version_legacy"), {
      hasEverBeenAdopted: true,
      adoptionEligible: true,
      adoptionBlockedReason: ""
    });
    assert.equal(adoptionFields(items, "version_manual").adoptionEligible, false);
    assert.equal(adoptionFields(items, "version_manual").hasEverBeenAdopted, true);
    assert.equal(adoptionFields(items, "version_source").adoptionBlockedReason, "仅真实生成图片可采纳");
    assert.equal(adoptionFields(items, "version_missing").adoptionBlockedReason, "仅真实生成图片可采纳");
    assert.equal(items.some((item) => item.versionId === "version_external"), false);

    const adminItems = await historyService.listHistory({}, actorFixtures.admin);
    assert.equal(adoptionFields(adminItems, "version_new").adoptionEligible, true);
    console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
