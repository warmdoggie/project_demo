const fs = require("fs/promises");
const path = require("path");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { uploadsDir } = require("../config/storagePaths");
const { createObjectStorage } = require("../storage/objectStorage");
const { isReferenceAssetAvailable } = require("./referenceAssetAvailability");
const {
  filterReferencesForRead,
  findReferenceForAccess,
  normalizeActor,
  ownerSummary
} = require("./workspaceAccessService");

const defaultObjectStorage = createObjectStorage();

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSize(value) {
  const size = Number(value);
  return Number.isFinite(size) && size >= 0 ? size : 0;
}

function normalizeReferenceAssetInput(input) {
  const fileName = normalizeString(input?.fileName);
  const url = normalizeString(input?.url);

  if (!fileName) throw createHttpError(400, "VALIDATION_ERROR", "fileName is required");
  if (!url) throw createHttpError(400, "VALIDATION_ERROR", "url is required");

  return {
    fileName,
    url,
    thumbnailUrl: normalizeString(input?.thumbnailUrl) || url,
    mimeType: normalizeString(input?.mimeType) || "application/octet-stream",
    size: normalizeSize(input?.size),
    storageType: normalizeString(input?.storageType) || "local",
    bucket: normalizeString(input?.bucket),
    objectKey: normalizeString(input?.objectKey),
    sha256: normalizeString(input?.sha256),
    width: normalizeSize(input?.width),
    height: normalizeSize(input?.height),
    createdBy: normalizeString(input?.createdBy)
  };
}

async function createReferenceAsset(input, options = {}) {
  const actor = normalizeActor(options.actor);
  const normalized = normalizeReferenceAssetInput({ ...input, createdBy: actor.id });
  const preallocatedId = options.allowPreallocatedId ? normalizeString(input?.id) : "";
  const now = new Date().toISOString();
  const asset = {
    id: preallocatedId || createId("reference"),
    ...normalized,
    ownerUserId: actor.id,
    ownershipState: "owned",
    createdAt: now
  };

  await updateDatabase((db) => {
    if (preallocatedId && (db.referenceAssets || []).some((item) => item.id === preallocatedId)) {
      throw createHttpError(409, "CONFLICT", "Reference asset ID already exists");
    }
    return appendAuditLog({
      ...db,
      referenceAssets: [asset, ...(db.referenceAssets || [])]
    }, {
    actorId: asset.createdBy,
    action: "reference_asset.created",
    entityType: "referenceAsset",
    entityId: asset.id,
    metadata: { storageType: asset.storageType, mimeType: asset.mimeType },
    createdAt: now
    });
  });

  return asset;
}

async function listReferenceAssets(filters = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const limit = Math.min(Math.max(Number(filters.limit) || 100, 1), 200);

  const visible = filterReferencesForRead(db.referenceAssets, actor)
    .filter((asset) => asset.deletionPending !== true)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const available = (await Promise.all(visible.map(async (asset) => ({
    asset,
    available: await isReferenceAssetAvailable(asset)
  })))).filter((entry) => entry.available).map((entry) => entry.asset);

  return available
    .slice(0, limit)
    .map((asset) => {
      const owner = ownerSummary(db, asset.ownerUserId, actor);
      return owner === undefined ? asset : { ...asset, owner };
    });
}

async function getReferenceAsset(id, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const asset = findReferenceForAccess(db, normalizeString(id), actor, "read");
  if (asset.deletionPending === true) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
  const owner = ownerSummary(db, asset.ownerUserId, actor);
  return owner === undefined ? asset : { ...asset, owner };
}

function localUploadPath(url) {
  if (!String(url || "").startsWith("/uploads/")) return null;
  return path.join(uploadsDir, path.basename(url));
}

function isReferencedBy(deleted, assets) {
  const deletedObjectKey = normalizeString(deleted.objectKey);
  if (deletedObjectKey) {
    return assets.some((asset) => (
      normalizeString(asset.bucket) === normalizeString(deleted.bucket)
        && normalizeString(asset.objectKey) === deletedObjectKey
    ));
  }
  return assets.some((asset) => asset.url === deleted.url);
}

