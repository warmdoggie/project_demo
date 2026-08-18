const fs = require("fs/promises");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";
process.env.AI_PROVIDER = "mock";
process.env.MOCK_GENERATION_DELAY_MS = "80";
process.env.GENERATION_GLOBAL_CONCURRENCY = "12";
process.env.GENERATION_TASK_CONCURRENCY = "6";
process.env.GENERATION_ENQUEUE_RETRY_DELAY_MS = "50";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for asynchronous generation state");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-async-generation-"));
  const taskService = require("../services/taskService");
  const auditService = require("../services/auditService");
  const historyService = require("../services/historyService");
  const versionService = require("../services/versionService");
  const generationProvider = require("../providers/generationProvider");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");
  const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const { createFailureDiagnostic } = require("../services/generationFailureDiagnostics");
  const actor = { id: "designer-async", role: "designer" };
  for (const [service, methods] of [
    [taskService, ["createTask", "getTaskDetail"]],
    [historyService, ["listHistory"]],
    [generationService, ["createGenerationJob", "getGenerationJob"]],
    [generationRunner, ["retryGenerationSlot"]],
    [versionService, ["selectVersion", "selectVersions", "deleteVersion"]]
  ]) {
    for (const method of methods) {
      const original = service[method];
      service[method] = (...args) => original(...args, actor);
    }
  }

  const originalExpiredRevisionGenerate = generationProvider.generate;
  let expiredRevisionProviderCalls = 0;
  let expiredRevisionAborted = false;
  try {
    generationProvider.generate = async ({ signal }) => {
      expiredRevisionProviderCalls += 1;
      await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          expiredRevisionAborted = true;
          reject(signal.reason);
        }, { once: true });
      });
    };
    const expiredRevisionTask = await taskService.createTask({
      title: "Expired suite revision",
      workflowType: "suite",
      imageTypes: ["main"]
    });
    const expiredRevisionJob = await generationService.createGenerationJob(expiredRevisionTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not invoke the Provider after the revision deadline" },
      modelConfig: { provider: "apimart", model: "gpt-image-2" },
      revisionBudgetMs: 20
    });
    generationRunner.enqueueGenerationJob(expiredRevisionJob.job.id);
    const expiredRevision = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expiredRevisionJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(expiredRevisionProviderCalls === 1, "A revision budget must start when its Provider execution starts");
    expect(expiredRevisionAborted, "A revision timeout must abort the active Provider operation");
    expect(expiredRevision.job.slots[0].failureCategory === "timeout", "An expired revision must retain timeout classification");
    expect(expiredRevision.job.slots[0].errorMessage === "修改超时（已等待10分钟），请重试", "An expired revision must expose actionable timeout copy");
  } finally {
    generationProvider.generate = originalExpiredRevisionGenerate;
  }

  const restartExpiredTask = await taskService.createTask({
    title: "Restarted expired revision",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const restartExpiredJob = await generationService.createGenerationJob(restartExpiredTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Recover as timeout after restart" },
    modelConfig: { provider: "apimart", model: "gpt-image-2" },
    revisionBudgetMs: 10
  });
  await generationService.markSlotSubmitting(restartExpiredJob.job.id, restartExpiredJob.job.slots[0].id);
  await new Promise((resolve) => setTimeout(resolve, 15));
  await generationRunner.recoverInterruptedJobs();
  const restartExpired = await generationService.getGenerationJob(restartExpiredJob.job.id);
  expect(restartExpired.job.slots[0].failureCategory === "timeout", "Restart recovery must retain the revision timeout terminal state");
  expect(restartExpired.job.slots[0].errorMessage === "修改超时（已等待10分钟），请重试", "Restart recovery must expose revision timeout copy");

  const enqueueErrors = [];
  const unhandledEnqueueRejections = [];
  const originalConsoleError = console.error;
  const onUnhandledEnqueueRejection = (error) => unhandledEnqueueRejections.push(error);
  process.on("unhandledRejection", onUnhandledEnqueueRejection);
  console.error = (...args) => enqueueErrors.push(args);
  try {
    const enqueueResult = generationRunner.enqueueGenerationJob("job_missing_fire_and_forget");
    expect(!enqueueResult?.then, "Fire-and-forget enqueue should not expose a rejecting Promise to route callers");
    await waitFor(() => enqueueErrors.length > 0);
    expect(unhandledEnqueueRejections.length === 0, "A failed job expansion must not emit unhandledRejection");
    expect(enqueueErrors.some((args) => String(args[0]).includes("job_missing_fire_and_forget")),
      "A failed job expansion should be logged with its job ID");
  } finally {
    console.error = originalConsoleError;
    process.removeListener("unhandledRejection", onUnhandledEnqueueRejection);
  }

  const expansionRecoveryTask = await taskService.createTask({
    title: "Transient expansion recovery",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const expansionRecoveryJob = await generationService.createGenerationJob(expansionRecoveryTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Recover a persisted job after a temporary storage read failure" },
    modelConfig: { provider: "mock" }
  });
  const databasePath = path.join(process.env.STORAGE_DIR, "db.json");
  const validDatabase = await fs.readFile(databasePath, "utf8");
  const transientExpansionErrors = [];
  let expansionDatabaseRestored = false;
  console.error = (...args) => transientExpansionErrors.push(args);
  try {
    await fs.writeFile(databasePath, "{temporary-invalid-json", "utf8");
    generationRunner.enqueueGenerationJob(expansionRecoveryJob.job.id);
    await waitFor(() => transientExpansionErrors.length > 0);
    await fs.writeFile(databasePath, validDatabase, "utf8");
    expansionDatabaseRestored = true;
    const recoveredExpansion = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expansionRecoveryJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(recoveredExpansion.versions.length === 1,
      "A persisted job should start automatically after a transient expansion read failure");
  } finally {
    console.error = originalConsoleError;
    if (!expansionDatabaseRestored) await fs.writeFile(databasePath, validDatabase, "utf8").catch(() => undefined);
  }

  expect(createFailureDiagnostic(Object.assign(new Error("bad request"), { statusCode: 422 })).failureCategory === "validation", "HTTP 422 should be validation");
  expect(createFailureDiagnostic(Object.assign(new Error("payment required"), { statusCode: 402 })).failureCategory === "authentication", "HTTP 402 should be authentication");
  expect(createFailureDiagnostic(new Error("Client network socket disconnected before secure TLS connection was established")).failureCategory === "pre_tls_network", "TLS disconnect before a request is sent should be safe to retry");
  expect(createFailureDiagnostic(Object.assign(new Error("proxy closed"), { failureCategory: "proxy_unavailable" })).failureCategory === "proxy_unavailable", "Proxy preflight should remain actionable");

  const originalConcurrentGenerate = generationProvider.generate;
  const concurrentRelease = deferred();
  const concurrentCalls = new Map();
  const concurrentActive = new Map();
  const concurrentMaxByTask = new Map();
  let concurrentActiveGlobal = 0;
  let concurrentMaxGlobal = 0;
  try {
    generationProvider.generate = async (input) => {
      const taskId = input.task.id;
      const callKey = `${taskId}:${input.slotIndex}`;
      concurrentCalls.set(callKey, (concurrentCalls.get(callKey) || 0) + 1);
      concurrentActiveGlobal += 1;
      concurrentActive.set(taskId, (concurrentActive.get(taskId) || 0) + 1);
      concurrentMaxGlobal = Math.max(concurrentMaxGlobal, concurrentActiveGlobal);
      concurrentMaxByTask.set(taskId, Math.max(
        concurrentMaxByTask.get(taskId) || 0,
        concurrentActive.get(taskId)
      ));
      await concurrentRelease.promise;
      concurrentActiveGlobal -= 1;
      concurrentActive.set(taskId, concurrentActive.get(taskId) - 1);
      return {
        outputs: [{
          body: Buffer.from(`parallel-${callKey}`),
          fileName: `parallel-${input.slotIndex}.png`,
          mimeType: "image/png"
        }]
      };
    };

    const concurrentTasks = [];
    const concurrentJobs = [];
    for (const label of ["A", "B", "C"]) {
      const concurrentTask = await taskService.createTask({
        title: `Parallel suite ${label}`,
        workflowType: "suite",
        imageTypes: ["main"]
      });
      const concurrentJob = await generationService.createGenerationJob(concurrentTask.id, {
        requestedCount: 6,
        imageType: "main",
        prompt: { userPrompt: `Run parallel suite ${label}` },
        modelConfig: { provider: "mock" }
      });
      concurrentTasks.push(concurrentTask);
      concurrentJobs.push(concurrentJob.job);
    }
    for (const job of concurrentJobs) await generationRunner.enqueueGenerationJob(job.id);
    for (const job of concurrentJobs) await generationRunner.enqueueGenerationJob(job.id);

    await waitFor(() => concurrentActiveGlobal === 12);
    expect(concurrentMaxGlobal === 12, "Runner must expose exactly twelve global slot workers");
    const activeCounts = concurrentTasks.map((item) => concurrentActive.get(item.id) || 0).sort((a, b) => a - b);
    expect(JSON.stringify(activeCounts) === JSON.stringify([0, 6, 6]),
      `Two suites may fill six slots each while the third remains queued: ${JSON.stringify(Object.fromEntries(concurrentActive))}`);

    concurrentRelease.resolve();
    await Promise.all(concurrentJobs.map((job) => waitFor(async () => {
      const detail = await generationService.getGenerationJob(job.id);
      return detail.job.status === "succeeded" ? detail : null;
    })));
    expect([...concurrentCalls.values()].every((count) => count === 1), "Duplicate job enqueue must not run a slot twice");
  } finally {
    concurrentRelease.resolve();
    generationProvider.generate = originalConcurrentGenerate;
  }

  const task = await taskService.createTask({
    title: "Async suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  let rejectedTooManyCandidates = false;
  try {
    await generationService.createGenerationJob(task.id, {
      requestedCount: 7,
      imageType: "main",
      prompt: { userPrompt: "Reject more than six candidates" },
      modelConfig: { provider: "mock" }
    });
  } catch (error) {
    rejectedTooManyCandidates = error.code === "VALIDATION_ERROR";
  }
  expect(rejectedTooManyCandidates, "Suite generation should reject requests above six candidates");

  const jobsBeforeInvalidCounts = (await readDatabase()).generationJobs.length;
  const invalidServiceCounts = [];
  for (const requestedCount of [0, 1.5, "invalid", true, [2], {}, "2"]) {
    const error = await generationService.createGenerationJob(task.id, {
      requestedCount,
      imageType: "main",
      prompt: { userPrompt: "Reject an explicit invalid count" },
      modelConfig: { provider: "mock" }
    }).then(() => null, (failure) => failure);
    if (error?.status !== 400 || error?.code !== "VALIDATION_ERROR") invalidServiceCounts.push(requestedCount);
  }
  const jobsAfterInvalidCounts = (await readDatabase()).generationJobs.length;
  expect(invalidServiceCounts.length === 0 && jobsAfterInvalidCounts === jobsBeforeInvalidCounts,
    `Service should reject invalid requestedCount values before persistence: ${invalidServiceCounts.join(", ")}`);

  const started = Date.now();
  const created = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "mock" },
    idempotencyKey: "async-suite-contract"
  });
  expect(Date.now() - started < 60, "Creation should return before provider completion");
  expect(created.job.slots.length === 6, "Suite job should expose six slots");
  expect(created.job.slots.every((slot) => slot.status === "queued"), "Every slot should initially be queued");

  const duplicate = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "mock" },
    idempotencyKey: "async-suite-contract"
  });
  expect(duplicate.job.id === created.job.id, "Idempotent submission should reuse the existing job");

  generationRunner.enqueueGenerationJob(created.job.id);
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    const succeeded = detail.job.slots.filter((slot) => slot.status === "succeeded").length;
    return succeeded > 0 ? detail : null;
  });
  const complete = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(complete.versions.length === 6, "Every successful slot should persist one version");
  expect(new Set(complete.versions.map((version) => version.versionNumber)).size === 1, "Suite candidates should share a version number");
  const reopened = await taskService.getTaskDetail(task.id);
  expect(
    reopened.versions.map((version) => version.candidateIndex).join(",") === "1,2,3,4,5,6",
    "Reopened task versions should use deterministic candidate order"
  );
  expect(complete.versions.every((version) => version.isSaved === true), "New candidates should be saved by default");
  expect(complete.versions.every((version) => version.selectionCount === 0), "New generated versions start with zero adoptions");
  expect((await historyService.listHistory({ taskId: task.id })).length === 6, "Every generated candidate should appear in saved history by default");
  await versionService.selectVersions(complete.versions.slice(0, 2).map((version) => version.id));
  const savedHistory = await historyService.listHistory({ taskId: task.id });
  expect(savedHistory.length === 6, "Selecting candidates should not remove other automatically saved results from history");
  expect(complete.versions.slice(0, 2).every((version) => savedHistory.some((item) => item.versionId === version.id)), "Saved history should contain selected candidates");
  await versionService.deleteVersion(complete.versions[0].id);
  expect((await historyService.listHistory({ taskId: task.id })).length === 5, "Deleting a saved version should remove it from saved history");
  const restored = await versionService.selectVersion(complete.versions[0].id);
  expect(restored.version.status === "generated" && !restored.version.deletedAt, "Saving a deleted version again should restore it");
  expect((await historyService.listHistory({ taskId: task.id })).length === 6, "A restored version should return to saved history");

  const legacyVersion = { ...complete.versions[2], id: "version_legacy_saved", isSelected: false };
  delete legacyVersion.isSaved;
  await updateDatabase((db) => ({ ...db, generatedVersions: [legacyVersion, ...db.generatedVersions] }));
  const compatibleHistory = await historyService.listHistory({ taskId: task.id });
  expect(compatibleHistory.some((item) => item.versionId === legacyVersion.id), "Legacy versions without an explicit save flag should remain visible");

  process.env.MOCK_FAIL_SLOT_INDEX = "2";
  const retryTask = await taskService.createTask({
    title: "Retry suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const retryJob = await generationService.createGenerationJob(retryTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise partial failure" },
    modelConfig: { provider: "mock" }
  });
  generationRunner.enqueueGenerationJob(retryJob.job.id);
  const partial = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(retryJob.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  const failedSlot = partial.job.slots.find((slot) => slot.status === "failed");
  expect(failedSlot.failureCategory === "unknown", "A failed slot should retain a normalized failure category");
  const failureAudits = await auditService.listAuditLogs({
    action: "generation.failed",
    entityId: retryJob.job.id
  });
  const failureAudit = failureAudits.find((item) => item.metadata?.slotId === failedSlot.id);
  expect(failureAudit, "A failed slot should create a generation.failed audit record");
  expect(failureAudit.metadata.provider === "mock", "Failure audit should retain the selected provider");
  expect(failureAudit.metadata.failureCategory === "unknown", "Failure audit should retain the normalized category");
  expect(
    !JSON.stringify(failureAudit.metadata).includes("Bearer "),
    "Failure audit metadata must not contain authorization values"
  );
  const preservedIds = partial.versions.map((version) => version.id);
  delete process.env.MOCK_FAIL_SLOT_INDEX;
  await generationRunner.retryGenerationSlot(partial.job.id, failedSlot.id);
  const retried = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(partial.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(preservedIds.every((id) => retried.versions.some((version) => version.id === id)), "Retry must preserve successful sibling versions");
  expect(retried.versions.length === 3, "Retry should add only the missing version");

  // Exercise the final Provider -> runner -> job/audit boundary without making a billable external request.
  const originalGenerate = generationProvider.generate;
  let structuredFailure;
  try {
    generationProvider.generate = async () => {
      const error = new Error("APIMart model rejected the request");
      Object.assign(error, {
        provider: "apimart",
        model: "gemini-contract-image-model",
        statusCode: 502,
        upstreamTaskId: "task_audit_contract",
        providerStatus: "failed",
        failureCategory: "upstream"
      });
      throw error;
    };
    const diagnosticTask = await taskService.createTask({
      title: "Structured Provider failure",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const diagnosticJob = await generationService.createGenerationJob(diagnosticTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Persist structured Provider diagnostics" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(diagnosticJob.job.id);
    structuredFailure = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(diagnosticJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
  } finally {
    generationProvider.generate = originalGenerate;
  }
  const structuredSlot = structuredFailure.job.slots[0];
  expect(structuredSlot.statusCode === 502, "A failed slot should retain the Provider HTTP status");
  expect(structuredSlot.upstreamTaskId === "task_audit_contract", "A failed slot should retain the APIMart task_id");
  expect(structuredSlot.providerStatus === "failed", "A failed slot should retain the APIMart terminal status");
  const structuredAudits = await auditService.listAuditLogs({
    action: "generation.failed",
    entityId: structuredFailure.job.id
  });
  const structuredAudit = structuredAudits.find((item) => item.metadata?.slotId === structuredSlot.id);
  expect(structuredAudit?.metadata.statusCode === 502, "Failure audit should retain the Provider HTTP status");
  expect(structuredAudit?.metadata.upstreamTaskId === "task_audit_contract", "Failure audit should retain the APIMart task_id");
  expect(structuredAudit?.metadata.providerStatus === "failed", "Failure audit should retain the APIMart terminal status");

  const progressTask = await taskService.createTask({
    title: "Per-image APIMart progress",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const progressJob = await generationService.createGenerationJob(progressTask.id, {
    requestedCount: 2,
    imageType: "main",
    prompt: { userPrompt: "Keep upstream task progress isolated by image" },
    modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
  });
  const [firstProgressSlot, secondProgressSlot] = progressJob.job.slots;
  for (const [slot, upstreamTaskId] of [[firstProgressSlot, "task_progress_1"], [secondProgressSlot, "task_progress_2"]]) {
    await generationService.markSlotSubmitting(progressJob.job.id, slot.id);
    await generationService.markSlotPolling(progressJob.job.id, slot.id, { upstreamTaskId, providerStatus: "submitted" });
  }
  await generationService.markSlotProgress(progressJob.job.id, firstProgressSlot.id, {
    upstreamTaskId: "task_progress_1", providerStatus: "processing", providerProgress: 62
  });
  await generationService.markSlotProgress(progressJob.job.id, secondProgressSlot.id, {
    upstreamTaskId: "task_progress_2", providerStatus: "processing", providerProgress: 29
  });
  let progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === 62 && progressDetail.job.slots[1].providerProgress === 29,
    "Different APIMart task IDs should persist independent per-image progress");
  await generationService.markSlotProgress(progressJob.job.id, firstProgressSlot.id, {
    upstreamTaskId: "task_progress_2", providerStatus: "processing", providerProgress: 91
  });
  progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === 62 && progressDetail.job.slots[1].providerProgress === 29,
    "A progress event from another APIMart task ID must not update the slot");
  await generationService.resetSlot(progressJob.job.id, firstProgressSlot.id);
  progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === undefined,
    "Resetting a slot for a new generation attempt should clear old Provider progress");

  const originalRecoveryGenerate = generationProvider.generate;
  let durableSubmissions = 0;
  let durableResumes = 0;
  try {
    generationProvider.generate = async (input) => {
      if (!input.upstreamTaskId) {
        durableSubmissions += 1;
        await input.onTaskAccepted({ upstreamTaskId: "task_durable_resume", providerStatus: "submitted" });
        await input.onTaskProgress({ upstreamTaskId: "task_durable_resume", providerStatus: "processing", providerProgress: 62 });
        const error = new Error("temporary poll disconnect");
        Object.assign(error, {
          provider: "apimart",
          upstreamTaskId: "task_durable_resume",
          failureCategory: "network",
          recoveryPending: true
        });
        throw error;
      }
      durableResumes += 1;
      return { outputs: [{ body: Buffer.from("resumed-image"), fileName: "resumed.png", mimeType: "image/png" }] };
    };
    const durableTask = await taskService.createTask({
      title: "Durable APIMart recovery",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const durableJob = await generationService.createGenerationJob(durableTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Resume the accepted task without resubmission" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(durableJob.job.id);
    const waitingRecovery = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(durableJob.job.id);
      return detail.job.slots[0].status === "waiting_recovery" ? detail : null;
    });
    expect(waitingRecovery.job.slots[0].upstreamTaskId === "task_durable_resume", "Accepted task ID should be durable before recovery");
    expect(waitingRecovery.job.slots[0].providerProgress === 62, "Recovery should retain the last real APIMart progress value");
    await generationRunner.retryGenerationSlot(durableJob.job.id, waitingRecovery.job.slots[0].id);
    const durableComplete = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(durableJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(durableSubmissions === 1 && durableResumes === 1, "Recovery should poll the accepted task without resubmission");
    expect(durableComplete.versions.length === 1, "Recovered task should persist exactly one version");
  } finally {
    generationProvider.generate = originalRecoveryGenerate;
  }

  const originalReplenishmentGenerate = generationProvider.generate;
  let replenishmentSubmissions = 0;
  try {
    generationProvider.generate = async (input) => {
      replenishmentSubmissions += 1;
      const upstreamTaskId = `task_replenishment_${replenishmentSubmissions}`;
      await input.onTaskAccepted({ upstreamTaskId, providerStatus: "submitted" });
      if (replenishmentSubmissions === 1) {
        const error = new Error("APIMart task failed definitively");
        Object.assign(error, {
          provider: "apimart",
          upstreamTaskId,
          providerStatus: "failed",
          failureCategory: "upstream"
        });
        throw error;
      }
      return { outputs: [{ body: Buffer.from("replenished-image"), fileName: "replenished.png", mimeType: "image/png" }] };
    };
    const replenishmentTask = await taskService.createTask({
      title: "Definitive upstream replenishment",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const replenishmentJob = await generationService.createGenerationJob(replenishmentTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Safely replenish a definitive failure" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(replenishmentJob.job.id);
    const replenished = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(replenishmentJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(replenishmentSubmissions === 2, "A definitive upstream failure should start one replacement attempt");
    expect(replenished.job.slots.length === 1 && replenished.versions.length === 1, "Replenishment must not exceed requestedCount");
    expect(replenished.job.slots[0].attemptCount === 2, "Replenishment should persist the bounded attempt count");
  } finally {
    generationProvider.generate = originalReplenishmentGenerate;
  }

  const originalDeterministicGenerate = generationProvider.generate;
  let deterministicCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      deterministicCalls += 1;
      await input.onTaskAccepted({
        upstreamTaskId: "task_deterministic_rejection",
        providerStatus: "submitted"
      });
      const error = new Error("The requested option isn't supported by the provider.");
      Object.assign(error, {
        provider: "apimart",
        upstreamTaskId: "task_deterministic_rejection",
        providerStatus: "failed",
        failureCategory: "validation"
      });
      throw error;
    };
    const deterministicTask = await taskService.createTask({
      title: "Deterministic APIMart rejection", workflowType: "single", imageTypes: ["main"]
    });
    const deterministicJob = await generationService.createGenerationJob(deterministicTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not resubmit unsupported options" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(deterministicJob.job.id);
    const deterministicDetail = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(deterministicJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(deterministicCalls === 1,
      "A deterministic unsupported option must not create a replacement submission");
    expect(deterministicDetail.job.slots[0].attemptCount === 1,
      "A deterministic unsupported option persists one attempt");
  } finally {
    generationProvider.generate = originalDeterministicGenerate;
  }

  const originalContentPolicyGenerate = generationProvider.generate;
  let contentPolicyCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      contentPolicyCalls += 1;
      await input.onTaskAccepted({
        upstreamTaskId: "task_content_policy_rejection",
        providerStatus: "submitted"
      });
      const error = new Error("输入图片或描述可能触发供应商内容审核，请调整后重试");
      Object.assign(error, {
        provider: "apimart",
        upstreamTaskId: "task_content_policy_rejection",
        providerStatus: "failed",
        failureCategory: "content_policy"
      });
      throw error;
    };
    const contentPolicyTask = await taskService.createTask({
      title: "Terminal content policy rejection", workflowType: "single", imageTypes: ["main"]
    });
    const contentPolicyJob = await generationService.createGenerationJob(contentPolicyTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not resubmit a policy-rejected request" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(contentPolicyJob.job.id);
    const contentPolicyDetail = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(contentPolicyJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    const contentPolicySlot = contentPolicyDetail.job.slots[0];
    expect(contentPolicyCalls === 1, "A content-policy rejection must not create an identical replacement submission");
    expect(contentPolicySlot.failureCategory === "content_policy", "Content-policy classification must cross the runner boundary");
    expect(contentPolicySlot.errorMessage === "输入图片或描述可能触发供应商内容审核，请调整后重试",
      "Content-policy failures must persist localized actionable copy");
    expect(!/prohibited words or images|flagged as containing/i.test(contentPolicySlot.errorMessage),
      "Raw provider policy text must not cross the runner boundary");
  } finally {
    generationProvider.generate = originalContentPolicyGenerate;
  }

  const ambiguousStatusEnvKeys = [
    "AI_PROVIDER", "APIMART_BASE_URL", "APIMART_API_KEY", "APIMART_IMAGE_MODEL",
    "APIMART_TASK_STATUS_PATH", "APIMART_TASK_POLL_INTERVAL_MS", "APIMART_SLOT_MAX_ATTEMPTS",
    "APIMART_DOWNLOAD_IMAGES", "APIMART_PROXY_URL", "OPENAI_PROXY_URL", "FIDELITY_VERIFICATION_ENABLED"
  ];
  const originalAmbiguousStatusEnv = Object.fromEntries(
    ambiguousStatusEnvKeys.map((key) => [key, process.env[key]])
  );
  const originalAmbiguousStatusFetch = global.fetch;
  let ambiguousStatusSubmissions = 0;
  let ambiguousStatusPolls = 0;
  try {
    Object.assign(process.env, {
      AI_PROVIDER: "apimart",
      APIMART_BASE_URL: "https://api.example.test/v1",
      APIMART_API_KEY: "async-generation-test-key",
      APIMART_IMAGE_MODEL: "gemini-contract-image-model",
      APIMART_TASK_STATUS_PATH: "/tasks/{task_id}",
      APIMART_TASK_POLL_INTERVAL_MS: "1",
      APIMART_SLOT_MAX_ATTEMPTS: "2",
      APIMART_DOWNLOAD_IMAGES: "false",
      APIMART_PROXY_URL: "",
      OPENAI_PROXY_URL: "",
      FIDELITY_VERIFICATION_ENABLED: "false"
    });
    const jsonResponse = (body) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body
    });
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        ambiguousStatusSubmissions += 1;
        if (ambiguousStatusSubmissions > 1) {
          return jsonResponse({ data: [{
            b64_json: Buffer.from("replacement-image").toString("base64"), mime_type: "image/png"
          }] });
        }
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_ambiguous_status" }] });
      }
      ambiguousStatusPolls += 1;
      if (ambiguousStatusPolls === 1) {
        return jsonResponse({ data: {
          id: "task_ambiguous_status",
          result: { status: "processing", message: "Queue is active" }
        } });
      }
      if (ambiguousStatusPolls === 2) {
        return jsonResponse({ data: {
          id: "task_ambiguous_status", message: "Status has not propagated"
        } });
      }
      return jsonResponse({ data: {
        id: "task_ambiguous_status",
        status: "completed",
        result: { images: [{
          b64_json: Buffer.from("accepted-task-image").toString("base64"), mime_type: "image/png"
        }] }
      } });
    };
    const ambiguousStatusTask = await taskService.createTask({
      title: "Ambiguous accepted-task status", workflowType: "single", imageTypes: ["main"]
    });
    const ambiguousStatusJob = await generationService.createGenerationJob(ambiguousStatusTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Keep polling the accepted task while status is ambiguous" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(ambiguousStatusJob.job.id);
    const ambiguousStatusDetail = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(ambiguousStatusJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(ambiguousStatusSubmissions === 1,
      "Pending or missing status messages must not create a replacement submission");
    expect(ambiguousStatusPolls === 3,
      "The runner must keep polling the accepted task through ambiguous status messages");
    expect(ambiguousStatusDetail.job.slots[0].attemptCount === 1,
      "Ambiguous accepted-task status must stay on the original slot attempt");
  } finally {
    global.fetch = originalAmbiguousStatusFetch;
    for (const [key, value] of Object.entries(originalAmbiguousStatusEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const originalAuthenticationGenerate = generationProvider.generate;
  let authenticationCalls = 0;
  try {
    generationProvider.generate = async () => {
      authenticationCalls += 1;
      const error = new Error("invalid API key");
      Object.assign(error, { provider: "apimart", statusCode: 401, failureCategory: "authentication" });
      throw error;
    };
    const authenticationTask = await taskService.createTask({ title: "Terminal authentication", workflowType: "single", imageTypes: ["main"] });
    const authenticationJob = await generationService.createGenerationJob(authenticationTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not retry authentication" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(authenticationJob.job.id);
    await waitFor(async () => {
      const detail = await generationService.getGenerationJob(authenticationJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(authenticationCalls === 1, "Authentication failures must not be retried or replenished");
  } finally {
    generationProvider.generate = originalAuthenticationGenerate;
  }

  const originalRecoveryWindowGenerate = generationProvider.generate;
  const previousRecoveryWindow = process.env.APIMART_TASK_RECOVERY_WINDOW_MS;
  let expiredWindowCalls = 0;
  try {
    process.env.APIMART_TASK_RECOVERY_WINDOW_MS = "1";
    generationProvider.generate = async (input) => {
      expiredWindowCalls += 1;
      await input.onTaskAccepted({ upstreamTaskId: "task_expired_window", providerStatus: "submitted" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const error = new Error("polling recovery window expired");
      Object.assign(error, { provider: "apimart", upstreamTaskId: "task_expired_window", failureCategory: "network", recoveryPending: true });
      throw error;
    };
    const expiredTask = await taskService.createTask({ title: "Expired recovery window", workflowType: "single", imageTypes: ["main"] });
    const expiredJob = await generationService.createGenerationJob(expiredTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Stop recovery after the configured window" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    generationRunner.enqueueGenerationJob(expiredJob.job.id);
    const expired = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expiredJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(expiredWindowCalls === 1, "Expired accepted tasks must not be resubmitted");
    expect(expired.job.slots[0].upstreamTaskId === "task_expired_window", "Expired recovery should retain the upstream task ID for audit");
  } finally {
    generationProvider.generate = originalRecoveryWindowGenerate;
    if (previousRecoveryWindow === undefined) delete process.env.APIMART_TASK_RECOVERY_WINDOW_MS;
    else process.env.APIMART_TASK_RECOVERY_WINDOW_MS = previousRecoveryWindow;
  }

  const originalGenerationTimeoutGenerate = generationProvider.generate;
  let generationTimeoutCalls = 0;
  let resumedUpstreamTaskId;
  try {
    generationProvider.generate = async (input) => {
      generationTimeoutCalls += 1;
      resumedUpstreamTaskId = input.upstreamTaskId;
      return { outputs: [{ body: Buffer.from("resumed-timeout-image"), fileName: "resumed-timeout.png", mimeType: "image/png" }] };
    };
    const generationTimeoutTask = await taskService.createTask({
      title: "Accepted APIMart generation timeout", workflowType: "single", imageTypes: ["main"]
    });
    const generationTimeoutJob = await generationService.createGenerationJob(generationTimeoutTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Resume only the accepted task after a user timeout" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    const generationTimeoutSlotId = generationTimeoutJob.job.slots[0].id;
    await generationService.markSlotSubmitting(generationTimeoutJob.job.id, generationTimeoutSlotId);
    await generationService.markSlotPolling(generationTimeoutJob.job.id, generationTimeoutSlotId, {
      upstreamTaskId: "task_generation_timeout",
      providerStatus: "submitted"
    });
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id !== generationTimeoutJob.job.id ? job : {
        ...job,
        slots: job.slots.map((slot) => slot.id !== generationTimeoutSlotId ? slot : {
          ...slot,
          startedAt: new Date(Date.now() - 180000).toISOString()
        })
      })
    }));
    generationRunner.enqueueGenerationJob(generationTimeoutJob.job.id);
    const timedOutGeneration = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(generationTimeoutJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    const timedOutSlot = timedOutGeneration.job.slots[0];
    expect(generationTimeoutCalls === 0, "An expired accepted task must stop before another Provider poll");
    expect(timedOutSlot.failureCategory === "timeout", "A three-minute generation deadline must be terminal");
    expect(timedOutSlot.errorMessage === "生成超过 3 分钟，请重试", "Generation timeout must use localized retry copy");
    expect(timedOutSlot.upstreamTaskId === "task_generation_timeout", "Generation timeout must retain the accepted upstream task ID");
    expect(timedOutSlot.providerStatus === "submitted", "Generation timeout must retain the latest upstream provider status");

    await generationRunner.retryGenerationSlot(generationTimeoutJob.job.id, generationTimeoutSlotId);
    const resumedGeneration = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(generationTimeoutJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(generationTimeoutCalls === 1, "Manual retry should poll the accepted task exactly once");
    expect(resumedUpstreamTaskId === "task_generation_timeout", "Manual retry must poll the original accepted task ID");
    expect(resumedGeneration.versions.length === 1, "A resumed accepted task should persist one output");
  } finally {
    generationProvider.generate = originalGenerationTimeoutGenerate;
  }

  const previousFidelityEnabled = process.env.FIDELITY_VERIFICATION_ENABLED;
  let pausedPromptTaskId;
  let pausedPromptJobId;
  let pausedPromptVersionId;
  for (const [configuredValue, label] of [[undefined, "missing"], ["false", "false"]]) {
    if (configuredValue === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
    else process.env.FIDELITY_VERIFICATION_ENABLED = configuredValue;
    const pausedTask = await taskService.createTask({
      title: `Paused prompt fidelity (${label})`, workflowType: "single", imageTypes: ["hero"]
    });
    const pausedJob = await generationService.createGenerationJob(pausedTask.id, {
      requestedCount: 1,
      imageType: "hero",
      prompt: { userPrompt: "Save without automatic fidelity verification" },
      modelConfig: { provider: "mock" },
      promptOptimizationItemId: `prompt_item_paused_${label}`
    });
    const pausedSlotId = pausedJob.job.slots[0].id;
    await generationService.markSlotRunning(pausedJob.job.id, pausedSlotId);
    await generationService.markSlotSaving(pausedJob.job.id, pausedSlotId);
    const reportsBefore = (await readDatabase()).verificationReports.length;
    const paused = await generationService.completeSlot(pausedJob.job.id, pausedSlotId, {
      body: Buffer.from(`paused-${label}`), fileName: `paused-${label}.png`, mimeType: "image/png"
    });
    const reportsAfter = (await readDatabase()).verificationReports.length;
    expect(paused.job.status === "succeeded", `Paused prompt fidelity (${label}) must finish the job immediately`);
    expect(paused.job.slots[0].status === "succeeded", `Paused prompt fidelity (${label}) must finish the slot immediately`);
    expect(paused.version.verificationStatus === "not_required", `Paused prompt fidelity (${label}) must mark the version not required`);
    expect(reportsAfter === reportsBefore, `Paused prompt fidelity (${label}) must not create a report`);
    if (label === "false") {
      pausedPromptTaskId = pausedTask.id;
      pausedPromptJobId = paused.job.id;
      pausedPromptVersionId = paused.version.id;
    }
  }
  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  expect((await generationService.getGenerationJob(pausedPromptJobId)).fidelityVerificationEnabled === false, "Generation detail must expose paused fidelity state");
  expect((await taskService.getTaskDetail(pausedPromptTaskId)).fidelityVerificationEnabled === false, "Task detail must expose paused fidelity state");
  expect((await versionService.selectVersion(pausedPromptVersionId)).version.isSelected === true, "Paused fidelity must allow selecting a not-required version");
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  expect((await generationService.getGenerationJob(pausedPromptJobId)).fidelityVerificationEnabled === true, "Generation detail must expose re-enabled fidelity state");
  expect((await taskService.getTaskDetail(pausedPromptTaskId)).fidelityVerificationEnabled === true, "Task detail must expose re-enabled fidelity state");
  let enabledNotRequiredError;
  try {
    await versionService.selectVersion(pausedPromptVersionId);
  } catch (error) {
    enabledNotRequiredError = error;
  }
  expect(enabledNotRequiredError?.code === "FIDELITY_NOT_PASSED", "Enabled fidelity must reject a historical not-required version");
  if (previousFidelityEnabled === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
  else process.env.FIDELITY_VERIFICATION_ENABLED = previousFidelityEnabled;

  const originalFutureRetryGenerate = generationProvider.generate;
  let futureRetryCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      if (input.task.id === futureRetryTask.id) futureRetryCalls += 1;
      return { outputs: [{ body: Buffer.from("too-early"), fileName: "too-early.png", mimeType: "image/png" }] };
    };
    const futureRetryTask = await taskService.createTask({
      title: "Future retry remains delayed",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const futureRetryJob = await generationService.createGenerationJob(futureRetryTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not bypass a persisted retry delay" },
      modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
    });
    const futureRetryAt = new Date(Date.now() + 60_000).toISOString();
    await generationService.queueSlotAttempt(
      futureRetryJob.job.id,
      futureRetryJob.job.slots[0].id,
      Object.assign(new Error("rate limited"), { provider: "apimart", failureCategory: "rate_limit" }),
      futureRetryAt
    );
    await generationRunner.recoverInterruptedJobs();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const delayed = await generationService.getGenerationJob(futureRetryJob.job.id);
    expect(futureRetryCalls === 0, "Restart recovery must not bypass a persisted future retry time");
    expect(delayed.job.slots[0].status === "queued" && delayed.job.slots[0].nextRetryAt === futureRetryAt,
      "A future retry remains queued with its persisted schedule");
  } finally {
    generationProvider.generate = originalFutureRetryGenerate;
  }

  const interruptedTask = await taskService.createTask({
    title: "Interrupted single",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const interrupted = await generationService.createGenerationJob(interruptedTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Exercise startup recovery" },
    modelConfig: { provider: "mock" }
  });
  await generationService.markSlotRunning(interrupted.job.id, interrupted.job.slots[0].id);
  const recoveredIds = await generationRunner.recoverInterruptedJobs();
  const recovered = await generationService.getGenerationJob(interrupted.job.id);
  expect(recoveredIds.includes(interrupted.job.id), "Recovery should report interrupted jobs");
  expect(recovered.job.status === "failed", "An interrupted one-slot job should become retryable failed state");
  expect(recovered.job.slots[0].errorCode === "RUNNER_INTERRUPTED", "Recovered slot should explain the interruption");

  const interruptedSuiteTask = await taskService.createTask({
    title: "Interrupted suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const interruptedSuite = await generationService.createGenerationJob(interruptedSuiteTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise queued-slot startup recovery" },
    modelConfig: { provider: "mock" }
  });
  await generationService.markSlotRunning(interruptedSuite.job.id, interruptedSuite.job.slots[0].id);
  await generationRunner.recoverInterruptedJobs();
  const recoveredSuite = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(interruptedSuite.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  expect(recoveredSuite.job.slots.filter((slot) => slot.status === "succeeded").length === 2, "Recovery should resume queued sibling slots");
  expect(recoveredSuite.job.slots.filter((slot) => slot.status === "failed").length === 1, "Recovery should fail only the interrupted slot");

  const verifyingTask = await taskService.createTask({ title: "Interrupted fidelity verification", workflowType: "single", imageTypes: ["hero"] });
  const verifyingJob = await generationService.createGenerationJob(verifyingTask.id, {
    requestedCount: 1,
    imageType: "hero",
    prompt: { userPrompt: "Resume fidelity verification" },
    modelConfig: { provider: "mock" },
    promptOptimizationItemId: "prompt_item_recovery"
  });
  const verifyingSlotId = verifyingJob.job.slots[0].id;
  await generationService.markSlotRunning(verifyingJob.job.id, verifyingSlotId);
  await generationService.markSlotSaving(verifyingJob.job.id, verifyingSlotId);
  await updateDatabase((db) => ({
    ...db,
    assets: [
      { id: "asset_recovery_standard", taskId: verifyingTask.id, url: "/mock/standard.png" },
      { id: "asset_recovery_generated", taskId: verifyingTask.id, url: "/mock/generated.png", metadata: {} },
      ...db.assets
    ],
    promptOptimizationItems: [{
      id: "prompt_item_recovery", taskId: verifyingTask.id,
      standardAssetIds: ["asset_recovery_standard"], lockedFacts: ["FRAME"], englishAdCopy: "Beauty That Speaks"
    }, ...db.promptOptimizationItems],
    generatedVersions: [{
      id: "version_recovery", taskId: verifyingTask.id, jobId: verifyingJob.job.id,
      assetId: "asset_recovery_generated", promptOptimizationItemId: "prompt_item_recovery", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((job) => job.id === verifyingJob.job.id ? {
      ...job,
      slots: job.slots.map((slot) => slot.id === verifyingSlotId ? {
        ...slot, status: "verifying", assetId: "asset_recovery_generated", versionId: "version_recovery"
      } : slot)
    } : job)
  }));
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  await generationRunner.recoverInterruptedJobs();
  const resumedVerification = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(verifyingJob.job.id);
    return detail.job.status === "manual_review_required" ? detail : null;
  });
  expect(resumedVerification.versions[0].verificationStatus === "manual_review_required", "Restart recovery should finish pending fidelity verification");
  expect(resumedVerification.job.slots[0].status === "manual_review_required", "Unclear fidelity evidence must not count as a successful slot");
  expect(resumedVerification.job.progress === 100, "Recovered verification should finish the generation job");

  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  const pausedRecoveryTask = await taskService.createTask({ title: "Paused fidelity recovery", workflowType: "single", imageTypes: ["hero"] });
  const pausedRecoveryJob = await generationService.createGenerationJob(pausedRecoveryTask.id, {
    requestedCount: 1,
    imageType: "hero",
    prompt: { userPrompt: "Finish stored output without fidelity verification" },
    modelConfig: { provider: "mock" },
    promptOptimizationItemId: "prompt_item_paused_recovery"
  });
  const pausedRecoverySlotId = pausedRecoveryJob.job.slots[0].id;
  await generationService.markSlotRunning(pausedRecoveryJob.job.id, pausedRecoverySlotId);
  await generationService.markSlotSaving(pausedRecoveryJob.job.id, pausedRecoverySlotId);
  await updateDatabase((db) => ({
    ...db,
    assets: [
      { id: "asset_paused_recovery", taskId: pausedRecoveryTask.id, url: "/mock/paused-recovery.png", metadata: {} },
      ...db.assets
    ],
    generatedVersions: [{
      id: "version_paused_recovery", taskId: pausedRecoveryTask.id, jobId: pausedRecoveryJob.job.id,
      assetId: "asset_paused_recovery", promptOptimizationItemId: "prompt_item_paused_recovery", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((job) => job.id === pausedRecoveryJob.job.id ? {
      ...job,
      slots: job.slots.map((slot) => slot.id === pausedRecoverySlotId ? {
        ...slot,
        status: "verifying",
        assetId: "asset_paused_recovery",
        versionId: "version_paused_recovery",
        upstreamTaskId: "upstream_paused_recovery"
      } : slot)
    } : job)
  }));
  const reportsBeforePausedRecovery = (await readDatabase()).verificationReports.length;
  await generationRunner.recoverInterruptedJobs();
  const resumedWithoutVerification = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(pausedRecoveryJob.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  const reportsAfterPausedRecovery = (await readDatabase()).verificationReports.length;
  expect(resumedWithoutVerification.versions[0].verificationStatus === "not_required", "Paused recovery must mark verification not required");
  expect(resumedWithoutVerification.job.slots[0].status === "succeeded", "Paused recovery must finish the slot");
  expect(resumedWithoutVerification.job.slots[0].assetId === "asset_paused_recovery", "Paused recovery must retain the asset ID");
  expect(resumedWithoutVerification.job.slots[0].versionId === "version_paused_recovery", "Paused recovery must retain the version ID");
  expect(resumedWithoutVerification.job.slots[0].upstreamTaskId === "upstream_paused_recovery", "Paused recovery must retain the upstream task ID");
  expect(reportsAfterPausedRecovery === reportsBeforePausedRecovery, "Paused recovery must not create a report");
  if (previousFidelityEnabled === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
  else process.env.FIDELITY_VERIFICATION_ENABLED = previousFidelityEnabled;

  console.log(JSON.stringify({ ok: true, cases: 73 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
