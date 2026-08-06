const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { PRECISION_REQUIRED_CHECK_KEYS, verifyPrecisionFidelity } = require("../providers/fidelityProvider");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const {
  normalizeActor,
  ownershipInconsistent,
  requireOwnerRead
} = require("./workspaceAccessService");

const STATES = new Set(["match", "mismatch", "unknown"]);

function normalizeChecks(value) {
  const input = Array.isArray(value) ? value : [];
  return PRECISION_REQUIRED_CHECK_KEYS.map((key) => {
    const check = input.find((candidate) => candidate?.key === key) || {};
    return {
      key,
      required: true,
      state: STATES.has(check.state) ? check.state : "unknown",
      score: Math.max(0, Math.min(1, Number(check.score) || 0)),
      reason: String(check.reason || "Provider omitted this required check").trim()
    };
  });
}

function score(checks) {
  return Number((checks.reduce((sum, check) => sum + check.score, 0) / checks.length).toFixed(3));
}

function status(checks) {
  if (checks.some((check) => check.state === "mismatch")) return "failed";
  if (checks.some((check) => check.state === "unknown")) return "manual_review_required";
  return score(checks) >= Number(process.env.FIDELITY_SCORE_THRESHOLD || 0.85)
    ? "passed"
    : "manual_review_required";
}

async function context(versionId) {
  const db = await readDatabase();
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  if (!version) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  const operation = db.precisionOperations.find((candidate) => candidate.id === version.precisionOperationId);
  if (!operation) throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Precision operation was not found");
  const asset = (id) => db.assets.find((candidate) => candidate.id === id);
  return {
    db,
    version,
    operation,
    generatedAsset: asset(version.assetId),
    sourceAsset: asset(operation.sourceImageId),
    replacementAssets: operation.replacementReferenceIds.map(asset).filter(Boolean),
    productStandardAssets: db.assets.filter((candidate) => candidate.taskId === version.taskId && candidate.type === "product_standard")
  };
}

async function verifyPrecisionVersion(versionId, actorId = "system") {
  const current = await context(versionId);
  let result;
  try {
    result = await verifyPrecisionFidelity({
      generatedAsset: current.generatedAsset,
      sourceAsset: current.sourceAsset,
      replacementAssets: current.replacementAssets,
      productStandardAssets: current.productStandardAssets,
      editRegion: current.operation.editRegion,
      lockedElements: current.operation.lockedElements,
      allowedChanges: current.operation.allowedChanges
    });
  } catch (error) {
    result = { provider: process.env.PRECISION_FIDELITY_PROVIDER || "mock", checks: [] };
  }
  const checks = normalizeChecks(result.checks);
  const now = new Date().toISOString();
  const report = {
    id: createId("verification"),
    versionId,
    precisionOperationId: current.operation.id,
    status: status(checks),
    score: score(checks),
    checks,
    provider: result.provider,
    model: result.model,
    createdAt: now,
    updatedAt: now
  };
  let updatedVersion;
  await updateDatabase((db) => {
    updatedVersion = {
      ...db.generatedVersions.find((candidate) => candidate.id === versionId),
      verificationStatus: report.status,
      verificationScore: report.score,
      verificationReportId: report.id
    };
    return appendAuditLog({
      ...db,
      generatedVersions: db.generatedVersions.map((candidate) => candidate.id === versionId ? updatedVersion : candidate),
      verificationReports: [report, ...db.verificationReports.filter((candidate) => candidate.versionId !== versionId)]
    }, {
      actorId,
      action: "precision_verification.completed",
      entityType: "generatedVersion",
      entityId: versionId,
      metadata: { status: report.status, score: report.score, provider: report.provider },
      createdAt: now
    });
  });
  return { report, version: updatedVersion };
}

async function getPrecisionVerificationReport(versionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const current = await context(versionId);
  const task = current.db.tasks.find((candidate) => candidate.id === current.version.taskId);
  if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
  requireOwnerRead(actor, task.ownerUserId);
  const report = current.db.verificationReports.find((candidate) => candidate.versionId === versionId);
  if (!report) throw createHttpError(404, "NOT_FOUND", "Verification report was not found");
  const summarize = (asset) => asset ? ({ id: asset.id, url: asset.url, thumbnailUrl: asset.thumbnailUrl || asset.url, mimeType: asset.mimeType }) : null;
  return {
    ...report,
    editRegion: current.operation.editRegion,
    sourceAsset: summarize(current.sourceAsset),
    replacementAssets: current.replacementAssets.map(summarize),
    productStandardAssets: current.productStandardAssets.map(summarize),
    generatedAsset: summarize(current.generatedAsset)
  };
}

module.exports = { getPrecisionVerificationReport, normalizeChecks, verifyPrecisionVersion };
