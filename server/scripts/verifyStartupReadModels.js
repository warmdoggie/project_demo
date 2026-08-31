const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

async function main() {
  const database = { current: baseWorkspaceDatabase() };
  database.current.users = database.current.users.map((user) => user.id === actorFixtures.userA.id
    ? { ...user, preferences: { imageModelId: "gemini-3-pro-image-preview-official" }, passwordHash: "must-not-reach-startup-read-models" }
    : user);
  database.current.tasks[0] = {
    ...database.current.tasks[0],
    workflowType: "suite",
    status: "generated",
    brief: { category: "beauty", productCardSource: { productCardId: "card_a" } }
  };
  database.current.assets = [{
    id: "asset_a", taskId: "task_a", type: "generated_output", metadata: { model: "gemini-3-pro-image-preview-official" }
  }];
  database.current.generationJobs = [{
    id: "job_a", taskId: "task_a", status: "succeeded", progress: 100,
    pipelineVersion: "identity_creative_v1", promptOptimizationItemId: "item_a",
    slots: [{ id: "slot_a", versionId: "version_a", attemptCount: 1 }]
  }];
  database.current.generatedVersions = [{
    id: "version_a", taskId: "task_a", jobId: "job_a", assetId: "asset_a",
    promptOptimizationItemId: "item_a", status: "generated", selectionCount: 1,
    createdAt: "2026-08-01T04:00:00.000Z"
  }];
  database.current.generationOutcomes = [{ id: "outcome_a", versionId: "version_a", outcome: "accepted" }];
  database.current.promptOptimizationPlans = [{ id: "plan_a", taskId: "task_a", pipelineVersion: "identity_creative_v1" }];
  database.current.promptOptimizationItems = [{ id: "item_a", taskId: "task_a", planId: "plan_a", slotType: "hero" }];
  database.current.verificationReports = [];
  database.current.productCards = [{ id: "card_a", category: "beauty" }];

  const restoreStorage = installStorageFixture(database, { forbidFullSnapshotRead: true });
  try {
    for (const modulePath of [
      "../services/authService",
      "../services/taskService",
      "../services/generationAdoptionMetricsService",
      "../services/imageModelPreferenceService"
    ]) delete require.cache[require.resolve(modulePath)];

    const authService = require("../services/authService");
    const taskService = require("../services/taskService");
    const metricsService = require("../services/generationAdoptionMetricsService");
    const imageModelPreferenceService = require("../services/imageModelPreferenceService");

    const user = await authService.findUserById(actorFixtures.userA.id);
    assert.equal(user.id, actorFixtures.userA.id);
    assert.equal(user.sessionVersion, 1, "Session validation keeps the persisted session version");

    const tasks = await taskService.listTasks({ limit: 20 }, actorFixtures.userA);
    assert.deepEqual(tasks.map((task) => task.id), ["task_a"]);
    assert.equal(tasks[0].latestJob.id, "job_a");

    const metrics = await metricsService.getGenerationAdoptionMetrics(actorFixtures.userA);
    assert.equal(metrics.generatedImageCount, 1);
    assert.equal(metrics.adoptedImageCount, 1);

    const preferences = await imageModelPreferenceService.getImageModelPreferences({
      ...actorFixtures.userA,
      preferences: { imageModelId: "gemini-3-pro-image-preview-official" }
    });
    assert.deepEqual(preferences, { defaultModelId: "gemini-3-pro-image-preview-official" });
  } finally {
    restoreStorage();
  }

  console.log(JSON.stringify({ ok: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
