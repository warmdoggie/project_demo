const assert = require("node:assert/strict");
const { createController } = require("../../singleConversationWorkspace");
const { actorFixtures, baseWorkspaceDatabase, installStorageFixture } = require("./workspaceIsolationTestHarness");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function verifyStopAtBoundary(boundary) {
  const reached = deferred();
  const release = deferred();
  const requests = [];
  let pollSignal;
  let updates = 0;
  const request = async (url, options = {}) => {
    requests.push({ url, body: options.body });
    if (url.endsWith("/conversation-stop")) return { taskId: "task_stop" };
    const step = url === "/api/tasks" ? "create" : url.endsWith("/upload") ? "upload" : "generation";
    if (step === boundary) {
      reached.resolve();
      await release.promise;
    }
    if (step === "create") return { task: { id: "task_stop" } };
    if (step === "upload") return { assets: [{ id: "reference" }] };
    return { job: { id: "job_stop" } };
  };
  const controller = createController({
    request,
    createFormData: () => ({ append() {} }),
    pollJob: async ({ signal, onUpdate }) => {
      pollSignal = signal;
      reached.resolve();
      await release.promise;
      const detail = {
        job: { id: "job_stop", status: "succeeded" },
        versions: [{ id: "late_version", assetId: "late_asset" }],
        assets: [{ id: "late_asset" }]
      };
      onUpdate(detail);
      return detail;
    }
  });
  controller.addFiles([{ name: "source.png" }]);
  const pending = controller.submit({ prompt: "Stop this turn", onJobUpdate: () => { updates += 1; } });
  const rejected = assert.rejects(pending, (error) => error.name === "AbortError");
  await reached.promise;
  assert.equal(typeof controller.stop, "function", "A generating conversation must offer a stop action");
  await controller.stop();
  assert.equal(controller.getState().phase, "stopped");
  if (pollSignal) assert.equal(pollSignal.aborted, true, "Stop must abort the polling loop");
  release.resolve();
  await rejected;
  const state = controller.getState();
  assert.equal(state.phase, "stopped", `${boundary}: late work must not change the stopped state`);
  assert.equal(state.turns.length, 0, `${boundary}: a late result must not become a conversation turn`);
  assert.equal(updates, 0, "Late progress must not overwrite the stopped UI");
  assert.equal(state.fixedFiles.length, 1, "Stopping must retain the attachments");
  assert.ok(requests.some((entry) => entry.url.endsWith("/conversation-stop") && entry.body.idempotencyKey));
  if (["create", "upload"].includes(boundary)) {
    assert.equal(requests.some((entry) => entry.url.endsWith("/generation-jobs")), false,
      "Stopping before submission must prevent the generation request");
  }
}

