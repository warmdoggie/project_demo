const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { REQUIRED_CHECK_KEYS, verifyProductFidelity } = require("../providers/fidelityProvider");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { patchSlot, summarizeSlots } = require("./generationState");
const {
  normalizeActor,
  ownershipInconsistent,
  requireOwnerRead,
  requireOwnerWrite
} = require("./workspaceAccessService");

const VALID_STATES = new Set(["match", "mismatch", "unknown"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeChecks(value) {
  const input = Array.isArray(value) ? value : [];
  return REQUIRED_CHECK_KEYS.map((key) => {
    const check = input.find((candidate) => candidate?.key === key) || {};
    return {
      key,
      required: true,
      state: VALID_STATES.has(check.state) ? check.state : "unknown",
      score: Math.max(0, Math.min(1, Number(check.score) || 0)),
      reason: text(check.reason) || (check.state ? "" : "Provider omitted this required check")
    };
  });
}

function resolveStatus(checks, threshold = Number(process.env.FIDELITY_SCORE_THRESHOLD || 0.85)) {
  if (checks.some((check) => check.required && check.state === "mismatch")) return "failed";
  if (checks.some((check) => check.required && check.state === "unknown")) return "manual_review_required";
  if (scoreChecks(checks) < threshold) return "manual_review_required";
  return "passed";
}

function scoreChecks(checks) {
  if (!checks.length) return 0;
  return Number((checks.reduce((sum, check) => sum + check.score, 0) / checks.length).toFixed(3));
}

async function verifyGeneratedVersion(versionId, actorId = "system") {
  const db = await readDatabase();
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  if (!version) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === version.promptOptimizationItemId);
  if (!item) throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Prompt optimization item was not found");
  const generatedAsset = db.assets.find((asset) => asset.id === version.assetId);
  const standardAssets = item.standardAssetIds.map((id) => db.assets.find((asset) => asset.id === id)).filter(Boolean);
  let providerResult;
  const verificationStartedAt = Date.now();
  try {
    providerResult = await verifyProductFidelity({
      generatedAsset,
      standardAssets,
      lockedFacts: item.lockedFacts,
      englishAdCopy: item.englishAdCopy
    });
  } catch (error) {
    providerResult = {
      provider: String(process.env.FIDELITY_PROVIDER || "mock"),
      checks: REQUIRED_CHECK_KEYS.map((key) => ({
        key, required: true, state: "unknown", score: 0,
        reason: `Verification unavailable: ${error.code || error.message}`
      }))
    };
  }
  providerResult.elapsedMs = Number(providerResult.elapsedMs) || Date.now() - verificationStartedAt;
  const checks = normalizeChecks(providerResult.checks);
  const now = new Date().toISOString();
  const report = {
    id: createId("verification"),
    versionId,
    promptOptimizationItemId: item.id,
    status: resolveStatus(checks),
    score: scoreChecks(checks),
    checks,
    provider: providerResult.provider,
    model: providerResult.model,
    executionId: providerResult.executionId || null,
    elapsedMs: providerResult.elapsedMs,
    createdAt: now,
    updatedAt: now
  };
  let updatedVersion;
  await updateDatabase((current) => {
    updatedVersion = {
      ...current.generatedVersions.find((candidate) => candidate.id === versionId),
      verificationStatus: report.status,
      verificationScore: report.score,
      verificationReportId: report.id
    };
    return appendAuditLog({
      ...current,
      generatedVersions: current.generatedVersions.map((candidate) => candidate.id === versionId ? updatedVersion : candidate),
      verificationReports: [report, ...current.verificationReports.filter((candidate) => candidate.versionId !== versionId)]
    }, {
      actorId,
      action: "verification.completed",
      entityType: "generatedVersion",
      entityId: versionId,
      metadata: { status: report.status, score: report.score, provider: report.provider },
      createdAt: now
    });
  });
  return { report, version: updatedVersion };
}

function buildVerificationReport(db, version) {
  const report = db.verificationReports.find((candidate) => candidate.versionId === version?.id);
  if (!report) throw createHttpError(404, "NOT_FOUND", "Verification report was not found");
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === version?.promptOptimizationItemId);
  const summarizeAsset = (asset) => asset ? ({
    id: asset.id,
    url: asset.url,
    thumbnailUrl: asset.thumbnailUrl || asset.url,
    mimeType: asset.mimeType
  }) : null;
  return {
    ...report,
    standardAssets: (item?.standardAssetIds || [])
      .map((id) => summarizeAsset(db.assets.find((asset) => asset.id === id)))
      .filter(Boolean),
    generatedAsset: summarizeAsset(db.assets.find((asset) => asset.id === version?.assetId))
  };
}

