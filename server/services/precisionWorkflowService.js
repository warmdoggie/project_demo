const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

const ITEM_STATES = new Set([
  "draft", "awaiting_assets", "ready", "ai_processing", "designer_review",
  "manual_in_progress", "awaiting_review", "revision_needed", "adopted",
  "rejected", "failed"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function nonNegativeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function normalizeItemInput(input = {}) {
  const normalized = {
    title: text(input.title),
    imageType: text(input.imageType),
    outputSize: text(input.outputSize),
    productionGoal: text(input.productionGoal),
    operationType: text(input.operationType) || "manual",
    assignedTo: text(input.assignedTo),
    estimatedMinutes: nonNegativeNumber(input.estimatedMinutes)
  };

  const missing = ["title", "imageType", "outputSize", "productionGoal"]
    .filter((key) => !normalized[key]);
  if (missing.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Precision item is incomplete", { missing });
  }
  return normalized;
}

async function precisionTask(db, taskId) {
  const task = db.tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  if (task.workflowType !== "precision") {
    throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", "Task is not a precision workflow");
  }
  return task;
}

async function createPrecisionItem(taskId, input = {}, actorId = "local-user") {
  const normalized = normalizeItemInput(input);
  const now = new Date().toISOString();
  let created;
  await updateDatabase(async (db) => {
    await precisionTask(db, taskId);
    created = {
      id: createId("precision_item"),
      taskId,
      ...normalized,
      status: "awaiting_assets",
      createdBy: text(actorId) || "local-user",
      createdAt: now,
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      tasks: db.tasks.map((task) => task.id === taskId ? { ...task, updatedAt: now } : task),
      precisionItems: [created, ...db.precisionItems]
    }, {
      actorId: created.createdBy,
      action: "precision_item.created",
      entityType: "precisionItem",
      entityId: created.id,
      metadata: { taskId, imageType: created.imageType },
      createdAt: now
    });
  });
  return created;
}

async function updatePrecisionItem(itemId, patch = {}, actorId = "local-user") {
  const now = new Date().toISOString();
  let updated;
  await updateDatabase((db) => {
    const current = db.precisionItems.find((candidate) => candidate.id === itemId);
    if (!current) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
    const status = text(patch.status) || current.status;
    if (!ITEM_STATES.has(status)) {
      throw createHttpError(400, "VALIDATION_ERROR", "Precision item status is not supported");
    }
    updated = {
      ...current,
      assignedTo: patch.assignedTo === undefined ? current.assignedTo : text(patch.assignedTo),
      estimatedMinutes: patch.estimatedMinutes === undefined
        ? current.estimatedMinutes
        : nonNegativeNumber(patch.estimatedMinutes),
      status,
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      precisionItems: db.precisionItems.map((candidate) => candidate.id === itemId ? updated : candidate)
    }, {
      actorId: text(actorId) || "local-user",
      action: "precision_item.updated",
      entityType: "precisionItem",
      entityId: itemId,
      metadata: { taskId: current.taskId, status },
      createdAt: now
    });
  });
  return updated;
}

async function getPrecisionWorkspace(taskId) {
  const db = await readDatabase();
  const task = await precisionTask(db, taskId);
  const versions = db.generatedVersions.filter((version) => version.taskId === taskId);
  const versionIds = new Set(versions.map((version) => version.id));
  return {
    task,
    items: db.precisionItems.filter((item) => item.taskId === taskId),
    assets: db.assets.filter((asset) => asset.taskId === taskId),
    versions,
    operations: db.precisionOperations.filter((operation) => operation.taskId === taskId),
    reviews: db.reviewRecords.filter((review) => versionIds.has(review.versionId)),
    feedback: db.performanceFeedback.filter((entry) => entry.taskId === taskId)
  };
}

function nextItemVersionNumber(db, itemId) {
  return Math.max(0, ...db.generatedVersions
    .filter((version) => version.precisionItemId === itemId)
    .map((version) => Number(version.versionNumber) || 0)) + 1;
}

async function registerVersion(itemId, input, actorId, options) {
  const now = new Date().toISOString();
  let created;
  await updateDatabase((db) => {
    const item = db.precisionItems.find((candidate) => candidate.id === itemId);
    if (!item) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
    const asset = db.assets.find((candidate) => candidate.id === text(input.assetId) && candidate.taskId === item.taskId);
    if (!asset || asset.type !== options.assetType || asset.metadata?.precisionItemId !== itemId) {
      throw createHttpError(400, "VALIDATION_ERROR", `${options.assetType} asset is required`);
    }
    const parentVersionId = text(input.parentVersionId);
    if (options.parentRequired && !parentVersionId) {
      throw createHttpError(400, "VALIDATION_ERROR", "parentVersionId is required");
    }
    const parent = parentVersionId
      ? db.generatedVersions.find((version) => version.id === parentVersionId && version.precisionItemId === itemId)
      : null;
    if (parentVersionId && !parent) {
      throw createHttpError(400, "VALIDATION_ERROR", "Parent version must belong to the precision item");
    }
    created = {
      id: createId("version"),
      taskId: item.taskId,
      precisionItemId: item.id,
      parentVersionId: parent?.id,
      versionNumber: nextItemVersionNumber(db, itemId),
      candidateIndex: 1,
      imageType: item.imageType,
      assetId: asset.id,
      sourceType: options.sourceType,
      status: "generated",
      isSelected: false,
      isSaved: true,
      verificationStatus: options.verificationStatus,
      title: text(input.title) || `${item.title} V${nextItemVersionNumber(db, itemId)}`,
      createdBy: text(actorId) || "local-user",
      createdAt: now
    };
    return appendAuditLog({
      ...db,
      precisionItems: db.precisionItems.map((candidate) => candidate.id === itemId
        ? { ...candidate, status: options.itemStatus, updatedAt: now }
        : candidate),
      generatedVersions: [created, ...db.generatedVersions]
    }, {
      actorId: created.createdBy,
      action: options.auditAction,
      entityType: "generatedVersion",
      entityId: created.id,
      metadata: { taskId: item.taskId, precisionItemId: itemId, parentVersionId: parent?.id },
      createdAt: now
    });
  });
  return created;
}

function registerSourceVersion(itemId, input = {}, actorId = "local-user") {
  return registerVersion(itemId, input, actorId, {
    assetType: "source_image",
    sourceType: "external",
    verificationStatus: "manual_review_required",
    itemStatus: "ready",
    parentRequired: false,
    auditAction: "precision.source_version_created"
  });
}

function registerManualVersion(itemId, input = {}, actorId = "local-user") {
  return registerVersion(itemId, input, actorId, {
    assetType: "manual_delivery",
    sourceType: "manual",
    verificationStatus: "manual_review_required",
    itemStatus: "awaiting_review",
    parentRequired: true,
    auditAction: "precision.manual_version_created"
  });
}

module.exports = {
  ITEM_STATES,
  createPrecisionItem,
  getPrecisionWorkspace,
  registerManualVersion,
  registerSourceVersion,
  updatePrecisionItem
};
