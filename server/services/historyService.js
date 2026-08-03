const { readDatabase } = require("../repositories/storageRepository");
const { filterTasksForRead, normalizeActor, ownerSummary } = require("./workspaceAccessService");

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLimit(value) {
  const limit = Number(value) || 50;
  return Math.min(Math.max(limit, 1), 100);
}

function buildHistoryItem(version, db, actor) {
  const task = db.tasks.find((item) => item.id === version.taskId);
  const asset = db.assets.find((item) => item.id === version.assetId);
  const job = db.generationJobs.find((item) => item.id === version.jobId);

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
    prompt: version.promptSnapshot?.userPrompt || job?.prompt?.userPrompt || task?.brief?.promptText || "",
    url: asset?.url || "",
    thumbnailUrl: asset?.thumbnailUrl || asset?.url || "",
    storageType: asset?.storageType || "",
    createdAt: version.createdAt,
    ownerUserId: task?.ownerUserId || null
  };
  const owner = ownerSummary(db, task?.ownerUserId, actor);
  return owner === undefined ? item : { ...item, owner };
}

async function listHistory(filters = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const workflowType = normalizeString(filters.workflowType);
  const status = normalizeString(filters.status);
  const taskId = normalizeString(filters.taskId);
  const limit = normalizeLimit(filters.limit);

  const readableTaskIds = new Set(filterTasksForRead(db.tasks, actor).map((task) => task.id));
  return db.generatedVersions
    .filter((version) => readableTaskIds.has(version.taskId))
    .filter((version) => version.status !== "deleted")
    .filter((version) => version.isSaved !== false)
    .map((version) => buildHistoryItem(version, db, actor))
    .filter((item) => !workflowType || item.workflowType === workflowType)
    .filter((item) => !status || item.status === status)
    .filter((item) => !taskId || item.taskId === taskId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

module.exports = {
  listHistory
};
