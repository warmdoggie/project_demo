const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
const IMAGE_EXTENSIONS = new Set(["jpg", "png", "webp", "gif"]);

function safeSegment(value, label) {
  const normalized = String(value || "");
  if (!SAFE_SEGMENT.test(normalized)) throw new Error(`${label} must be a safe path segment`);
  return normalized;
}

function safeExtension(value) {
  const extension = safeSegment(value, "extension");
  if (!IMAGE_EXTENSIONS.has(extension)) throw new Error("UNSUPPORTED_IMAGE_TYPE");
  return extension;
}

function safeFileName(value) {
  const normalized = String(value || "");
  if (!SAFE_FILE_NAME.test(normalized) || normalized.includes("..")) throw new Error("fileName must be a safe file name");
  return normalized;
}

function referenceSourceKey({ assetId, extension }) {
  return `frame/reference-assets/${safeSegment(assetId, "assetId")}/source.${safeExtension(extension)}`;
}

function referenceVersionKey({ assetId, versionId, extension }) {
  return `frame/reference-assets/${safeSegment(assetId, "assetId")}/versions/${safeSegment(versionId, "versionId")}.${safeExtension(extension)}`;
}

function taskSourceKey({ taskId, assetId, extension }) {
  return `frame/tasks/${safeSegment(taskId, "taskId")}/sources/${safeSegment(assetId, "assetId")}.${safeExtension(extension)}`;
}

function productImageSourceKey({ productImageId, extension }) {
  return `frame/product-images/${safeSegment(productImageId, "productImageId")}/source.${safeExtension(extension)}`;
}

function generationVersionKey({ taskId, generationJobId, slotId, versionId, extension }) {
  return `frame/tasks/${safeSegment(taskId, "taskId")}/generations/${safeSegment(generationJobId, "generationJobId")}/${safeSegment(slotId, "slotId")}/${safeSegment(versionId, "versionId")}.${safeExtension(extension)}`;
}

function backupKey(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new Error("date must be a valid Date");
  const isoDate = date.toISOString();
  return `frame/backups/postgres/${isoDate.slice(0, 4)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 10)}-${isoDate.slice(11, 19).replace(/:/g, "")}.sql.gz`;
}

function temporaryKey({ executionId, fileName }) {
  return `frame/temporary/${safeSegment(executionId, "executionId")}/${safeFileName(fileName)}`;
}

function extensionForMimeType(mimeType) {
  const extensions = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif"
  };
  const extension = extensions[mimeType];
  if (!extension) throw new Error("UNSUPPORTED_IMAGE_TYPE");
  return extension;
}

module.exports = {
  referenceSourceKey,
  referenceVersionKey,
  taskSourceKey,
  productImageSourceKey,
  generationVersionKey,
  backupKey,
  temporaryKey,
  extensionForMimeType
};
