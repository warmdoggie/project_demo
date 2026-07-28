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

const uploadImages = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});

module.exports = {
  uploadImages
};
