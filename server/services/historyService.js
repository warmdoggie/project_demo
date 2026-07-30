const { readDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLimit(value) {
  const limit = Number(value) || 50;
  return Math.min(Math.max(limit, 1), 100);
}

function buildHistoryItem(version, db) {
  const task = db.tasks.find((item) => item.id === version.taskId);
  const asset = db.assets.find((item) => item.id === version.assetId);
  const job = db.generationJobs.find((item) => item.id === version.jobId);

  return {
    versionId: version.id,
    taskId: version.taskId,
    jobId: version.jobId,
    assetId: version.assetId,
    parentVersionId: version.parentVersionId,
    title: version.title || task?.title || "Untitled result",
    productName: task?.productName || "",
    sku: task?.sku || "",
    platform: task?.platform || "",
    workflowType: task?.workflowType || version.workflowType || "",
    imageType: version.imageType,
    versionNumber: version.versionNumber || 1,
    candidateIndex: version.candidateIndex || 1,
    status: version.status,
    isSelected: Boolean(version.isSelected),
    prompt: version.promptSnapshot?.userPrompt || job?.prompt?.userPrompt || task?.brief?.promptText || "",
    url: asset?.url || "",
    thumbnailUrl: asset?.thumbnailUrl || asset?.url || "",
    storageType: asset?.storageType || "",
    fileName: asset?.fileName || "",
    mimeType: asset?.mimeType || "application/octet-stream",
    createdAt: version.createdAt
  };
}

async function getSavedHistoryItem(versionId) {
  const normalizedId = normalizeString(versionId);
  const db = await readDatabase();
  const version = db.generatedVersions.find((item) => item.id === normalizedId);

  if (!version || version.status === "deleted" || version.isSaved === false) {
    throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
  }

  const item = buildHistoryItem(version, db);
  if (!item.assetId || !item.url) {
    throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
  }

  return item;
}

async function listHistory(filters = {}) {
  const db = await readDatabase();
  const workflowType = normalizeString(filters.workflowType);
  const status = normalizeString(filters.status);
  const taskId = normalizeString(filters.taskId);
  const limit = normalizeLimit(filters.limit);

  return db.generatedVersions
    .filter((version) => version.status !== "deleted")
    .filter((version) => version.isSaved !== false)
    .map((version) => buildHistoryItem(version, db))
    .filter((item) => !workflowType || item.workflowType === workflowType)
    .filter((item) => !status || item.status === status)
    .filter((item) => !taskId || item.taskId === taskId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

module.exports = {
  getSavedHistoryItem,
  listHistory
};
