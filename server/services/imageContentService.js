const fs = require("fs/promises");
const path = require("path");
const { uploadsDir: defaultUploadsDir } = require("../config/storagePaths");
const { createObjectStorage } = require("../storage/objectStorage");
const { createHttpError } = require("../utils/errors");

const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

function normalizedMimeType(value) {
  return String(value || "").split(";")[0].trim().toLowerCase();
}

function safeDetails(asset) {
  return asset?.id ? { assetId: asset.id } : undefined;
}

function validationError(asset, message) {
  return createHttpError(400, "VALIDATION_ERROR", message, safeDetails(asset));
}

function unavailableError(asset) {
  return createHttpError(404, "IMAGE_ASSET_UNAVAILABLE", "Image asset is unavailable", safeDetails(asset));
}

function storageUnavailableError(asset) {
  return createHttpError(503, "IMAGE_STORAGE_UNAVAILABLE", "Image storage is unavailable", safeDetails(asset));
}

function isMissingObjectError(error) {
  return error?.status === 404
    || error?.statusCode === 404
    || error?.code === "NoSuchKey"
    || error?.code === "ENOENT";
}

function tooLargeError(asset) {
  return createHttpError(413, "IMAGE_ASSET_TOO_LARGE", "Image asset exceeds the size limit", safeDetails(asset));
}

function createImageContentService(options = {}) {
  const objectStorage = options.objectStorage || createObjectStorage();
  const uploadsDir = path.resolve(options.uploadsDir || defaultUploadsDir);
  const configuredMaxBytes = Number(options.maxBytes ?? process.env.PRIVATE_IMAGE_MAX_BYTES);
  const defaultMaxBytes = Number.isFinite(configuredMaxBytes) && configuredMaxBytes > 0
    ? configuredMaxBytes
    : DEFAULT_MAX_BYTES;

  function maxBytesFor(readOptions = {}) {
    const value = Number(readOptions.maxBytes);
    return Number.isFinite(value) && value > 0 ? value : defaultMaxBytes;
  }

  function checkedImage(body, declaredMimeType, observedMimeType, asset, readOptions) {
    if (!Buffer.isBuffer(body)) throw unavailableError(asset);
    if (!body.length) throw validationError(asset, "Image asset is empty");
    const declared = normalizedMimeType(declaredMimeType);
    const observed = normalizedMimeType(observedMimeType);
    if (declared && !SUPPORTED_IMAGE_TYPES.has(declared)) {
      throw validationError(asset, "Image asset MIME type is not supported");
    }
    if (observed && !SUPPORTED_IMAGE_TYPES.has(observed)) {
      throw validationError(asset, "Image asset MIME type is not supported");
    }
    if (declared && observed && declared !== observed) {
      throw validationError(asset, "Image asset MIME type does not match stored content");
    }
    const mimeType = observed || declared;
    if (!mimeType) throw validationError(asset, "Image asset MIME type is required");
    if (body.length > maxBytesFor(readOptions)) throw tooLargeError(asset);
    return { body, mimeType };
  }

  async function readObjectAsset(asset, readOptions) {
    let object;
    try {
      object = await objectStorage.getObject({ key: String(asset.objectKey) });
    } catch (error) {
      throw isMissingObjectError(error) ? unavailableError(asset) : storageUnavailableError(asset);
    }
    return checkedImage(object?.body, asset.mimeType, object?.contentType, asset, readOptions);
  }

  async function readLegacyUpload(asset, readOptions) {
    const url = String(asset?.url || "").trim();
    const filename = url.slice("/uploads/".length);
    if (!url.startsWith("/uploads/") || !filename || path.basename(filename) !== filename) {
      throw validationError(asset, "Image asset URL is not supported");
    }
    const filePath = path.resolve(uploadsDir, filename);
    if (path.dirname(filePath) !== uploadsDir) {
      throw validationError(asset, "Image asset URL is not supported");
    }
    try {
      const stats = await fs.lstat(filePath);
      if (!stats.isFile() || stats.isSymbolicLink()) throw unavailableError(asset);
      if (stats.size > maxBytesFor(readOptions)) throw tooLargeError(asset);
      const body = await fs.readFile(filePath);
      return checkedImage(body, asset.mimeType, "", asset, readOptions);
    } catch (error) {
      if (["VALIDATION_ERROR", "IMAGE_ASSET_TOO_LARGE", "IMAGE_ASSET_UNAVAILABLE"].includes(error?.code)) throw error;
      throw unavailableError(asset);
    }
  }

  function readDataUrl(asset, readOptions) {
    const url = String(asset?.url || "").trim();
    const match = url.match(/^data:([^;,]+);base64,([a-z0-9+/=\s]+)$/i);
    if (!match) throw validationError(asset, "Image asset data URL is not supported");
    return checkedImage(Buffer.from(match[2].replace(/\s/g, ""), "base64"), asset.mimeType, match[1], asset, readOptions);
  }

  async function readExternalAsset(asset, readOptions) {
    const url = String(asset?.url || "").trim();
    let downloaded;
    try {
      const downloadExternalImage = options.downloadExternalImage
        || require("../providers/openaiCompatibleProvider").downloadGeneratedImage;
      downloaded = await downloadExternalImage(url, {
        maxBytes: maxBytesFor(readOptions),
        prefix: "reference"
      });
    } catch {
      throw unavailableError(asset);
    }
    return checkedImage(downloaded?.body, asset.mimeType, downloaded?.mimeType, asset, readOptions);
  }

  async function readImageAsset(asset, readOptions = {}) {
    if (String(asset?.objectKey || "").trim()) return readObjectAsset(asset, readOptions);
    const url = String(asset?.url || "").trim();
    if (url.startsWith("/uploads/")) return readLegacyUpload(asset, readOptions);
    if (/^data:/i.test(url)) return readDataUrl(asset, readOptions);
    if (/^https:\/\//i.test(url) && String(asset?.storageType || "").toLowerCase() === "external") {
      return readExternalAsset(asset, readOptions);
    }
    throw validationError(asset, "Image asset URL is not supported");
  }

  async function assetToDataUrl(asset, readOptions = {}) {
    const image = await readImageAsset(asset, readOptions);
    return `data:${image.mimeType};base64,${image.body.toString("base64")}`;
  }

  return { assetToDataUrl, readImageAsset };
}

const defaultService = createImageContentService();

module.exports = {
  DEFAULT_MAX_BYTES,
  SUPPORTED_IMAGE_TYPES,
  assetToDataUrl: defaultService.assetToDataUrl,
  createImageContentService,
  readImageAsset: defaultService.readImageAsset
};