async function deleteReferenceAsset(id, actorInput, options = {}) {
  const actor = normalizeActor(actorInput);
  const normalizedId = normalizeString(id);
  const objectStorage = options.objectStorage || defaultObjectStorage;
  let deleted;
  let isStillReferenced = false;
  let needsPhysicalDelete = false;
  let markedPending = false;

  await updateDatabase((db) => {
    deleted = findReferenceForAccess(db, normalizedId, actor, "write");
    if ((db.visualAnnotationSamples || []).some((sample) => sample.referenceAssetId === deleted.id)) {
      throw createHttpError(409, "REFERENCE_ASSET_VISUAL_ANNOTATION_RETAINED", "Reference asset is retained by visual annotation samples");
    }

    const remainingReferences = (db.referenceAssets || []).filter((asset) => asset.id !== normalizedId);
    const remainingAssets = [...remainingReferences, ...(db.assets || [])];
    const deletedObjectKey = normalizeString(deleted.objectKey);
    isStillReferenced = isReferencedBy(deleted, remainingAssets);

    const hasPhysicalFile = Boolean(deletedObjectKey || localUploadPath(deleted.url));
    needsPhysicalDelete = !isStillReferenced && hasPhysicalFile;

    if (needsPhysicalDelete) {
      markedPending = true;
      return {
        ...db,
        referenceAssets: (db.referenceAssets || []).map((asset) => (
          asset.id === normalizedId ? { ...asset, deletionPending: true } : asset
        ))
      };
    }

    return appendAuditLog({
      ...db,
      referenceAssets: remainingReferences
    }, {
      actorId: actor.id,
      action: "reference_asset.deleted",
      entityType: "referenceAsset",
      entityId: deleted.id,
      metadata: { retainedFile: isStillReferenced },
      createdAt: new Date().toISOString()
    });
  });

  if (markedPending) {
    const latest = await readDatabase();
    if ((latest.visualAnnotationSamples || []).some((sample) => sample.referenceAssetId === deleted.id)) {
      await updateDatabase((db) => ({ ...db, referenceAssets: (db.referenceAssets || []).map((asset) => asset.id === deleted.id ? { ...asset, deletionPending: false } : asset) }));
      throw createHttpError(409, "REFERENCE_ASSET_VISUAL_ANNOTATION_RETAINED", "Reference asset is retained by visual annotation samples");
    }
    const latestReferences = (latest.referenceAssets || []).filter((asset) => asset.id !== normalizedId);
    if (isReferencedBy(deleted, [...latestReferences, ...(latest.assets || [])])) {
      isStillReferenced = true;
      needsPhysicalDelete = false;
    }
  }

  const objectKey = normalizeString(deleted.objectKey);
  if (objectKey && needsPhysicalDelete) {
    await objectStorage.deleteObject({ key: objectKey });
  }

  const filePath = localUploadPath(deleted.url);
  if (!objectKey && filePath && needsPhysicalDelete) {
    await fs.unlink(filePath).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  if (markedPending) {
    await updateDatabase((db) => {
      const pending = (db.referenceAssets || []).find((asset) => asset.id === normalizedId);
      if (!pending) return db;
      if ((db.visualAnnotationSamples || []).some((sample) => sample.referenceAssetId === deleted.id)) {
        return { ...db, referenceAssets: (db.referenceAssets || []).map((asset) => asset.id === deleted.id ? { ...asset, deletionPending: false } : asset) };
      }
      return appendAuditLog({
        ...db,
        referenceAssets: (db.referenceAssets || []).filter((asset) => asset.id !== normalizedId)
      }, {
        actorId: actor.id,
        action: "reference_asset.deleted",
        entityType: "referenceAsset",
        entityId: deleted.id,
        metadata: { retainedFile: isStillReferenced },
        createdAt: new Date().toISOString()
      });
    });
  }

  const result = { ...deleted, retainedFile: isStillReferenced };
  delete result.deletionPending;
  return result;
}

module.exports = {
  createReferenceAsset,
  deleteReferenceAsset,
  getReferenceAsset,
  listReferenceAssets
};
