const crypto = require("crypto");
const fs = require("fs/promises");
const { constants: fsConstants } = require("fs");
const path = require("path");
const { validateImageFile } = require("../middleware/validateImageUpload");
const {
  generationVersionKey,
  referenceSourceKey,
  taskSourceKey
} = require("../storage/objectKeys");
const { storedAssetUrl, storedReferenceUrl } = require("../storage/storedObjectUrls");

const MIGRATED_STATUSES = new Set(["migrated", "rolled_back"]);
const PENDING_STATUSES = new Set(["created", "verified"]);

function migrationError(code, message) {
  return Object.assign(new Error(message), { code });
}

function sha256(body) {
  return crypto.createHash("sha256").update(body).digest("hex");
}

function recordIdentity(record) {
  return String(record?.id || "").trim();
}

function checkpointIdentity(entry) {
  return `${entry.collection}\u0000${entry.id}`;
}

function isLegacyUpload(record) {
  return !String(record?.objectKey || "").trim()
    && String(record?.url || "").trim().startsWith("/uploads/");
}

function generatedDescriptor(record, database) {
  const versions = (database.generatedVersions || []).filter((version) => version.assetId === record.id);
  const isGenerated = record.type === "generated_output" || versions.length > 0;
  if (!isGenerated) return null;
  if (versions.length !== 1) {
    throw migrationError("MIGRATION_RELATIONSHIP_ERROR", `Cannot determine generated relationship for assets/${record.id}`);
  }

  const version = versions[0];
  const job = (database.generationJobs || []).find((candidate) => candidate.id === version.jobId);
  const taskId = String(version.taskId || "").trim();
  const slotId = String(version.slotId || "").trim();
  const matchingSlots = (job?.slots || []).filter((slot) => (
    slot.id === slotId && slot.versionId === version.id && slot.assetId === record.id
  ));
  const taskExists = (database.tasks || []).some((task) => task.id === taskId);
  if (!job || !taskExists || !taskId || !slotId || !version.id
    || job.taskId !== taskId || record.taskId !== taskId || matchingSlots.length !== 1) {
    throw migrationError("MIGRATION_RELATIONSHIP_ERROR", `Cannot determine generated relationship for assets/${record.id}`);
  }

  return {
    taskId,
    generationJobId: job.id,
    slotId,
    versionId: version.id
  };
}

function desiredObjectKey(descriptor, database) {
  if (descriptor.collection === "referenceAssets") {
    return referenceSourceKey({ assetId: descriptor.id, extension: descriptor.image.extension });
  }
  const generated = generatedDescriptor(descriptor.record, database);
  if (generated) {
    descriptor.generated = true;
    return generationVersionKey({ ...generated, extension: descriptor.image.extension });
  }
  const taskId = String(descriptor.record.taskId || "").trim();
  if (!taskId) {
    throw migrationError("MIGRATION_RELATIONSHIP_ERROR", `Cannot determine task relationship for assets/${descriptor.id}`);
  }
  return taskSourceKey({ taskId, assetId: descriptor.id, extension: descriptor.image.extension });
}

function canonicalDescriptor(records) {
  return [...records].sort((left, right) => {
    const leftRank = left.collection === "referenceAssets" ? 0 : 1;
    const rightRank = right.collection === "referenceAssets" ? 0 : 1;
    return leftRank - rightRank || checkpointIdentity(left).localeCompare(checkpointIdentity(right));
  })[0];
}

