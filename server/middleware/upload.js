const fs = require("fs");
const path = require("path");
const multer = require("multer");
const sharp = require("sharp");
const { crc32 } = require("zlib");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { uploadsDir } = require("../config/storagePaths");

const allowedMimeTypes = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp"
]);

function extensionFor(file) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if ([".gif", ".jpeg", ".jpg", ".png", ".webp"].includes(ext)) return ext;

  const byMime = {
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
  };
  return byMime[file.mimetype] || "";
}

const storage = multer.diskStorage({
  destination(req, file, callback) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    callback(null, uploadsDir);
  },
  filename(req, file, callback) {
    callback(null, `${createId("upload")}${extensionFor(file)}`);
  }
});

function fileFilter(req, file, callback) {
  if (!allowedMimeTypes.has(file.mimetype)) {
    callback(createHttpError(
      400,
      "VALIDATION_ERROR",
      "Only png, jpg, webp and gif images are supported",
      { fileName: file.originalname || null }
    ));
    return;
  }
  callback(null, true);
}

const detectedImageTypes = Object.freeze({
  gif: { mimeType: "image/gif", extension: ".gif" },
  jpeg: { mimeType: "image/jpeg", extension: ".jpg" },
  png: { mimeType: "image/png", extension: ".png" },
  webp: { mimeType: "image/webp", extension: ".webp" }
});

function positiveLimit(name, fallback) {
  const value = Number(process.env[name] || fallback);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function decodedImageSize(metadata = {}) {
  const width = Number(metadata.width);
  const pages = Math.max(1, Number(metadata.pages) || 1);
  const pageHeight = Number(metadata.pageHeight) || Number(metadata.height) / pages;
  const pixelCount = width * pageHeight * pages;
  if (!Number.isSafeInteger(width) || width < 1
    || !Number.isSafeInteger(pageHeight) || pageHeight < 1
    || !Number.isSafeInteger(pixelCount) || pixelCount < 1) return null;
  return { pages, pixelCount };
}

function validPngCrc(buffer) {
  if (buffer.length < 20
    || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const dataEnd = offset + 8 + length;
    const next = dataEnd + 4;
    if (next > buffer.length
      || buffer.readUInt32BE(dataEnd) !== crc32(buffer.subarray(offset + 4, dataEnd))) return false;
    if (buffer.subarray(offset + 4, offset + 8).toString("ascii") === "IEND") {
      return length === 0 && next === buffer.length;
    }
    offset = next;
  }
  return false;
}

function validGifStructure(buffer) {
  if (buffer.length < 14
    || !["GIF87a", "GIF89a"].includes(buffer.subarray(0, 6).toString("ascii"))
    || buffer.readUInt16LE(6) === 0
    || buffer.readUInt16LE(8) === 0) return false;
  let offset = 13;
  if (buffer[10] & 0x80) offset += 3 * (2 ** ((buffer[10] & 0x07) + 1));
  let sawImage = false;
  const skipSubBlocks = (start) => {
    let cursor = start;
    while (cursor < buffer.length) {
      const length = buffer[cursor++];
      if (length === 0) return cursor;
      cursor += length;
      if (cursor > buffer.length) return -1;
    }
    return -1;
  };
  while (offset < buffer.length) {
    if (buffer[offset] === 0x3b) return sawImage && offset + 1 === buffer.length;
    if (buffer[offset] === 0x21) {
      offset = skipSubBlocks(offset + 2);
      if (offset < 0) return false;
      continue;
    }
    if (buffer[offset] !== 0x2c || offset + 10 > buffer.length) return false;
    const left = buffer.readUInt16LE(offset + 1);
    const top = buffer.readUInt16LE(offset + 3);
    const width = buffer.readUInt16LE(offset + 5);
    const height = buffer.readUInt16LE(offset + 7);
    if (!width || !height || left + width > buffer.readUInt16LE(6) || top + height > buffer.readUInt16LE(8)) return false;
    const packed = buffer[offset + 9];
    offset += 10;
    if (packed & 0x80) offset += 3 * (2 ** ((packed & 0x07) + 1));
    if (offset >= buffer.length || buffer[offset] < 2 || buffer[offset] > 8) return false;
    offset = skipSubBlocks(offset + 1);
    if (offset < 0) return false;
    sawImage = true;
  }
  return false;
}

function validJpegBoundary(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return false;
  let offset = 2;
  let inScan = false;
  while (offset < buffer.length) {
    if (inScan) {
      while (offset + 1 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const next = buffer[offset + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          offset += 2;
          continue;
        }
        inScan = false;
        break;
      }
      if (inScan) return false;
    }
    if (buffer[offset] !== 0xff) return false;
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) return false;
    const marker = buffer[offset++];
    if (marker === 0xd9) return offset === buffer.length;
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) return false;
    if (marker === 0x01) continue;
    if (offset + 2 > buffer.length) return false;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) return false;
    offset += length;
    if (marker === 0xda) inScan = true;
  }
  return false;
}

