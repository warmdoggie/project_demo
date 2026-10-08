const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");
const { appendAuditLog } = require("./auditService");
const { filterTasksForRead, normalizeActor, ownerSummary } = require("./workspaceAccessService");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf,
  downloadCountOf
} = require("./generationAdoptionMetricsDomain");

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLimit(value) {
  const limit = Number(value) || 50;
  return Math.min(Math.max(limit, 1), 100);
}

function normalizePage(value) {
  const page = Number(value);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function normalizeAdoption(value) {
  return value === "adopted" || value === "unadopted" ? value : "all";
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
    deletionBatchId: version.deletionBatchId,
    deletionBatchVersionIds: version.deletionBatchVersionIds,
    isSelected: Boolean(version.isSelected),
    hasEverBeenAdopted: selectionCountOf(version) > 0,
    downloadCount: downloadCountOf(version),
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

async function recordDownload(versionIdInput, actorInput) {
  const versionId = normalizeString(versionIdInput);
  const actor = normalizeActor(actorInput);
  let downloadCount = 0;

  await updateDatabase((db) => {
    const version = db.generatedVersions.find((item) => item.id === versionId);
    const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
    if (!version || !isSavedHistoryVersion(version) || !readableTaskIds.has(version.taskId)) {
      throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
    }

    downloadCount = downloadCountOf(version) + 1;
    const nextVersions = db.generatedVersions.map((item) => (
      item.id === versionId ? { ...item, downloadCount } : item
    ));
    return appendAuditLog({ ...db, generatedVersions: nextVersions }, {
      actorId: actor.id,
      action: "generation_version.downloaded",
      entityType: "generatedVersion",
      entityId: versionId,
      metadata: { taskId: version.taskId, versionId }
    });
  });

  return { downloadCount };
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

async function filteredHistory(filters = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const workflowType = normalizeString(filters.workflowType);
  const status = normalizeString(filters.status);
  const taskId = normalizeString(filters.taskId);
  const adoption = normalizeAdoption(filters.adoption);
  const generatedAssetIds = generatedAssetIdsOf(db.assets);

  const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
  return db.generatedVersions
    .filter((version) => readableTaskIds.has(version.taskId))
    .filter(isSavedHistoryVersion)
    .map((version) => buildHistoryItem(version, db, actor, generatedAssetIds))
    .filter((item) => !workflowType || item.workflowType === workflowType)
    .filter((item) => !status || item.status === status)
    .filter((item) => !taskId || item.taskId === taskId)
    .filter((item) => adoption === "all" || (
      item.adoptionEligible === true
      && (adoption === "adopted" ? item.hasEverBeenAdopted : !item.hasEverBeenAdopted)
    ))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function listHistoryPage(filters = {}, actorInput) {
  const items = await filteredHistory(filters, actorInput);
  const pageSize = normalizeLimit(filters.pageSize ?? filters.limit);
  const totalItems = items.length;
  const totalPages = totalItems ? Math.ceil(totalItems / pageSize) : 0;
  const page = totalPages ? Math.min(normalizePage(filters.page), totalPages) : 1;
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    pagination: { page, pageSize, totalItems, totalPages }
  };
}

async function listHistory(filters = {}, actorInput) {
  const result = await listHistoryPage({
    ...filters,
    page: 1,
    pageSize: filters.limit
  }, actorInput);
  return result.items;
}

module.exports = {
  getSavedHistoryItem,
  listHistory,
  listHistoryPage,
  recordDownload
};
