const fs = require("fs");
const path = require("path");
const multer = require("multer");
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

function validPng(buffer) {
  if (buffer.length < 45 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
  let offset = 8;
  let sawHeader = false;
  let sawImageData = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const next = offset + 12 + length;
    if (next > buffer.length) return false;
    if (!sawHeader) {
      if (type !== "IHDR" || length !== 13 || buffer.readUInt32BE(offset + 8) === 0 || buffer.readUInt32BE(offset + 12) === 0) return false;
      sawHeader = true;
    }
    if (type === "IDAT" && length > 0) sawImageData = true;
    if (type === "IEND") return sawImageData && length === 0 && next === buffer.length;
    offset = next;
  }
  return false;
}

function validGif(buffer) {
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
    const packed = buffer[offset + 9];
    offset += 10;
    if (packed & 0x80) offset += 3 * (2 ** ((packed & 0x07) + 1));
    if (offset >= buffer.length) return false;
    if (offset + 1 >= buffer.length || buffer[offset + 1] === 0) return false;
    offset = skipSubBlocks(offset + 1);
    if (offset < 0) return false;
    sawImage = true;
  }
  return false;
}

function validJpeg(buffer) {
  if (buffer.length < 10 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return false;
  let offset = 2;
  let sawFrame = false;
  let sawScan = false;
  const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) return false;
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) return false;
    const marker = buffer[offset++];
    if (marker === 0xd9) return sawFrame && sawScan && offset === buffer.length;
    if (marker === 0x00 || marker === 0xd8) return false;
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    if (offset + 2 > buffer.length) return false;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) return false;
    if (frameMarkers.has(marker)) {
      if (length < 8 || buffer.readUInt16BE(offset + 3) === 0 || buffer.readUInt16BE(offset + 5) === 0) return false;
      sawFrame = true;
    }
    offset += length;
    if (marker !== 0xda) continue;
    sawScan = true;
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
      break;
    }
  }
  return false;
}

function validWebp(buffer) {
  if (buffer.length < 20
    || buffer.subarray(0, 4).toString("ascii") !== "RIFF"
    || buffer.subarray(8, 12).toString("ascii") !== "WEBP"
    || buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
  let offset = 12;
  let sawImageChunk = false;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString("ascii");
    const length = buffer.readUInt32LE(offset + 4);
    const next = offset + 8 + length + (length % 2);
    if (next > buffer.length) return false;
    const minimumLength = { "VP8 ": 10, VP8L: 5 }[type];
    if (minimumLength && length >= minimumLength) sawImageChunk = true;
    offset = next;
  }
  return sawImageChunk && offset === buffer.length;
}

function detectedImageType(buffer) {
  if (validPng(buffer)) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (validJpeg(buffer)) {
    return { mimeType: "image/jpeg", extension: ".jpg" };
  }
  if (validGif(buffer)) {
    return { mimeType: "image/gif", extension: ".gif" };
  }
  if (validWebp(buffer)) {
    return { mimeType: "image/webp", extension: ".webp" };
  }
  return null;
}

async function removeRequestFiles(files) {
  await Promise.all((files || []).map((file) => fs.promises.unlink(file.path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  })));
}

async function validateUploadedImageBytes(req, res, next) {
  const files = req.files || [];
  try {
    const detected = [];
    for (const file of files) {
      const type = detectedImageType(await fs.promises.readFile(file.path));
      if (!type) {
        throw createHttpError(400, "VALIDATION_ERROR", "Uploaded file is not a supported image", {
          fileName: file.originalname || null
        });
      }
      detected.push(type);
    }
    for (const [index, file] of files.entries()) {
      const type = detected[index];
      const nextPath = path.join(path.dirname(file.path), `${path.parse(file.filename).name}${type.extension}`);
      if (nextPath !== file.path) await fs.promises.rename(file.path, nextPath);
      file.path = nextPath;
      file.filename = path.basename(nextPath);
      file.mimetype = type.mimeType;
      const originalExtension = path.extname(file.originalname || "");
      file.originalname = `${path.basename(file.originalname || file.filename, originalExtension)}${type.extension}`;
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
  storage,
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
