const crypto = require("crypto");
const path = require("path");
const sharp = require("sharp");
const { createHttpError } = require("../utils/errors");

const ALLOWED_TYPES = new Map([
  ["gif", "image/gif"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"]
]);

function validationError(message) {
  return createHttpError(400, "VALIDATION_ERROR", message);
}

async function validateImageFile(file, limits = {}) {
  if (!Buffer.isBuffer(file?.buffer)) throw validationError("Image bytes are required");

  const maxSize = Number(limits.maxSize ?? limits.fileSize ?? process.env.UPLOAD_MAX_SIZE ?? 10 * 1024 * 1024);
  const maxPixels = Number(limits.maxPixels ?? process.env.UPLOAD_MAX_PIXELS ?? 40000000);
  if (file.buffer.length > maxSize) throw validationError("Image exceeds the maximum upload size");

  const declaredMime = String(file.mimetype || "").toLowerCase();
  const declaredExtension = path.extname(String(file.originalname || "")).slice(1).toLowerCase();
  const expectedMime = ALLOWED_TYPES.get(declaredExtension);
  if (!expectedMime || expectedMime !== declaredMime) {
    throw validationError("Image file extension and declared MIME type do not agree");
  }

  let detected;
  try {
    const { fileTypeFromBuffer } = await import("file-type");
    detected = await fileTypeFromBuffer(file.buffer);
  } catch {
    throw validationError("Image signature could not be read");
  }
  if (!detected || detected.mime !== declaredMime || !ALLOWED_TYPES.has(detected.ext)) {
    throw validationError("Image signature does not match the declared type");
  }

  let metadata;
  try {
    metadata = await sharp(file.buffer, { limitInputPixels: false }).metadata();
  } catch {
    throw validationError("Image metadata could not be read");
  }
  const width = Number(metadata.width);
  const height = Number(metadata.height);
  const pages = metadata.pages === undefined ? 1 : Number(metadata.pages);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw validationError("Image dimensions are invalid");
  }
  if (!Number.isSafeInteger(pages) || pages < 1 || width > maxPixels / height / pages) {
    throw validationError("Image exceeds the maximum pixel count");
  }

  return {
    extension: detected.ext === "jpeg" ? "jpg" : detected.ext,
    mimeType: detected.mime,
    width,
    height,
    sha256: crypto.createHash("sha256").update(file.buffer).digest("hex")
  };
}

module.exports = { validateImageFile };
