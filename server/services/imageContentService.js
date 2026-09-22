const fs = require("fs/promises");
const { constants: fsConstants } = require("fs");
const path = require("path");
const { uploadsDir: defaultUploadsDir } = require("../config/storagePaths");
const { createObjectStorage } = require("../storage/objectStorage");
const { createHttpError } = require("../utils/errors");

const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const DEFAULT_MAX_BYTES = 30 * 1024 * 1024;
const MAX_DATA_URL_PREFIX_LENGTH = 64;

function normalizedMimeType(value) {
  return String(value || "").split(";")[0].trim().toLowerCase();
}

function hasDataScheme(value) {
  return value.length >= 5
    && (value.charCodeAt(0) | 32) === 100
    && (value.charCodeAt(1) | 32) === 97
    && (value.charCodeAt(2) | 32) === 116
    && (value.charCodeAt(3) | 32) === 97
    && value.charCodeAt(4) === 58;
}

function base64Value(character) {
  const code = character.charCodeAt(0);
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  return character === "+" ? 62 : 63;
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

function isExternalNotFoundError(error) {
  return error?.status === 404
    || error?.statusCode === 404
    || error?.code === "IMAGE_ASSET_UNAVAILABLE"
    || error?.code === "EXTERNAL_IMAGE_NOT_FOUND";
}

function tooLargeError(asset) {
  return createHttpError(413, "IMAGE_ASSET_TOO_LARGE", "Image asset exceeds the size limit", safeDetails(asset));
}

function createImageContentService(options = {}) {
  const objectStorage = options.objectStorage || createObjectStorage();
  const fsOps = options.fsOps || fs;
  const decodeBase64 = options.decodeBase64 || ((value) => Buffer.from(value, "base64"));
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
    let handle;
    let result;
    let primaryError;
    try {
      const before = await fsOps.lstat(filePath, { bigint: true });
      if (!before.isFile() || before.isSymbolicLink()) {
        throw validationError(asset, "Image asset path is not a regular file");
      }
      const noFollow = Number.isInteger(fsConstants.O_NOFOLLOW) ? fsConstants.O_NOFOLLOW : 0;
      handle = await fsOps.open(filePath, fsConstants.O_RDONLY | noFollow);
      const handleStats = await handle.stat({ bigint: true });
      const after = await fsOps.lstat(filePath, { bigint: true });
      if (![handleStats, after].every((stats) => stats.isFile() && !stats.isSymbolicLink())) {
        throw validationError(asset, "Image asset path is not a regular file");
      }
      const normalizeIdentityValue = (value) => {
        if (typeof value === "bigint") return value > 0n ? value : null;
        if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return BigInt(value);
        return null;
      };
      const identity = (stats) => {
        const dev = normalizeIdentityValue(stats.dev);
        const ino = normalizeIdentityValue(stats.ino);
        return dev === null || ino === null ? null : { dev, ino };
      };
      const [beforeIdentity, handleIdentity, afterIdentity] = [before, handleStats, after].map(identity);
      if (!beforeIdentity || !handleIdentity || !afterIdentity) throw storageUnavailableError(asset);
      const sameFile = (left, right) => left.dev === right.dev && left.ino === right.ino;
      if (!sameFile(beforeIdentity, handleIdentity) || !sameFile(beforeIdentity, afterIdentity)) {
        throw validationError(asset, "Image asset path changed while being opened");
      }
      const normalizedSize = typeof handleStats.size === "bigint"
        ? (handleStats.size >= 0n ? handleStats.size : null)
        : (Number.isSafeInteger(handleStats.size) && handleStats.size >= 0 ? BigInt(handleStats.size) : null);
      if (normalizedSize === null) throw storageUnavailableError(asset);
      if (normalizedSize > BigInt(Math.floor(maxBytesFor(readOptions)))) throw tooLargeError(asset);
      const body = await handle.readFile();
      result = checkedImage(body, asset.mimeType, "", asset, readOptions);
    } catch (error) {
      if (["VALIDATION_ERROR", "IMAGE_ASSET_TOO_LARGE", "IMAGE_ASSET_UNAVAILABLE", "IMAGE_STORAGE_UNAVAILABLE"].includes(error?.code)) {
        primaryError = error;
      } else if (error?.code === "ENOENT") {
        primaryError = unavailableError(asset);
      } else if (error?.code === "ELOOP") {
        primaryError = validationError(asset, "Image asset path is not a regular file");
      } else {
        primaryError = storageUnavailableError(asset);
      }
    }
    let closeError;
    if (handle) {
      try {
        await handle.close();
      } catch {
        closeError = storageUnavailableError(asset);
      }
    }
    if (primaryError) throw primaryError;
    if (closeError) throw closeError;
    return result;
  }

  function readDataUrl(asset, url, readOptions) {
    const maxBytes = maxBytesFor(readOptions);
    const maxEncodedLength = 4 * Math.ceil(maxBytes / 3);
    if (url.length > maxEncodedLength + MAX_DATA_URL_PREFIX_LENGTH) throw tooLargeError(asset);
    const match = url.match(/^data:([^;,]+);base64,([a-z0-9+/]*={0,2})$/i);
    if (!match) throw validationError(asset, "Image asset data URL is not supported");
    const encoded = match[2];
    if (encoded.length > maxEncodedLength) throw tooLargeError(asset);
    if (encoded.length % 4 !== 0) throw validationError(asset, "Image asset data URL is not supported");
    const paddingLength = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    if ((paddingLength === 2 && (base64Value(encoded.at(-3)) & 15) !== 0)
      || (paddingLength === 1 && (base64Value(encoded.at(-2)) & 3) !== 0)) {
      throw validationError(asset, "Image asset data URL is not supported");
    }
    const decodedLength = (encoded.length / 4) * 3 - paddingLength;
    if (decodedLength > maxBytes) throw tooLargeError(asset);
    return checkedImage(decodeBase64(encoded), asset.mimeType, match[1], asset, readOptions);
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
    } catch (error) {
      if (isExternalNotFoundError(error)) throw unavailableError(asset);
      if (error?.code === "VALIDATION_ERROR") {
        throw validationError(asset, "External image is not valid");
      }
      if (error?.code === "IMAGE_ASSET_TOO_LARGE") throw tooLargeError(asset);
      throw storageUnavailableError(asset);
    }
    return checkedImage(downloaded?.body, asset.mimeType, downloaded?.mimeType, asset, readOptions);
  }

  async function readImageAsset(asset, readOptions = {}) {
    if (String(asset?.objectKey || "").trim()) return readObjectAsset(asset, readOptions);
    const rawUrl = String(asset?.url || "");
    if (hasDataScheme(rawUrl)) return readDataUrl(asset, rawUrl, readOptions);
    const url = rawUrl.trim();
    if (url.startsWith("/uploads/")) return readLegacyUpload(asset, readOptions);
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
