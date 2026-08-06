const assert = require("assert/strict");
const express = require("express");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

function workspaceDatabase() {
  const db = baseWorkspaceDatabase();
  db.tasks = db.tasks.map((task) => task.id === "task_legacy"
    ? task
    : { ...task, workflowType: "precision", productName: `${task.title} Product` });
  db.assets = [
    { id: "asset_a", taskId: "task_a", type: "product_standard", objectKey: "frame/tasks/task_a/sources/asset_a.png", bucket: "heci-002", url: "/api/stored-objects/assets/asset_a", sortOrder: 1 },
    { id: "asset_b", taskId: "task_b", type: "product_standard", objectKey: "frame/tasks/task_b/sources/asset_b.png", bucket: "heci-002", url: "/api/stored-objects/assets/asset_b", sortOrder: 1 },
    { id: "asset_orphan", taskId: "task_missing", objectKey: "frame/tasks/task_missing/sources/asset_orphan.png", bucket: "heci-002" }
  ];
  db.referenceAssets = db.referenceAssets.map((asset) => ({
    ...asset,
    objectKey: `frame/reference-assets/${asset.id}/source.png`,
    bucket: "heci-002",
    url: `/api/stored-objects/reference-assets/${asset.id}`
  }));
  db.generationJobs = [
    { id: "job_a", taskId: "task_a", status: "succeeded", slots: [], createdAt: "2026-08-01T01:00:00.000Z" },
    { id: "job_b", taskId: "task_b", status: "succeeded", slots: [], createdAt: "2026-08-01T02:00:00.000Z" },
    { id: "job_orphan", taskId: "task_missing", status: "succeeded", slots: [], createdAt: "2026-08-01T03:00:00.000Z" }
  ];
  db.generatedVersions = [
    { id: "version_a_product", taskId: "task_a", jobId: "job_a", assetId: "asset_a", promptOptimizationItemId: "prompt_item_a", status: "succeeded", isSaved: true, imageType: "main", candidateIndex: 1, createdAt: "2026-08-01T01:00:00.000Z" },
    { id: "version_b_product", taskId: "task_b", jobId: "job_b", assetId: "asset_b", promptOptimizationItemId: "prompt_item_b", status: "succeeded", isSaved: true, imageType: "main", candidateIndex: 1, createdAt: "2026-08-01T02:00:00.000Z" },
    { id: "version_a_precision", taskId: "task_a", jobId: "job_a", assetId: "asset_a", precisionOperationId: "operation_a", status: "succeeded", isSaved: true, imageType: "main", candidateIndex: 2, createdAt: "2026-08-01T01:30:00.000Z" },
    { id: "version_b_precision", taskId: "task_b", jobId: "job_b", assetId: "asset_b", precisionOperationId: "operation_b", status: "succeeded", isSaved: true, imageType: "main", candidateIndex: 2, createdAt: "2026-08-01T02:30:00.000Z" }
  ];
  db.promptOptimizationItems = [
    { id: "prompt_item_a", taskId: "task_a", standardAssetIds: ["asset_a"] },
    { id: "prompt_item_b", taskId: "task_b", standardAssetIds: ["asset_b"] }
  ];
  db.precisionItems = [
    { id: "precision_item_a", taskId: "task_a" },
    { id: "precision_item_b", taskId: "task_b" }
  ];
  db.precisionOperations = [
    { id: "operation_a", taskId: "task_a", sourceImageId: "asset_a", replacementReferenceIds: [], editRegion: null, lockedElements: [], allowedChanges: [] },
    { id: "operation_b", taskId: "task_b", sourceImageId: "asset_b", replacementReferenceIds: [], editRegion: null, lockedElements: [], allowedChanges: [] }
  ];
  db.verificationReports = [
    { id: "report_a_product", versionId: "version_a_product", status: "passed", checks: [] },
    { id: "report_b_product", versionId: "version_b_product", status: "passed", checks: [] },
    { id: "report_a_precision", versionId: "version_a_precision", status: "passed", checks: [] },
    { id: "report_b_precision", versionId: "version_b_precision", status: "passed", checks: [] }
  ];
  return db;
}

