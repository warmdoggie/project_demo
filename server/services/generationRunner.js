const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const generationProvider = require("../providers/generationProvider");
const generationService = require("./generationService");
const { patchSlot, summarizeSlots } = require("./generationState");
const { normalizeActor, ownershipInconsistent, requireOwnerWrite } = require("./workspaceAccessService");
const { createHttpError } = require("../utils/errors");
const { createGenerationScheduler } = require("./generationScheduler");
const { createGenerationSlotLease } = require("./generationSlotLease");
const { revisionBudgetExpired, revisionTimeoutError } = require("./revisionDeadline");
const {
  generationDeadlineTime,
  isGenerationExpired,
  generationTimeoutError
} = require("./generationDeadline");
const { assertPipelineExecutionEnabled } = require("./promptPipelineRegistry");
const providerRequestSnapshotService = require("./providerRequestSnapshotService");
const { validateFinalGenerationRequest } = require("./promptQualityGate");

const recoveryTimers = new Map();
const expansionRetryTimers = new Map();
const activeExecutions = new Map();
const workId = (jobId, slotId) => `${jobId}:${slotId}`;

function parseWorkId(value) {
  const separator = value.indexOf(":");
  return { jobId: value.slice(0, separator), slotId: value.slice(separator + 1) };
}

function slotAssets(assets, job, slot) {
  const assetIds = Array.isArray(slot?.inputAssetIds) && slot.inputAssetIds.length
    ? slot.inputAssetIds
    : job.inputAssetIds;
  return assetIds.map((id) => assets.find((asset) => asset.id === id)).filter(Boolean);
}

function slotIsRunnable(slot, now = Date.now()) {
  if (["polling", "verifying"].includes(slot.status)) return true;
  if (["queued", "waiting_recovery"].includes(slot.status)) {
    return !slot.nextRetryAt || Date.parse(slot.nextRetryAt) <= now;
  }
  return false;
}

async function jobContext(jobId) {
  const db = await readDatabase();
  const job = db.generationJobs.find((item) => item.id === jobId);
  if (!job) {
    const error = new Error(`Generation job ${jobId} was not found`);
    error.code = "GENERATION_JOB_NOT_FOUND";
    throw error;
  }
  const task = db.tasks.find((item) => item.id === job.taskId);
  if (!task) throw createHttpError(409, "OWNERSHIP_INCONSISTENT", "Generation job parent task is missing");
  return {
    job,
    task,
    assets: job.inputAssetIds.map((id) => db.assets.find((asset) => asset.id === id)).filter(Boolean)
  };
}

async function refreshedIdentityExecution(jobId) {
  const current = await readDatabase();
  const persistedJob = current.generationJobs.find((item) => item.id === jobId);
  if (!persistedJob) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
  const trustedProvenance = generationService.assertIdentityGenerationProvenance(persistedJob, current);
  return { current, persistedJob, trustedProvenance };
}

function persistedRequestSnapshot(db, jobId, slotId, attempt) {
  return db.auditLogs.find((entry) => entry.action === "generation.provider_request_compiled"
    && entry.entityId === jobId
    && entry.metadata?.slotId === slotId
    && entry.metadata?.attempt === attempt)?.metadata?.snapshot;
}

function validateIdentityFinalRequest(providerRequest, trustedProvenance, persistedSnapshot, enforcePersistedSnapshot = false) {
  return validateFinalGenerationRequest({
    pipelineVersion: "identity_creative_v1",
    request: providerRequest,
    ...trustedProvenance.finalRequestContext,
    suiteContext: {
      ...trustedProvenance.finalRequestContext.suiteContext,
      enforcePersistedSnapshot,
      persistedSnapshot
    }
  });
}

