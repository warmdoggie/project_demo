const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { findReferenceForAccess, findTaskForAccess, normalizeActor } = require("./workspaceAccessService");
const { storedAssetUrl } = require("../storage/storedObjectUrls");
const { isReferenceAssetAvailable } = require("./referenceAssetAvailability");

const ALLOWED_STORAGE_TYPES = new Set(["local", "s3", "oss", "supabase", "external"]);
const ALLOWED_ASSET_TYPES = new Set([
  "reference_layout", "product_white_bg", "generated_output", "source_image", "product_standard",
  "product_angle", "layout_reference", "style_reference", "model_reference",
  "replacement_reference", "manual_delivery"
]);
const PRECISION_ASSET_TYPES = new Set([
  "source_image", "product_angle", "layout_reference",
  "style_reference", "model_reference", "replacement_reference", "manual_delivery"
]);
function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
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
    bucket: normalizeString(input?.bucket),
    objectKey: normalizeString(input?.objectKey),
    sha256: normalizeString(input?.sha256),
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

async function createAsset(taskId, input, options = {}) {
  const actor = normalizeActor(options.actor);
  const preallocatedId = options.allowPreallocatedId ? normalizeString(input?.id) : "";
  const now = new Date().toISOString();
  let createdAsset;

  await updateDatabase((db) => {
    const task = findTaskForAccess(db, taskId, actor, "write");
    const normalizedInput = normalizeAssetInput(input);

    if (preallocatedId && db.assets.some((asset) => asset.id === preallocatedId)) {
      throw createHttpError(409, "CONFLICT", "Asset ID already exists");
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
      id: preallocatedId || createId("asset"),
      taskId,
      ...normalizedInput,
      createdBy: actor.id,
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

async function createAssetsFromReferenceLibrary(taskId, input, actorInput) {
  const actor = normalizeActor(actorInput);
  const referenceAssetIds = [...new Set(
    (Array.isArray(input?.referenceAssetIds) ? input.referenceAssetIds : [])
      .map(normalizeString)
      .filter(Boolean)
  )];
  const selectionMode = normalizeString(input?.selectionMode) || "multiple";
  if (!referenceAssetIds.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "referenceAssetIds is required");
  }
  if (!new Set(["single", "multiple"]).has(selectionMode)) {
    throw createHttpError(400, "VALIDATION_ERROR", "selectionMode must be single or multiple");
  }
  if (selectionMode === "single" && referenceAssetIds.length > 1) {
    throw createHttpError(400, "VALIDATION_ERROR", "Single selection accepts only one reference asset");
  }

  const initialDb = await readDatabase();
  const initialReferences = referenceAssetIds.map((id) => {
    const reference = (initialDb.referenceAssets || []).find((asset) => asset.id === id && asset.deletionPending !== true);
    if (!reference) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
    findReferenceForAccess(initialDb, id, actor, "read");
    return reference;
  });
  const availability = await Promise.all(initialReferences.map((reference) => isReferenceAssetAvailable(reference)));
  const unavailable = initialReferences.filter((_, index) => !availability[index]);
  if (unavailable.length) {
    throw createHttpError(404, "IMAGE_ASSET_UNAVAILABLE", "参考图文件已失效，请重新上传后再生成", {
      assetIds: unavailable.map((asset) => asset.id)
    });
  }

  let createdAssets = [];
  await updateDatabase((db) => {
    const task = findTaskForAccess(db, taskId, actor, "write");

    const referencesById = new Map((db.referenceAssets || [])
      .filter((asset) => asset.deletionPending !== true)
      .map((asset) => [asset.id, asset]));
    const references = referenceAssetIds.map((id) => {
      const reference = referencesById.get(id);
      if (!reference) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
      findReferenceForAccess(db, id, actor, "read");
      return reference;
    });
    const baseMetadata = input?.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
      ? { ...input.metadata }
      : {};
    const normalized = references.map((reference, index) => normalizeAssetInput({
      type: input?.type,
      fileName: reference.fileName,
      mimeType: reference.mimeType,
      size: reference.size,
      url: reference.url,
      thumbnailUrl: reference.thumbnailUrl,
      storageType: reference.storageType,
      bucket: reference.bucket,
      objectKey: reference.objectKey,
      sha256: reference.sha256,
      width: reference.width,
      height: reference.height,
      sortOrder: normalizeNumber(input?.sortOrder) + index,
      metadata: { ...baseMetadata, referenceAssetId: reference.id }
    }));

    if (PRECISION_ASSET_TYPES.has(normalized[0].type)) {
      if (task.workflowType !== "precision") {
        throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", "Precision asset requires a precision task");
      }
      const precisionItemId = normalizeString(baseMetadata.precisionItemId);
      const item = db.precisionItems.find((candidate) => candidate.id === precisionItemId && candidate.taskId === taskId);
      if (!item) {
        throw createHttpError(400, "VALIDATION_ERROR", "Precision asset requires a task-owned precisionItemId");
      }
      normalized.forEach((asset) => {
        asset.metadata = {
          ...asset.metadata,
          precisionItemId,
          role: asset.type,
          sourceVersionId: normalizeString(baseMetadata.sourceVersionId) || undefined
        };
      });
    }

    const now = new Date().toISOString();
    createdAssets = normalized.map((asset) => {
      const id = createId("asset");
      const url = asset.objectKey ? storedAssetUrl(id) : asset.url;
      return {
        id,
        taskId,
        ...asset,
        url,
        thumbnailUrl: asset.objectKey ? url : asset.thumbnailUrl,
        createdBy: actor.id,
        createdAt: now
      };
    });
    let next = {
      ...db,
      tasks: db.tasks.map((item) => item.id === taskId
        ? { ...item, status: item.status === "draft" ? "asset_uploaded" : item.status, updatedAt: now }
        : item),
      assets: [...createdAssets, ...db.assets]
    };
    createdAssets.forEach((asset) => {
      next = appendAuditLog(next, {
        actorId: asset.createdBy,
        action: "asset.created",
        entityType: "asset",
        entityId: asset.id,
        metadata: { taskId, type: asset.type, storageType: asset.storageType, referenceAssetId: asset.metadata.referenceAssetId },
        createdAt: now
      });
    });
    return next;
  });
  return createdAssets;
}

async function listAssetsForTask(taskId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  findTaskForAccess(db, taskId, actor, "read");

  return db.assets
    .filter((asset) => asset.taskId === taskId)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

module.exports = {
  ALLOWED_ASSET_TYPES,
  PRECISION_ASSET_TYPES,
  createAsset,
  createAssetsFromReferenceLibrary,
  listAssetsForTask,
  normalizeAssetInput
};