async function verifyServerStop() {
  const database = { current: baseWorkspaceDatabase() };
  database.current.tasks[0].workflowType = "single_conversation";
  database.current.generationJobs = [{
    id: "job_stop", taskId: "task_a", idempotencyKey: "turn-stop", status: "running", requestedCount: 7,
    slots: ["queued", "submitting", "polling", "waiting_recovery", "saving", "running", "succeeded"]
      .map((status) => ({ id: status, status, upstreamTaskId: status === "polling" ? "upstream" : undefined }))
  }];
  const restore = installStorageFixture(database);
  const storing = deferred();
  const releaseStorage = deferred();
  const objectStoragePath = require.resolve("../storage/objectStorage");
  const originalObjectStorage = require(objectStoragePath);
  const storedKeys = new Set();
  require.cache[objectStoragePath].exports = {
    ...originalObjectStorage,
    createObjectStorage: () => ({
      putObject: async ({ key }) => { storedKeys.add(key); storing.resolve(); await releaseStorage.promise; },
      deleteObject: async ({ key }) => { storedKeys.delete(key); }
    })
  };
  const taskService = require("../services/taskService");
  const generationService = require("../services/generationService");
  const options = { generationRunner: { cancelGenerationSlots() {} } };
  try {
    assert.equal(typeof taskService.stopConversationGeneration, "function");
    await assert.rejects(taskService.stopConversationGeneration("task_a", { jobId: "job_stop" }, actorFixtures.userB, options));
    const result = await taskService.stopConversationGeneration("task_a", { jobId: "job_stop" }, actorFixtures.userA, options);
    assert.equal(result.cancelledSlotCount, 6, "Stop must discard queued and already submitted work");
    assert.equal(database.current.generationJobs[0].slots.at(-1).status, "succeeded", "Keep results completed before stop");
    assert.equal(database.current.tasks[0].sidebarHiddenAt, undefined);
    await generationService.markSlotPolling("job_stop", "submitting", { upstreamTaskId: "late" });
    await generationService.markSlotSaving("job_stop", "polling");
    await generationService.failSlot("job_stop", "running", new Error("late failure"));
    await generationService.queueSlotAttempt("job_stop", "waiting_recovery", new Error("retry"), "2099-01-01");
    assert.ok(database.current.generationJobs[0].slots.slice(0, -1).every((slot) => slot.status === "cancelled"),
      "Late provider status, errors and retries must not revive stopped slots");
    await assert.rejects(generationService.completeSlot("job_stop", "saving", {}),
      (error) => error.code === "GENERATION_SLOT_NOT_SAVING");
    assert.equal(database.current.generatedVersions.length, 0);
    await assert.rejects(require("../services/generationRunner").retryGenerationSlot("job_stop", "polling", actorFixtures.userA),
      (error) => error.code === "CONVERSATION_TURN_STOPPED", "A stopped turn must not be revived by slot retry");
    await taskService.stopConversationGeneration("task_a", { idempotencyKey: "not-yet-submitted" }, actorFixtures.userA, options);
    await assert.rejects(generationService.createGenerationJob("task_a", {
      requestedCount: 1, imageType: "main", prompt: { userPrompt: "late submission" }, idempotencyKey: "not-yet-submitted"
    }, actorFixtures.userA), (error) => error.code === "CONVERSATION_TURN_STOPPED",
    "A cancellation that arrives before its generation request must still block that request");
    const next = await generationService.createGenerationJob("task_a", {
      requestedCount: 1, imageType: "main", prompt: { userPrompt: "new turn" }, idempotencyKey: "new-turn"
    }, actorFixtures.userA);
    assert.equal(next.job.idempotencyKey, "new-turn", "A later explicit send must remain usable");
    const repeated = await taskService.stopConversationGeneration("task_a", { jobId: "job_stop" }, actorFixtures.userA, options);
    assert.equal(repeated.cancelledSlotCount, 0);
    assert.equal(database.current.generationJobs.find((job) => job.id === next.job.id).slots[0].status, "queued",
      "Repeated stop of an old turn must not stop a newer turn");
    database.current.generationJobs.find((job) => job.id === next.job.id).slots[0].status = "succeeded";
    database.current.tasks[0].status = "completed";
    await taskService.stopConversationGeneration("task_a", { jobId: "job_stop" }, actorFixtures.userA, options);
    assert.equal(database.current.tasks[0].status, "completed", "A late stop request must not change a newer completed task");
    database.current.generationJobs.unshift({
      id: "job_saving_race", taskId: "task_a", idempotencyKey: "saving-race", status: "running", requestedCount: 1,
      slots: [{ id: "saving_race", status: "saving", index: 1 }]
    });
    const saving = generationService.completeSlot("job_saving_race", "saving_race", { body: Buffer.from("image"), mimeType: "image/png" });
    const rejectedSaving = assert.rejects(saving, (error) => error.code === "GENERATION_SLOT_NOT_SAVING");
    await storing.promise;
    await taskService.stopConversationGeneration("task_a", { jobId: "job_saving_race" }, actorFixtures.userA, options);
    releaseStorage.resolve();
    await rejectedSaving;
    assert.equal(database.current.generatedVersions.length, 0, "Stop during object persistence must discard the result");
    assert.equal(storedKeys.size, 0, "The discarded output object must be rolled back");
  } finally {
    releaseStorage.resolve();
    require.cache[objectStoragePath].exports = originalObjectStorage;
    restore();
  }
}

async function verifyStopRetry() {
  let stops = 0;
  const controller = createController({
    initialState: { task: { id: "task_retry" }, activeJob: { id: "job_retry" }, phase: "generating" },
    request: async (url) => {
      assert.equal(url, "/api/tasks/task_retry/conversation-stop");
      if (++stops === 1) throw new Error("offline");
      return {};
    },
    pollJob: async () => {}
  });
  await assert.rejects(controller.stop(), /offline/);
  assert.equal(controller.getState().phase, "stop_failed");
  const restored = createController({
    initialState: controller.getState(),
    request: async () => { stops += 1; return {}; },
    pollJob: async () => {}
  });
  await restored.stop();
  assert.equal(stops, 2, "A failed server stop must be retryable");
  assert.equal(restored.getState().phase, "stopped");
}

async function verifySendDuringStop() {
  const requestGate = deferred();
  const pollGate = deferred();
  const controller = createController({
    initialState: { task: { id: "task_stop" }, activeJob: { id: "old_job" }, phase: "generating" },
    request: (url) => url.endsWith("/conversation-stop") ? requestGate.promise : { job: { id: "next_job" } },
    pollJob: () => pollGate.promise
  });
  const stopping = controller.stop();
  assert.equal(controller.getState().phase, "stopped", "Stop must finish locally before the cancellation response");
  const next = controller.submit({ prompt: "Next turn" });
  assert.equal(controller.getState().phase, "generating", "A slow cancellation must not block a new turn");
  requestGate.resolve({});
  await stopping;
  assert.equal(controller.getState().phase, "generating", "A late stop acknowledgement must not stop the next turn");
  pollGate.resolve({ job: { status: "succeeded" }, versions: [{ id: "next_version" }], assets: [] });
  await next;
  assert.equal(controller.getState().phase, "ready");
}

