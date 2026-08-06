const crypto = require("crypto");
const fsSync = require("fs");
const fsPromises = require("fs/promises");
const path = require("path");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");
const { validateBackupKey, assertProductionStorageConfiguration } = require("./uploadPostgresBackup");

const PRODUCTION_RESTORE_ROOT = "/var/backups/frame/restore";

function isMissing(error) {
  return error?.code === "ENOENT";
}

async function assertDestinationAvailable(fileSystem, destinationPath) {
  try {
    await fileSystem.lstat(destinationPath);
    throw new Error("Restore destination already exists; refusing to overwrite it");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function prepareDestinationDirectory(fileSystem, destinationPath, production) {
  const parent = path.dirname(destinationPath);
  if (production) {
    const root = path.resolve(PRODUCTION_RESTORE_ROOT);
    const resolved = path.resolve(destinationPath);
    if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
      throw new Error("Production restore destination must stay within the restore directory");
    }
    const rootStats = await fileSystem.lstat(root).catch((error) => {
      if (isMissing(error)) throw new Error("Production restore directory must already exist");
      throw error;
    });
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      throw new Error("Production restore directory must be a real directory");
    }
  }

  await fileSystem.mkdir(parent, { recursive: true, mode: 0o700 });
  const parentStats = await fileSystem.lstat(parent);
  if (!parentStats.isDirectory() || parentStats.isSymbolicLink()) {
    throw new Error("Restore destination parent must be a real directory");
  }
  if (production) {
    const rootRealPath = await fileSystem.realpath(PRODUCTION_RESTORE_ROOT);
    const parentRealPath = await fileSystem.realpath(parent);
    if (rootRealPath !== path.resolve(PRODUCTION_RESTORE_ROOT)
        || (parentRealPath !== rootRealPath && !parentRealPath.startsWith(`${rootRealPath}${path.sep}`))) {
      throw new Error("Production restore destination must stay within the real restore directory");
    }
  }
}

async function downloadPostgresBackup(input, dependencies = {}) {
  const fileSystem = dependencies.fs || fsPromises;
  const objectKey = validateBackupKey(input?.objectKey);
  const destinationPath = String(input?.destinationPath || "");
  const expectedSha256 = String(input?.expectedSha256 || "");
  const production = input?.production === true;
  if (!path.isAbsolute(destinationPath)) throw new Error("Restore destination path must be absolute");
  if (!destinationPath.endsWith(".sql.gz")) throw new Error("Restore destination path must end with .sql.gz");
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error("A trusted SHA-256 checksum is required");
  if (production) {
    assertProductionStorageConfiguration(dependencies.env || process.env);
  }

  await prepareDestinationDirectory(fileSystem, destinationPath, production);
  await assertDestinationAvailable(fileSystem, destinationPath);
  const objectStorage = dependencies.objectStorage
    || require("../storage/objectStorage").createObjectStorage();
  const downloaded = await objectStorage.getObjectStream({ key: objectKey });

  const randomBytes = dependencies.randomBytes || crypto.randomBytes;
  const temporaryPath = `${destinationPath}.${randomBytes(12).toString("hex")}.tmp`;
  let handle;
  let bytes = 0;
  const hash = crypto.createHash("sha256");
  try {
    const digestingStream = new Transform({
      transform(chunk, _encoding, callback) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        hash.update(buffer);
        callback(null, buffer);
      }
    });
    const createWriteStream = dependencies.createWriteStream || fsSync.createWriteStream;
    await pipeline(downloaded.body, digestingStream, createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }));
    handle = await fileSystem.open(temporaryPath, "r+");
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (!bytes) throw new Error("Downloaded PostgreSQL backup must not be empty");
    const sha256 = hash.digest("hex");
    if (sha256 !== expectedSha256) throw new Error("Downloaded PostgreSQL backup does not match the trusted SHA-256 checksum");
    await assertDestinationAvailable(fileSystem, destinationPath);
    await fileSystem.link(temporaryPath, destinationPath);
    await fileSystem.unlink(temporaryPath);
    return { objectKey, destinationPath, bytes, sha256 };
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await fileSystem.unlink(temporaryPath).catch(() => undefined);
    if (error?.code === "EEXIST") throw new Error("Restore destination already exists; refusing to overwrite it");
    throw error;
  }
}

async function main(argv = process.argv, dependencies = {}) {
  const log = dependencies.log || console.log;
  const error = dependencies.error || console.error;
  const [, , objectKey, destinationPath, expectedSha256, ...extra] = argv;
  if (!objectKey || !destinationPath || !expectedSha256 || extra.length) {
    error("Usage: downloadPostgresBackup.js <object-key> <absolute-path> <expected-sha256>");
    return 2;
  }
  try {
    const result = await downloadPostgresBackup({
      objectKey,
      destinationPath,
      expectedSha256,
      production: (dependencies.env || process.env).NODE_ENV === "production"
    }, dependencies);
    log(JSON.stringify({ service: "postgres-backup-download", status: "ok", bytes: result.bytes, sha256: result.sha256 }));
    return 0;
  } catch (_error) {
    error("PostgreSQL backup download failed");
    return 1;
  }
}

module.exports = { downloadPostgresBackup, main };

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}
