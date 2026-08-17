const assert = require("assert/strict");
const { TARGET, repairDatabase } = require("./repairMockSuiteArtifact");

function fixture() {
  return {
    tasks: [
      { id: TARGET.taskId, status: "generation_failed", updatedAt: "2026-08-15T09:05:54.934Z" },
      { id: "task-unrelated", status: "generated" }
    ],
    assets: [
      {
        id: TARGET.assetId,
        taskId: TARGET.taskId,
        size: TARGET.size,
        objectKey: "frame/tasks/target/generations/mock.png",
        metadata: { provider: TARGET.provider }
      },
      { id: "asset-unrelated", taskId: "task-unrelated", size: 1000, metadata: { provider: "apimart" } }
    ],
    generatedVersions: [
      { id: TARGET.versionId, taskId: TARGET.taskId, jobId: TARGET.jobId, slotId: "suite_slot_02", assetId: TARGET.assetId },
      { id: "version-unrelated", taskId: "task-unrelated", jobId: "job-unrelated", slotId: "slot-unrelated", assetId: "asset-unrelated" }
    ],
    generationJobs: [
      {
        id: TARGET.jobId,
        taskId: TARGET.taskId,
        canvasSlotId: "suite_slot_02",
        status: "succeeded",
        requestedCount: 1,
        completedCount: 1,
        succeededCount: 1,
        failedCount: 0,
        terminalCount: 1,
        progress: 100,
        slots: [{
          id: TARGET.slotId,
          index: 1,
          status: "succeeded",
          assetId: TARGET.assetId,
          versionId: TARGET.versionId,
          upstreamTaskId: "task_01M02AKC6VJE98T95GMZBQV3H1",
          providerStatus: "submitted",
          lastErrorMessage: "The requested option isn't supported by the provider.",
          completedAt: "2026-08-15T09:04:27.807Z"
        }]
      },
      { id: "job-unrelated", taskId: "task-unrelated", status: "succeeded", slots: [] }
    ]
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function expectGuard(mutator, message) {
  const database = fixture();
  mutator(database);
  assert.throws(() => repairDatabase(database, TARGET), /guard/i, message);
}

function main() {
  const before = fixture();
  const unrelated = {
    task: clone(before.tasks[1]),
    asset: clone(before.assets[1]),
    version: clone(before.generatedVersions[1]),
    job: clone(before.generationJobs[1])
  };
  const result = repairDatabase(before, TARGET, "2026-08-15T10:00:00.000Z");
  assert.equal(result.changed, true);
  assert.equal(result.objectKey, "frame/tasks/target/generations/mock.png");
  assert.equal(result.database.assets.some((item) => item.id === TARGET.assetId), false);
  assert.equal(result.database.generatedVersions.some((item) => item.id === TARGET.versionId), false);
  const repairedJob = result.database.generationJobs.find((item) => item.id === TARGET.jobId);
  const repairedSlot = repairedJob.slots.find((item) => item.id === TARGET.slotId);
  assert.equal(repairedSlot.status, "failed");
  assert.equal(repairedSlot.assetId, undefined);
  assert.equal(repairedSlot.versionId, undefined);
  assert.equal(repairedSlot.errorMessage, repairedSlot.lastErrorMessage);
  assert.equal(repairedSlot.failureCategory, "validation");
  assert.equal(repairedJob.status, "failed");
  assert.equal(result.database.tasks.find((item) => item.id === TARGET.taskId).status, "generation_failed");
  assert.deepEqual(result.database.tasks[1], unrelated.task);
  assert.deepEqual(result.database.assets[0], unrelated.asset);
  assert.deepEqual(result.database.generatedVersions[0], unrelated.version);
  assert.deepEqual(result.database.generationJobs[1], unrelated.job);

  const repeated = repairDatabase(result.database, TARGET, "2026-08-15T10:01:00.000Z");
  assert.equal(repeated.changed, false, "A second run reports an already repaired target");
  assert.deepEqual(repeated.database, result.database, "A second run is mutation-free");

  expectGuard((db) => { db.assets[0].metadata.provider = "apimart"; }, "Provider mismatch must stop repair");
  expectGuard((db) => { db.assets[0].size = 71; }, "Size mismatch must stop repair");
  expectGuard((db) => { db.assets[0].taskId = "task-other"; }, "Asset ownership mismatch must stop repair");
  expectGuard((db) => { db.generatedVersions[0].assetId = "asset-other"; }, "Version relationship mismatch must stop repair");
  expectGuard((db) => { db.generationJobs[0].slots[0].versionId = "version-other"; }, "Slot relationship mismatch must stop repair");
  console.log(JSON.stringify({ ok: true, cases: 20 }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
