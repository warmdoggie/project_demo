const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { findTaskForAccess, normalizeActor } = require("./workspaceAccessService");
const generationProvider = require("../providers/generationProvider");
const generationService = require("./generationService");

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

function strings(value) {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

function editRegion(value) {
  if (!value || typeof value !== "object") return undefined;
  const result = { x: Number(value.x), y: Number(value.y), width: Number(value.width), height: Number(value.height) };
  if (Object.values(result).some((number) => !Number.isFinite(number) || number < 0 || number > 1)
    || result.width <= 0 || result.height <= 0
    || result.x + result.width > 1 || result.y + result.height > 1) {
    throw createHttpError(400, "VALIDATION_ERROR", "editRegion must stay within the normalized image bounds");
  }
  return result;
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

async function precisionTask(db, taskId, actor, mode = "write") {
  const task = findTaskForAccess(db, taskId, actor, mode);
  if (task.workflowType !== "precision") {
    throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", "Task is not a precision workflow");
  }
  return task;
}

async function createPrecisionItem(taskId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const now = new Date().toISOString();
  let created;
  await updateDatabase(async (db) => {
    await precisionTask(db, taskId, actor, "write");
    const normalized = normalizeItemInput(input);
    created = {
      id: createId("precision_item"),
      taskId,
      ...normalized,
      status: "awaiting_assets",
      createdBy: actor.id,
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

async function updatePrecisionItem(itemId, patch = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const now = new Date().toISOString();
  let updated;
  await updateDatabase((db) => {
    const current = db.precisionItems.find((candidate) => candidate.id === itemId);
    if (!current) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
    findTaskForAccess(db, current.taskId, actor, "write");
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
      actorId: actor.id,
      action: "precision_item.updated",
      entityType: "precisionItem",
      entityId: itemId,
      metadata: { taskId: current.taskId, status },
      createdAt: now
    });
  });
  return updated;
}

async function getPrecisionWorkspace(taskId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const task = findTaskForAccess(db, taskId, actor, "read");
  if (task.workflowType !== "precision") {
    throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", "Task is not a precision workflow");
  }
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

async function registerVersion(itemId, input, actorInput, options) {
  const actor = normalizeActor(actorInput);
  const now = new Date().toISOString();
  let created;
  await updateDatabase((db) => {
    const item = db.precisionItems.find((candidate) => candidate.id === itemId);
    if (!item) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
    findTaskForAccess(db, item.taskId, actor, "write");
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
      isSaved: options.isSaved !== false,
      verificationStatus: options.verificationStatus,
      title: text(input.title) || `${item.title} V${nextItemVersionNumber(db, itemId)}`,
      createdBy: actor.id,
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

function registerSourceVersion(itemId, input = {}, actorInput) {
  return registerVersion(itemId, input, actorInput, {
    assetType: "source_image",
    sourceType: "external",
    isSaved: false,
    verificationStatus: "manual_review_required",
    itemStatus: "ready",
    parentRequired: false,
    auditAction: "precision.source_version_created"
  });
}

function registerManualVersion(itemId, input = {}, actorInput) {
  return registerVersion(itemId, input, actorInput, {
    assetType: "manual_delivery",
    sourceType: "manual",
    verificationStatus: "manual_review_required",
    itemStatus: "awaiting_review",
    parentRequired: true,
    auditAction: "precision.manual_version_created"
  });
}

async function recordPerformanceFeedback(itemId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const now = new Date().toISOString();
  let feedback;
  let branch = null;
  await updateDatabase((db) => {
    const item = db.precisionItems.find((candidate) => candidate.id === itemId);
    if (!item) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
    findTaskForAccess(db, item.taskId, actor, "write");
    const version = db.generatedVersions.find((candidate) => candidate.id === text(input.versionId) && candidate.precisionItemId === itemId);
    if (!version) throw createHttpError(400, "VALIDATION_ERROR", "Feedback version must belong to the precision item");
    const action = text(input.action) || "keep";
    feedback = {
      id: createId("performance_feedback"),
      taskId: item.taskId,
      precisionItemId: item.id,
      versionId: version.id,
      clickRate: nonNegativeNumber(input.clickRate),
      conversionRate: nonNegativeNumber(input.conversionRate),
      inquiryResult: text(input.inquiryResult),
      conclusion: text(input.conclusion),
      action,
      createdBy: actor.id,
      createdAt: now
    };
    if (action === "change_expression") {
      branch = {
        ...item,
        id: createId("precision_item"),
        title: `${item.title} · 更换表达`,
        sourceItemId: item.id,
        sourceVersionId: version.id,
        status: "ready",
        adoptedVersionId: undefined,
        createdBy: feedback.createdBy,
        createdAt: now,
        updatedAt: now
      };
    }
    return appendAuditLog({
      ...db,
      precisionItems: branch ? [branch, ...db.precisionItems] : db.precisionItems,
      performanceFeedback: [feedback, ...db.performanceFeedback]
    }, {
      actorId: feedback.createdBy,
      action: branch ? "precision.expression_branch_created" : "precision.performance_feedback_recorded",
      entityType: "performanceFeedback",
      entityId: feedback.id,
      metadata: { taskId: item.taskId, precisionItemId: item.id, branchId: branch?.id },
      createdAt: now
    });
  });
  return { feedback, branch };
}

async function createExactEditOperation(itemId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const item = db.precisionItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Precision item was not found");
  findTaskForAccess(db, item.taskId, actor, "write");
  const instruction = text(input.instruction);
  const sourceImageId = text(input.sourceImageId);
  const replacementReferenceIds = strings(input.replacementReferenceIds);
  const referenceIds = strings(input.referenceIds);
  const lockedElements = strings(input.lockedElements);
  const allowedChanges = strings(input.allowedChanges);
  const normalizedRegion = editRegion(input.editRegion);
  if (!instruction || !sourceImageId || !lockedElements.length || !allowedChanges.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Exact edit requires source, instruction, locked elements, and allowed changes");
  }
  const source = db.assets.find((asset) => asset.id === sourceImageId && asset.taskId === item.taskId);
  if (!source || !["source_image", "generated_output", "manual_delivery"].includes(source.type)) {
    throw createHttpError(400, "VALIDATION_ERROR", "A task-owned source image is required");
  }
  const referenceAssetIds = [...replacementReferenceIds, ...referenceIds];
  if (referenceAssetIds.some((id) => !db.assets.some((asset) => asset.id === id && asset.taskId === item.taskId))) {
    throw createHttpError(400, "VALIDATION_ERROR", "Every reference must belong to the task");
  }
  const assetRoles = { sourceImageId, replacementReferenceIds, referenceIds };
  const operationMode = text(input.editMode) === "guided_edit" ? "guided_edit" : "exact_edit";
  const modelConfig = operationMode === "exact_edit"
    ? { provider: "apimart", model: text(process.env.APIMART_IMAGE_MODEL) }
    : { ...(input.modelConfig || {}), provider: "apimart" };
  if (operationMode === "exact_edit") {
    generationProvider.assertSupports({
      operationMode, modelConfig, assetRoles, editRegion: normalizedRegion
    });
  }
  const now = new Date().toISOString();
  const operation = {
    id: createId("precision_operation"),
    precisionItemId: item.id,
    taskId: item.taskId,
    type: operationMode,
    status: "queued",
    sourceImageId,
    replacementReferenceIds,
    referenceIds,
    instruction,
    editRegion: normalizedRegion,
    lockedElements,
    allowedChanges,
    createdBy: actor.id,
    createdAt: now
  };
  await updateDatabase((current) => {
    const requestedIds = [sourceImageId, ...replacementReferenceIds, ...referenceIds];
    if (requestedIds.some((id) => current.assets.find((asset) => asset.id === id)?.deletionPending === true)) {
      throw createHttpError(409, "ASSET_DELETION_PENDING", "An image is pending permanent deletion");
    }
    return appendAuditLog({
      ...current,
      precisionItems: current.precisionItems.map((candidate) => candidate.id === item.id
        ? { ...candidate, status: "ai_processing", updatedAt: now }
        : candidate),
      precisionOperations: [operation, ...current.precisionOperations]
    }, {
      actorId: operation.createdBy,
      action: "precision_operation.queued",
      entityType: "precisionOperation",
      entityId: operation.id,
      metadata: { taskId: item.taskId, precisionItemId: item.id },
      createdAt: now
    });
  });
  try {
    const created = await generationService.createGenerationJob(item.taskId, {
      operationMode,
      precisionOperationId: operation.id,
      inputAssetIds: [sourceImageId, ...replacementReferenceIds, ...referenceIds],
      assetRoles,
      editRegion: normalizedRegion,
      lockedElements,
      allowedChanges,
      imageType: item.imageType,
      requestedCount: 1,
      prompt: { userPrompt: instruction, preservedElements: lockedElements, assistScopes: allowedChanges },
      modelConfig,
      idempotencyKey: `precision-operation:${operation.id}`,
      createdBy: operation.createdBy
    }, actor);
    return { operation, job: created.job };
  } catch (error) {
    await updateDatabase((current) => ({
      ...current,
      precisionOperations: current.precisionOperations.map((candidate) => candidate.id === operation.id
        ? { ...candidate, status: "failed", errorMessage: error.message, completedAt: new Date().toISOString() }
        : candidate)
    }));
    throw error;
  }
}

module.exports = {
  ITEM_STATES,
  createPrecisionItem,
  createExactEditOperation,
  getPrecisionWorkspace,
  registerManualVersion,
  registerSourceVersion,
  recordPerformanceFeedback,
  updatePrecisionItem
};