async function getVerificationReport(versionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  if (!version) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  const task = db.tasks.find((candidate) => candidate.id === version.taskId);
  if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
  requireOwnerRead(actor, task.ownerUserId);
  return buildVerificationReport(db, version);
}

async function manualApproveVerification(versionId, reason, actorInput) {
  const actor = normalizeActor(actorInput);
  const current = await readDatabase();
  const currentVersion = current.generatedVersions.find((candidate) => candidate.id === versionId);
  if (!currentVersion) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  const task = current.tasks.find((candidate) => candidate.id === currentVersion.taskId);
  if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
  requireOwnerWrite(actor, task.ownerUserId);
  const normalizedReason = text(reason);
  if (!normalizedReason) throw createHttpError(400, "VALIDATION_ERROR", "Manual approval reason is required");
  let updated;
  await updateDatabase((db) => {
    const report = db.verificationReports.find((candidate) => candidate.versionId === versionId);
    if (!report) throw createHttpError(404, "NOT_FOUND", "Verification report was not found");
    if (report.status !== "manual_review_required" || report.checks.some((check) => check.required && check.state === "mismatch")) {
      throw createHttpError(409, "FIDELITY_MISMATCH_REQUIRES_REGENERATION", "明确的产品不一致不能通过普通人工确认，必须重新生成");
    }
    const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
    const now = new Date().toISOString();
    updated = {
      ...report,
      automaticStatus: report.automaticStatus || report.status,
      status: "passed",
      manualApproval: { reason: normalizedReason, actorId: actor.id, createdAt: now },
      updatedAt: now
    };
    const generationJobs = db.generationJobs.map((job) => {
      if (job.id !== version?.jobId) return job;
      const slot = job.slots.find((candidate) => candidate.versionId === versionId);
      if (!slot || slot.status !== "manual_review_required") return job;
      const slots = patchSlot(job.slots, slot.id, {
        status: "succeeded",
        verificationStatus: "passed",
        errorMessage: undefined,
        completedAt: now
      });
      return { ...job, slots, ...summarizeSlots(slots) };
    });
    const approvedJob = generationJobs.find((job) => job.id === version?.jobId);
    return appendAuditLog({
      ...db,
      verificationReports: db.verificationReports.map((candidate) => candidate.versionId === versionId ? updated : candidate),
      generatedVersions: db.generatedVersions.map((version) => version.id === versionId ? {
        ...version, verificationStatus: "passed", verificationScore: updated.score
      } : version),
      generationJobs,
      tasks: db.tasks.map((task) => task.id === version?.taskId && approvedJob?.status === "succeeded"
        ? { ...task, status: "generated", updatedAt: now }
        : task)
    }, {
      actorId: actor.id,
      action: "verification.manually_approved",
      entityType: "generatedVersion",
      entityId: versionId,
      metadata: { reason: normalizedReason, automaticStatus: updated.automaticStatus },
      createdAt: now
    });
  });
  const db = await readDatabase();
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  return buildVerificationReport(db, version);
}

module.exports = {
  getVerificationReport,
  manualApproveVerification,
  normalizeChecks,
  resolveStatus,
  verifyGeneratedVersion
};
