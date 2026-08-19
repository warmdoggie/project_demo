const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

async function main() {
  const database = { current: baseWorkspaceDatabase() };
  database.current.tasks[0] = {
    ...database.current.tasks[0], workflowType: "suite", status: "generating"
  };
  database.current.assets = [
    { id: "asset_a", taskId: "task_a", objectKey: "frame/tasks/task_a/sources/source.png" },
    { id: "asset_a_out", taskId: "task_a", objectKey: "frame/tasks/task_a/generated/output.png" },
    { id: "asset_b", taskId: "task_b", objectKey: "frame/tasks/task_b/source.png" }
  ];
  database.current.generationJobs = [
    { id: "job_a", taskId: "task_a" },
    { id: "job_a_retry", taskId: "task_a" },
    { id: "job_b", taskId: "task_b" }
  ];
  database.current.generatedVersions = [
    { id: "version_a", taskId: "task_a", jobId: "job_a", assetId: "asset_a_out" },
    { id: "version_b", taskId: "task_b", jobId: "job_b", assetId: "asset_b" }
  ];
  database.current.verificationReports = [
    { id: "report_a", versionId: "version_a" },
    { id: "report_b", versionId: "version_b" }
  ];
  database.current.generationOutcomes = [
    { id: "outcome_a", taskId: "task_a", versionId: "version_a", outcome: "accepted" },
    { id: "outcome_b", taskId: "task_b", versionId: "version_b", outcome: "copy_error" }
  ];
  database.current.fidelityRepairContexts = [
    { id: "repair_context_a", jobId: "job_a", sourceVersionId: "version_a" },
    { id: "repair_context_b", jobId: "job_b", sourceVersionId: "version_b" }
  ];
  database.current.reviewRecords = [
    { id: "review_a", taskId: "task_a", versionId: "version_a" },
    { id: "review_b", taskId: "task_b", versionId: "version_b" }
  ];
  for (const name of [
    "imageProcessingJobs", "promptOptimizationPlans", "promptOptimizationItems",
    "revisionBatches", "revisionRequests", "precisionItems", "precisionOperations",
    "performanceFeedback"
  ]) {
    database.current[name] = [
      { id: `${name}_a`, taskId: "task_a" },
      { id: `${name}_b`, taskId: "task_b" }
    ];
  }

  const restoreStorage = installStorageFixture(database);
  delete require.cache[require.resolve("../services/taskService")];
  const taskService = require("../services/taskService");
  const cancelled = [];
  const deletedKeys = [];
  const options = {
    generationRunner: { cancelGenerationJobs: (ids) => cancelled.push(...ids) },
    objectStorage: { deleteObject: async ({ key }) => deletedKeys.push(key) },
    logger: { error: () => {} }
  };

  try {
    const beforeRejected = clone(database.current);
    await assert.rejects(
      taskService.deleteTask("task_b", actorFixtures.userA, options),
      (error) => error.code === "NOT_FOUND"
    );
    await assert.rejects(
      taskService.deleteTask("task_b", actorFixtures.admin, options),
      (error) => error.code === "READ_ONLY_ADMIN_ACCESS"
    );
    assert.deepEqual(database.current, beforeRejected);
    assert.deepEqual(cancelled, []);
    assert.deepEqual(deletedKeys, []);

    const result = await taskService.deleteTask("task_a", actorFixtures.userA, options);
    assert.deepEqual(result, { taskId: "task_a", deleted: true });
    assert.deepEqual(cancelled.sort(), ["job_a", "job_a_retry"]);
    assert.deepEqual(deletedKeys.sort(), [
      "frame/tasks/task_a/generated/output.png",
      "frame/tasks/task_a/sources/source.png"
    ]);
    assert.equal(database.current.tasks.some((item) => item.id === "task_a"), false);
    for (const name of [
      "assets", "imageProcessingJobs", "generationJobs", "generatedVersions",
      "generationOutcomes",
      "promptOptimizationPlans", "promptOptimizationItems", "verificationReports",
      "fidelityRepairContexts",
      "revisionBatches", "revisionRequests", "reviewRecords", "precisionItems",
      "precisionOperations", "performanceFeedback"
    ]) {
      assert.equal(database.current[name].some((item) => item.taskId === "task_a"), false, name);
    }
    assert.equal(database.current.verificationReports.some((item) => item.versionId === "version_a"), false);
    assert.equal(database.current.fidelityRepairContexts.some((item) => item.jobId === "job_a"), false);
    assert.equal(database.current.fidelityRepairContexts.some((item) => item.jobId === "job_b"), true);
    assert.equal(database.current.auditLogs[0].action, "task.deleted");

    const beforeRepeated = clone(database.current);
    await assert.rejects(
      taskService.deleteTask("task_a", actorFixtures.userA, options),
      (error) => error.code === "NOT_FOUND"
    );
    assert.deepEqual(database.current, beforeRepeated);
    assert.equal(cancelled.length, 2);
    assert.equal(deletedKeys.length, 2);
    process.stdout.write(`${JSON.stringify({ ok: true, cases: 18 })}\n`);
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
