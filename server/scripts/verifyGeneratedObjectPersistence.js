const assert = require("assert/strict");

function baseDatabase() {
  return {
    tasks: [{ id: "task_1", title: "Persistence fixture", status: "generating" }],
    assets: [],
    generatedVersions: [],
    generationJobs: [{
      id: "job_1",
      taskId: "task_1",
      imageType: "main",
      versionNumber: 1,
      modelConfig: { provider: "gemini", model: "image-model" },
      slots: [{ id: "slot_1", index: 1, status: "saving", attemptCount: 1 }]
    }],
    precisionOperations: [],
    revisionRequests: [],
    revisionBatches: [],
    auditLogs: []
  };
}

function loadGenerationService({ objectStorage, database, failDatabaseWrite = false }) {
  const storageRepositoryPath = require.resolve("../repositories/storageRepository");
  const objectStoragePath = require.resolve("../storage/objectStorage");
  const idsPath = require.resolve("../utils/ids");
  const generationServicePath = require.resolve("../services/generationService");
  const storageRepository = require(storageRepositoryPath);
  const objectStorageModule = require(objectStoragePath);
  const ids = require(idsPath);
  const originals = {
    readDatabase: storageRepository.readDatabase,
    updateDatabase: storageRepository.updateDatabase,
    createObjectStorage: objectStorageModule.createObjectStorage,
    createId: ids.createId
  };
  let current = database;
  let updateCalls = 0;
  const allocated = ["asset_1", "version_1"];

  storageRepository.readDatabase = async () => current;
  storageRepository.updateDatabase = async (updater) => {
    updateCalls += 1;
    const next = await updater(current);
    if (failDatabaseWrite) throw new Error("forced database write failure");
    current = next;
    return current;
  };
  objectStorageModule.createObjectStorage = () => objectStorage;
  ids.createId = () => allocated.shift();
  delete require.cache[generationServicePath];
  const generationService = require(generationServicePath);

  storageRepository.readDatabase = originals.readDatabase;
  storageRepository.updateDatabase = originals.updateDatabase;
  objectStorageModule.createObjectStorage = originals.createObjectStorage;
  ids.createId = originals.createId;

  return {
    generationService,
    database: () => current,
    updateCalls: () => updateCalls
  };
}

function fakeObjectStorage({ failPut = false } = {}) {
  const putCalls = [];
  const deleteCalls = [];
  return {
    putCalls,
    deleteCalls,
    storage: {
      async putObject(input) {
        putCalls.push(input);
        if (failPut) throw new Error("object already exists");
        return { key: input.key, size: input.body.length };
      },
      async deleteObject(input) {
        deleteCalls.push(input);
      }
    }
  };
}

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.OBJECT_STORAGE_DRIVER = "local";

  const successObjects = fakeObjectStorage();
  const success = loadGenerationService({ objectStorage: successObjects.storage, database: baseDatabase() });
  const result = await success.generationService.completeSlot("job_1", "slot_1", {
    body: Buffer.from("generated-image"),
    fileName: "provider-result.png",
    mimeType: "image/png",
    metadata: { provider: "gemini", model: "image-model" }
  });
  assert.equal(successObjects.putCalls.length, 1);
  assert.equal(successObjects.putCalls[0].key, "frame/tasks/task_1/generations/job_1/slot_1/version_1.png");
  assert.equal(successObjects.putCalls[0].ifAbsent, true);
  assert.equal(result.asset.objectKey, successObjects.putCalls[0].key);
  assert.equal(result.asset.url, "/api/stored-objects/assets/asset_1");
  assert.equal(result.version.assetId, result.asset.id);
  assert.equal(success.database().generatedVersions.length, 1);

  const descriptorObjects = fakeObjectStorage();
  const descriptor = loadGenerationService({ objectStorage: descriptorObjects.storage, database: baseDatabase() });
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => name.toLowerCase() === "content-type" ? "image/png" : name.toLowerCase() === "content-length" ? "10" : null },
    arrayBuffer: async () => Buffer.from("downloaded")
  });
  try {
    const descriptorResult = await descriptor.generationService.completeSlot("job_1", "slot_1", {
      downloadUrl: "https://provider.example.test/temporary.png",
      fileName: "temporary.png",
      mimeType: "image/png",
      metadata: { provider: "apimart" }
    });
    assert.equal(descriptorObjects.putCalls[0].body.toString(), "downloaded");
    assert.equal(descriptorResult.asset.url, "/api/stored-objects/assets/asset_1");
    assert.equal(descriptorResult.asset.downloadUrl, undefined);
  } finally {
    global.fetch = originalFetch;
  }

  const collisionObjects = fakeObjectStorage({ failPut: true });
  const collision = loadGenerationService({ objectStorage: collisionObjects.storage, database: baseDatabase() });
  await assert.rejects(
    collision.generationService.completeSlot("job_1", "slot_1", {
      body: Buffer.from("replacement"), fileName: "collision.png", mimeType: "image/png"
    }),
    /object already exists/
  );
  assert.equal(collision.updateCalls(), 0, "Object failure must happen before the usable DB record write");
  assert.equal(collisionObjects.deleteCalls.length, 0, "A create-only collision must not delete the pre-existing object");
  assert.equal(collision.database().generatedVersions.length, 0);

  const rollbackObjects = fakeObjectStorage();
  const rollback = loadGenerationService({
    objectStorage: rollbackObjects.storage,
    database: baseDatabase(),
    failDatabaseWrite: true
  });
  await assert.rejects(
    rollback.generationService.completeSlot("job_1", "slot_1", {
      body: Buffer.from("new-object"), fileName: "db-failure.png", mimeType: "image/png"
    }),
    /forced database write failure/
  );
  assert.equal(rollbackObjects.putCalls.length, 1);
  assert.deepEqual(rollbackObjects.deleteCalls, [{ key: rollbackObjects.putCalls[0].key }]);
  assert.equal(rollback.database().generatedVersions.length, 0);

  console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
