const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { Pool } = require("pg");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

const projectRoot = path.join(__dirname, "..", "..");
const migrationPath = path.join(__dirname, "migrateLocalImagesToObjectStorage.js");
const defaultTestDatabaseUrl = "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lWkV5QAAAABJRU5ErkJggg==",
  "base64"
);

function sharedFixture() {
  return {
    tasks: [{ id: "task_shared", title: "Keep this relationship" }],
    referenceAssets: [{
      id: "reference_shared",
      fileName: "shared.png",
      mimeType: "image/png",
      url: "/uploads/shared.png",
      createdBy: "user_reference"
    }],
    assets: [{
      id: "asset_shared",
      taskId: "task_shared",
      referenceAssetId: "reference_shared",
      type: "reference",
      fileName: "shared.png",
      mimeType: "image/png",
      url: "/uploads/shared.png",
      createdBy: "user_asset"
    }]
  };
}

function generatedFixture() {
  return {
    tasks: [{ id: "task_generated", title: "Generated" }],
    assets: [{
      id: "asset_generated",
      taskId: "task_generated",
      type: "generated_output",
      fileName: "generated.png",
      mimeType: "image/png",
      url: "/uploads/generated.png"
    }],
    generatedVersions: [{
      id: "version_generated",
      taskId: "task_generated",
      jobId: "job_generated",
      slotId: "slot_generated",
      assetId: "asset_generated"
    }],
    generationJobs: [{
      id: "job_generated",
      taskId: "task_generated",
      slots: [{ id: "slot_generated", assetId: "asset_generated", versionId: "version_generated" }]
    }]
  };
}

function fakeObjectStorage(initial = new Map(), options = {}) {
  const objects = new Map([...initial].map(([key, body]) => [key, Buffer.from(body)]));
  const calls = { put: [], get: [], exists: [], delete: [] };
  return {
    calls,
    objects,
    storage: {
      async exists({ key }) {
        calls.exists.push({ key });
        return objects.has(key);
      },
      async getObject({ key }) {
        calls.get.push({ key });
        if (!objects.has(key)) throw Object.assign(new Error("missing object"), { code: "ENOENT" });
        return { body: Buffer.from(objects.get(key)), contentType: "image/png" };
      },
      async putObject(input) {
        calls.put.push(input);
        if (options.beforePut) await options.beforePut(input);
        if (input.ifAbsent && objects.has(input.key)) {
          throw Object.assign(new Error("object already exists"), { code: "ObjectAlreadyExists" });
        }
        objects.set(input.key, options.corruptPut ? Buffer.from("corrupt object") : Buffer.from(input.body));
        return { key: input.key, size: input.body.length };
      },
      async deleteObject({ key }) {
        calls.delete.push({ key });
        objects.delete(key);
      }
    }
  };
}

