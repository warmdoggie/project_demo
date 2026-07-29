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

function detectedImageType(buffer) {
  if (buffer.length >= 24
    && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    && buffer.subarray(12, 16).toString("ascii") === "IHDR"
    && buffer.readUInt32BE(16) > 0
    && buffer.readUInt32BE(20) > 0) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg", extension: ".jpg" };
  }
  if (buffer.length >= 10 && ["GIF87a", "GIF89a"].includes(buffer.subarray(0, 6).toString("ascii"))
    && buffer.readUInt16LE(6) > 0 && buffer.readUInt16LE(8) > 0) {
    return { mimeType: "image/gif", extension: ".gif" };
  }
  if (buffer.length >= 16
    && buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP"
    && ["VP8 ", "VP8L", "VP8X"].includes(buffer.subarray(12, 16).toString("ascii"))) {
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

const uploadImages = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});

module.exports = {
  detectedImageType,
  uploadImages,
  validateUploadedImageBytes
};