function validImageBoundary(buffer, format) {
  if (format === "png") return validPngCrc(buffer);
  if (format === "jpeg") return validJpegBoundary(buffer);
  if (format === "gif") return validGifStructure(buffer);
  if (format === "webp") {
    return buffer.length >= 20
      && buffer.subarray(0, 4).toString("ascii") === "RIFF"
      && buffer.subarray(8, 12).toString("ascii") === "WEBP"
      && buffer.readUInt32LE(4) + 8 === buffer.length;
  }
  return false;
}

async function detectedImageType(buffer) {
  const pixelLimit = positiveLimit("UPLOAD_MAX_TOTAL_PIXELS", 40_000_000);
  const pageLimit = positiveLimit("UPLOAD_MAX_TOTAL_PAGES", 100);
  try {
    const image = sharp(buffer, {
      animated: true,
      failOn: "warning",
      limitInputPixels: pixelLimit,
      sequentialRead: true
    });
    const metadata = await image.metadata();
    const type = detectedImageTypes[metadata.format];
    const size = decodedImageSize(metadata);
    if (!type || !size || size.pages > pageLimit || size.pixelCount > pixelLimit
      || !validImageBoundary(buffer, metadata.format)) return null;
    await image.stats();
    return { ...type, ...size };
  } catch (_) {
    return null;
  }
}

async function removeRequestFiles(files) {
  await Promise.all((files || []).filter((file) => file.path).map((file) => fs.promises.unlink(file.path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  })));
}

async function validateUploadedImageBytes(req, res, next) {
  const files = req.files || [];
  try {
    const totalSizeLimit = positiveLimit("UPLOAD_MAX_TOTAL_SIZE", 25 * 1024 * 1024);
    const totalPixelLimit = positiveLimit("UPLOAD_MAX_TOTAL_PIXELS", 40_000_000);
    const totalPageLimit = positiveLimit("UPLOAD_MAX_TOTAL_PAGES", 100);
    const totalSize = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
    if (totalSize > totalSizeLimit) {
      throw createHttpError(400, "VALIDATION_ERROR", "Uploaded images exceed the total size limit", {
        limit: totalSizeLimit,
        totalSize
      });
    }
    const detected = [];
    let totalPixels = 0;
    let totalPages = 0;
    for (const file of files) {
      const type = await detectedImageType(file.buffer || await fs.promises.readFile(file.path));
      if (!type) {
        throw createHttpError(400, "VALIDATION_ERROR", "Uploaded file is not a supported image", {
          fileName: file.originalname || null
        });
      }
      totalPixels += type.pixelCount;
      totalPages += type.pages;
      if (totalPixels > totalPixelLimit || totalPages > totalPageLimit) {
        throw createHttpError(400, "VALIDATION_ERROR", "Uploaded images exceed the decoded image limit", {
          fileName: file.originalname || null,
          totalPages,
          totalPixels,
          totalPageLimit,
          totalPixelLimit
        });
      }
      detected.push(type);
    }
    for (const [index, file] of files.entries()) {
      const type = detected[index];
      if (file.path) {
        const nextPath = path.join(path.dirname(file.path), `${path.parse(file.filename).name}${type.extension}`);
        if (nextPath !== file.path) await fs.promises.rename(file.path, nextPath);
        file.path = nextPath;
        file.filename = path.basename(nextPath);
      }
      file.mimetype = type.mimeType;
      const originalExtension = path.extname(file.originalname || "");
      file.originalname = `${path.basename(file.originalname || file.filename || "upload", originalExtension)}${type.extension}`;
    }
    next();
  } catch (error) {
    try {
      await removeRequestFiles(files);
    } catch (cleanupError) {
      next(cleanupError);
      return;
    }
    next(error);
  }
}

const uploadProductImages = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});

const uploadImages = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});

module.exports = {
  detectedImageType,
  uploadImages,
  uploadProductImages,
  validateUploadedImageBytes
};