async function runSlot(jobId, slotId, signal) {
  let { job, task, assets } = await jobContext(jobId);
  const slot = job.slots.find((item) => item.id === slotId);
  if (!slot || !["queued", "polling", "waiting_recovery", "verifying"].includes(slot.status)) return;
  assets = slotAssets(assets, job, slot);
  let executionJob = job;
  let executionSlot = slot;
  if (await failExpiredGeneration(executionJob, executionSlot)) return;
  if (await failExpiredRevision(executionJob, executionSlot)) return;
  // Measure the complete slot attempt so diagnostics show Provider + persistence time, not just the upstream call.
  const startedAt = Date.now();
  try {
    const initialIdentityExecution = await refreshedIdentityExecution(jobId);
    const identityManaged = Boolean(initialIdentityExecution.trustedProvenance);
    if (identityManaged) {
      executionJob = { ...initialIdentityExecution.persistedJob, ...initialIdentityExecution.trustedProvenance };
      executionSlot = initialIdentityExecution.persistedJob.slots.find((item) => item.id === slotId) || executionSlot;
      task = initialIdentityExecution.current.tasks.find((item) => item.id === executionJob.taskId) || task;
      assets = slotAssets(initialIdentityExecution.current.assets, executionJob, executionSlot);
    }
    assertPipelineExecutionEnabled(executionJob.pipelineVersion || "legacy_v5");
    if (await failExpiredRevision(executionJob, executionSlot)) return;
    if (slot.status === "verifying") {
      await generationService.resumeSlotVerification(jobId, slotId);
      return;
    }
    const upstreamTaskId = String(slot.upstreamTaskId || "").trim();
    if (upstreamTaskId) {
      await generationService.markSlotPolling(jobId, slotId, {
        upstreamTaskId,
        providerStatus: slot.providerStatus || "submitted"
      });
    } else {
      const claimedJob = await generationService.markSlotSubmitting(jobId, slotId);
      if (!claimedJob) return;
      executionJob = claimedJob;
      executionSlot = claimedJob.slots.find((item) => item.id === slotId) || slot;
      assets = slotAssets(assets, executionJob, executionSlot);
    }
    if (await failExpiredRevision(executionJob, executionSlot)) return;
    assertPipelineExecutionEnabled(executionJob.pipelineVersion || "legacy_v5");
    if (identityManaged) {
      const { current, persistedJob, trustedProvenance } = await refreshedIdentityExecution(jobId);
      executionJob = { ...persistedJob, ...trustedProvenance };
      executionSlot = persistedJob.slots.find((item) => item.id === slotId) || executionSlot;
      task = current.tasks.find((item) => item.id === persistedJob.taskId) || task;
      assets = slotAssets(current.assets, executionJob, executionSlot);
    }
    let providerInput = {
      task, assets, prompt: executionJob.prompt, modelConfig: executionJob.modelConfig,
      requestedCount: 1, imageType: executionJob.imageType, slotIndex: executionSlot.index,
      operationMode: executionJob.operationMode, precisionOperationId: executionJob.precisionOperationId,
      pipelineVersion: executionJob.pipelineVersion || "legacy_v5", providerContractVersion: executionJob.providerContractVersion,
      assetRoles: executionJob.assetRoles, editRegion: executionJob.editRegion,
      lockedElements: executionJob.lockedElements, allowedChanges: executionJob.allowedChanges,
      fidelityRepairPlan: executionJob.fidelityRepairPlan,
      upstreamTaskId: upstreamTaskId || undefined,
      onTaskAccepted: (taskState) => generationService.markSlotPolling(jobId, slotId, taskState),
      onTaskProgress: (taskState) => revisionBudgetExpired(executionJob, executionSlot)
        ? undefined : generationService.markSlotProgress(jobId, slotId, taskState)
    };
    if (identityManaged) {
      const providerRequest = await generationProvider.compileRequest(providerInput);
      let refreshed = await refreshedIdentityExecution(jobId);
      const attempt = Number(executionSlot.attemptCount || 0);
      validateIdentityFinalRequest(
        providerRequest,
        refreshed.trustedProvenance,
        persistedRequestSnapshot(refreshed.current, jobId, slotId, attempt),
        Boolean(upstreamTaskId)
      );
      assertPipelineExecutionEnabled("identity_creative_v1");
      if (!upstreamTaskId) {
        await providerRequestSnapshotService.persistProviderRequestSnapshot({
          jobId,
          slotId,
          attempt,
          snapshot: providerRequest.snapshot
        });
      }
      refreshed = await refreshedIdentityExecution(jobId);
      validateIdentityFinalRequest(
        providerRequest,
        refreshed.trustedProvenance,
        persistedRequestSnapshot(refreshed.current, jobId, slotId, attempt),
        true
      );
      assertPipelineExecutionEnabled("identity_creative_v1");
      providerInput = { ...providerInput, operationMode: providerRequest.operationMode, providerRequest };
    }
    assertPipelineExecutionEnabled(executionJob.pipelineVersion || "legacy_v5");
    signal.throwIfAborted();
    const providerResult = await runWithinExecutionDeadline(executionJob, executionSlot, (signal) => generationProvider.generate({
      ...providerInput,
      signal
    }), signal);
    signal.throwIfAborted();
    if (await failExpiredGeneration(executionJob, executionSlot)) return;
    if (await failExpiredRevision(executionJob, executionSlot)) return;
    await generationService.markSlotSaving(jobId, slotId);
    await generationService.completeSlot(jobId, slotId, providerResult.outputs[0]);
  } catch (error) {
    if (signal.aborted) return;
    if (error?.code === "PIPELINE_DISABLED") return;
    if (await failExpiredGeneration(executionJob, executionSlot)) return;
    if (await failExpiredRevision(executionJob, executionSlot)) return;
    if (error.recoveryPending && error.upstreamTaskId) {
      const recoveryWindowMs = Math.max(1, Number(process.env.APIMART_TASK_RECOVERY_WINDOW_MS || 30 * 60 * 1000));
      const recoveryStartedAt = Date.parse(slot.startedAt || "") || startedAt;
      if (Date.now() - recoveryStartedAt >= recoveryWindowMs) {
        error.recoveryPending = false;
        error.failureCategory = "timeout";
        error.message = `APIMart task recovery window expired: ${error.message}`;
        await generationService.failSlot(jobId, slotId, error, { elapsedMs: Date.now() - startedAt });
        return;
      }
      const delayMs = Math.max(100, Number(process.env.APIMART_RECOVERY_DELAY_MS || 1000));
      const executionDeadlineMs = executionDeadlineTime(executionJob, executionSlot);
      const nextRetryAt = new Date(Number.isFinite(executionDeadlineMs)
        ? Math.min(Date.now() + delayMs, executionDeadlineMs)
        : Date.now() + delayMs).toISOString();
      await generationService.markSlotWaitingRecovery(jobId, slotId, error, nextRetryAt);
      scheduleSlot(jobId, slotId, nextRetryAt);
      return;
    }
    const currentAttempt = Number(slot.attemptCount || 0) + (slot.upstreamTaskId ? 0 : 1);
    if (mayStartNewAttempt(currentAttempt, error, executionJob)) {
      const executionDeadlineMs = executionDeadlineTime(executionJob, executionSlot);
      const nextRetryAt = new Date(Number.isFinite(executionDeadlineMs)
        ? Math.min(Date.now() + retryDelayMs(error, currentAttempt), executionDeadlineMs)
        : Date.now() + retryDelayMs(error, currentAttempt)).toISOString();
      const queuedJob = await generationService.queueSlotAttempt(jobId, slotId, error, nextRetryAt);
      if (queuedJob) scheduleSlot(jobId, slotId, nextRetryAt);
      return;
    }
    await generationService.failSlot(jobId, slotId, error, { elapsedMs: Date.now() - startedAt });
  }
}

