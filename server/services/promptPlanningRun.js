const crypto = require("crypto");
const { createId } = require("../utils/ids");
const { getPromptRoleConfig } = require("../config/promptModelRoles");

function safeUsage(usage) {
  return usage?.available ? {
    available: true,
    promptTokens: usage.promptTokens ?? null,
    completionTokens: usage.completionTokens ?? null,
    totalTokens: usage.totalTokens ?? null
  } : { available: false, promptTokens: null, completionTokens: null, totalTokens: null };
}

function sanitizeAgentMeta(meta = {}) {
  return {
    provider: String(meta.provider || "unknown"),
    requestedModel: String(meta.requestedModel || "unknown"),
    resolvedModel: String(meta.resolvedModel || meta.requestedModel || "unknown"),
    providerLatencyMs: Number.isFinite(meta.providerLatencyMs) ? meta.providerLatencyMs : null,
    usage: safeUsage(meta.usage),
    finishReason: meta.finishReason || null,
    diversityRepairApplied: Boolean(meta.diversityRepairApplied),
    repairedSlotInstanceIds: Array.isArray(meta.repairedSlotInstanceIds)
      ? meta.repairedSlotInstanceIds.map(String).slice(0, 6)
      : []
  };
}

function outputHash(items) {
  return crypto.createHash("sha256").update(JSON.stringify(items.map((item) => item.inputFingerprint))).digest("hex");
}

function sanitizedErrorDetails(details) {
  if (!details || typeof details !== "object") return undefined;
  const safe = {};
  if (Number.isInteger(details.expected)) safe.expected = details.expected;
  if (Number.isInteger(details.received)) safe.received = details.received;
  if (typeof details.slotId === "string") safe.slotId = details.slotId.slice(0, 80);
  return Object.keys(safe).length ? safe : undefined;
}

function readyPlanningRun({ meta, items, startedAt, completedAt }) {
  return {
    id: createId("prompt_run"),
    status: "ready",
    startedAt,
    completedAt,
    ...sanitizeAgentMeta(meta),
    candidateCount: items.length,
    outputHash: outputHash(items),
    validationErrors: []
  };
}

function failedPlanningRun({ error, stage = "planning", startedAt, completedAt }) {
  const statusByStage = { schema: "schema_invalid", compile: "compile_failed", quality: "quality_failed" };
  const config = getPromptRoleConfig("creative_planner");
  return {
    id: createId("prompt_run"),
    status: statusByStage[stage] || "failed",
    startedAt,
    completedAt,
    provider: String(error?.provider || config.provider || "unknown"),
    requestedModel: String(error?.model || config.model || (config.provider === "mock" ? "mock" : "unknown")),
    resolvedModel: null,
    providerLatencyMs: null,
    usage: safeUsage(null),
    finishReason: null,
    candidateCount: 0,
    outputHash: null,
    validationErrors: [{
      code: error?.code || error?.failureCategory || "PLANNING_FAILED",
      message: String(error?.message || "Planning failed").slice(0, 300),
      details: sanitizedErrorDetails(error?.details)
    }]
  };
}

module.exports = { failedPlanningRun, readyPlanningRun, sanitizeAgentMeta };