async function scanMigrationPlan({ database, objectStorage, uploadsDir }) {
  const { createImageContentService } = require("../services/imageContentService");
  const imageReader = createImageContentService({ objectStorage, uploadsDir });
  const records = [];

  for (const collection of ["referenceAssets", "assets"]) {
    for (const record of database[collection] || []) {
      if (!isLegacyUpload(record)) continue;
      const id = recordIdentity(record);
      if (!id) throw migrationError("MIGRATION_RECORD_ERROR", `Legacy ${collection} record has no business ID`);
      const url = String(record.url || "").trim();
      const sourceName = url.slice("/uploads/".length);
      if (!sourceName || path.basename(sourceName) !== sourceName) {
        throw migrationError("MIGRATION_PATH_ERROR", `Legacy image URL is not supported for ${collection}/${id}`);
      }
      const sourcePath = path.resolve(uploadsDir, sourceName);
      if (path.dirname(sourcePath) !== path.resolve(uploadsDir)) {
        throw migrationError("MIGRATION_PATH_ERROR", `Legacy image path is not contained for ${collection}/${id}`);
      }
      const file = await imageReader.readImageAsset(record);
      const image = await validateImageFile({
        buffer: file.body,
        mimetype: file.mimeType,
        originalname: sourceName
      });
      const descriptor = {
        collection,
        id,
        record,
        sourcePath,
        sourceUrl: url,
        body: file.body,
        image,
        sha256: image.sha256
      };
      descriptor.desiredObjectKey = desiredObjectKey(descriptor, database);
      records.push(descriptor);
    }
  }

  const grouped = new Map();
  for (const descriptor of records) {
    const groupIdentity = descriptor.generated
      ? `generated:${descriptor.desiredObjectKey}`
      : `source:${descriptor.sha256}`;
    if (!grouped.has(groupIdentity)) grouped.set(groupIdentity, []);
    grouped.get(groupIdentity).push(descriptor);
  }

  const groups = [...grouped.values()].map((groupRecords) => {
    const canonical = canonicalDescriptor(groupRecords);
    return {
      records: groupRecords,
      body: canonical.body,
      image: canonical.image,
      sha256: canonical.sha256,
      objectKey: canonical.desiredObjectKey
    };
  }).sort((left, right) => left.objectKey.localeCompare(right.objectKey));

  const keys = new Map();
  for (const group of groups) {
    const previousHash = keys.get(group.objectKey);
    if (previousHash && previousHash !== group.sha256) {
      throw migrationError("MIGRATION_OBJECT_CONFLICT", `Object key conflict at ${group.objectKey}`);
    }
    keys.set(group.objectKey, group.sha256);
  }

  return { records, groups };
}

async function inspectExistingObject(objectStorage, group) {
  let exists;
  try {
    exists = await objectStorage.exists({ key: group.objectKey });
  } catch {
    throw migrationError("MIGRATION_STORAGE_ERROR", `Could not inspect object ${group.objectKey}`);
  }
  if (!exists) return { exists: false };

  let object;
  try {
    object = await objectStorage.getObject({ key: group.objectKey });
  } catch {
    throw migrationError("MIGRATION_STORAGE_ERROR", `Could not verify object ${group.objectKey}`);
  }
  if (!Buffer.isBuffer(object?.body)
    || object.body.length !== group.body.length
    || sha256(object.body) !== group.sha256) {
    throw migrationError("MIGRATION_OBJECT_CONFLICT", `Existing object conflict at ${group.objectKey}`);
  }
  return { exists: true };
}

function validateCheckpointEntry(entry) {
  if (!entry || !["referenceAssets", "assets"].includes(entry.collection)
    || !String(entry.id || "") || !path.isAbsolute(String(entry.sourcePath || ""))
    || !String(entry.objectKey || "") || !/^[a-f0-9]{64}$/.test(String(entry.sha256 || ""))
    || !String(entry.status || "")) {
    throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Checkpoint contains an invalid entry");
  }
  return entry;
}

