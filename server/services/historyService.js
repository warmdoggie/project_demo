const { readDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");
const { filterTasksForRead, normalizeActor, ownerSummary } = require("./workspaceAccessService");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf
} = require("./generationAdoptionMetricsDomain");

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLimit(value) {
  const limit = Number(value) || 50;
  return Math.min(Math.max(limit, 1), 100);
}

function isSavedHistoryVersion(version) {
  return version.status !== "deleted"
    && version.isSaved !== false
    && version.sourceType !== "external";
}

function buildHistoryItem(version, db, actor, generatedAssetIds) {
  const task = db.tasks.find((item) => item.id === version.taskId);
  const asset = db.assets.find((item) => item.id === version.assetId);
  const job = db.generationJobs.find((item) => item.id === version.jobId);
  const adoptionEligible = isCountableGeneratedVersion(version, generatedAssetIds);

  const item = {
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
    hasEverBeenAdopted: selectionCountOf(version) > 0,
    adoptionEligible,
    adoptionBlockedReason: adoptionEligible ? "" : "仅真实生成图片可采纳",
    prompt: version.promptSnapshot?.userPrompt || job?.prompt?.userPrompt || task?.brief?.promptText || "",
    url: asset?.url || "",
    thumbnailUrl: asset?.thumbnailUrl || asset?.url || "",
    storageType: asset?.storageType || "",
    fileName: asset?.fileName || "",
    mimeType: asset?.mimeType || "application/octet-stream",
    createdAt: version.createdAt,
    ownerUserId: task?.ownerUserId || null
  };
  const owner = ownerSummary(db, task?.ownerUserId, actor);
  return owner === undefined ? item : { ...item, owner };
}

async function getSavedHistoryItem(versionId, actorInput) {
  const normalizedId = normalizeString(versionId);
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const version = db.generatedVersions.find((item) => item.id === normalizedId);

  if (!version || !isSavedHistoryVersion(version)) {
    throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
  }

  const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
  if (!readableTaskIds.has(version.taskId)) {
    throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
  }

  const asset = db.assets.find((entry) => entry.id === version.assetId);
  const item = buildHistoryItem(version, db, actor, generatedAssetIdsOf(db.assets));
  if (!item.assetId || !item.url) {
    throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
  }

  return {
    ...item,
    objectKey: normalizeString(asset?.objectKey)
  };
}

async function listHistory(filters = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const workflowType = normalizeString(filters.workflowType);
  const status = normalizeString(filters.status);
  const taskId = normalizeString(filters.taskId);
  const limit = normalizeLimit(filters.limit);
  const generatedAssetIds = generatedAssetIdsOf(db.assets);

  const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
  return db.generatedVersions
    .filter((version) => readableTaskIds.has(version.taskId))
    .filter(isSavedHistoryVersion)
    .map((version) => buildHistoryItem(version, db, actor, generatedAssetIds))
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
