const multer = require("multer");

const uploadImages = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});

module.exports = {
  uploadImages
};