async function failExpiredGeneration(job, slot, now = Date.now()) {
  const latest = await jobContext(job.id);
  const latestSlot = latest.job.slots.find((item) => item.id === slot.id);
  if (!latestSlot
    || !["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"].includes(latestSlot.status)
    || !isGenerationExpired(latestSlot, now)) return false;
  const error = generationTimeoutError();
  if (latestSlot.upstreamTaskId) error.upstreamTaskId = latestSlot.upstreamTaskId;
  if (latestSlot.providerStatus) error.providerStatus = latestSlot.providerStatus;
  await generationService.failSlot(job.id, slot.id, error, {
    elapsedMs: Math.max(0, now - (Date.parse(latestSlot.startedAt || "") || now))
  });
  return true;
}

async function failExpiredRevision(job, slot, now = Date.now()) {
  if (!revisionBudgetExpired(job, slot, now)) return false;
  await generationService.failSlot(job.id, slot.id, revisionTimeoutError(), {
    elapsedMs: Math.max(0, now - (Date.parse(slot.startedAt || job.createdAt || "") || now))
  });
  return true;
}

function revisionDeadlineTime(job, slot) {
  const startedAtMs = Date.parse(slot.startedAt || "");
  const budgetMs = Number(job.revisionBudgetMs);
  return Number.isFinite(startedAtMs) && Number.isFinite(budgetMs) && budgetMs > 0
    ? startedAtMs + budgetMs : Number.NaN;
}

