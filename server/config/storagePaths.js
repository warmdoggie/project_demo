const path = require("path");

const storageDir = path.resolve(process.env.STORAGE_DIR || path.join(__dirname, "..", "storage"));
const uploadsDir = path.join(storageDir, "uploads");

module.exports = {
  storageDir,
  uploadsDir
};
