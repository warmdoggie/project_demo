const assert = require("assert/strict");
const { projectTaskWorkspaceSummary } = require("../services/taskWorkspaceSummary");

const summary = projectTaskWorkspaceSummary({
  task: { id: "task_a", title: "Lip set", ownerUserId: "user_a", workflowType: "suite", status: "generating", updatedAt: "2026-08-07T01:00:00.000Z" },
  jobs: [{ id: "job_a", status: "running", progress: 40, completedCount: 2, requestedCount: 5, failedCount: 0, createdAt: "2026-08-07T01:01:00.000Z" }]
});
assert.deepEqual(summary, {
  id: "task_a", title: "Lip set", ownerUserId: "user_a", workflowType: "suite", updatedAt: "2026-08-07T01:01:00.000Z",
  resultUpdatedAt: null, state: "generating", progress: 40, completedCount: 2, requestedCount: 5, failedCount: 0, latestJobId: "job_a"
});
assert.equal(projectTaskWorkspaceSummary({ task: { id: "t", status: "draft", submissionStatus: "preparing" }, jobs: [] }).state, "submitting");
assert.equal(projectTaskWorkspaceSummary({ task: { id: "t", status: "generated" }, jobs: [{ status: "succeeded" }] }).state, "completed");

const completedSummary = projectTaskWorkspaceSummary({
  task: { id: "task_complete", status: "generated", updatedAt: "2026-08-12T01:00:00.000Z" },
  jobs: [{
    id: "job_complete",
    status: "succeeded",
    createdAt: "2026-08-12T01:01:00.000Z",
    updatedAt: "2026-08-12T01:02:00.000Z",
    completedAt: "2026-08-12T01:09:00.000Z"
  }],
  versions: [{ id: "version_complete", status: "generated", createdAt: "2026-08-12T01:03:00.000Z" }]
});
assert.equal(completedSummary.resultUpdatedAt, "2026-08-12T01:03:00.000Z");

const runningSummary = projectTaskWorkspaceSummary({
  task: { id: "task_running", status: "generating", updatedAt: "2026-08-12T02:00:00.000Z" },
  jobs: [{ id: "job_running", status: "running", updatedAt: "2026-08-12T02:01:00.000Z", slots: [{ status: "polling", upstreamTaskId: "apimart_single_1" }] }]
});
assert.equal(runningSummary.resultUpdatedAt, null);
assert.equal(runningSummary.activeStage, "polling", "A running workspace summary retains its current provider stage");

const revisionSummary = projectTaskWorkspaceSummary({
  task: { id: "task_revision", status: "generating", updatedAt: "2026-08-12T04:00:00.000Z" },
  jobs: [
    {
      id: "job_original",
      status: "succeeded",
      createdAt: "2026-08-12T03:00:00.000Z",
      completedAt: "2026-08-12T03:05:00.000Z"
    },
    {
      id: "job_revision",
      status: "running",
      createdAt: "2026-08-12T04:00:00.000Z",
      updatedAt: "2026-08-12T04:01:00.000Z"
    }
  ],
  versions: [{ id: "version_original", status: "generated", createdAt: "2026-08-12T03:06:00.000Z" }]
});
assert.equal(revisionSummary.state, "generating");
assert.equal(revisionSummary.resultUpdatedAt, "2026-08-12T03:06:00.000Z");

const failedWithoutResultSummary = projectTaskWorkspaceSummary({
  task: { id: "task_failed", status: "generation_failed" },
  jobs: [{ id: "job_failed", status: "failed", completedAt: "2026-08-12T05:00:00.000Z" }]
});
assert.equal(failedWithoutResultSummary.resultUpdatedAt, null);

const pausedWithResultSummary = projectTaskWorkspaceSummary({
  task: { id: "task_paused", status: "cancelled" },
  jobs: [{
    id: "job_paused",
    status: "partial_cancelled",
    completedAt: "2026-08-12T06:00:00.000Z",
    completedCount: 1,
    slots: [{ status: "succeeded", completedAt: "2026-08-12T05:59:00.000Z" }, { status: "cancelled" }]
  }],
  versions: [{ id: "version_paused", status: "generated", createdAt: "2026-08-12T05:58:00.000Z" }]
});
assert.equal(pausedWithResultSummary.resultUpdatedAt, "2026-08-12T05:58:00.000Z");

const deletedOnlySummary = projectTaskWorkspaceSummary({
  task: { id: "task_deleted_only", status: "generated" },
  jobs: [{ id: "job_deleted_only", status: "succeeded", completedAt: "2026-08-12T06:30:00.000Z" }],
  versions: [{ id: "version_deleted", status: "deleted", createdAt: "2026-08-12T06:31:00.000Z" }]
});
assert.equal(deletedOnlySummary.resultUpdatedAt, null,
  "Deleted-only success must not advertise a usable result");

