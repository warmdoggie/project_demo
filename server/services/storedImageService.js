const { validateImageFile } = require("../middleware/validateImageUpload");
const { createObjectStorage } = require("../storage/objectStorage");
const { productImageSourceKey, referenceSourceKey, taskSourceKey } = require("../storage/objectKeys");
const { storedAssetUrl, storedProductImageUrl, storedReferenceUrl } = require("../storage/storedObjectUrls");
const { readDatabase } = require("../repositories/storageRepository");
const assetService = require("./assetService");
const referenceAssetService = require("./referenceAssetService");
const productImageService = require("./productImageService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const {
  findReferenceForAccess,
  findTaskForAccess,
  normalizeActor,
  ownershipInconsistent,
  requireOwnerRead
} = require("./workspaceAccessService");

function createStoredImageService(options = {}) {
  const objectStorage = options.objectStorage || createObjectStorage();
  const allocateId = options.createId || createId;
  const writeAsset = options.createAsset || assetService.createAsset;
  const writeReference = options.createReferenceAsset || referenceAssetService.createReferenceAsset;
  const writeProductImages = options.createProductImages || productImageService.createProductImages;
  const readRecords = options.readDatabase || readDatabase;
  const storageType = options.storageType || String(process.env.OBJECT_STORAGE_DRIVER || "local").toLowerCase();
  const bucket = options.bucket || process.env.OSS_BUCKET || (storageType === "local" ? "local" : "");
  const logger = options.logger || console;
  const limits = options.limits || {};

  async function writeThenRecord({ key, file, image, writeRecord }) {
    await objectStorage.putObject({
      key,
      body: file.buffer,
      contentType: image.mimeType,
      metadata: { sha256: image.sha256 },
      ifAbsent: true
    });

    try {
      return await writeRecord();
    } catch (originalError) {
      try {
        await objectStorage.deleteObject({ key });
      } catch (error) {
        logger.error("Stored image rollback failed", { key, error, originalError });
      }
      throw originalError;
    }
  }

  async function persistTaskUpload({ taskId, type, file, actor, metadata, sortOrder }) {
    const db = await readRecords();
    findTaskForAccess(db, taskId, actor, "write");
    const image = await validateImageFile(file, limits);
    const id = allocateId("asset");
    const objectKey = taskSourceKey({ taskId, assetId: id, extension: image.extension });
    const url = storedAssetUrl(id);
    return writeThenRecord({
      key: objectKey,
      file,
      image,
      writeRecord: () => writeAsset(taskId, {
        id,
        type,
        fileName: file.originalname,
        mimeType: image.mimeType,
        size: file.buffer.length,
        storageType,
        bucket,
        objectKey,
        sha256: image.sha256,
        width: image.width,
        height: image.height,
        url,
        thumbnailUrl: url,
        sortOrder,
        metadata,
      }, { allowPreallocatedId: true, actor })
    });
  }

  async function persistReferenceUpload({ file, actor }) {
    const image = await validateImageFile(file, limits);
    const id = allocateId("reference");
    const objectKey = referenceSourceKey({ assetId: id, extension: image.extension });
    const url = storedReferenceUrl(id);
    return writeThenRecord({
      key: objectKey,
      file,
      image,
      writeRecord: () => writeReference({
        id,
        fileName: file.originalname,
        mimeType: image.mimeType,
        size: file.buffer.length,
        storageType,
        bucket,
        objectKey,
        sha256: image.sha256,
        width: image.width,
        height: image.height,
        url,
        thumbnailUrl: url,
      }, { allowPreallocatedId: true, actor })
    });
  }

  async function persistProductImageUpload({ productCardId, file, metadata, actorId }) {
    const image = await validateImageFile(file, limits);
    const id = allocateId("product_image");
    const objectKey = productImageSourceKey({ productImageId: id, extension: image.extension });
    const url = storedProductImageUrl(id);
    return writeThenRecord({
      key: objectKey,
      file,
      image,
      writeRecord: async () => (await writeProductImages(productCardId, { images: [{
        ...(metadata || {}),
        fileName: file.originalname,
        mimeType: image.mimeType,
        size: file.buffer.length,
        storageType,
        bucket,
        objectKey,
        sha256: image.sha256,
        width: image.width,
        height: image.height,
        url,
        thumbnailUrl: url
      }] }, actorId, { preallocatedIds: [id] }))[0]
    });
  }

  async function resolveStoredRecord({ kind, id, actor: actorInput }) {
    const actor = normalizeActor(actorInput);
    const collection = kind === "assets"
      ? "assets"
      : kind === "reference-assets"
        ? "referenceAssets"
        : kind === "product-images" ? "productImages" : null;
    const db = await readRecords();
    const record = collection
      ? (db[collection] || []).find((item) => item.id === String(id || ""))
      : null;

    if (!record) throw createHttpError(404, "NOT_FOUND", "Stored object was not found");

    if (collection === "assets") {
      const task = (db.tasks || []).find((candidate) => candidate.id === record.taskId);
      if (!task) ownershipInconsistent(actor, "Stored asset parent task is missing");
      requireOwnerRead(actor, task.ownerUserId);
    } else if (collection === "referenceAssets") {
      findReferenceForAccess(db, record.id, actor, "read");
    } else if (record.status !== "active") {
      throw createHttpError(404, "NOT_FOUND", "Stored object was not found");
    }

    const objectKey = String(record.objectKey || "").trim();
    if (!objectKey) {
      throw createHttpError(409, "OBJECT_NOT_MIGRATED", "Stored object has not been migrated");
    }
    if (collection === "productImages" && !objectKey.startsWith(`frame/product-images/${record.id}/`)) {
      throw createHttpError(409, "OBJECT_NOT_MIGRATED", "Stored object has an invalid product image key");
    }

    return {
      bucket: String(record.bucket || "").trim(),
      objectKey,
      storageType: String(record.storageType
        || (record.bucket && record.bucket !== "local" ? "oss" : storageType)).trim().toLowerCase()
    };
  }

  function getObjectStream({ objectKey }) {
    return objectStorage.getObjectStream({ key: objectKey });
  }

  function createSignedReadUrl({ objectKey, expiresSeconds }) {
    return objectStorage.createSignedReadUrl({ key: objectKey, expiresSeconds });
  }

  return {
    createSignedReadUrl,
    getObjectStream,
    persistTaskUpload,
    persistProductImageUpload,
    persistReferenceUpload,
    resolveStoredRecord
  };
}

const defaultService = createStoredImageService();

module.exports = {
  createSignedReadUrl: defaultService.createSignedReadUrl,
  createStoredImageService,
  getObjectStream: defaultService.getObjectStream,
  persistTaskUpload: defaultService.persistTaskUpload,
  persistProductImageUpload: defaultService.persistProductImageUpload,
  persistReferenceUpload: defaultService.persistReferenceUpload,
  resolveStoredRecord: defaultService.resolveStoredRecord
};
