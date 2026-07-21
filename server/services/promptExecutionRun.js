const { appendAuditLog } = require("./auditService");
const { createPromptFailureDiagnostic, sanitizeResponsePreview } = require("./promptModelDiagnostics");
const { sanitizeAgentMeta } = require("./promptPlanningRun");
const { createId } = require("../utils/ids");

function elapsedMs(startedAt, completedAt) {
  const elapsed = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : null;
}

function boundedAttempts(attempts) {
  return (Array.isArray(attempts) ? attempts : []).slice(0, 10).map((attempt) => ({
    attemptId: String(attempt.attemptId || "").slice(0, 200),
    recordedAt: attempt.recordedAt || null,
    attemptNumber: Number(attempt.attemptNumber) || 1,
    repairAttempt: Boolean(attempt.repairAttempt),
    status: String(attempt.status || "unknown").slice(0, 40),
    contractVersion: String(attempt.contractVersion || "").slice(0, 100),
    responsePreview: sanitizeResponsePreview(attempt.responsePreview || "", 4000),
    responseHash: String(attempt.responseHash || "").slice(0, 64),
    responseKeys: (Array.isArray(attempt.responseKeys) ? attempt.responseKeys : []).map((key) => String(key).slice(0, 100)).slice(0, 100),
    providerRequestId: String(attempt.providerRequestId || "").slice(0, 200) || null,
    providerLatencyMs: Number.isFinite(attempt.providerLatencyMs) ? attempt.providerLatencyMs : null,
    validationIssues: (Array.isArray(attempt.validationIssues) ? attempt.validationIssues : []).slice(0, 100)
  }));
}

function createPromptExecution({ kind, stages, startedAt = new Date().toISOString() }) {
  return {
    id: createId("prompt_execution"),
    kind,
    status: "started",
    startedAt,
    completedAt: null,
    stages: stages.map(({ stage, role }) => ({
      id: createId("prompt_stage"),
      stage,
      role,
      status: "started",
      startedAt,
      completedAt: null,
      elapsedMs: null,
      attempts: [],
      validationIssues: []
    }))
  };
}

function succeedPromptStage(stageRun, result = {}, completedAt = new Date().toISOString(), extra = {}) {
  const meta = result.meta || {};
  const safeMeta = sanitizeAgentMeta(meta);
  const attempts = boundedAttempts(meta.attempts);
  const latest = attempts.at(-1);
  return {
    ...stageRun,
    ...safeMeta,
    ...extra,
    status: "succeeded",
    completedAt,
    elapsedMs: Number.isFinite(meta.providerLatencyMs) ? meta.providerLatencyMs : elapsedMs(stageRun.startedAt, completedAt),
    contractVersion: meta.contractVersion || extra.contractVersion || null,
    providerRequestIds: (meta.providerRequestIds || [meta.providerRequestId]).filter(Boolean).map((id) => String(id).slice(0, 200)),
    providerRequestId: latest?.providerRequestId || meta.providerRequestId || null,
    attempts,
    validationIssues: [],
    responsePreview: latest?.responsePreview || null,
    responseHash: latest?.responseHash || null
  };
}

function failPromptStage(stageRun, error, completedAt = new Date().toISOString()) {
  const diagnostic = createPromptFailureDiagnostic(error, {
    stage: stageRun.stage,
    provider: error?.provider,
    model: error?.model,
    rawResponse: error?.rawResponse
  });
  const attempts = boundedAttempts(error?.promptAttempts);
  return {
    ...stageRun,
    status: "failed",
    completedAt,
    elapsedMs: elapsedMs(stageRun.startedAt, completedAt),
    provider: diagnostic.provider,
    requestedModel: diagnostic.model,
    resolvedModel: null,
    attempts,
    validationIssues: diagnostic.validationIssues,
    responsePreview: diagnostic.responsePreview || attempts.at(-1)?.responsePreview || null,
    responseHash: diagnostic.responseHash || attempts.at(-1)?.responseHash || null,
    failureCategory: diagnostic.failureCategory,
    errorCode: diagnostic.errorCode,
    errorMessage: diagnostic.errorMessage,
    statusCode: diagnostic.statusCode,
    providerRequestId: diagnostic.providerRequestId
  };
}

function skipPromptStage(stageRun, completedAt = new Date().toISOString(), reason = "Blocked by an earlier stage") {
  return {
    ...stageRun,
    status: "skipped",
    completedAt,
    elapsedMs: elapsedMs(stageRun.startedAt, completedAt),
    errorCode: "STAGE_SKIPPED",
    errorMessage: reason
  };
}

function finishPromptExecution(execution, stages, completedAt = new Date().toISOString()) {
  return {
    ...execution,
    status: stages.some((stage) => stage.status === "failed") ? "failed" : "succeeded",
    completedAt,
    stages
  };
}

function stageMetadata(execution, stage, context) {
  return {
    taskId: context.taskId,
    executionId: execution.id,
    stageRunId: stage.id,
    kind: execution.kind,
    stage: stage.stage,
    role: stage.role,
    status: stage.status,
    provider: stage.provider,
    requestedModel: stage.requestedModel,
    resolvedModel: stage.resolvedModel,
    contractVersion: stage.contractVersion,
    elapsedMs: stage.elapsedMs,
    attemptCount: stage.attempts?.length || 0,
    validationIssues: stage.validationIssues || [],
    responsePreview: stage.responsePreview,
    responseHash: stage.responseHash,
    failureCategory: stage.failureCategory,
    errorCode: stage.errorCode,
    errorMessage: stage.errorMessage,
    statusCode: stage.statusCode,
    providerRequestId: stage.providerRequestId
  };
}

function startedAuditEntries(execution, context) {
  const base = { actorId: context.actorId, entityType: "promptOptimizationPlan", entityId: context.planId, createdAt: execution.startedAt };
  return [
    { ...base, action: "prompt_execution.started", metadata: { taskId: context.taskId, executionId: execution.id, kind: execution.kind } },
    ...execution.stages.map((stage) => ({ ...base, action: "prompt_stage.started", metadata: stageMetadata(execution, stage, context) }))
  ];
}

function completedAuditEntries(execution, context) {
  const base = { actorId: context.actorId, entityType: "promptOptimizationPlan", entityId: context.planId, createdAt: execution.completedAt };
  return [
    ...execution.stages.map((stage) => ({
      ...base,
      action: stage.status === "failed" ? "prompt_stage.failed" : stage.status === "succeeded" ? "prompt_stage.succeeded" : "prompt_stage.skipped",
      metadata: stageMetadata(execution, stage, context)
    })),
    {
      ...base,
      action: execution.status === "failed" ? "prompt_execution.failed" : "prompt_execution.succeeded",
      metadata: { taskId: context.taskId, executionId: execution.id, kind: execution.kind, status: execution.status }
    }
  ];
}

function appendAuditEntries(db, entries) {
  return entries.reduce((current, entry) => appendAuditLog(current, entry), db);
}

module.exports = {
  appendAuditEntries,
  completedAuditEntries,
  createPromptExecution,
  failPromptStage,
  finishPromptExecution,
  skipPromptStage,
  startedAuditEntries,
  succeedPromptStage
};