async function prepareCheckpoint(checkpointPath) {
  if (!path.isAbsolute(String(checkpointPath || ""))) {
    throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Apply requires an absolute checkpoint file");
  }
  const parent = path.dirname(checkpointPath);
  let parentStats;
  try {
    parentStats = await fs.lstat(parent);
  } catch {
    throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Checkpoint parent directory must already exist");
  }
  if (!parentStats.isDirectory() || parentStats.isSymbolicLink()) {
    throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Checkpoint parent must be an explicit real directory");
  }

  let content;
  try {
    const stats = await fs.lstat(checkpointPath);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Checkpoint must be a regular file");
    }
    content = await fs.readFile(checkpointPath);
  } catch (error) {
    if (error.code === "ENOENT") {
      const handle = await fs.open(checkpointPath, "wx", 0o600);
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDirectory(parent);
      return { latest: new Map() };
    }
    throw error;
  }

  const latest = new Map();
  const lastNewline = content.lastIndexOf(10);
  const hasTrailingFragment = content.length > 0 && lastNewline !== content.length - 1;
  let completeBytes = hasTrailingFragment ? content.subarray(0, lastNewline + 1) : content;
  let trailingEntry;
  if (hasTrailingFragment) {
    const trailingText = content.subarray(lastNewline + 1).toString("utf8");
    try {
      trailingEntry = validateCheckpointEntry(JSON.parse(trailingText));
    } catch {
      const handle = await fs.open(checkpointPath, "r+");
      try {
        await handle.truncate(lastNewline + 1);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
  }
  for (const line of completeBytes.toString("utf8").split("\n").filter(Boolean)) {
    const entry = validateCheckpointEntry(JSON.parse(line));
    latest.set(checkpointIdentity(entry), entry);
  }
  if (trailingEntry) {
    const handle = await fs.open(checkpointPath, "a");
    try {
      await handle.write("\n");
      await handle.sync();
    } finally {
      await handle.close();
    }
    latest.set(checkpointIdentity(trailingEntry), trailingEntry);
  }
  return { latest };
}

async function syncDirectory(directoryPath) {
  const handle = await fs.open(directoryPath, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (!(process.platform === "win32" && error.code === "EPERM")) throw error;
  } finally {
    await handle.close();
  }
}

async function appendCheckpoint(checkpointPath, entry) {
  validateCheckpointEntry(entry);
  const noFollow = Number.isInteger(fsConstants.O_NOFOLLOW) ? fsConstants.O_NOFOLLOW : 0;
  const flags = fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_WRONLY | noFollow;
  const handle = await fs.open(checkpointPath, flags, 0o600);
  try {
    await handle.write(`${JSON.stringify(entry)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function checkpointEntry(descriptor, objectKey, status) {
  return {
    collection: descriptor.collection,
    id: descriptor.id,
    sourcePath: descriptor.sourcePath,
    objectKey,
    sha256: descriptor.sha256,
    status
  };
}

function storedUrl(descriptor) {
  return descriptor.collection === "referenceAssets"
    ? storedReferenceUrl(descriptor.id)
    : storedAssetUrl(descriptor.id);
}

function patchRecord(record, descriptor, group, storageType, bucket) {
  const url = storedUrl(descriptor);
  return {
    ...record,
    storageType,
    bucket,
    objectKey: group.objectKey,
    sha256: group.sha256,
    size: group.body.length,
    mimeType: group.image.mimeType,
    width: group.image.width,
    height: group.image.height,
    url,
    thumbnailUrl: url
  };
}

async function patchGroup({ patchRecords, group, storageType, bucket }) {
  await patchRecords({ group, storageType, bucket });
}

const MIGRATION_COLLECTIONS = ["referenceAssets", "assets", "tasks", "generationJobs", "generatedVersions"];

async function readMigrationDatabase(pool) {
  const result = await pool.query(
    "SELECT collection, data FROM records WHERE collection = ANY($1::text[])",
    [MIGRATION_COLLECTIONS]
  );
  const database = Object.fromEntries(MIGRATION_COLLECTIONS.map((collection) => [collection, []]));
  for (const row of result.rows) database[row.collection].push(row.data);
  return database;
}

function migrationPatch(descriptor, group, storageType, bucket) {
  const patched = patchRecord(descriptor.record, descriptor, group, storageType, bucket);
  return {
    storageType: patched.storageType,
    bucket: patched.bucket,
    objectKey: patched.objectKey,
    sha256: patched.sha256,
    size: patched.size,
    mimeType: patched.mimeType,
    width: patched.width,
    height: patched.height,
    url: patched.url,
    thumbnailUrl: patched.thumbnailUrl
  };
}

function isTargetMigrationState(record, descriptor, group, storageType, bucket) {
  if (!record) return false;
  return Object.entries(migrationPatch(descriptor, group, storageType, bucket))
    .every(([field, value]) => record[field] === value);
}

function createPostgresPatchRecords(pool) {
  return async function patchRecords({ group, storageType, bucket }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const descriptor of group.records) {
        const result = await client.query(
          `UPDATE records
           SET data = data || $4::jsonb,
               updated_at = CURRENT_TIMESTAMP
           WHERE collection = $1
             AND id = $2
             AND COALESCE(data->>'objectKey', '') = ''
             AND data->>'url' = $3
           RETURNING data`,
          [
            descriptor.collection,
            descriptor.id,
            descriptor.sourceUrl,
            JSON.stringify(migrationPatch(descriptor, group, storageType, bucket))
          ]
        );
        if (result.rowCount === 1) continue;

        const current = await client.query(
          "SELECT data FROM records WHERE collection = $1 AND id = $2 FOR UPDATE",
          [descriptor.collection, descriptor.id]
        );
        const record = current.rows[0]?.data;
        if (isTargetMigrationState(record, descriptor, group, storageType, bucket)) continue;
        throw migrationError(
          "MIGRATION_RECORD_CONFLICT",
          `Record changed during migration: ${descriptor.collection}/${descriptor.id}`
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
}

async function reconcilePendingCheckpoint({ checkpointPath, latest, database, objectStorage }) {
  let recoveredRecords = 0;
  const uncertainIdentities = new Set([...latest.values()]
    .filter((entry) => entry.status === "commit_uncertain")
    .map((entry) => `${entry.objectKey}\u0000${entry.sha256}`));
  for (const uncertainIdentity of uncertainIdentities) {
    const entries = [...latest.values()].filter((entry) => (
      `${entry.objectKey}\u0000${entry.sha256}` === uncertainIdentity
    ));
    const states = entries.map((entry) => {
      const record = (database[entry.collection] || []).find((candidate) => candidate.id === entry.id);
      if (record?.objectKey === entry.objectKey && record?.sha256 === entry.sha256) return "migrated";
      if (record && !String(record.objectKey || "").trim()) return "legacy";
      return "conflict";
    });
    if (states.every((state) => state === "legacy")) continue;
    if (!states.every((state) => state === "migrated")) {
      throw migrationError("MIGRATION_COMMIT_UNCERTAIN", "Checkpoint has a mixed or conflicting commit outcome");
    }
    const first = entries[0];
    let object;
    try {
      object = await objectStorage.getObject({ key: first.objectKey });
    } catch {
      throw migrationError("MIGRATION_STORAGE_ERROR", "Checkpoint object is unavailable after an uncertain commit");
    }
    const expectedSize = (database[first.collection] || []).find((record) => record.id === first.id)?.size;
    if (!Buffer.isBuffer(object?.body) || sha256(object.body) !== first.sha256
      || (Number.isSafeInteger(expectedSize) && object.body.length !== expectedSize)) {
      throw migrationError("MIGRATION_OBJECT_CONFLICT", `Checkpoint object conflict at ${first.objectKey}`);
    }
    for (const entry of entries) {
      if (entry.status === "migrated") continue;
      const migrated = { ...entry, status: "migrated" };
      await appendCheckpoint(checkpointPath, migrated);
      latest.set(checkpointIdentity(migrated), migrated);
      recoveredRecords += 1;
    }
  }
  for (const entry of latest.values()) {
    if (!PENDING_STATUSES.has(entry.status)) continue;
    const record = (database[entry.collection] || []).find((candidate) => candidate.id === entry.id);
    if (!record || !String(record.objectKey || "").trim()) continue;
    if (record.objectKey !== entry.objectKey || record.sha256 !== entry.sha256) {
      throw migrationError("MIGRATION_RECORD_CONFLICT", `Checkpoint conflicts with ${entry.collection}/${entry.id}`);
    }
    let object;
    try {
      object = await objectStorage.getObject({ key: entry.objectKey });
    } catch {
      throw migrationError("MIGRATION_STORAGE_ERROR", `Checkpoint object is unavailable for ${entry.collection}/${entry.id}`);
    }
    if (!Buffer.isBuffer(object?.body) || sha256(object.body) !== entry.sha256
      || (Number.isSafeInteger(record.size) && object.body.length !== record.size)) {
      throw migrationError("MIGRATION_OBJECT_CONFLICT", `Checkpoint object conflict at ${entry.objectKey}`);
    }
    const migrated = { ...entry, status: "migrated" };
    await appendCheckpoint(checkpointPath, migrated);
    latest.set(checkpointIdentity(migrated), migrated);
    recoveredRecords += 1;
  }
  return recoveredRecords;
}

function patchOutcome(database, group, storageType, bucket) {
  const states = group.records.map((descriptor) => {
    const record = (database[descriptor.collection] || []).find((candidate) => candidate.id === descriptor.id);
    if (isTargetMigrationState(record, descriptor, group, storageType, bucket)) return "migrated";
    if (record && !String(record.objectKey || "").trim()
      && String(record.url || "").trim() === descriptor.sourceUrl) return "legacy";
    return "conflict";
  });
  if (states.every((state) => state === "migrated")) return "committed";
  if (states.every((state) => state === "legacy")) return "not_committed";
  return "uncertain";
}

async function resolvePatchOutcome(readDatabase, group, storageType, bucket) {
  try {
    return patchOutcome(await readDatabase(), group, storageType, bucket);
  } catch {
    return "uncertain";
  }
}

async function appendGroupStatus(checkpointPath, latest, group, status) {
  for (const descriptor of group.records) {
    const entry = checkpointEntry(descriptor, group.objectKey, status);
    await appendCheckpoint(checkpointPath, entry);
    latest.set(checkpointIdentity(entry), entry);
  }
}

async function createOrVerifyObject(objectStorage, group) {
  try {
    await objectStorage.putObject({
      key: group.objectKey,
      body: group.body,
      contentType: group.image.mimeType,
      metadata: { sha256: group.sha256, size: String(group.body.length) },
      ifAbsent: true
    });
  } catch {
    const inspected = await inspectExistingObject(objectStorage, group);
    if (!inspected.exists) {
      throw migrationError("MIGRATION_STORAGE_ERROR", `Could not create object ${group.objectKey}`);
    }
    return { created: false };
  }
  try {
    await inspectExistingObject(objectStorage, group);
  } catch (error) {
    await objectStorage.deleteObject({ key: group.objectKey }).catch(() => undefined);
    throw error;
  }
  return { created: true };
}

async function migrateLocalImages(options) {
  const mode = options?.mode === "apply" ? "apply" : "dry-run";
  const readDatabase = options?.readDatabase;
  const patchRecords = options?.patchRecords;
  const objectStorage = options?.objectStorage;
  const uploadsDir = path.resolve(String(options?.uploadsDir || ""));
  const storageType = String(options?.storageType || "").trim();
  const bucket = String(options?.bucket || "").trim();
  if (typeof readDatabase !== "function" || (mode === "apply" && typeof patchRecords !== "function") || !objectStorage) {
    throw migrationError("MIGRATION_CONFIGURATION_ERROR", "Migration dependencies are required");
  }
  if (!storageType || !bucket) {
    throw migrationError("MIGRATION_CONFIGURATION_ERROR", "Storage type and bucket are required");
  }

  let checkpoint;
  if (mode === "apply") checkpoint = await prepareCheckpoint(options.checkpointPath);
  const database = await readDatabase();
  const recoveredRecords = mode === "apply"
    ? await reconcilePendingCheckpoint({
      checkpointPath: options.checkpointPath,
      latest: checkpoint.latest,
      database,
      objectStorage
    })
    : 0;
  const plan = await scanMigrationPlan({ database, objectStorage, uploadsDir });
  const inspections = new Map();
  for (const group of plan.groups) {
    inspections.set(group.objectKey, await inspectExistingObject(objectStorage, group));
  }

  const summary = {
    mode,
    records: plan.records.length,
    plannedObjects: plan.groups.length,
    wouldUploadObjects: [...inspections.values()].filter((inspection) => !inspection.exists).length,
    uploadedObjects: 0,
    reusedObjects: [...inspections.values()].filter((inspection) => inspection.exists).length,
    patchedRecords: 0,
    recoveredRecords
  };
  if (mode !== "apply") return summary;

  for (const group of plan.groups) {
    const inspection = inspections.get(group.objectKey);
    const persistence = inspection.exists ? { created: false } : await createOrVerifyObject(objectStorage, group);
    const readyStatus = persistence.created ? "created" : "verified";
    try {
      for (const descriptor of group.records) {
        const ready = checkpointEntry(descriptor, group.objectKey, readyStatus);
        const previous = checkpoint.latest.get(checkpointIdentity(ready));
        if (!previous || MIGRATED_STATUSES.has(previous.status)
          || previous.objectKey !== ready.objectKey || previous.sha256 !== ready.sha256) {
          await appendCheckpoint(options.checkpointPath, ready);
          checkpoint.latest.set(checkpointIdentity(ready), ready);
        }
      }
    } catch (checkpointError) {
      if (persistence.created) {
        await objectStorage.deleteObject({ key: group.objectKey }).catch(() => undefined);
      }
      await appendGroupStatus(
        options.checkpointPath,
        checkpoint.latest,
        group,
        "rolled_back"
      ).catch(() => undefined);
      throw checkpointError;
    }

    try {
      await patchGroup({ patchRecords, group, storageType, bucket });
    } catch (patchError) {
      const outcome = await resolvePatchOutcome(readDatabase, group, storageType, bucket);
      if (outcome === "committed") {
        // The COMMIT reached PostgreSQL even though its acknowledgement did not reach this process.
      } else if (outcome === "not_committed") {
        if (persistence.created) {
          await objectStorage.deleteObject({ key: group.objectKey }).catch(() => undefined);
        }
        await appendGroupStatus(
          options.checkpointPath,
          checkpoint.latest,
          group,
          "rolled_back"
        ).catch(() => undefined);
        throw patchError;
      } else {
        await appendGroupStatus(
          options.checkpointPath,
          checkpoint.latest,
          group,
          "commit_uncertain"
        ).catch(() => undefined);
        throw migrationError(
          "MIGRATION_COMMIT_UNCERTAIN",
          `Database commit outcome is uncertain for ${group.objectKey}`
        );
      }
    }

    await appendGroupStatus(options.checkpointPath, checkpoint.latest, group, "migrated");
    summary.uploadedObjects += persistence.created ? 1 : 0;
    summary.patchedRecords += group.records.length;
  }
  return summary;
}

function parseArguments(argv) {
  let apply = false;
  let dryRun = false;
  let checkpointPath;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--apply" && !apply) {
      apply = true;
    } else if (argument === "--dry-run" && !dryRun) {
      dryRun = true;
    } else if (argument === "--checkpoint" && checkpointPath === undefined) {
      checkpointPath = argv[index + 1];
      index += 1;
    } else {
      throw migrationError("MIGRATION_ARGUMENT_ERROR", `Unknown or duplicate argument: ${argument}`);
    }
  }
  if (apply && dryRun) {
    throw migrationError("MIGRATION_ARGUMENT_ERROR", "Choose either --dry-run or --apply");
  }
  if (apply && !path.isAbsolute(String(checkpointPath || ""))) {
    throw migrationError("MIGRATION_CHECKPOINT_ERROR", "Apply requires an absolute checkpoint file");
  }
  if (!apply && checkpointPath !== undefined) {
    throw migrationError("MIGRATION_ARGUMENT_ERROR", "Checkpoint is accepted only with --apply");
  }
  return { mode: apply ? "apply" : "dry-run", checkpointPath };
}

async function runCli(argv = process.argv.slice(2)) {
  const parsed = parseArguments(argv);
  const configuredStorageType = String(process.env.OBJECT_STORAGE_DRIVER || "");
  const configuredBucket = String(process.env.OSS_BUCKET || "");
  const configuredPrefix = String(process.env.OSS_PREFIX || "");
  if (parsed.mode === "apply" && (configuredStorageType !== "oss"
    || configuredBucket !== "heci-002" || configuredPrefix !== "frame/")) {
    throw migrationError(
      "MIGRATION_CONFIGURATION_ERROR",
      "Apply requires OBJECT_STORAGE_DRIVER=oss, OSS_BUCKET=heci-002, and OSS_PREFIX=frame/"
    );
  }
  const storageRepository = require("../repositories/storageRepository");
  if (storageRepository.getStorageDriverName() !== "postgres") {
    throw migrationError("MIGRATION_CONFIGURATION_ERROR", "Image migration requires PostgreSQL storage");
  }
  const repository = require("../repositories/postgresRepository");
  const pool = repository.getPool();
  const { uploadsDir } = require("../config/storagePaths");
  const { createObjectStorage } = require("../storage/objectStorage");
  const storageType = configuredStorageType || "local";
  const bucket = configuredBucket || (storageType === "local" ? "local" : "");
  try {
    return await migrateLocalImages({
      ...parsed,
      readDatabase: () => readMigrationDatabase(pool),
      patchRecords: createPostgresPatchRecords(pool),
      objectStorage: createObjectStorage(),
      uploadsDir,
      storageType,
      bucket
    });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runCli().then((summary) => {
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  }).catch((error) => {
    const safeCodes = new Set([
      "IMAGE_ASSET_TOO_LARGE",
      "IMAGE_ASSET_UNAVAILABLE",
      "MIGRATION_ARGUMENT_ERROR",
      "MIGRATION_CHECKPOINT_ERROR",
      "MIGRATION_COMMIT_UNCERTAIN",
      "MIGRATION_CONFIGURATION_ERROR",
      "MIGRATION_OBJECT_CONFLICT",
      "MIGRATION_PATH_ERROR",
      "MIGRATION_RECORD_CONFLICT",
      "MIGRATION_RECORD_ERROR",
      "MIGRATION_RELATIONSHIP_ERROR",
      "MIGRATION_STORAGE_ERROR",
      "VALIDATION_ERROR"
    ]);
    const code = safeCodes.has(error?.code) ? error.code : "MIGRATION_FAILED";
    const message = safeCodes.has(error?.code) ? error.message : "Image storage migration failed";
    process.stderr.write(`${JSON.stringify({ ok: false, code, message })}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  createPostgresPatchRecords,
  migrateLocalImages,
  parseArguments,
  readMigrationDatabase,
  runCli
};