function executionDeadlineTime(job, slot) {
  return [revisionDeadlineTime(job, slot), generationDeadlineTime(slot)]
    .filter(Number.isFinite)
    .reduce((earliest, candidate) => Math.min(earliest, candidate), Number.POSITIVE_INFINITY);
}

async function runWithinExecutionDeadline(job, slot, operation, signal) {
  if (!Number.isFinite(executionDeadlineTime(job, slot))) return operation(signal);
  const controller = new AbortController();
  const monitorController = new AbortController();
  const monitorDeadline = async () => {
    let currentJob = job;
    let currentSlot = slot;
    while (!monitorController.signal.aborted) {
      const deadlineMs = executionDeadlineTime(currentJob, currentSlot);
      if (!Number.isFinite(deadlineMs)) return;
      const remainingMs = Math.max(0, deadlineMs - Date.now());
      if (remainingMs > 0) {
        const stopped = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), remainingMs);
          timer.unref?.();
          monitorController.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve(true);
          }, { once: true });
        });
        if (stopped) return;
      }
      const latest = await jobContext(job.id);
      currentJob = latest.job;
      currentSlot = latest.job.slots.find((item) => item.id === slot.id) || currentSlot;
      const refreshedDeadlineMs = executionDeadlineTime(currentJob, currentSlot);
      if (Number.isFinite(refreshedDeadlineMs) && refreshedDeadlineMs > Date.now()) continue;
      const revisionDeadlineMs = revisionDeadlineTime(currentJob, currentSlot);
      const generationDeadlineMs = generationDeadlineTime(currentSlot);
      const generationDeadlineWins = Number.isFinite(generationDeadlineMs)
        && (!Number.isFinite(revisionDeadlineMs) || generationDeadlineMs <= revisionDeadlineMs);
      const error = generationDeadlineWins ? generationTimeoutError() : revisionTimeoutError();
      controller.abort(error);
      throw error;
    }
  };
  try {
    return await Promise.race([
      operation(AbortSignal.any([signal, controller.signal])),
      monitorDeadline()
    ]);
  } finally {
    monitorController.abort();
  }
}

function mayStartNewAttempt(currentAttempt, error, job) {
  if (job?.pipelineVersion === "identity_creative_v1") return false;
  const maxAttempts = Math.max(1, Math.min(3, Number(process.env.APIMART_SLOT_MAX_ATTEMPTS || 3)));
  return error.providerStatus === "failed"
    && ["upstream", "rate_limit", "content_policy"].includes(error.failureCategory)
    && currentAttempt < maxAttempts;
}

