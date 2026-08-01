const crypto = require("crypto");
const fsPromises = require("fs/promises");
const path = require("path");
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
  const production = input?.production === true;
  if (!path.isAbsolute(destinationPath)) throw new Error("Restore destination path must be absolute");
  if (!destinationPath.endsWith(".sql.gz")) throw new Error("Restore destination path must end with .sql.gz");
  if (production) {
    assertProductionStorageConfiguration(dependencies.env || process.env);
  }

  await prepareDestinationDirectory(fileSystem, destinationPath, production);
  await assertDestinationAvailable(fileSystem, destinationPath);
  const objectStorage = dependencies.objectStorage
    || require("../storage/objectStorage").createObjectStorage();
  const downloaded = await objectStorage.getObject({ key: objectKey });
  const body = Buffer.from(downloaded.body);
  if (!body.length) throw new Error("Downloaded PostgreSQL backup must not be empty");

  const randomBytes = dependencies.randomBytes || crypto.randomBytes;
  const temporaryPath = `${destinationPath}.${randomBytes(12).toString("hex")}.tmp`;
  let handle;
  try {
    handle = await fileSystem.open(temporaryPath, "wx", 0o600);
    await handle.writeFile(body);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await assertDestinationAvailable(fileSystem, destinationPath);
    await fileSystem.link(temporaryPath, destinationPath);
    await fileSystem.unlink(temporaryPath);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await fileSystem.unlink(temporaryPath).catch(() => undefined);
    if (error?.code === "EEXIST") throw new Error("Restore destination already exists; refusing to overwrite it");
    throw error;
  }

  return {
    objectKey,
    destinationPath,
    bytes: body.length,
    sha256: crypto.createHash("sha256").update(body).digest("hex")
  };
}

async function main(argv = process.argv, dependencies = {}) {
  const log = dependencies.log || console.log;
  const error = dependencies.error || console.error;
  const [, , objectKey, destinationPath, ...extra] = argv;
  if (!objectKey || !destinationPath || extra.length) {
    error("Usage: downloadPostgresBackup.js <object-key> <absolute-path>");
    return 2;
  }
  try {
    const result = await downloadPostgresBackup({
      objectKey,
      destinationPath,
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
