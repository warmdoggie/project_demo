const { validateImageFile } = require("../middleware/validateImageUpload");
const { createObjectStorage } = require("../storage/objectStorage");
const { referenceSourceKey, taskSourceKey } = require("../storage/objectKeys");
const { storedAssetUrl, storedReferenceUrl } = require("../storage/storedObjectUrls");
const assetService = require("./assetService");
const referenceAssetService = require("./referenceAssetService");
const { createId } = require("../utils/ids");

function createStoredImageService(options = {}) {
  const objectStorage = options.objectStorage || createObjectStorage();
  const allocateId = options.createId || createId;
  const writeAsset = options.createAsset || assetService.createAsset;
  const writeReference = options.createReferenceAsset || referenceAssetService.createReferenceAsset;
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

  async function persistTaskUpload({ taskId, type, file, actorId, metadata, sortOrder }) {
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
        createdBy: actorId
      }, { allowPreallocatedId: true })
    });
  }

  async function persistReferenceUpload({ file, actorId }) {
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
        createdBy: actorId
      }, { allowPreallocatedId: true })
    });
  }

  return { persistTaskUpload, persistReferenceUpload };
}

const defaultService = createStoredImageService();

module.exports = {
  createStoredImageService,
  persistTaskUpload: defaultService.persistTaskUpload,
  persistReferenceUpload: defaultService.persistReferenceUpload
};