function retryDelayMs(error, currentAttempt) {
  const exponential = Math.min(30000, 1000 * (2 ** Math.max(0, currentAttempt - 1)));
  return Math.min(30000, Math.max(1000, Number(error.retryAfterMs) || exponential));
}

async function runWork(value) {
  const { jobId, slotId } = parseWorkId(value);
  try {
    await generationSlotLease.run({ jobId, slotId }, async () => {
      const controller = new AbortController();
      activeExecutions.set(value, controller);
      try {
        return await runSlot(jobId, slotId, controller.signal);
      } finally {
        activeExecutions.delete(value);
      }
    });
  } catch (error) {
    const status = Number(error.status || error.statusCode);
    error.retryBeforeExecution = error.code !== "GENERATION_JOB_NOT_FOUND"
      && !(status >= 400 && status < 500);
    throw error;
  }
}

const generationSlotLease = createGenerationSlotLease({
  schedule: scheduleSlot,
  resolvePipelineContext: async ({ jobId }) => {
    const { job } = await jobContext(jobId);
    return { pipelineVersion: job.pipelineVersion || "legacy_v5" };
  },
  assertExecutionEnabled: ({ pipelineVersion }) => assertPipelineExecutionEnabled(pipelineVersion)
});

const scheduler = createGenerationScheduler({
  globalConcurrency: Math.max(1, Number(process.env.GENERATION_GLOBAL_CONCURRENCY || 12)),
  taskConcurrency: Math.max(1, Number(process.env.GENERATION_TASK_CONCURRENCY || 6)),
  resolveTaskId: async (value) => (await jobContext(parseWorkId(value).jobId)).task.id,
  runWork,
  onError: (error, value) => console.error(`[generation-runner] ${value}`, error)
});

function scheduleSlot(jobId, slotId, nextRetryAt) {
  const value = workId(jobId, slotId);
  const existing = recoveryTimers.get(value);
  if (existing) clearTimeout(existing);
  const delayMs = Math.max(0, Date.parse(nextRetryAt) - Date.now());
  const timer = setTimeout(() => {
    recoveryTimers.delete(value);
    scheduler.enqueue(value);
  }, delayMs);
  timer.unref?.();
  recoveryTimers.set(value, timer);
}

async function expandGenerationJob(jobId) {
  const { job } = await jobContext(jobId);
  assertPipelineExecutionEnabled(job.pipelineVersion || "legacy_v5");
  const now = Date.now();
  job.slots.forEach((slot) => {
    if (slotIsRunnable(slot, now)) scheduler.enqueue(workId(jobId, slot.id));
    else if (["queued", "waiting_recovery"].includes(slot.status) && slot.nextRetryAt) {
      scheduleSlot(jobId, slot.id, slot.nextRetryAt);
    }
  });
  return scheduler.snapshot();
}

function enqueueGenerationJob(jobId) {
  void expandGenerationJob(jobId).catch((error) => {
    const terminalExpansionFailure = error.code === "GENERATION_JOB_NOT_FOUND"
      || (Number(error.status) >= 400 && Number(error.status) < 500);
    if (error.code !== "PIPELINE_DISABLED") console.error(`[generation-runner] enqueue ${jobId}`, error);
    if (terminalExpansionFailure || expansionRetryTimers.has(jobId)) return;
    const delayMs = Math.max(100, Number(process.env.GENERATION_ENQUEUE_RETRY_DELAY_MS || 1000));
    const timer = setTimeout(() => {
      expansionRetryTimers.delete(jobId);
      enqueueGenerationJob(jobId);
    }, delayMs);
    timer.unref?.();
    expansionRetryTimers.set(jobId, timer);
  });
  return scheduler.snapshot();
}

