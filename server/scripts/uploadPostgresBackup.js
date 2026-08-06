const crypto = require("crypto");
const fsSync = require("fs");
const fsPromises = require("fs/promises");
const path = require("path");
const { backupKey } = require("../storage/objectKeys");

const BACKUP_KEY_PATTERN = /^frame\/backups\/postgres\/(\d{4})\/(\d{2})\/(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\.sql\.gz$/;

function validateBackupKey(value) {
  const key = String(value || "");
  const match = key.match(BACKUP_KEY_PATTERN);
  if (!match) throw new Error("Object key must be an approved PostgreSQL backup key");
  const [, yearPath, monthPath, year, month, day, hour, minute, second] = match;
  if (yearPath !== year || monthPath !== month) throw new Error("Object key must be an approved PostgreSQL backup key");
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`);
  if (Number.isNaN(date.getTime()) || backupKey(date) !== key) {
    throw new Error("Object key must be an approved PostgreSQL backup key");
  }
  return key;
}

function assertProductionStorageConfiguration(environment) {
  if (environment.NODE_ENV !== "production") return;
  if (environment.OBJECT_STORAGE_DRIVER !== "oss"
      || environment.OSS_BUCKET !== "heci-002"
      || environment.OSS_PREFIX !== "frame/") {
    throw new Error("Production backups require the approved private object storage configuration");
  }
}

async function digestStream(stream) {
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    hash.update(buffer);
  }
  return { bytes, sha256: hash.digest("hex") };
}

async function uploadPostgresBackup(input, dependencies = {}) {
  const fileSystem = dependencies.fs || fsPromises;
  const environment = dependencies.env || process.env;
  const sourcePath = String(input?.sourcePath || "");
  const objectKey = validateBackupKey(input?.objectKey);
  if (!path.isAbsolute(sourcePath)) throw new Error("Backup source path must be absolute");
  if (!sourcePath.endsWith(".sql.gz")) throw new Error("Backup source path must end with .sql.gz");
  assertProductionStorageConfiguration(environment);

  const sourceStats = await fileSystem.lstat(sourcePath);
  if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) {
    throw new Error("Backup source path must be an existing regular file");
  }
  const createReadStream = dependencies.createReadStream || fsSync.createReadStream;
  const sourceDigest = await digestStream(createReadStream(sourcePath));
  if (sourceDigest.bytes !== sourceStats.size) throw new Error("Backup source changed while hashing");
  const { sha256 } = sourceDigest;
  const objectStorage = dependencies.objectStorage
    || require("../storage/objectStorage").createObjectStorage();

  await objectStorage.putFile({
    key: objectKey,
    filePath: sourcePath,
    contentType: "application/gzip",
    metadata: { sha256 },
    ifAbsent: true
  });
  if (!await objectStorage.exists({ key: objectKey })) {
    throw new Error("PostgreSQL backup upload verification failed");
  }
  const verified = await objectStorage.getObjectStream({ key: objectKey });
  const verifiedDigest = await digestStream(verified.body);
  if (verifiedDigest.bytes !== sourceStats.size || verifiedDigest.sha256 !== sha256) {
    throw new Error("PostgreSQL backup bytes failed digest verification");
  }
  return { objectKey, bytes: sourceStats.size, sha256 };
}

async function main(argv = process.argv, dependencies = {}) {
  const log = dependencies.log || console.log;
  const error = dependencies.error || console.error;
  const [, , sourcePath, objectKey, ...extra] = argv;
  if (!sourcePath || !objectKey || extra.length) {
    error("Usage: uploadPostgresBackup.js <absolute-path> <object-key>");
    return 2;
  }
  try {
    const result = await uploadPostgresBackup({ sourcePath, objectKey }, dependencies);
    log(JSON.stringify({ service: "postgres-backup-upload", status: "ok", bytes: result.bytes, sha256: result.sha256 }));
    return 0;
  } catch (_error) {
    error("PostgreSQL backup upload failed");
    return 1;
  }
}

module.exports = { validateBackupKey, assertProductionStorageConfiguration, uploadPostgresBackup, main };

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}
