const fs = require("fs/promises");
const path = require("path");
const { uploadsDir: defaultUploadsDir } = require("../config/storagePaths");
const { createObjectStorage } = require("../storage/objectStorage");

const defaultObjectStorage = createObjectStorage();

async function isImageAssetAvailable(asset, options = {}) {
  const objectKey = String(asset?.objectKey || "").trim();
  const storageType = String(asset?.storageType || "").trim().toLowerCase();
  if (objectKey && storageType === "local") {
    return (options.objectStorage || defaultObjectStorage).exists({ key: objectKey });
  }

  const url = String(asset?.url || "").trim();
  if (!url.startsWith("/uploads/")) return true;
  const filename = url.slice("/uploads/".length);
  if (!filename || path.basename(filename) !== filename) return false;
  const uploadsDir = path.resolve(options.uploadsDir || defaultUploadsDir);
  const filePath = path.resolve(uploadsDir, filename);
  if (path.dirname(filePath) !== uploadsDir) return false;
  try {
    const stats = await (options.fsOps || fs).lstat(filePath);
    return stats.isFile() && !stats.isSymbolicLink();
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

const isReferenceAssetAvailable = isImageAssetAvailable;

module.exports = { isImageAssetAvailable, isReferenceAssetAvailable };
