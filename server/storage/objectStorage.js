const { createLocalObjectStorage } = require("./localObjectStorage");
const { createOssObjectStorage } = require("./ossObjectStorage");

function createObjectStorage(options = {}) {
  const driver = String(options.driver || process.env.OBJECT_STORAGE_DRIVER || "local").toLowerCase();
  if (driver === "local") return createLocalObjectStorage(options.local);
  if (driver === "oss") return createOssObjectStorage(options.oss);
  throw new Error(`Unsupported object storage driver: ${driver}`);
}

module.exports = { createObjectStorage };
