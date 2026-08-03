const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

async function main() {
  const { userA, userB, admin } = actorFixtures;
  const database = { current: baseWorkspaceDatabase() };
  const restoreStorage = installStorageFixture(database);
  let cases = 0;

  function verify(assertion) {
    assertion();
    cases += 1;
  }

  async function verifyAsync(assertion) {
    await assertion();
    cases += 1;
  }

  try {
    delete require.cache[require.resolve("../services/taskService")];
    delete require.cache[require.resolve("../services/referenceAssetService")];
    const taskService = require("../services/taskService");
    const referenceAssetService = require("../services/referenceAssetService");

    await verifyAsync(async () => {
      assert.deepEqual((await taskService.listTasks({}, userA)).map((item) => item.id), ["task_a"]);
    });
    await verifyAsync(async () => {
      assert.deepEqual((await taskService.listTasks({}, userB)).map((item) => item.id), ["task_b"]);
    });
    await verifyAsync(async () => {
      assert.deepEqual(
        (await taskService.listTasks({}, admin)).map((item) => item.id).sort(),
        ["task_a", "task_b", "task_legacy"]
      );
    });
    await verifyAsync(async () => {
      const task = (await taskService.listTasks({}, admin)).find((item) => item.id === "task_a");
      assert.deepEqual(task.owner, { id: "user_a", name: "A User", email: "a@example.com" });
    });
    await verifyAsync(async () => {
      const task = (await taskService.listTasks({}, userA))[0];
      assert.equal(Object.hasOwn(task, "owner"), false);
    });
    await verifyAsync(async () => {
      const created = await taskService.createTask({
        title: "Owned A",
        createdBy: "user_b",
        ownerUserId: "user_b"
      }, userA);
      assert.equal(created.ownerUserId, "user_a");
      assert.equal(created.ownershipState, "owned");
      assert.equal(created.createdBy, "user_a");
    });

    database.current = baseWorkspaceDatabase();
    database.current.tasks.push({
      id: "task_foreign_new",
      title: "Foreign New",
      ownerUserId: "user_b",
      ownershipState: "owned",
      createdBy: "user_b",
      createdAt: "2026-08-02T00:00:00.000Z",
      updatedAt: "2026-08-02T00:00:00.000Z"
    });
    await verifyAsync(async () => {
      assert.deepEqual((await taskService.listTasks({ limit: 1 }, userA)).map((item) => item.id), ["task_a"]);
    });

    database.current = baseWorkspaceDatabase();
    await verifyAsync(async () => {
      assert.deepEqual((await referenceAssetService.listReferenceAssets({}, userA)).map((item) => item.id), ["reference_a"]);
    });
    await verifyAsync(async () => {
      assert.deepEqual((await referenceAssetService.listReferenceAssets({}, userB)).map((item) => item.id), ["reference_b"]);
    });
    await verifyAsync(async () => {
      assert.deepEqual(
        (await referenceAssetService.listReferenceAssets({}, admin)).map((item) => item.id),
        ["reference_legacy", "reference_b", "reference_a"]
      );
    });
    await verifyAsync(async () => {
      const created = await referenceAssetService.createReferenceAsset({
        id: "reference_created",
        fileName: "created.png",
        url: "/api/stored-objects/reference-assets/reference_created",
        createdBy: "user_b",
        ownerUserId: "user_b"
      }, { allowPreallocatedId: true, actor: userA });
      assert.equal(created.ownerUserId, "user_a");
      assert.equal(created.ownershipState, "owned");
      assert.equal(created.createdBy, "user_a");
    });

    database.current = baseWorkspaceDatabase();
    await verifyAsync(async () => {
      await assert.rejects(
        referenceAssetService.deleteReferenceAsset("reference_b", userA, { objectStorage: { deleteObject: async () => undefined } }),
        (error) => error.status === 404 && error.code === "NOT_FOUND"
      );
    });
    verify(() => assert(database.current.referenceAssets.some((item) => item.id === "reference_b")));
    await verifyAsync(async () => {
      await assert.rejects(
        referenceAssetService.deleteReferenceAsset("reference_b", admin, { objectStorage: { deleteObject: async () => undefined } }),
        (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS"
      );
    });
    verify(() => assert(database.current.referenceAssets.some((item) => item.id === "reference_b")));
    await verifyAsync(async () => {
      const deleted = await referenceAssetService.deleteReferenceAsset(
        "reference_a",
        userA,
        { objectStorage: { deleteObject: async () => undefined } }
      );
      assert.equal(deleted.id, "reference_a");
      assert.equal(database.current.referenceAssets.some((item) => item.id === "reference_a"), false);
    });

    assert.equal(cases, 16);
    console.log(JSON.stringify({ ok: true, cases }, null, 2));
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
