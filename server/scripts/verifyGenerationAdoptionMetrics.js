const assert = require("assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");
const {
  GENERATION_OUTCOMES,
  calculateFirstGenerationAdoptionRate,
  generatedAssetIdsOf,
  isCountableGeneratedVersion
} = require("../services/generationAdoptionMetricsDomain");
const { normalizeFidelityCheckState } = require("../services/productFidelityService");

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
    { id: "version_a_standard", taskId: "task_a", assetId: "asset_a_standard", status: "generated", downloadCount: 2 },
    { id: "version_a_deleted", taskId: "task_a", assetId: "asset_a_deleted", status: "deleted", isSelected: true, selectionCount: 1 },
    { id: "version_a_current", taskId: "task_a", assetId: "asset_a_current", status: "generated", isSelected: true, selectionCount: 2 },
    { id: "version_a_legacy", taskId: "task_a", assetId: "asset_a_legacy", status: "generated", isSelected: true },
    { id: "version_a_historical", taskId: "task_a", assetId: "asset_a_historical", status: "generated", isSelected: false, selectionCount: 1, downloadCount: 1 },
    { id: "version_a_external", taskId: "task_a", assetId: "asset_a_external", sourceType: "external", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_a_manual", taskId: "task_a", assetId: "asset_a_manual", sourceType: "manual", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_a_missing_asset", taskId: "task_a", assetId: "asset_a_missing", status: "generated", isSelected: true, selectionCount: 9 },
    { id: "version_b", taskId: "task_b", assetId: "asset_b", status: "generated", isSelected: true, selectionCount: 1, downloadCount: 1 },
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
    assert.deepEqual([...GENERATION_OUTCOMES], [
      "accepted", "product_fidelity", "copy_error", "layout_quality",
      "creative_repetition", "style_mismatch", "human_or_hand_error", "other"
    ]);
    assert.equal(calculateFirstGenerationAdoptionRate([
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 0 },
      { firstValidVersion: true, adopted: false, repairCount: 1, regenerationCount: 0 },
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 1 },
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 0, providerRejected: true },
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 0, cancelled: true },
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 0, manual: true },
      { firstValidVersion: true, adopted: true, repairCount: 0, regenerationCount: 0, invalid: true }
    ]), 1 / 3);
    assert.equal(calculateFirstGenerationAdoptionRate([]), null);
    assert.equal(normalizeFidelityCheckState({ state: "match" }), "match");
    assert.equal(normalizeFidelityCheckState({ state: "mismatch" }), "mismatch");
    assert.equal(normalizeFidelityCheckState({ state: "unknown" }), "unknown");
    assert.equal(normalizeFidelityCheckState({ status: "passed" }), "match");
    assert.equal(normalizeFidelityCheckState({ status: "manual_review_required" }), "unknown");

    delete require.cache[require.resolve("../services/generationAdoptionMetricsService")];
    const metricsService = require("../services/generationAdoptionMetricsService");
    assert.equal(typeof metricsService.recordGenerationOutcome, "function");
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
      adoptionRate: 0.8,
      downloadCount: 3,
      downloadedImageCount: 2,
      downloadAdoptionRate: 0.4,
      firstGenerationAdoptionRate: 0,
      requiredAnchorPassRate: null,
      obviousSuiteRepetitionRate: null,
      productSpecificCopyRate: null,
      averageRetries: null,
      averageCost: null,
      endToEndLatencyMs: null,
      outcomeCounts: {}
    });
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics(admin), {
      generatedImageCount: 7,
      adoptedImageCount: 5,
      adoptionRate: 5 / 7,
      downloadCount: 4,
      downloadedImageCount: 3,
      downloadAdoptionRate: 3 / 7,
      firstGenerationAdoptionRate: 0,
      requiredAnchorPassRate: null,
      obviousSuiteRepetitionRate: null,
      productSpecificCopyRate: null,
      averageRetries: null,
      averageCost: null,
      endToEndLatencyMs: null,
      outcomeCounts: {}
    });
    assert.equal(userMetrics.adoptedImageCount <= userMetrics.generatedImageCount, true);
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics({ id: "user_c", role: "designer" }), {
      generatedImageCount: 1,
      adoptedImageCount: 0,
      adoptionRate: 0,
      downloadCount: 0,
      downloadedImageCount: 0,
      downloadAdoptionRate: 0,
      firstGenerationAdoptionRate: 0,
      requiredAnchorPassRate: null,
      obviousSuiteRepetitionRate: null,
      productSpecificCopyRate: null,
      averageRetries: null,
      averageCost: null,
      endToEndLatencyMs: null,
      outcomeCounts: {}
    });
    assert.deepEqual(await metricsService.getGenerationAdoptionMetrics({ id: "user_empty", role: "designer" }), {
      generatedImageCount: 0,
      adoptedImageCount: 0,
      adoptionRate: 0,
      downloadCount: 0,
      downloadedImageCount: 0,
      downloadAdoptionRate: 0,
      firstGenerationAdoptionRate: null,
      requiredAnchorPassRate: null,
      obviousSuiteRepetitionRate: null,
      productSpecificCopyRate: null,
      averageRetries: null,
      averageCost: null,
      endToEndLatencyMs: null,
      outcomeCounts: {}
    });

    const recordDb = metricsDatabase();
    recordDb.generationOutcomes = [];
    recordDb.generationJobs = [{
      id: "job_a", taskId: "task_a", pipelineVersion: "identity_creative_v1",
      modelConfig: { model: "nano-banana-pro" }, promptOptimizationItemId: "item_a",
      slots: [{ id: "slot_1", attemptCount: 1, billing: { cost: 1.25 }, startedAt: "2026-08-01T00:00:00.000Z", completedAt: "2026-08-01T00:00:02.000Z", versionId: "version_a_standard" }]
    }];
    recordDb.promptOptimizationPlans = [{ id: "plan_a", taskId: "task_a", brief: { category: "beauty" } }];
    recordDb.promptOptimizationItems = [{ id: "item_a", planId: "plan_a", slotType: "hero", copy: { text: "Hydration for verified formula", factRefs: ["fact_1"] } }];
    recordDb.verificationReports = [
      { id: "report_later", versionId: "version_a_standard", createdAt: "2026-08-01T00:00:04.000Z", checks: [
        { anchorId: "a", required: true, status: "failed" }, { anchorId: "b", required: true, status: "failed" }
      ] },
      { id: "report_first", versionId: "version_a_standard", createdAt: "2026-08-01T00:00:03.000Z", checks: [
        { key: "product_shape", required: true, state: "match", score: 1 },
        { key: "product_structure", required: true, state: "match", score: 1 }
      ] }
    ];
    recordDb.generatedVersions = recordDb.generatedVersions.map((version) => version.id === "version_a_standard"
      ? { ...version, jobId: "job_a", promptOptimizationItemId: "item_a", imageType: "hero", createdAt: "2026-08-01T00:00:02.000Z" }
      : version);
    database.current = recordDb;
    const recorded = await metricsService.recordGenerationOutcome("version_a_standard", {
      outcome: "accepted", pipelineVersion: "attacker", model: "attacker", productCategory: "attacker", slotType: "attacker", cost: 999
    }, userA);
    assert.equal(recorded.outcome.pipelineVersion, "identity_creative_v1");
    assert.equal(recorded.outcome.model, "nano-banana-pro");
    assert.equal(recorded.outcome.productCategory, "beauty");
    assert.equal(recorded.outcome.slotType, "hero");
    assert.equal(Object.hasOwn(recorded.outcome, "cost"), false);
    const repeated = await metricsService.recordGenerationOutcome("version_a_standard", { outcome: "accepted" }, userA);
    assert.equal(repeated.outcome.id, recorded.outcome.id);
    assert.equal(database.current.generationOutcomes.length, 1);
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => (
      metricsService.recordGenerationOutcome("version_a_current", { outcome: "layout_quality" }, userA)
    )));
    assert.equal(new Set(concurrent.map((result) => result.outcome.id)).size, 1);
    assert.equal(database.current.generationOutcomes.filter((outcome) => outcome.versionId === "version_a_current").length, 1);
    database.current.generationOutcomes.push(
      { id: "foreign_duplicate_1", versionId: "version_b", outcome: "accepted" },
      { id: "foreign_duplicate_2", versionId: "version_b", outcome: "copy_error" }
    );
    await assert.rejects(
      () => metricsService.recordGenerationOutcome("version_a_standard", { outcome: "copy_error" }, userA),
      (error) => error.status === 409 && error.code === "GENERATION_OUTCOME_CONFLICT"
    );
    await assert.rejects(
      () => metricsService.recordGenerationOutcome("version_a_standard", { outcome: "accepted" }, admin),
      (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS"
    );
    await assert.rejects(
      () => metricsService.recordGenerationOutcome("version_a_standard", { outcome: "accepted" }, actorFixtures.userB),
      (error) => error.status === 404
    );
    await assert.rejects(
      () => metricsService.recordGenerationOutcome("version_a_standard", { outcome: "invented" }, userA),
      (error) => error.status === 400 && error.code === "VALIDATION_ERROR"
    );
    const filtered = await metricsService.getGenerationAdoptionMetrics(userA, {
      pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", productCategory: "beauty", slotType: "hero"
    });
    assert.equal(filtered.firstGenerationAdoptionRate, 1);
    assert.equal(filtered.requiredAnchorPassRate, 1, "real state:match checks count and later re-verification cannot lower the first-output metric");
    assert.equal(filtered.productSpecificCopyRate, 1);
    assert.equal(filtered.averageRetries, 0);
    assert.equal(filtered.averageCost, 1.25);
    assert.equal(filtered.endToEndLatencyMs, 2000);
    assert.deepEqual(filtered.outcomeCounts, { accepted: 1 });
    assert.equal(JSON.stringify(filtered).includes("user_a"), false);
    assert.equal(JSON.stringify(filtered).includes("prompt"), false);
    assert.equal(JSON.stringify(filtered).includes("foreign_duplicate"), false);
    database.current.generationJobs[0].slots[0].upstreamTaskId = "poll_same_paid_submission";
    database.current.generationJobs[0].slots[0].providerProgress = 80;
    assert.equal((await metricsService.getGenerationAdoptionMetrics(userA, {
      pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", productCategory: "beauty", slotType: "hero"
    })).firstGenerationAdoptionRate, 1, "polling the same submission is not a regeneration");
    database.current.assets.push({ id: "asset_a_regenerated", taskId: "task_a", type: "generated_output", metadata: { model: "nano-banana-pro" } });
    database.current.generationJobs.push({
      id: "job_a_regenerated", taskId: "task_a", pipelineVersion: "identity_creative_v1",
      modelConfig: { model: "nano-banana-pro" }, promptOptimizationItemId: "item_a",
      slots: [{ id: "slot_regenerated", attemptCount: 1, versionId: "version_a_regenerated" }]
    });
    database.current.generatedVersions.push({
      id: "version_a_regenerated", taskId: "task_a", jobId: "job_a_regenerated", assetId: "asset_a_regenerated",
      promptOptimizationItemId: "item_a", imageType: "hero", status: "generated", createdAt: "2026-08-01T00:00:06.000Z"
    });
    assert.equal((await metricsService.getGenerationAdoptionMetrics(userA, {
      pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", productCategory: "beauty", slotType: "hero"
    })).firstGenerationAdoptionRate, 0, "a later server-owned generation in the same item lineage disqualifies first-generation adoption");
    await assert.rejects(
      () => metricsService.getGenerationAdoptionMetrics(userA, { model: "attacker-model" }),
      (error) => error.status === 400 && error.code === "VALIDATION_ERROR"
    );

    process.env.AUTH_REQUIRED = "true";
    delete require.cache[require.resolve("../routes/metrics")];
    const metricsRoutes = require("../routes/metrics");
    const app = express();
    app.use(express.json());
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

    const outcomeResponse = await fetch(`${baseUrl}/api/metrics/generation-outcomes/version_a_deleted`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-workspace-actor": "user-a" },
      body: JSON.stringify({ outcome: "layout_quality", pipelineVersion: "attacker" })
    });
    assert.equal(outcomeResponse.status, 201);
    const queryResponse = await fetch(`${baseUrl}/api/metrics/generation-adoption?pipelineVersion=identity_creative_v1&model=nano-banana-pro&productCategory=beauty&slotType=hero`, {
      headers: { "x-workspace-actor": "user-a" }
    });
    assert.equal(queryResponse.status, 200);
    const badQuery = await fetch(`${baseUrl}/api/metrics/generation-adoption?prompt=secret`, {
      headers: { "x-workspace-actor": "user-a" }
    });
    assert.equal(badQuery.status, 400);

    console.log(JSON.stringify({ ok: true, cases: 22 }, null, 2));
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