async function expectAccessError(action, status, code) {
  await assert.rejects(action, (error) => error.status === status && error.code === code);
}

async function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function close(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function main() {
  const { userA, userB, admin } = actorFixtures;
  const database = { current: workspaceDatabase() };
  const restoreStorage = installStorageFixture(database);
  let cases = 0;

  async function verify(action) {
    await action();
    cases += 1;
  }

  try {
    for (const modulePath of [
      "../services/historyService",
      "../services/assetService",
      "../services/generationService",
      "../services/precisionWorkflowService",
      "../services/productFidelityService",
      "../services/precisionFidelityService",
      "../services/storedImageService"
    ]) delete require.cache[require.resolve(modulePath)];

    const historyService = require("../services/historyService");
    const assetService = require("../services/assetService");
    const generationService = require("../services/generationService");
    const precisionWorkflowService = require("../services/precisionWorkflowService");
    const productFidelityService = require("../services/productFidelityService");
    const precisionFidelityService = require("../services/precisionFidelityService");
    const { createStoredImageService } = require("../services/storedImageService");

    await verify(async () => assert.deepEqual((await historyService.listHistory({}, userA)).map((item) => item.taskId), ["task_a", "task_a"]));
    await verify(async () => assert.deepEqual((await historyService.listHistory({}, userB)).map((item) => item.taskId), ["task_b", "task_b"]));
    await verify(async () => assert.deepEqual(new Set((await historyService.listHistory({}, admin)).map((item) => item.taskId)), new Set(["task_a", "task_b"])));
    await verify(async () => assert.deepEqual((await historyService.listHistory({ limit: 1 }, userA)).map((item) => item.taskId), ["task_a"]));

    await verify(async () => assert.deepEqual((await assetService.listAssetsForTask("task_a", userA)).map((item) => item.id), ["asset_a"]));
    await verify(async () => expectAccessError(() => assetService.listAssetsForTask("task_b", userA), 404, "NOT_FOUND"));
    await verify(async () => assert.deepEqual((await assetService.listAssetsForTask("task_b", admin)).map((item) => item.id), ["asset_b"]));

    await verify(async () => assert.equal((await generationService.getGenerationJob("job_a", userA)).job.id, "job_a"));
    await verify(async () => expectAccessError(() => generationService.getGenerationJob("job_b", userA), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await generationService.getGenerationJob("job_b", admin)).job.id, "job_b"));
    await verify(async () => expectAccessError(() => generationService.getGenerationJob("job_orphan", userA), 404, "NOT_FOUND"));
    await verify(async () => expectAccessError(() => generationService.getGenerationJob("job_orphan", admin), 409, "OWNERSHIP_INCONSISTENT"));
    await verify(async () => {
      database.current.generatedVersions.push({
        id: "version_job_conflict", taskId: "task_b", jobId: "job_a", assetId: "asset_b", candidateIndex: 3
      });
      await expectAccessError(() => generationService.getGenerationJob("job_a", userA), 404, "NOT_FOUND");
      await expectAccessError(() => generationService.getGenerationJob("job_a", admin), 409, "OWNERSHIP_INCONSISTENT");
      database.current.generatedVersions = database.current.generatedVersions.filter((version) => version.id !== "version_job_conflict");
    });

    await verify(async () => assert.equal((await precisionWorkflowService.getPrecisionWorkspace("task_a", userA)).task.id, "task_a"));
    await verify(async () => expectAccessError(() => precisionWorkflowService.getPrecisionWorkspace("task_b", userA), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await precisionWorkflowService.getPrecisionWorkspace("task_b", admin)).task.id, "task_b"));

    await verify(async () => assert.equal((await productFidelityService.getVerificationReport("version_a_product", userA)).versionId, "version_a_product"));
    await verify(async () => expectAccessError(() => productFidelityService.getVerificationReport("version_b_product", userA), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await productFidelityService.getVerificationReport("version_b_product", admin)).versionId, "version_b_product"));
    await verify(async () => assert.equal((await precisionFidelityService.getPrecisionVerificationReport("version_a_precision", userA)).versionId, "version_a_precision"));
    await verify(async () => expectAccessError(() => precisionFidelityService.getPrecisionVerificationReport("version_b_precision", userA), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await precisionFidelityService.getPrecisionVerificationReport("version_b_precision", admin)).versionId, "version_b_precision"));

    const stored = createStoredImageService({
      readDatabase: async () => clone(database.current),
      objectStorage: { createSignedReadUrl: async () => "https://example.test/signed" }
    });
    await verify(async () => assert.equal((await stored.resolveStoredRecord({ kind: "assets", id: "asset_a", actor: userA })).objectKey, "frame/tasks/task_a/sources/asset_a.png"));
    await verify(async () => expectAccessError(() => stored.resolveStoredRecord({ kind: "assets", id: "asset_b", actor: userA }), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await stored.resolveStoredRecord({ kind: "assets", id: "asset_b", actor: admin })).objectKey, "frame/tasks/task_b/sources/asset_b.png"));
    await verify(async () => assert.equal((await stored.resolveStoredRecord({ kind: "reference-assets", id: "reference_a", actor: userA })).objectKey, "frame/reference-assets/reference_a/source.png"));
    await verify(async () => expectAccessError(() => stored.resolveStoredRecord({ kind: "reference-assets", id: "reference_b", actor: userA }), 404, "NOT_FOUND"));
    await verify(async () => expectAccessError(() => stored.resolveStoredRecord({ kind: "reference-assets", id: "reference_legacy", actor: userA }), 404, "NOT_FOUND"));
    await verify(async () => assert.equal((await stored.resolveStoredRecord({ kind: "reference-assets", id: "reference_legacy", actor: admin })).objectKey, "frame/reference-assets/reference_legacy/source.png"));
    await verify(async () => expectAccessError(() => stored.resolveStoredRecord({ kind: "assets", id: "missing", actor: admin }), 404, "NOT_FOUND"));

    await verify(async () => {
      const signCalls = [];
      const { createStoredObjectRouter } = require("../routes/storedObjects");
      const app = express();
      app.use((req, _res, next) => {
        req.currentUser = req.headers["x-workspace-actor"] === "admin" ? admin : userA;
        next();
      });
      app.use(createStoredObjectRouter({
        resolveStoredRecord: stored.resolveStoredRecord,
        objectStorage: {
          async createSignedReadUrl(input) {
            signCalls.push(input);
            return "https://example.test/signed";
          }
        }
      }));
      app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code }));
      const server = await listen(app);
      try {
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        assert.equal((await fetch(`${baseUrl}/assets/asset_b`, { redirect: "manual" })).status, 404);
        assert.equal(signCalls.length, 0);
        assert.equal((await fetch(`${baseUrl}/assets/asset_orphan`, {
          redirect: "manual",
          headers: { "x-workspace-actor": "admin" }
        })).status, 409);
        assert.equal(signCalls.length, 0);
        assert.equal((await fetch(`${baseUrl}/assets/asset_a`, { redirect: "manual" })).status, 302);
        assert.equal(signCalls.length, 1);
      } finally {
        await close(server);
      }
    });

    await verify(async () => {
      delete require.cache[require.resolve("../routes/health")];
      const app = express();
      app.use(require("../routes/health"));
      const server = await listen(app);
      try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
        const payload = await response.json();
        assert.equal(response.status, 200);
        assert.equal(payload.data.status, "ok");
        assert.equal(typeof payload.data.version, "string");
        assert.equal(typeof payload.data.storage.type, "string");
        for (const key of ["users", "tasks", "assets", "generationJobs", "generatedVersions"]) {
          assert.equal(Object.hasOwn(payload.data.storage, key), false);
        }
      } finally {
        await close(server);
      }
    });

    assert.equal(cases, 32);
    console.log(JSON.stringify({ ok: true, cases }, null, 2));
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
