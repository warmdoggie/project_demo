const assert = require("assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion
} = require("../services/generationAdoptionMetricsDomain");

function metricsDatabase() {
  const db = baseWorkspaceDatabase();
  db.assets = [
    { id: "asset_a_standard", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_deleted", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_current", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_legacy", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_historical", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_external", taskId: "task_a", type: "generated_output" },
    { id: "asset_a_manual", taskId: "task_a", type: "generated_output" },
    { id: "asset_b", taskId: "task_b", type: "generated_output" },
    { id: "asset_c", taskId: "task_c", type: "generated_output" }
  ];
  db.tasks.push({ id: "task_c", ownerUserId: "user_c", title: "C Task" });
  db.generatedVersions = [
    { id: "version_a_standard", taskId: "task_a", assetId: "asset_a_standard", status: "generated" },
    { id: "version_a_deleted", taskId: "task_a", assetId: "asset_a_deleted", status: "deleted", isSelected: true, selectionCount: 1 },
    { id: "version_a_current", taskId: "task_a", assetId: "asset_a_current", status: "generated", isSelected: true, selectionCount: 2 },
    { id: "version_a_legacy", taskId: "task_a", assetId: "asset_a_legacy", status: "generated", isSelected: true },
    { id: "version_a_historical", taskId: "task_a", assetId: "asset_a_historical", status: "generated", isSelected: false, selectionCount: 1 },
    { id: "version_a_external", taskId: "task_a", assetId: "asset_a_external", sourceType: "external", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_a_manual", taskId: "task_a", assetId: "asset_a_manual", sourceType: "manual", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_a_missing_asset", taskId: "task_a", assetId: "asset_a_missing", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_b", taskId: "task_b", assetId: "asset_b", status: "generated", isSelected: true, selectionCount: 1 },
    { id: "version_c", taskId: "task_c", assetId: "asset_c", status: "generated", isSelected: false, selectionCount: 0 }
  ];
  return db;
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function main() {
  const { userA, admin } = actorFixtures;
  const database = { current: metricsDatabase() };
  const restoreStorage = installStorageFixture(database);
  const originalAuthRequired = process.env.AUTH_REQUIRED;
  let server;

  try {
    const generatedAssetIds = generatedAssetIdsOf(database.current.assets);
    assert.equal(generatedAssetIds instanceof Set, true);
    assert.equal(isCountableGeneratedVersion(
      database.current.generatedVersions.find(({ id }) => id === "version_a_legacy"),
      generatedAssetIds
    ), true);

    delete require.cache[require.resolve("../services/generationAdoptionMetricsService")];
    const metricsService = require("../services/generationAdoptionMetricsService");
    const originalArraySome = Array.prototype.some;
    let fullAssetScanCount = 0;
    let userMetrics;
    Array.prototype.some = function trackedSome(...args) {
      fullAssetScanCount += 1;
      return originalArraySome.apply(this, args);
    };
    try {
      userMetrics = await metricsService.getGenerationAdoptionMetrics(userA);
    } finally {
      Array.prototype.some = originalArraySome;
    }

    assert.equal(fullAssetScanCount, 0, "Aggregation must not rescan the asset array for each version");
    assert.deepEqual(userMetrics, {
      generatedImageCount: 5,
      adoptedImageCount: 4,
      adoptionRate: 0.8
    });
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics(admin), {
      generatedImageCount: 7,
      adoptedImageCount: 5,
      adoptionRate: 5 / 7
    });
    assert.equal(userMetrics.adoptedImageCount <= userMetrics.generatedImageCount, true);
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics({ id: "user_c", role: "designer" }), {
      generatedImageCount: 1,
      adoptedImageCount: 0,
      adoptionRate: 0
    });
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics({ id: "user_empty", role: "designer" }), {
      generatedImageCount: 0,
      adoptedImageCount: 0,
      adoptionRate: 0
    });

    process.env.AUTH_REQUIRED = "true";
    delete require.cache[require.resolve("../routes/metrics")];
    const metricsRoutes = require("../routes/metrics");
    const app = express();
    app.use((req, _res, next) => {
      if (req.headers["x-workspace-actor"] === "user-a") req.currentUser = userA;
      next();
    });
    app.use("/api/metrics", metricsRoutes);
    app.use((error, _req, res, _next) => sendError(
      res,
      error.status || 500,
      error.code || "INTERNAL_ERROR",
      error.status && error.code ? error.message : "Unexpected server error"
    ));
    server = await listen(app);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const anonymous = await fetch(`${baseUrl}/api/metrics/generation-adoption`);
    assert.equal(anonymous.status, 401);
    const response = await fetch(`${baseUrl}/api/metrics/generation-adoption`, {
      headers: { "x-workspace-actor": "user-a" }
    });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(payload.data.metrics, await metricsService.getGenerationAdoptionMetrics(userA));

    console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
  } finally {
    if (server) await close(server);
    if (originalAuthRequired === undefined) delete process.env.AUTH_REQUIRED;
    else process.env.AUTH_REQUIRED = originalAuthRequired;
    restoreStorage();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