function cancelGenerationJobs(jobIds = []) {
  const ids = new Set(jobIds.map(String));
  for (const [value, controller] of activeExecutions) {
    if (ids.has(parseWorkId(value).jobId)) controller.abort();
  }
  for (const [value, timer] of recoveryTimers) {
    if (!ids.has(parseWorkId(value).jobId)) continue;
    clearTimeout(timer);
    recoveryTimers.delete(value);
  }
  for (const [jobId, timer] of expansionRetryTimers) {
    if (!ids.has(jobId)) continue;
    clearTimeout(timer);
    expansionRetryTimers.delete(jobId);
  }
  scheduler.cancel((value) => ids.has(parseWorkId(value).jobId));
}

function cancelGenerationSlots(slots = []) {
  const values = new Set(slots.map(({ jobId, slotId }) => workId(String(jobId), String(slotId))));
  for (const value of values) {
    activeExecutions.get(value)?.abort();
    const timer = recoveryTimers.get(value);
    if (timer) clearTimeout(timer);
    recoveryTimers.delete(value);
  }
  return scheduler.cancel((value) => values.has(value));
}

function canResumeAcceptedTask(slot, job) {
  if (!slot?.upstreamTaskId || ["failed", "timeout", "cancelled"].includes(slot.providerStatus)) return false;
  if (["waiting_recovery", "polling"].includes(slot.status)) return true;
  if (slot.status !== "failed" || job?.fidelityRepairPlan || (job?.pipelineVersion || "legacy_v5") !== "legacy_v5") return false;
  return ["network", "pre_tls_network", "timeout"].includes(slot.failureCategory)
    || (slot.failureCategory === "unknown" && /task status request failed:.*(?:other side closed|fetch failed|socket disconnected)/i.test(slot.errorMessage || ""));
}

async function retryGenerationSlot(jobId, slotId, actorInput) {
  const actor = normalizeActor(actorInput);
  const current = await readDatabase();
  const currentJob = current.generationJobs.find((item) => item.id === jobId);
  const currentSlot = currentJob?.slots.find((item) => item.id === slotId);
  if (currentJob) {
    const currentTask = current.tasks.find((item) => item.id === currentJob.taskId);
    if (!currentTask) ownershipInconsistent(actor, "Generation job parent task is missing");
    requireOwnerWrite(actor, currentTask.ownerUserId);
    if (currentTask.sidebarHiddenAt) {
      throw createHttpError(409, "TASK_SIDEBAR_HIDDEN", "Task was paused and removed from the sidebar");
    }
    assertPipelineExecutionEnabled(currentJob.pipelineVersion || "legacy_v5");
  }
  const resumableAcceptedRepair = canResumeAcceptedTask(currentSlot, currentJob);
  if (currentJob?.fidelityRepairPlan && Number(currentSlot?.attemptCount || 0) > 0
    && !resumableAcceptedRepair) {
    throw createHttpError(409, "FIDELITY_REPAIR_ATTEMPT_ALREADY_USED",
      "This identity fidelity repair plan has already consumed its bounded Provider attempt");
  }
  if (currentJob?.pipelineVersion === "identity_creative_v1"
    && currentSlot?.status === "failed"
    && currentSlot?.failureCategory === "product_fidelity"
    && currentSlot.versionId) {
    return requestFidelityRepair(currentSlot.versionId, actor);
  }
  let job;
  await updateDatabase((db) => {
    const jobRecord = db.generationJobs.find((item) => item.id === jobId);
    if (!jobRecord) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const task = db.tasks.find((item) => item.id === jobRecord.taskId);
    if (!task) ownershipInconsistent(actor, "Generation job parent task is missing");
    requireOwnerWrite(actor, task.ownerUserId);
    if (task.sidebarHiddenAt) {
      throw createHttpError(409, "TASK_SIDEBAR_HIDDEN", "Task was paused and removed from the sidebar");
    }
    const slot = jobRecord.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    if (task.workflowType === "single_conversation" && (slot.status === "cancelled"
      || task.stoppedGenerationKeys?.includes(jobRecord.idempotencyKey))) {
      throw createHttpError(409, "CONVERSATION_TURN_STOPPED", "本轮生成已停止，请重新发送要求");
    }
    const shouldResumeAcceptedTask = canResumeAcceptedTask(slot, jobRecord);
    const slots = patchSlot(jobRecord.slots, slotId, shouldResumeAcceptedTask ? {
      status: "polling",
      providerStatus: slot.providerStatus || "submitted",
      startedAt: new Date().toISOString(),
      failureCategory: undefined,
      lastErrorMessage: undefined,
      errorMessage: undefined,
      completedAt: undefined,
      nextRetryAt: undefined
    } : {
      status: "queued",
      startedAt: undefined,
      upstreamTaskId: undefined,
      providerStatus: undefined,
      providerProgress: undefined,
      failureCategory: undefined,
      lastErrorMessage: undefined,
      errorMessage: undefined,
      pollErrorCount: 0,
      nextRetryAt: undefined,
      completedAt: undefined
    });
    job = { ...jobRecord, slots, ...summarizeSlots(slots) };
    return {
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? job : item),
      tasks: db.tasks.map((item) => item.id === task.id ? {
        ...item, status: "generating", updatedAt: new Date().toISOString()
      } : item)
    };
  });
  await expandGenerationJob(jobId);
  return { job };
}

