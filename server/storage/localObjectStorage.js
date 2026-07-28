const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

function createLocalObjectStorage(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, "objects"));
  const publicBasePath = String(options.publicBasePath || "/local-objects").replace(/\/$/, "");
  const prefix = String(options.prefix || "frame/");

  function resolveKey(key) {
    const normalizedKey = String(key || "");
    if (!normalizedKey.startsWith(prefix)) throw new Error(`Object key must start with ${prefix} frame prefix`);

    const resolved = path.resolve(rootDir, ...normalizedKey.split("/"));
    if (!resolved.startsWith(`${rootDir}${path.sep}`)) throw new Error("Object key must stay within the local storage root directory");
    return resolved;
  }

  function metadataPath(key) {
    return `${path.resolve(rootDir, ".metadata", ...String(key).split("/"))}.json`;
  }

  function putObject({ key, body, contentType, metadata }) {
    const objectPath = resolveKey(key);
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const etag = crypto.createHash("sha256").update(buffer).digest("hex");
    const details = {
      contentType: contentType || "application/octet-stream",
      etag,
      metadata: metadata || {},
      size: buffer.length
    };

    return (async () => {
      const detailsPath = metadataPath(key);
      await fs.mkdir(path.dirname(objectPath), { recursive: true });
      await fs.mkdir(path.dirname(detailsPath), { recursive: true });
      await fs.writeFile(objectPath, buffer);
      await fs.writeFile(detailsPath, JSON.stringify(details));
      return { key, etag, size: buffer.length };
    })();
  }

  function getObject({ key }) {
    const objectPath = resolveKey(key);

    return (async () => {
      const [body, details] = await Promise.all([
        fs.readFile(objectPath),
        fs.readFile(metadataPath(key), "utf8").then(JSON.parse)
      ]);
      return { body, contentType: details.contentType, etag: details.etag };
    })();
  }

  function deleteObject({ key }) {
    const objectPath = resolveKey(key);
    return Promise.all([
      fs.rm(objectPath, { force: true }),
      fs.rm(metadataPath(key), { force: true })
    ]).then(() => undefined);
  }

  function createSignedReadUrl({ key }) {
    resolveKey(key);
    return Promise.resolve(`${publicBasePath}/${key}`);
  }

  function exists({ key }) {
    const objectPath = resolveKey(key);
    return fs.access(objectPath).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
  }

  return { putObject, getObject, deleteObject, createSignedReadUrl, exists };
}

module.exports = { createLocalObjectStorage };