const mixedVersionSummary = projectTaskWorkspaceSummary({
  task: { id: "task_mixed_versions", status: "generated" },
  jobs: [{ id: "job_mixed_versions", status: "succeeded", completedAt: "2026-08-12T07:30:00.000Z" }],
  versions: [
    { id: "version_usable", status: "generated", createdAt: "2026-08-12T07:31:00.000Z" },
    { id: "version_newer_deleted", status: "deleted", createdAt: "2026-08-12T07:32:00.000Z" }
  ]
});
assert.equal(mixedVersionSummary.resultUpdatedAt, "2026-08-12T07:31:00.000Z",
  "A newer deleted version must not replace the newest usable marker");

const partialRunningSummary = projectTaskWorkspaceSummary({
  task: { id: "task_partial_running", status: "generating" },
  jobs: [{ id: "job_partial_running", status: "running", completedCount: 1, requestedCount: 2 }],
  versions: [{ id: "version_partial", status: "generated", createdAt: "2026-08-12T07:45:00.000Z" }]
});
assert.equal(partialRunningSummary.resultUpdatedAt, "2026-08-12T07:45:00.000Z",
  "A usable partial result must advance the marker while its job is still running");

const parallelSkuSummaries = [
  projectTaskWorkspaceSummary({
    task: { id: "sku_a", title: "03 Rose", ownerUserId: "user_a", workflowType: "sku_image", status: "generating", updatedAt: "2026-08-13T08:00:00.000Z" },
    jobs: [{ id: "job_sku_a", taskId: "sku_a", status: "running", progress: 25, createdAt: "2026-08-13T08:00:00.000Z" }]
  }),
  projectTaskWorkspaceSummary({
    task: { id: "sku_b", title: "04 Coral", ownerUserId: "user_a", workflowType: "sku_image", status: "generating", updatedAt: "2026-08-13T08:01:00.000Z" },
    jobs: [{ id: "job_sku_b", taskId: "sku_b", status: "running", progress: 75, createdAt: "2026-08-13T08:01:00.000Z" }]
  })
].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
assert.deepEqual(
  parallelSkuSummaries.map(({ id, progress }) => ({ id, progress })),
  [{ id: "sku_b", progress: 75 }, { id: "sku_a", progress: 25 }]
);

const stateCases = [
  [{ status: "generating" }, [{ status: "queued", slots: [{ status: "queued" }] }], "queued"],
  [{ status: "generating" }, [{ status: "running", slots: [{ status: "saving" }] }], "generating"],
  [{ status: "generating" }, [{ completedCount: 2, requestedCount: 6, slots: [{ status: "succeeded" }, { status: "polling" }, { status: "queued" }] }], "partial_completed"],
  [{ status: "generating" }, [{ status: "manual_review_required" }], "waiting_review"],
  [{ status: "generating" }, [{ status: "manual_review_required", slots: [{ status: "manual_review_required" }, { status: "running" }] }], "generating"],
  [{ status: "generating" }, [{ status: "manual_review_required", slots: [{ status: "manual_review_required" }, { status: "queued" }] }], "queued"],
  [{ status: "generating" }, [{ status: "partial_failed", slots: [{ status: "succeeded" }, { status: "queued" }] }], "queued"],
  [{ status: "generating" }, [{ status: "partial_failed" }], "partial_failed"],
  [{ status: "generating" }, [{ status: "failed" }], "failed"],
  [{ status: "cancelled" }, [{ status: "cancelled", slots: [{ status: "cancelled" }] }], "cancelled"],
  [{ status: "cancelled" }, [{ status: "partial_cancelled", slots: [{ status: "succeeded" }, { status: "cancelled" }] }], "partial_cancelled"]
];
for (const [task, jobs, state] of stateCases) {
  assert.equal(projectTaskWorkspaceSummary({ task, jobs }).state, state);
}

const sorted = projectTaskWorkspaceSummary({
  task: { id: "task_sort", updatedAt: "2026-08-07T01:00:00.000Z" },
  jobs: [
    { id: "old", createdAt: "2026-08-07T02:00:00.000Z", updatedAt: "2026-08-07T04:00:00.000Z" },
    { id: "new", createdAt: "2026-08-07T03:00:00.000Z", completedAt: "2026-08-07T05:00:00.000Z" }
  ]
});
assert.equal(sorted.latestJobId, "new");
assert.equal(sorted.updatedAt, "2026-08-07T05:00:00.000Z");
assert.equal(Object.hasOwn(sorted, "Prompt"), false);
assert.equal(Object.hasOwn(sorted, "slots"), false);
assert.equal(Object.hasOwn(sorted, "assetIds"), false);
assert.equal(Object.hasOwn(sorted, "objectKey"), false);
assert.equal(Object.hasOwn(sorted, "signedUrl"), false);