async function requestFidelityRepair(versionId, actorInput) {
  const result = await generationService.createFidelityRepairJob(versionId, actorInput);
  if (result.job.slots.some((slot) => ["queued", "waiting_recovery", "polling", "verifying"].includes(slot.status))) {
    await expandGenerationJob(result.job.id);
  }
  return result;
}

function pipelineAllowsRecovery(job) {
  try {
    assertPipelineExecutionEnabled(job.pipelineVersion || "legacy_v5");
    return true;
  } catch (error) {
    if (error?.code === "PIPELINE_DISABLED") return false;
    throw error;
  }
}

function hasStartupRecoveryWork(job) {
  return job.slots?.some((slot) => (
    ["queued", "running", "submitting", "saving"].includes(slot.status)
    || (slot.status === "polling" && slot.upstreamTaskId)
    || (slot.status === "verifying" && slot.versionId && slot.assetId)
    || (slot.status === "waiting_recovery" && slot.upstreamTaskId)
  )) === true;
}

async function recoverInterruptedJobs() {
  const recoverySnapshot = await readDatabase();
  if (!recoverySnapshot.generationJobs.some((job) => pipelineAllowsRecovery(job) && hasStartupRecoveryWork(job))) {
    return [];
  }
  const recovered = [];
  const resumable = [];
  const scheduled = [];
  await updateDatabase((db) => {
    const generationJobs = db.generationJobs.map((job) => {
      if (!pipelineAllowsRecovery(job)) return job;
      const hasInterruptedSlot = job.slots?.some((slot) => ["running", "submitting", "saving"].includes(slot.status));
      const recoveryNow = Date.now();
      const queuedSlots = job.slots?.filter((slot) => slot.status === "queued") || [];
      const dueQueuedSlots = queuedSlots.filter((slot) => isGenerationExpired(slot, recoveryNow)
        || revisionBudgetExpired(job, slot, recoveryNow)
        || !slot.nextRetryAt || Date.parse(slot.nextRetryAt) <= recoveryNow);
      const delayedQueuedSlots = queuedSlots.filter((slot) => !isGenerationExpired(slot, recoveryNow)
        && !revisionBudgetExpired(job, slot, recoveryNow)
        && slot.nextRetryAt && Date.parse(slot.nextRetryAt) > recoveryNow);
      const hasQueuedSlot = queuedSlots.length > 0;
      const hasPollingSlot = job.slots?.some((slot) => slot.status === "polling" && slot.upstreamTaskId);
      const hasVerifyingSlot = job.slots?.some((slot) => slot.status === "verifying" && slot.versionId && slot.assetId);
      const waitingSlots = job.slots?.filter((slot) => slot.status === "waiting_recovery" && slot.upstreamTaskId) || [];
      if (!hasInterruptedSlot && !hasQueuedSlot && !hasPollingSlot && !hasVerifyingSlot && !waitingSlots.length) return job;
      if (hasInterruptedSlot) recovered.push(job.id);
      if (dueQueuedSlots.length || hasPollingSlot || hasVerifyingSlot) {
        job.slots.filter((slot) => dueQueuedSlots.some((queuedSlot) => queuedSlot.id === slot.id)
          || (slot.status === "polling" && slot.upstreamTaskId)
          || (slot.status === "verifying" && slot.versionId && slot.assetId))
          .forEach((slot) => resumable.push(workId(job.id, slot.id)));
      }
      delayedQueuedSlots.forEach((slot) => scheduled.push({
        jobId: job.id,
        slotId: slot.id,
        nextRetryAt: Number.isFinite(executionDeadlineTime(job, slot)) && executionDeadlineTime(job, slot) < Date.parse(slot.nextRetryAt)
          ? new Date(executionDeadlineTime(job, slot)).toISOString() : slot.nextRetryAt
      }));
      waitingSlots.filter((slot) => !isGenerationExpired(slot, recoveryNow)).forEach((slot) => {
        const retryAt = slot.nextRetryAt || new Date().toISOString();
        scheduled.push({
          jobId: job.id,
          slotId: slot.id,
          nextRetryAt: Number.isFinite(executionDeadlineTime(job, slot)) && executionDeadlineTime(job, slot) < Date.parse(retryAt)
            ? new Date(executionDeadlineTime(job, slot)).toISOString() : retryAt
        });
      });
      const slots = job.slots.map((slot) => {
        if (isGenerationExpired(slot, recoveryNow)
          && ["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"].includes(slot.status)) {
          const error = generationTimeoutError();
          return {
            ...slot,
            status: "failed",
            failureCategory: error.failureCategory,
            lastErrorMessage: error.message,
            errorMessage: error.message,
            completedAt: new Date(recoveryNow).toISOString()
          };
        }
        if (revisionBudgetExpired(job, slot, recoveryNow)
          && ["queued", "running", "submitting", "polling", "waiting_recovery", "saving"].includes(slot.status)) {
          const error = revisionTimeoutError();
          return {
            ...slot,
            status: "failed",
            providerStatus: error.providerStatus,
            failureCategory: error.failureCategory,
            lastErrorMessage: error.message,
            errorMessage: error.message,
            completedAt: new Date(recoveryNow).toISOString()
          };
        }
        if (slot.status === "submitting" && !slot.upstreamTaskId) {
          return { ...slot, status: "failed", errorCode: "SUBMISSION_OUTCOME_UNKNOWN", errorMessage: "Generation submission was interrupted; retry manually to avoid duplicate billing", completedAt: new Date().toISOString() };
        }
        if (["running", "saving"].includes(slot.status)) {
          return { ...slot, status: "failed", errorCode: "RUNNER_INTERRUPTED", errorMessage: "Generation was interrupted and can be retried", completedAt: new Date().toISOString() };
        }
        return slot;
      });
      return { ...job, slots, ...summarizeSlots(slots) };
    });
    const recoveredJobs = new Map(generationJobs.filter((job) => recovered.includes(job.id)).map((job) => [job.taskId, job]));
    return {
      ...db,
      generationJobs,
      tasks: db.tasks.map((task) => {
        const job = recoveredJobs.get(task.id);
        if (!job) return task;
        return { ...task, status: job.status === "partial_failed" ? "generation_partial_failed" : "generation_failed", updatedAt: new Date().toISOString() };
      })
    };
  });
  scheduler.recover(resumable);
  scheduled.forEach(({ jobId, slotId, nextRetryAt }) => scheduleSlot(jobId, slotId, nextRetryAt));
  return recovered;
}

module.exports = {
  cancelGenerationJobs,
  cancelGenerationSlots,
  enqueueGenerationJob,
  recoverInterruptedJobs,
  requestFidelityRepair,
  retryGenerationSlot
};
