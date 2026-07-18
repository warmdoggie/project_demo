const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

const ALLOWED_STORAGE_TYPES = new Set(["local", "s3", "oss", "supabase", "external"]);
const ALLOWED_ASSET_TYPES = new Set([
  "reference_layout", "product_white_bg", "generated_output", "source_image", "product_standard",
  "product_angle", "layout_reference", "style_reference", "model_reference",
  "replacement_reference", "manual_delivery"
]);
const PRECISION_ASSET_TYPES = new Set([
  "source_image", "product_standard", "product_angle", "layout_reference",
  "style_reference", "model_reference", "replacement_reference", "manual_delivery"
]);

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

async function ensureTaskExists(db, taskId) {
  const task = db.tasks.find((item) => item.id === taskId);

  if (!task) {
    throw createHttpError(404, "NOT_FOUND", "Task was not found");
  }

  return task;
}

function normalizeAssetInput(input) {
  const type = normalizeString(input?.type);
  const fileName = normalizeString(input?.fileName);
  const url = normalizeString(input?.url);
  const storageType = normalizeString(input?.storageType) || "local";

  if (!type) {
    throw createHttpError(400, "VALIDATION_ERROR", "asset type is required");
  }

  if (!ALLOWED_ASSET_TYPES.has(type)) {
    throw createHttpError(400, "VALIDATION_ERROR", "asset type is not supported");
  }

  if (!fileName) {
    throw createHttpError(400, "VALIDATION_ERROR", "fileName is required");
  }

  if (!url) {
    throw createHttpError(400, "VALIDATION_ERROR", "url is required");
  }

  if (!ALLOWED_STORAGE_TYPES.has(storageType)) {
    throw createHttpError(400, "VALIDATION_ERROR", "storageType is not supported");
  }

  const metadata = input?.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
    ? { ...input.metadata }
    : {};

  return {
    type,
    storageType,
    fileName,
    mimeType: normalizeString(input?.mimeType) || "application/octet-stream",
    size: normalizeNumber(input?.size),
    url,
    thumbnailUrl: normalizeString(input?.thumbnailUrl) || url,
    width: normalizeNumber(input?.width, undefined),
    height: normalizeNumber(input?.height, undefined),
    sortOrder: normalizeNumber(input?.sortOrder),
    metadata
  };
}

async function createAsset(taskId, input) {
  const normalizedInput = normalizeAssetInput(input);
  const now = new Date().toISOString();
  let createdAsset;

  await updateDatabase((db) => {
    const task = db.tasks.find((item) => item.id === taskId);

    if (!task) {
      throw createHttpError(404, "NOT_FOUND", "Task was not found");
    }

    if (PRECISION_ASSET_TYPES.has(normalizedInput.type)) {
      if (task.workflowType !== "precision") {
        throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", "Precision asset requires a precision task");
      }
      const precisionItemId = normalizeString(normalizedInput.metadata.precisionItemId);
      const item = db.precisionItems.find((candidate) => candidate.id === precisionItemId && candidate.taskId === taskId);
      if (!item) {
        throw createHttpError(400, "VALIDATION_ERROR", "Precision asset requires a task-owned precisionItemId");
      }
      normalizedInput.metadata = {
        ...normalizedInput.metadata,
        precisionItemId,
        role: normalizedInput.type,
        sourceVersionId: normalizeString(normalizedInput.metadata.sourceVersionId) || undefined
      };
    }

    createdAsset = {
      id: createId("asset"),
      taskId,
      ...normalizedInput,
      createdBy: normalizeString(input?.createdBy),
      createdAt: now
    };

    return appendAuditLog({
      ...db,
      tasks: db.tasks.map((item) => (
        item.id === taskId
          ? {
              ...item,
              status: item.status === "draft" ? "asset_uploaded" : item.status,
              updatedAt: now
            }
          : item
      )),
      assets: [createdAsset, ...db.assets]
    }, {
      actorId: createdAsset.createdBy,
      action: "asset.created",
      entityType: "asset",
      entityId: createdAsset.id,
      metadata: {
        taskId,
        type: createdAsset.type,
        storageType: createdAsset.storageType
      },
      createdAt: now
    });
  });

  return createdAsset;
}

async function listAssetsForTask(taskId) {
  const db = await readDatabase();
  await ensureTaskExists(db, taskId);

  return db.assets
    .filter((asset) => asset.taskId === taskId)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

module.exports = {
  ALLOWED_ASSET_TYPES,
  PRECISION_ASSET_TYPES,
  createAsset,
  listAssetsForTask
};