async function verifyRunningProviderStop() {
  const database = { current: baseWorkspaceDatabase() };
  database.current.tasks[0].workflowType = "single_conversation";
  database.current.generationJobs = [{
    id: "job_running", taskId: "task_a", idempotencyKey: "running-turn", pipelineVersion: "legacy_v5",
    inputAssetIds: [], prompt: { userPrompt: "Stop polling" }, requestedCount: 1, status: "running",
    slots: [{ id: "slot_running", index: 1, status: "polling", upstreamTaskId: "accepted-task", startedAt: new Date().toISOString() }]
  }];
  const restore = installStorageFixture(database);
  const storage = require("../repositories/storageRepository");
  const leaseMethods = Object.fromEntries(["claimGenerationSlot", "renewGenerationSlotClaim", "releaseGenerationSlotClaim"].map((key) => [key, storage[key]]));
  storage.claimGenerationSlot = async () => ({ claimed: true });
  storage.renewGenerationSlotClaim = async () => true;
  storage.releaseGenerationSlotClaim = async () => true;
  const provider = require("../providers/generationProvider");
  const originalGenerate = provider.generate;
  const originalFetch = global.fetch;
  const { generateWithConfig } = require("../providers/openaiCompatibleProvider");
  const reached = deferred();
  const release = deferred();
  const finished = deferred();
  let providerSignal;
  let downloads = 0;
  let queries = 0;
  global.fetch = async (url) => {
    assert.equal(url, "https://provider.example/v1/tasks/accepted-task");
    queries += 1;
    reached.resolve();
    await release.promise;
    return { ok: true, json: async () => ({ data: [{ url: "https://images.example/late.png" }] }) };
  };
  provider.generate = async (input) => {
    providerSignal = input.signal;
    try {
      return await generateWithConfig(input, {
        baseURL: "https://provider.example/v1", imageModel: "gpt-image-2", apiKey: "fixture",
        useFetch: true, pollTask: true, taskStatusPath: "/tasks/{task_id}", timeoutMs: 5000,
        downloadExternalImages: true,
        downloadFetchImpl: async () => { downloads += 1; throw new Error("Stopped image download must not start"); }
      });
    } finally { finished.resolve(); }
  };
  const runner = require("../services/generationRunner");
  try {
    runner.enqueueGenerationJob("job_running");
    await reached.promise;
    await require("../services/taskService").stopConversationGeneration("task_a", { jobId: "job_running" }, actorFixtures.userA);
    assert.equal(providerSignal?.aborted, true, "Stopping an accepted task must abort its running query/download signal");
    release.resolve();
    await finished.promise;
    await new Promise(setImmediate);
    assert.equal(downloads, 0, "A late provider response must not start an image download");
    assert.equal(queries, 1, "Stop must not issue any further task-ID queries");
    assert.equal(database.current.generatedVersions.length, 0);
    assert.equal(database.current.generationJobs[0].slots[0].status, "cancelled");
  } finally {
    release.resolve();
    await finished.promise;
    await new Promise(setImmediate);
    provider.generate = originalGenerate;
    global.fetch = originalFetch;
    Object.assign(storage, leaseMethods);
    restore();
  }
}

async function verifyDraftPreparationStop() {
  const { createWorkspaceCoordinator } = require("../../workspaceCoordinator");
  const reached = deferred();
  const release = deferred();
  const drafts = new Map();
  let lists = 0;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      list: async () => {
        if (++lists === 1) { reached.resolve(); await release.promise; }
        return [...drafts.values()];
      },
      get: async (_user, id) => drafts.get(id),
      put: async (_user, draft) => drafts.set(draft.id, draft),
      delete: async (_user, id) => drafts.delete(id)
    },
    saveActiveView: async () => {}, loadServerTask: async () => {}, renderWorkspace: async () => {}
  });
  const abortController = new AbortController();
  const cancelled = coordinator.createDraft("single_conversation", { formState: { promptText: "old" } }, { signal: abortController.signal });
  await reached.promise;
  abortController.abort();
  let timer;
  try {
    const next = await Promise.race([
      coordinator.createDraft("single_conversation", { formState: { promptText: "new" } }),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Stopped draft preparation blocks the next send")), 1000); })
    ]);
    assert.equal(next.formState.promptText, "new");
    release.resolve();
    await cancelled;
    await new Promise(setImmediate);
    assert.equal(coordinator.getActiveRef().id, next.id, "A late cancelled draft must not replace the new conversation");
  } finally {
    clearTimeout(timer);
    release.resolve();
    await coordinator.dispose();
  }
}

async function main() {
  if (process.argv.includes("--runner")) await verifyRunningProviderStop();
  else if (process.argv.includes("--server")) await verifyServerStop();
  else {
    for (const boundary of ["create", "upload", "generation", "poll"]) await verifyStopAtBoundary(boundary);
    await verifyStopRetry();
    await verifySendDuringStop();
    await verifyDraftPreparationStop();
  }
  console.log("Conversation stop verification passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
