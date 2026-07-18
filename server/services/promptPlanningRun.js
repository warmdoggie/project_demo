const crypto = require("crypto");
const { createId } = require("../utils/ids");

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
    finishReason: meta.finishReason || null
  };
}

function outputHash(items) {
  return crypto.createHash("sha256").update(JSON.stringify(items.map((item) => item.inputFingerprint))).digest("hex");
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
  return {
    id: createId("prompt_run"),
    status: statusByStage[stage] || "failed",
    startedAt,
    completedAt,
    provider: String(process.env.PROMPT_AGENT_PROVIDER || "mock"),
    requestedModel: String(process.env.PROMPT_AGENT_MODEL || (process.env.PROMPT_AGENT_PROVIDER === "mock" ? "mock" : "unknown")),
    resolvedModel: null,
    providerLatencyMs: null,
    usage: safeUsage(null),
    finishReason: null,
    candidateCount: 0,
    outputHash: null,
    validationErrors: [{ code: error?.code || error?.failureCategory || "PLANNING_FAILED", message: String(error?.message || "Planning failed").slice(0, 300) }]
  };
}

module.exports = { failedPlanningRun, readyPlanningRun, sanitizeAgentMeta };
