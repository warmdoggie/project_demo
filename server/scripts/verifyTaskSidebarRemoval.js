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
  database.current.tasks.push({
    ...database.current.tasks[0], id: "task_cancel", title: "Keep visible", workflowType: "single"
  });
  database.current.assets = [
    { id: "asset_a", taskId: "task_a", objectKey: "frame/tasks/task_a/source.png" },
    { id: "asset_b", taskId: "task_b", objectKey: "frame/tasks/task_b/source.png" }
  ];
  database.current.generatedVersions = [
    { id: "version_a", taskId: "task_a", jobId: "job_a", assetId: "asset_a", status: "generated", isSaved: true }
  ];
  database.current.generationJobs = [{
    id: "job_a", taskId: "task_a", status: "running", requestedCount: 10,
    slots: [
      { id: "queued", status: "queued" },
      { id: "delayed", status: "queued", nextRetryAt: "2099-01-01T00:00:00.000Z" },
      { id: "recovery_local", status: "waiting_recovery" },
      { id: "recovery_upstream", status: "waiting_recovery", upstreamTaskId: "provider_1" },
      { id: "submitting", status: "submitting" },
      { id: "polling", status: "polling", upstreamTaskId: "provider_2" },
      { id: "running", status: "running" },
      { id: "saving", status: "saving" },
      { id: "verifying", status: "verifying" },
      { id: "succeeded", status: "succeeded" },
      { id: "failed", status: "failed" }
    ]
  }, {
    id: "job_cancel", taskId: "task_cancel", status: "running", requestedCount: 3,
    slots: [
      { id: "cancel_queued", status: "queued" },
      { id: "cancel_polling", status: "polling", upstreamTaskId: "provider_cancel" },
      { id: "cancel_done", status: "succeeded" }
    ]
  }];
  database.current.verificationReports = [{ id: "report_a", versionId: "version_a" }];
  const restoreStorage = installStorageFixture(database);
  delete require.cache[require.resolve("../services/taskService")];
  delete require.cache[require.resolve("../services/generationService")];
  const taskService = require("../services/taskService");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");
  const schedulerCalls = [];
  const options = {
    generationRunner: {
      cancelGenerationSlots: (slots) => schedulerCalls.push(clone(slots))
    }
  };

  try {
    assert.equal(typeof taskService.cancelTaskGeneration, "function",
      "Task service should expose generation cancellation without hiding the task");
    const rejectedSnapshot = clone(database.current);
    await assert.rejects(
      taskService.removeTaskFromSidebar("task_b", actorFixtures.userA, options),
      (error) => error.code === "NOT_FOUND"
    );
    await assert.rejects(
      taskService.removeTaskFromSidebar("task_b", actorFixtures.admin, options),
      (error) => error.code === "READ_ONLY_ADMIN_ACCESS"
    );
    assert.deepEqual(database.current, rejectedSnapshot);

    const cancelled = await taskService.cancelTaskGeneration("task_cancel", actorFixtures.userA, options);
    assert.deepEqual(cancelled, {
      taskId: "task_cancel", cancelledSlotCount: 1, continuingSlotCount: 1
    });
    const cancelledTask = database.current.tasks.find((item) => item.id === "task_cancel");
    assert.equal(cancelledTask.sidebarHiddenAt, undefined, "Cancelling generation must keep the task visible");
    assert.equal(cancelledTask.status, "cancelling");
    assert.equal(cancelledTask.generationCancellationRequestedBy, "user_a");
    assert.ok(cancelledTask.generationCancellationRequestedAt);
    assert.equal(database.current.generationJobs.find((job) => job.id === "job_cancel")
      .slots.find((slot) => slot.id === "cancel_queued").cancellationReason, "user_request");
    assert.deepEqual(schedulerCalls, [[{ jobId: "job_cancel", slotId: "cancel_queued" }]]);
    assert.equal((await taskService.listTaskWorkspaceSummaries(actorFixtures.userA))
      .some((summary) => summary.id === "task_cancel"), true);
    assert.equal(database.current.auditLogs[0].action, "generation.cancel_requested");

    await generationService.markSlotProgress("job_cancel", "cancel_polling", {
      upstreamTaskId: "provider_cancel", providerStatus: "processing", providerProgress: 60
    });
    assert.equal(database.current.tasks.find((item) => item.id === "task_cancel").status, "cancelling",
      "Provider progress must not revive a user-cancelled task");
    const retryErrorAfterCancellation = Object.assign(new Error("retryable"), {
      providerStatus: "failed", failureCategory: "upstream"
    });
    assert.equal(
      await generationService.queueSlotAttempt("job_cancel", "cancel_polling", retryErrorAfterCancellation, "2099-01-01T00:00:00.000Z"),
      null,
      "A user-cancelled task must not schedule another Provider attempt"
    );

    const repeatedCancellation = await taskService.cancelTaskGeneration("task_cancel", actorFixtures.userA, options);
    assert.deepEqual(repeatedCancellation, {
      taskId: "task_cancel", cancelledSlotCount: 2, continuingSlotCount: 0
    });
    assert.equal(schedulerCalls.length, 1);
    assert.equal(database.current.auditLogs.filter((log) => log.action === "generation.cancel_requested").length, 1);

    const beforeCollections = {
      tasks: database.current.tasks.length,
      assets: database.current.assets.length,
      jobs: database.current.generationJobs.length,
      versions: database.current.generatedVersions.length,
      reports: database.current.verificationReports.length
    };
    const result = await taskService.removeTaskFromSidebar("task_a", actorFixtures.userA, options);
    assert.deepEqual(result, {
      taskId: "task_a", sidebarHidden: true, cancelledSlotCount: 3, continuingSlotCount: 6
    });
    const task = database.current.tasks.find((item) => item.id === "task_a");
    assert.equal(task.status, "cancelling");
    assert.equal(task.sidebarHiddenBy, "user_a");
    assert.equal(task.cancellationRequestedBy, "user_a");
    assert.ok(task.sidebarHiddenAt && task.cancellationRequestedAt);

    const slots = database.current.generationJobs[0].slots;
    assert.deepEqual(
      slots.filter((slot) => slot.status === "cancelled").map((slot) => slot.id).sort(),
      ["delayed", "queued", "recovery_local"]
    );
    for (const slot of slots.filter((item) => item.status === "cancelled")) {
      assert.equal(slot.cancellationReason, "sidebar_removal");
      assert.ok(slot.cancelledAt);
      assert.equal(slot.nextRetryAt, undefined);
    }
    assert.equal(slots.find((slot) => slot.id === "submitting").status, "submitting");
    assert.deepEqual(schedulerCalls[1], [
      { jobId: "job_a", slotId: "queued" },
      { jobId: "job_a", slotId: "delayed" },
      { jobId: "job_a", slotId: "recovery_local" }
    ]);
    assert.deepEqual({
      tasks: database.current.tasks.length,
      assets: database.current.assets.length,
      jobs: database.current.generationJobs.length,
      versions: database.current.generatedVersions.length,
      reports: database.current.verificationReports.length
    }, beforeCollections);
    const sidebarAudit = database.current.auditLogs.find((log) => log.action === "task.sidebar_hidden");
    assert.equal(sidebarAudit.metadata.cancelledSlotCount, 3);
    assert.equal(sidebarAudit.metadata.continuingSlotCount, 6);

    const repeated = await taskService.removeTaskFromSidebar("task_a", actorFixtures.userA, options);
    assert.deepEqual(repeated, result);
    assert.equal(schedulerCalls.length, 2);
    assert.equal(database.current.auditLogs.filter((log) => log.action === "task.sidebar_hidden").length, 1);
    assert.equal(
      await generationService.markSlotSubmitting("job_a", "queued"),
      null,
      "A cancelled queued slot must not be claimed for Provider submission"
    );
    await generationService.markSlotProgress("job_a", "polling", {
      upstreamTaskId: "provider_2", providerStatus: "processing", providerProgress: 55
    });
    assert.equal(
      database.current.tasks.find((item) => item.id === "task_a").status,
      "cancelling",
      "A continuing Provider update must not restore the hidden task to generating"
    );
    await generationService.markSlotSaving("job_a", "polling");
    assert.equal(
      database.current.tasks.find((item) => item.id === "task_a").status,
      "cancelling",
      "A continuing Provider result must preserve the hidden task cancellation status"
    );
    const retryError = Object.assign(new Error("retryable"), {
      providerStatus: "failed", failureCategory: "upstream"
    });
    assert.equal(
      await generationService.queueSlotAttempt("job_a", "submitting", retryError, "2099-01-01T00:00:00.000Z"),
      null,
      "A hidden task must not queue a fresh Provider retry"
    );
    assert.equal(
      database.current.generationJobs[0].slots.find((slot) => slot.id === "submitting").status,
      "cancelled"
    );

    await assert.rejects(
      generationService.createGenerationJob("task_a", {
        requestedCount: 1, imageType: "main", prompt: { userPrompt: "late request" }
      }, actorFixtures.userA),
      (error) => error.code === "TASK_SIDEBAR_HIDDEN"
    );
    assert.equal(database.current.generationJobs.length, 2, "A hidden task must not accept a new generation job");
    await assert.rejects(
      generationRunner.retryGenerationSlot("job_a", "failed", actorFixtures.userA),
      (error) => error.code === "TASK_SIDEBAR_HIDDEN"
    );

    const summaries = await taskService.listTaskWorkspaceSummaries(actorFixtures.userA);
    assert.equal(summaries.some((summary) => summary.id === "task_a"), false);
    assert.equal(database.current.generatedVersions.some((version) => version.id === "version_a"), true);
    process.stdout.write(`${JSON.stringify({ ok: true, cases: 24 })}\n`);
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