async function readCheckpoint(checkpointPath) {
  const content = await fs.readFile(checkpointPath, "utf8");
  return content.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function runCli(args, env) {
  return spawnSync(process.execPath, [migrationPath, ...args], {
    cwd: projectRoot,
    env: { ...process.env, ...env },
    encoding: "utf8"
  });
}

async function expectLegacyRecord(repository, collection, id) {
  const database = await repository.readDatabase();
  const record = database[collection].find((candidate) => candidate.id === id);
  assert(record, `${collection}/${id} must still exist`);
  assert.equal(record.objectKey, undefined);
  assert.equal(record.url.startsWith("/uploads/"), true);
  return record;
}

async function main() {
  await fs.access(migrationPath);

  const baseDatabaseUrl = process.env.MIGRATION_TEST_DATABASE_URL || defaultTestDatabaseUrl;
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-image-migration-"));
  const uploadsDir = path.join(temporaryRoot, "uploads");
  const checkpointDir = path.join(temporaryRoot, "checkpoints");
  const checkpointPath = path.join(checkpointDir, "migration.jsonl");
  let testDatabase;
  let repository;
  let migrateLocalImages;
  let createPostgresPatchRecords;
  let cases = 0;

  try {
    await Promise.all([
      fs.mkdir(uploadsDir, { recursive: true }),
      fs.mkdir(checkpointDir, { recursive: true })
    ]);
    for (const [name, objectStorageDriver, bucket, prefix] of [
      ["missing-driver", "", "heci-002", "frame/"],
      ["wrong-bucket", "oss", "other-bucket", "frame/"],
      ["wrong-prefix", "oss", "heci-002", "other/"],
      ["padded-driver", " oss ", "heci-002", "frame/"],
      ["padded-bucket", "oss", " heci-002 ", "frame/"],
      ["padded-prefix", "oss", "heci-002", " frame/ "]
    ]) {
      const rejectedCheckpoint = path.join(checkpointDir, `${name}.jsonl`);
      const rejected = runCli(["--apply", "--checkpoint", rejectedCheckpoint], {
        STORAGE_DRIVER: "postgres",
        OBJECT_STORAGE_DRIVER: objectStorageDriver,
        OSS_BUCKET: bucket,
        OSS_PREFIX: prefix
      });
      assert.notEqual(rejected.status, 0);
      assert.match(
        rejected.stderr,
        /requires OBJECT_STORAGE_DRIVER=oss, OSS_BUCKET=heci-002, and OSS_PREFIX=frame\//i
      );
      await assert.rejects(fs.access(rejectedCheckpoint));
    }
    cases += 1;

    ({ migrateLocalImages, createPostgresPatchRecords } = require("./migrateLocalImagesToObjectStorage"));
    const targetObjectKey = "frame/tasks/task_target/sources/asset_target.png";
    const targetSha256 = "a".repeat(64);
    const targetDescriptor = {
      collection: "assets",
      id: "asset_target",
      sourceUrl: "/uploads/target.png",
      record: { id: "asset_target", taskId: "task_target", url: "/uploads/target.png" }
    };
    const completeTargetState = {
      storageType: "oss",
      bucket: "heci-002",
      objectKey: targetObjectKey,
      sha256: targetSha256,
      size: png.length,
      mimeType: "image/png",
      width: 1,
      height: 1,
      url: "/api/stored-objects/assets/asset_target",
      thumbnailUrl: "/api/stored-objects/assets/asset_target"
    };
    for (const missingField of ["url", "thumbnailUrl", "bucket", "storageType"]) {
      const incompleteTargetState = { ...completeTargetState };
      delete incompleteTargetState[missingField];
      const queryLog = [];
      const partialTargetClient = {
        async query(sql) {
          queryLog.push(sql);
          if (String(sql).includes("UPDATE records")) return { rowCount: 0 };
          if (String(sql).includes("SELECT data FROM records")) {
            return { rows: [{ data: incompleteTargetState }] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {}
      };
      const rejectPartialTarget = createPostgresPatchRecords({
        async connect() { return partialTargetClient; }
      });
      await assert.rejects(() => rejectPartialTarget({
        group: {
          records: [targetDescriptor],
          objectKey: targetObjectKey,
          sha256: targetSha256,
          body: png,
          image: { mimeType: "image/png", width: 1, height: 1 }
        },
        storageType: "oss",
        bucket: "heci-002"
      }), /record changed during migration/i);
      assert.equal(queryLog.some((sql) => String(sql) === "COMMIT"), false);
    }
    cases += 1;

    await fs.writeFile(path.join(uploadsDir, "shared.png"), png);
    const partialCommitLegacy = {
      referenceAssets: [{
        id: "reference_partial_commit",
        fileName: "shared.png",
        mimeType: "image/png",
        url: "/uploads/shared.png"
      }]
    };
    const partialCommitObjectKey = "frame/reference-assets/reference_partial_commit/source.png";
    const partialCommitSha256 = require("crypto").createHash("sha256").update(png).digest("hex");
    let partialCommitReads = 0;
    const partialCommitStorage = fakeObjectStorage();
    const partialCommitCheckpoint = path.join(checkpointDir, "partial-commit.jsonl");
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: partialCommitCheckpoint,
      readDatabase: async () => {
        partialCommitReads += 1;
        if (partialCommitReads === 1) return partialCommitLegacy;
        return {
          referenceAssets: [{
            ...partialCommitLegacy.referenceAssets[0],
            storageType: "local",
            bucket: "local",
            objectKey: partialCommitObjectKey,
            sha256: partialCommitSha256,
            size: png.length,
            mimeType: "image/png",
            width: 1,
            height: 1,
            url: "/api/stored-objects/reference-assets/reference_partial_commit"
          }]
        };
      },
      patchRecords: async () => { throw new Error("commit acknowledgement lost"); },
      objectStorage: partialCommitStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), (error) => error?.code === "MIGRATION_COMMIT_UNCERTAIN");
    assert.equal(partialCommitStorage.calls.delete.length, 0);
    assert.equal(partialCommitStorage.objects.has(partialCommitObjectKey), true);
    const partialCommitEntries = await readCheckpoint(partialCommitCheckpoint);
    assert.equal(partialCommitEntries.filter((entry) => entry.status === "commit_uncertain").length, 1);
    assert.equal(partialCommitEntries.some((entry) => entry.status === "migrated"), false);
    cases += 1;

    let legacyCommitReads = 0;
    const legacyCommitStorage = fakeObjectStorage();
    const legacyCommitCheckpoint = path.join(checkpointDir, "legacy-commit.jsonl");
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: legacyCommitCheckpoint,
      readDatabase: async () => {
        legacyCommitReads += 1;
        return partialCommitLegacy;
      },
      patchRecords: async () => { throw new Error("commit acknowledgement lost"); },
      objectStorage: legacyCommitStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /commit acknowledgement lost/);
    assert.equal(legacyCommitReads, 2);
    assert.deepEqual(legacyCommitStorage.calls.delete, [{ key: partialCommitObjectKey }]);
    assert.equal(legacyCommitStorage.objects.has(partialCommitObjectKey), false);
    const legacyCommitEntries = await readCheckpoint(legacyCommitCheckpoint);
    assert.equal(legacyCommitEntries.filter((entry) => entry.status === "rolled_back").length, 1);
    assert.equal(legacyCommitEntries.some((entry) => entry.status === "migrated"), false);

    const mixedCommitLegacy = sharedFixture();
    const sharedObjectKey = "frame/reference-assets/reference_shared/source.png";
    let mixedCommitReads = 0;
    const mixedCommitStorage = fakeObjectStorage();
    const mixedCommitCheckpoint = path.join(checkpointDir, "mixed-commit.jsonl");
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: mixedCommitCheckpoint,
      readDatabase: async () => {
        mixedCommitReads += 1;
        if (mixedCommitReads === 1) return mixedCommitLegacy;
        return {
          ...mixedCommitLegacy,
          referenceAssets: [{
            ...mixedCommitLegacy.referenceAssets[0],
            storageType: "local",
            bucket: "local",
            objectKey: sharedObjectKey,
            sha256: partialCommitSha256,
            size: png.length,
            mimeType: "image/png",
            width: 1,
            height: 1,
            url: "/api/stored-objects/reference-assets/reference_shared",
            thumbnailUrl: "/api/stored-objects/reference-assets/reference_shared"
          }]
        };
      },
      patchRecords: async () => { throw new Error("commit acknowledgement lost"); },
      objectStorage: mixedCommitStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), (error) => error?.code === "MIGRATION_COMMIT_UNCERTAIN");
    assert.equal(mixedCommitStorage.calls.delete.length, 0);
    assert.equal(mixedCommitStorage.objects.has(sharedObjectKey), true);
    const mixedCommitEntries = await readCheckpoint(mixedCommitCheckpoint);
    assert.equal(mixedCommitEntries.filter((entry) => entry.status === "commit_uncertain").length, 2);
    assert.equal(mixedCommitEntries.some((entry) => entry.status === "migrated"), false);

    let failedCommitReads = 0;
    const failedCommitStorage = fakeObjectStorage();
    const failedCommitCheckpoint = path.join(checkpointDir, "failed-commit-reread.jsonl");
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: failedCommitCheckpoint,
      readDatabase: async () => {
        failedCommitReads += 1;
        if (failedCommitReads === 1) return partialCommitLegacy;
        throw new Error("database reread failed");
      },
      patchRecords: async () => { throw new Error("commit acknowledgement lost"); },
      objectStorage: failedCommitStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), (error) => error?.code === "MIGRATION_COMMIT_UNCERTAIN");
    assert.equal(failedCommitStorage.calls.delete.length, 0);
    assert.equal(failedCommitStorage.objects.has(partialCommitObjectKey), true);
    const failedCommitEntries = await readCheckpoint(failedCommitCheckpoint);
    assert.equal(failedCommitEntries.filter((entry) => entry.status === "commit_uncertain").length, 1);
    assert.equal(failedCommitEntries.some((entry) => entry.status === "migrated"), false);
    cases += 3;

    await fs.writeFile(path.join(uploadsDir, "generated.png"), png);
    const missingVersionTaskId = generatedFixture();
    delete missingVersionTaskId.generatedVersions[0].taskId;
    const missingVersionTaskStorage = fakeObjectStorage();
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "missing-version-task.jsonl"),
      readDatabase: async () => missingVersionTaskId,
      patchRecords: async () => undefined,
      objectStorage: missingVersionTaskStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /generated relationship/i);
    assert.equal(missingVersionTaskStorage.calls.put.length, 0);
    cases += 1;

    const conflictingCanvasSlot = generatedFixture();
    conflictingCanvasSlot.generationJobs[0].canvasSlotId = "slot_generated";
    conflictingCanvasSlot.generationJobs[0].slots[0].id = "different_slot";
    const conflictingCanvasSlotStorage = fakeObjectStorage();
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "conflicting-canvas-slot.jsonl"),
      readDatabase: async () => conflictingCanvasSlot,
      patchRecords: async () => undefined,
      objectStorage: conflictingCanvasSlotStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /generated relationship/i);
    assert.equal(conflictingCanvasSlotStorage.calls.put.length, 0);
    cases += 1;

    testDatabase = await createTemporaryPostgresDatabase(baseDatabaseUrl, "frame_image_migration");
    process.env.STORAGE_DRIVER = "postgres";
    process.env.DATABASE_URL = testDatabase.connectionString;
    process.env.STORAGE_DIR = temporaryRoot;
    process.env.OBJECT_STORAGE_DRIVER = "local";
    delete process.env.OSS_BUCKET;
    repository = require("../repositories/postgresRepository");
    assert.match(testDatabase.databaseName, /^frame_image_migration_/);
    assert.equal(new URL(testDatabase.connectionString).pathname, `/${testDatabase.databaseName}`);

    const emptyDryRun = runCli([], {
      DATABASE_URL: testDatabase.connectionString,
      STORAGE_DRIVER: "postgres",
      STORAGE_DIR: temporaryRoot,
      OBJECT_STORAGE_DRIVER: "local"
    });
    assert.notEqual(emptyDryRun.status, 0, "Dry-run must fail instead of creating a missing schema");
    const schemaPool = new Pool({ connectionString: testDatabase.connectionString });
    try {
      const schema = await schemaPool.query("SELECT to_regclass('public.records') AS records");
      assert.equal(schema.rows[0].records, null, "Dry-run must not create the records table");
    } finally {
      await schemaPool.end();
    }
    cases += 1;

    await repository.ensureDatabase();
    await repository.writeDatabase(sharedFixture());

    const original = await repository.readDatabase();
    const defaultDryRun = runCli([], {
      DATABASE_URL: testDatabase.connectionString,
      STORAGE_DRIVER: "postgres",
      STORAGE_DIR: temporaryRoot,
      OBJECT_STORAGE_DRIVER: "local"
    });
    assert.equal(defaultDryRun.status, 0, defaultDryRun.stderr);
    const defaultSummary = JSON.parse(defaultDryRun.stdout);
    assert.equal(defaultSummary.mode, "dry-run");
    assert.equal(defaultSummary.records, 2);
    assert.equal(defaultSummary.plannedObjects, 1);
    assert.deepEqual(await repository.readDatabase(), original);
    await assert.rejects(fs.access(path.join(temporaryRoot, "objects")));
    cases += 1;

    for (const args of [["--apply"], ["--apply", "--checkpoint", "relative.jsonl"]]) {
      const rejected = runCli(args, {
        DATABASE_URL: testDatabase.connectionString,
        STORAGE_DRIVER: "postgres",
        STORAGE_DIR: temporaryRoot,
        OBJECT_STORAGE_DRIVER: "local"
      });
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /absolute checkpoint/i);
      assert.deepEqual(await repository.readDatabase(), original);
    }
    cases += 1;

    const patchRecords = createPostgresPatchRecords(repository.getPool());
    const appliedStorage = fakeObjectStorage();
    const appliedSummary = await migrateLocalImages({
      mode: "apply",
      checkpointPath,
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: appliedStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.equal(appliedSummary.uploadedObjects, 1);
    assert.equal(appliedSummary.patchedRecords, 2);
    const migrated = await repository.readDatabase();
    const reference = migrated.referenceAssets.find((record) => record.id === "reference_shared");
    const asset = migrated.assets.find((record) => record.id === "asset_shared");
    assert.equal(reference.objectKey, "frame/reference-assets/reference_shared/source.png");
    assert.equal(asset.objectKey, reference.objectKey);
    assert.equal(asset.bucket, reference.bucket);
    assert.equal(asset.taskId, "task_shared");
    assert.equal(asset.referenceAssetId, "reference_shared");
    assert.equal(asset.createdBy, "user_asset");
    assert.equal(reference.createdBy, "user_reference");
    assert.deepEqual(appliedStorage.objects.get(reference.objectKey), png);
    assert.deepEqual(await fs.readFile(path.join(uploadsDir, "shared.png")), png);
    const checkpointAfterApply = await fs.readFile(checkpointPath, "utf8");
    const entries = await readCheckpoint(checkpointPath);
    assert.equal(entries.filter((entry) => entry.status === "migrated").length, 2);
    assert(entries.every((entry) => path.isAbsolute(entry.sourcePath)));

    const repeatedSummary = await migrateLocalImages({
      mode: "apply",
      checkpointPath,
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: appliedStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.equal(repeatedSummary.uploadedObjects, 0);
    assert.equal(repeatedSummary.patchedRecords, 0);
    assert.equal(await fs.readFile(checkpointPath, "utf8"), checkpointAfterApply);
    cases += 2;

    await repository.writeDatabase(sharedFixture());
    const directCheckpoint = path.join(checkpointDir, "direct.jsonl");
    const fake = fakeObjectStorage(new Map(), {
      beforePut: () => fs.access(directCheckpoint)
    });
    const dryRun = await migrateLocalImages({
      mode: "dry-run",
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: fake.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.deepEqual({ records: dryRun.records, plannedObjects: dryRun.plannedObjects }, { records: 2, plannedObjects: 1 });
    assert.equal(fake.calls.put.length, 0);
    assert.deepEqual(await repository.readDatabase(), sharedFixtureWithDefaults(await repository.readDatabase(), sharedFixture()));

    const directApply = await migrateLocalImages({
      mode: "apply",
      checkpointPath: directCheckpoint,
      readDatabase: repository.readDatabase,
      patchRecords: async (input) => {
        await repository.getPool().query(
          "INSERT INTO records (collection, id, data) VALUES ($1, $2, $3::jsonb)",
          ["auditLogs", "audit_concurrent", JSON.stringify({ id: "audit_concurrent", action: "concurrent.write" })]
        );
        return patchRecords(input);
      },
      objectStorage: fake.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.equal(directApply.uploadedObjects, 1);
    assert.equal(fake.calls.put.length, 1);
    assert.equal(fake.calls.put[0].ifAbsent, true);
    assert((await repository.readDatabase()).auditLogs.some((entry) => entry.id === "audit_concurrent"));
    cases += 2;

    await repository.writeDatabase(generatedFixture());
    const generatedStorage = fakeObjectStorage();
    await migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "generated.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: generatedStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    const generated = (await repository.readDatabase()).assets.find((record) => record.id === "asset_generated");
    assert.equal(
      generated.objectKey,
      "frame/tasks/task_generated/generations/job_generated/slot_generated/version_generated.png"
    );
    cases += 1;

    await repository.writeDatabase({
      tasks: [{ id: "task_unknown" }],
      assets: [{
        id: "asset_unknown",
        taskId: "task_unknown",
        type: "generated_output",
        fileName: "generated.png",
        mimeType: "image/png",
        url: "/uploads/generated.png"
      }]
    });
    const unknownStorage = fakeObjectStorage();
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "unknown-generated.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: unknownStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /generated relationship/i);
    assert.equal(unknownStorage.calls.put.length, 0);
    cases += 1;

    await repository.writeDatabase({
      tasks: [{ id: "task_mismatched" }],
      assets: [{
        id: "asset_mismatched",
        taskId: "task_mismatched",
        type: "generated_output",
        fileName: "generated.png",
        mimeType: "image/png",
        url: "/uploads/generated.png"
      }],
      generatedVersions: [{
        id: "version_mismatched",
        taskId: "task_mismatched",
        jobId: "job_mismatched",
        slotId: "slot_mismatched",
        assetId: "asset_mismatched"
      }],
      generationJobs: [{
        id: "job_mismatched",
        taskId: "task_mismatched",
        slots: [{ id: "slot_mismatched", assetId: "different_asset", versionId: "different_version" }]
      }]
    });
    const mismatchedStorage = fakeObjectStorage();
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "mismatched-generated.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: mismatchedStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /generated relationship/i);
    assert.equal(mismatchedStorage.calls.put.length, 0);
    cases += 1;

    const outsideDirectory = path.join(temporaryRoot, "outside-linked-upload");
    await fs.mkdir(outsideDirectory);
    await fs.symlink(outsideDirectory, path.join(uploadsDir, "linked.png"), "junction");
    for (const [name, record, expected] of [
      ["missing", { id: "reference_missing", fileName: "missing.png", mimeType: "image/png", url: "/uploads/missing.png" }, /unavailable/i],
      ["bad", { id: "reference_bad", fileName: "bad.png", mimeType: "image/png", url: "/uploads/bad.png" }, /signature|metadata|valid/i],
      ["nested", { id: "reference_nested", fileName: "shared.png", mimeType: "image/png", url: "/uploads/nested/shared.png" }, /not supported/i],
      ["linked", { id: "reference_linked", fileName: "linked.png", mimeType: "image/png", url: "/uploads/linked.png" }, /regular file|unavailable/i]
    ]) {
      if (name === "bad") await fs.writeFile(path.join(uploadsDir, "bad.png"), Buffer.from("not an image"));
      await repository.writeDatabase({ referenceAssets: [record] });
      const invalidStorage = fakeObjectStorage();
      await assert.rejects(() => migrateLocalImages({
        mode: "apply",
        checkpointPath: path.join(checkpointDir, `${name}.jsonl`),
        readDatabase: repository.readDatabase,
        patchRecords,
        objectStorage: invalidStorage.storage,
        uploadsDir,
        storageType: "local",
        bucket: "local"
      }), expected);
      assert.equal(invalidStorage.calls.put.length, 0);
      await expectLegacyRecord(repository, "referenceAssets", record.id);
    }
    cases += 4;

    await repository.writeDatabase(sharedFixture());
    const objectKey = "frame/reference-assets/reference_shared/source.png";
    const collisionStorage = fakeObjectStorage(new Map([[objectKey, Buffer.from("different bytes")]]));
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "collision.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: collisionStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /conflict/i);
    assert.equal(collisionStorage.calls.put.length, 0);
    assert.equal(collisionStorage.calls.delete.length, 0);
    await expectLegacyRecord(repository, "referenceAssets", "reference_shared");
    cases += 1;

    await repository.writeDatabase(sharedFixture());
    const rollbackStorage = fakeObjectStorage();
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "rollback-new.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords: async () => { throw new Error("forced database patch failure"); },
      objectStorage: rollbackStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /forced database patch failure/);
    assert.equal(rollbackStorage.calls.put.length, 1);
    assert.deepEqual(rollbackStorage.calls.delete, [{ key: objectKey }]);
    assert.equal(rollbackStorage.objects.size, 0);
    await expectLegacyRecord(repository, "assets", "asset_shared");

    const existingStorage = fakeObjectStorage(new Map([[objectKey, png]]));
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "rollback-existing.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords: async () => { throw new Error("forced database patch failure"); },
      objectStorage: existingStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /forced database patch failure/);
    assert.equal(existingStorage.calls.put.length, 0);
    assert.equal(existingStorage.calls.delete.length, 0);
    assert.equal(existingStorage.objects.has(objectKey), true);
    cases += 2;

    await repository.writeDatabase(sharedFixture());
    const ambiguousStorage = fakeObjectStorage();
    const ambiguousCheckpoint = path.join(checkpointDir, "ambiguous-commit.jsonl");
    const ambiguousResult = await migrateLocalImages({
      mode: "apply",
      checkpointPath: ambiguousCheckpoint,
      readDatabase: repository.readDatabase,
      patchRecords: async (input) => {
        await patchRecords(input);
        throw new Error("commit acknowledgement lost");
      },
      objectStorage: ambiguousStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.equal(ambiguousResult.patchedRecords, 2);
    assert.equal(ambiguousStorage.calls.put.length, 1);
    assert.equal(ambiguousStorage.calls.delete.length, 0);
    const ambiguousDatabase = await repository.readDatabase();
    assert(ambiguousDatabase.referenceAssets.every((record) => record.objectKey === objectKey));
    assert(ambiguousDatabase.assets.every((record) => record.objectKey === objectKey));
    assert.equal((await readCheckpoint(ambiguousCheckpoint)).filter((entry) => entry.status === "migrated").length, 2);
    cases += 1;

    await repository.writeDatabase(sharedFixture());
    const corruptStorage = fakeObjectStorage(new Map(), { corruptPut: true });
    await assert.rejects(() => migrateLocalImages({
      mode: "apply",
      checkpointPath: path.join(checkpointDir, "corrupt-created-object.jsonl"),
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: corruptStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    }), /conflict/i);
    assert.equal(corruptStorage.calls.put.length, 1);
    assert.deepEqual(corruptStorage.calls.delete, [{ key: objectKey }]);
    await expectLegacyRecord(repository, "referenceAssets", "reference_shared");
    cases += 1;

    const recoveredDatabase = await repository.readDatabase();
    await repository.writeDatabase({
      ...recoveredDatabase,
      referenceAssets: recoveredDatabase.referenceAssets.map((record) => ({
        ...record,
        storageType: "local",
        bucket: "local",
        objectKey,
        sha256: require("crypto").createHash("sha256").update(png).digest("hex")
      })),
      assets: recoveredDatabase.assets.map((record) => ({
        ...record,
        storageType: "local",
        bucket: "local",
        objectKey,
        sha256: require("crypto").createHash("sha256").update(png).digest("hex")
      }))
    });
    const recoveryCheckpoint = path.join(checkpointDir, "recovery.jsonl");
    const sha256 = require("crypto").createHash("sha256").update(png).digest("hex");
    await fs.writeFile(recoveryCheckpoint, ["referenceAssets", "assets"].map((collection) => JSON.stringify({
      collection,
      id: collection === "referenceAssets" ? "reference_shared" : "asset_shared",
      sourcePath: path.join(uploadsDir, "shared.png"),
      objectKey,
      sha256,
      status: "verified"
    })).join("\n") + "\n");
    const recoveryStorage = fakeObjectStorage(new Map([[objectKey, png]]));
    const recovery = await migrateLocalImages({
      mode: "apply",
      checkpointPath: recoveryCheckpoint,
      readDatabase: repository.readDatabase,
      patchRecords,
      objectStorage: recoveryStorage.storage,
      uploadsDir,
      storageType: "local",
      bucket: "local"
    });
    assert.equal(recovery.recoveredRecords, 2);
    assert.equal(recoveryStorage.calls.put.length, 0);
    assert.equal((await readCheckpoint(recoveryCheckpoint)).filter((entry) => entry.status === "migrated").length, 2);
    cases += 1;
  } finally {
    try {
      if (repository) await repository.getPool().end().catch(() => undefined);
      if (testDatabase) await testDatabase.cleanup();
    } finally {
      await fs.rm(temporaryRoot, { recursive: true, force: true });
    }
  }

  console.log(JSON.stringify({
    ok: true,
    cases,
    databaseIsolation: {
      databaseName: testDatabase.databaseName,
      uniqueTemporaryDatabase: true,
      cleanup: "completed",
      baseUrlSource: process.env.MIGRATION_TEST_DATABASE_URL ? "MIGRATION_TEST_DATABASE_URL" : "loopback-default"
    }
  }, null, 2));
}

function sharedFixtureWithDefaults(actual, expected) {
  return {
    ...actual,
    tasks: expected.tasks,
    referenceAssets: expected.referenceAssets,
    assets: expected.assets
  };
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
