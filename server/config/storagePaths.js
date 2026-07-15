const os = require("os");
const path = require("path");

function defaultStorageDir() {
  if (process.env.STORAGE_DIR) return process.env.STORAGE_DIR;
  if (process.env.VERCEL) return path.join(os.tmpdir(), "frame-storage");
  return path.join(__dirname, "..", "storage");
}

const storageDir = path.resolve(defaultStorageDir());
const uploadsDir = path.join(storageDir, "uploads");

module.exports = {
  storageDir,
  uploadsDir
};