const {
  actorFixtures,
  baseWorkspaceDatabase,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");
async function main() {
  const database = { current: baseWorkspaceDatabase() };
  database.current.generationJobs = [
    { id: "job_a", taskId: "task_a", status: "succeeded", createdAt: "2026-08-01T04:00:00.000Z" },
    { id: "job_b", taskId: "task_b", status: "failed", createdAt: "2026-08-01T05:00:00.000Z" }
  ];
  database.current.generatedVersions = [
    { id: "version_a", taskId: "task_a", status: "generated", createdAt: "2026-08-01T04:30:00.000Z" },
    { id: "version_b", taskId: "task_b", status: "deleted", createdAt: "2026-08-01T05:30:00.000Z" }
  ];
  const restoreStorage = installStorageFixture(database, { forbidFullSnapshotRead: true });
  try {
    delete require.cache[require.resolve("../services/taskService")];
    const taskService = require("../services/taskService");
    const userAVersion = await taskService.getTaskWorkspaceSummaryVersion(actorFixtures.userA);
    const userBVersion = await taskService.getTaskWorkspaceSummaryVersion(actorFixtures.userB);
    assert.match(userAVersion, /^[0-9a-f]{64}$/,
      "Task summary versions must expose an opaque actor-scoped digest");
    assert.notEqual(userAVersion, userBVersion,
      "Different authenticated users must never share a task summary cache identity");
    const userTasks = await taskService.listTaskWorkspaceSummaries(actorFixtures.userA);
    assert.deepEqual(userTasks.map((item) => item.id), ["task_a"]);
    assert.equal(userTasks[0].resultUpdatedAt, "2026-08-01T04:30:00.000Z",
      "The authorized summary caller must supply the task's usable versions");
    assert.equal(Object.hasOwn(userTasks[0], "owner"), false);
    const adminTasks = await taskService.listTaskWorkspaceSummaries(actorFixtures.admin);
    assert.deepEqual(adminTasks.map((item) => item.id).sort(), ["task_a", "task_b", "task_legacy"]);
    assert.equal(adminTasks.find((item) => item.id === "task_b").resultUpdatedAt, null,
      "Deleted versions stay unusable through the authorized summary caller");
    assert.deepEqual(adminTasks.find((item) => item.id === "task_a").owner, {
      id: "user_a", name: "A User", email: "a@example.com"
    });

    const calls = [];
    const originalVersion = taskService.getTaskWorkspaceSummaryVersion;
    const originalSummaries = taskService.listTaskWorkspaceSummaries;
    taskService.getTaskWorkspaceSummaryVersion = async (actor) => {
      calls.push(`version:${actor?.id || "missing"}`);
      return "summary-version-a";
    };
    taskService.listTaskWorkspaceSummaries = async () => {
      calls.push("projection");
      return [{ id: "task_projected" }];
    };
    delete require.cache[require.resolve("../routes/tasks")];
    const taskRoutes = require("../routes/tasks");
    function responseDouble() {
      return {
        headers: { Vary: "Origin" }, statusCode: 200, body: undefined, ended: false,
        set(name, value) { this.headers[name] = value; return this; },
        vary(value) {
          const values = new Set(String(this.headers.Vary || "").split(/\s*,\s*/).filter(Boolean));
          values.add(value);
          this.headers.Vary = [...values].join(", ");
          return this;
        },
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; },
        end() { this.ended = true; return this; }
      };
    }
    try {
      const firstResponse = responseDouble();
      await taskRoutes.sendTaskWorkspaceSummaries({
        currentUser: actorFixtures.userA,
        get: () => undefined
      }, firstResponse);
      assert.deepEqual(calls, ["version:user_a", "projection"],
        "A cache miss must check the cheap version before reading the summary projection");
      assert.equal(firstResponse.statusCode, 200);
      assert.equal(firstResponse.headers.ETag, '"task-summaries-summary-version-a"');
      assert.equal(firstResponse.headers["Cache-Control"], "private, no-cache");
      assert.equal(firstResponse.headers.Vary, "Origin, Cookie",
        "Authenticated summary caches must preserve origin and session-cookie partitioning");
      assert.deepEqual(firstResponse.body?.data?.tasks, [{ id: "task_projected" }]);

      calls.length = 0;
      const cachedResponse = responseDouble();
      await taskRoutes.sendTaskWorkspaceSummaries({
        currentUser: actorFixtures.userA,
        get: (name) => name === "If-None-Match" ? '"task-summaries-summary-version-a"' : undefined
      }, cachedResponse);
      assert.deepEqual(calls, ["version:user_a"],
        "A matching ETag must return before the expensive summary projection");
      assert.equal(cachedResponse.statusCode, 304);
      assert.equal(cachedResponse.ended, true);
      assert.equal(cachedResponse.body, undefined);

      for (const requestEtag of ['W/"task-summaries-summary-version-a"', "*"]) {
        calls.length = 0;
        const validatorResponse = responseDouble();
        await taskRoutes.sendTaskWorkspaceSummaries({
          currentUser: actorFixtures.userA,
          get: (name) => name === "If-None-Match" ? requestEtag : undefined
        }, validatorResponse);
        assert.deepEqual(calls, ["version:user_a"],
          `${requestEtag} must return before the expensive summary projection`);
        assert.equal(validatorResponse.statusCode, 304);
        assert.equal(validatorResponse.ended, true);
      }
    } finally {
      taskService.getTaskWorkspaceSummaryVersion = originalVersion;
      taskService.listTaskWorkspaceSummaries = originalSummaries;
      delete require.cache[require.resolve("../routes/tasks")];
    }
  } finally {
    restoreStorage();
  }
  console.log(JSON.stringify({ ok: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
