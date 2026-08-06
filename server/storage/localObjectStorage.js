const crypto = require("crypto");
const fsSync = require("fs");
const fs = require("fs/promises");
const path = require("path");
const { storageDir } = require("../config/storagePaths");

function createLocalObjectStorage(options = {}) {
  const rootDir = path.resolve(options.rootDir || path.join(storageDir, "objects"));
  const publicBasePath = String(options.publicBasePath || "/local-objects").replace(/\/$/, "");
  const prefix = String(options.prefix || "frame/");

  function resolveKey(key) {
    const normalizedKey = String(key || "");
    if (!normalizedKey.startsWith(prefix)) throw new Error(`Object key must start with ${prefix} frame prefix`);
    if (path.posix.isAbsolute(normalizedKey) || path.win32.isAbsolute(normalizedKey)) {
      throw new Error("Object key must not be an absolute path");
    }
    if (normalizedKey.includes("\\")) throw new Error("Object key must not contain backslashes");
    if (normalizedKey.split("/").some((segment) => segment === "." || segment === "..")) {
      throw new Error("Object key must not contain relative path segments");
    }

    const resolved = path.resolve(rootDir, ...normalizedKey.split("/"));
    if (!resolved.startsWith(`${rootDir}${path.sep}`)) throw new Error("Object key must stay within the local storage root directory");
    return resolved;
  }

  function metadataPath(key) {
    return `${path.resolve(rootDir, ".metadata", ...String(key).split("/"))}.json`;
  }

  async function rejectLinkedPath(targetPath) {
    const relative = path.relative(rootDir, targetPath);
    let current = rootDir;

    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      try {
        const stats = await fs.lstat(current);
        if (stats.isSymbolicLink()) throw new Error("Object path must not contain a symbolic link or junction");
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
    }
  }

  function rejectLinkedPaths(objectPath, detailsPath) {
    return Promise.all([rejectLinkedPath(objectPath), rejectLinkedPath(detailsPath)]);
  }

  function putObject({ key, body, contentType, metadata, ifAbsent = false }) {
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
      await rejectLinkedPaths(objectPath, detailsPath);
      await fs.mkdir(path.dirname(objectPath), { recursive: true });
      await fs.mkdir(path.dirname(detailsPath), { recursive: true });
      let createdObject = false;
      try {
        if (ifAbsent) {
          const handle = await fs.open(objectPath, "wx");
          createdObject = true;
          try {
            await handle.writeFile(buffer);
          } finally {
            await handle.close();
          }
        } else {
          await fs.writeFile(objectPath, buffer);
        }
        await fs.writeFile(detailsPath, JSON.stringify(details));
      } catch (error) {
        if (createdObject) {
          await Promise.all([
            fs.rm(objectPath, { force: true }),
            fs.rm(detailsPath, { force: true })
          ]).catch(() => undefined);
        }
        throw error;
      }
      return { key, etag, size: buffer.length };
    })();
  }

  function putFile({ key, filePath, contentType, metadata, ifAbsent = false }) {
    const objectPath = resolveKey(key);

    return (async () => {
      const sourceStats = await fs.lstat(filePath);
      if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) throw new Error("Object source must be a regular file");
      const hash = crypto.createHash("sha256");
      for await (const chunk of fsSync.createReadStream(filePath)) hash.update(chunk);
      const etag = hash.digest("hex");
      const detailsPath = metadataPath(key);
      const temporaryPath = `${objectPath}.${crypto.randomUUID()}.tmp`;
      const details = {
        contentType: contentType || "application/octet-stream",
        etag,
        metadata: metadata || {},
        size: sourceStats.size
      };
      await rejectLinkedPaths(objectPath, detailsPath);
      await fs.mkdir(path.dirname(objectPath), { recursive: true });
      await fs.mkdir(path.dirname(detailsPath), { recursive: true });
      let published = false;
      try {
        await fs.copyFile(filePath, temporaryPath, fsSync.constants.COPYFILE_EXCL);
        if (ifAbsent) await fs.link(temporaryPath, objectPath);
        else await fs.rename(temporaryPath, objectPath);
        published = true;
        await fs.rm(temporaryPath, { force: true });
        await fs.writeFile(detailsPath, JSON.stringify(details));
      } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
        if (published) {
          await Promise.all([fs.rm(objectPath, { force: true }), fs.rm(detailsPath, { force: true })]).catch(() => undefined);
        }
        throw error;
      }
      return { key, etag, size: sourceStats.size };
    })();
  }

  function getObject({ key }) {
    const objectPath = resolveKey(key);

    return (async () => {
      const detailsPath = metadataPath(key);
      await rejectLinkedPaths(objectPath, detailsPath);
      const [body, details] = await Promise.all([
        fs.readFile(objectPath),
        fs.readFile(detailsPath, "utf8").then(JSON.parse)
      ]);
      return { body, contentType: details.contentType, etag: details.etag };
    })();
  }

  function getObjectStream({ key }) {
    const objectPath = resolveKey(key);

    return (async () => {
      const detailsPath = metadataPath(key);
      await rejectLinkedPaths(objectPath, detailsPath);
      const details = await fs.readFile(detailsPath, "utf8").then(JSON.parse);
      return {
        body: fsSync.createReadStream(objectPath),
        contentType: details.contentType,
        etag: details.etag,
        metadata: details.metadata,
        size: details.size
      };
    })();
  }

  function deleteObject({ key }) {
    const objectPath = resolveKey(key);
    const detailsPath = metadataPath(key);
    return rejectLinkedPaths(objectPath, detailsPath).then(() => Promise.all([
      fs.rm(objectPath, { force: true }),
      fs.rm(detailsPath, { force: true })
    ])).then(() => undefined);
  }

  function createSignedReadUrl({ key }) {
    const objectPath = resolveKey(key);
    return rejectLinkedPath(objectPath).then(() => `${publicBasePath}/${key}`);
  }

  function exists({ key }) {
    const objectPath = resolveKey(key);
    return rejectLinkedPath(objectPath).then(() => fs.access(objectPath)).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
  }

  return { putObject, putFile, getObject, getObjectStream, deleteObject, createSignedReadUrl, exists };
}

module.exports = { createLocalObjectStorage };
