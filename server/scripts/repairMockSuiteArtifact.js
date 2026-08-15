const { loadEnvFile } = require("../config/env");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { summarizeSlots } = require("../services/generationState");
const { createObjectStorage } = require("../storage/objectStorage");

const TARGET = Object.freeze({
  taskId: "task_1786783837189_416b4e6dd82a",
  jobId: "job_1786784513816_eafcfd2f56d8",
  slotId: "slot_1786784513816_a233f2ef0c7b",
  canvasSlotId: "suite_slot_02",
  assetId: "asset_1786784642227_23d428fd9638",
  versionId: "version_1786784642227_eab6fa07d6ca",
  provider: "mock",
  size: 70
});

function guard(condition, message) {
  if (!condition) throw new Error(`Repair guard failed: ${message}`);
}

function targetRecords(db, target) {
  const task = db.tasks?.find((item) => item.id === target.taskId);
  const job = db.generationJobs?.find((item) => item.id === target.jobId);
  const slot = job?.slots?.find((item) => item.id === target.slotId);
  guard(task, "target task is missing");
  guard(job && job.taskId === target.taskId, "target job ownership changed");
  guard(slot, "target slot is missing");
  const asset = db.assets?.find((item) => item.id === target.assetId);
  const version = db.generatedVersions?.find((item) => item.id === target.versionId);
  return { task, job, slot, asset, version };
}

function alreadyRepaired(records, target) {
  return records.slot.status === "failed"
    && !records.slot.assetId
    && !records.slot.versionId
    && !records.asset
    && !records.version
    && records.job.status === "failed"
    && records.task.status === "generation_failed"
    && target.assetId
    && target.versionId;
}

function repairDatabase(db, target = TARGET, now = new Date().toISOString()) {
  guard(target.taskId === TARGET.taskId
    && target.jobId === TARGET.jobId
    && target.slotId === TARGET.slotId
    && target.canvasSlotId === TARGET.canvasSlotId
    && target.assetId === TARGET.assetId
    && target.versionId === TARGET.versionId,
  "target identifiers are not the approved record set");
  const records = targetRecords(db, target);
  if (alreadyRepaired(records, target)) {
    return {
      database: db,
      changed: false,
      objectKey: undefined,
      summary: { status: "already_repaired", ...target }
    };
  }

  guard(records.asset, "target asset is missing before repair");
  guard(records.version, "target version is missing before repair");
  guard(records.asset.taskId === target.taskId, "target asset ownership changed");
  guard(String(records.asset.metadata?.provider || "").toLowerCase() === target.provider,
    "target asset is no longer the confirmed Mock output");
  guard(Number(records.asset.size) === target.size, "target asset size changed");
  guard(records.job.canvasSlotId === target.canvasSlotId, "target canvas slot changed");
  guard(records.version.taskId === target.taskId
    && records.version.jobId === target.jobId
    && records.version.slotId === target.canvasSlotId
    && records.version.assetId === target.assetId,
  "target version relationships changed");
  guard(records.slot.assetId === target.assetId && records.slot.versionId === target.versionId,
    "target slot relationships changed");
  guard(records.slot.status === "succeeded" && records.job.status === "succeeded",
    "target success state changed");
  guard(String(records.slot.lastErrorMessage || "").trim(), "target APIMart error is missing");

  const slots = records.job.slots.map((slot) => {
    if (slot.id !== target.slotId) return slot;
    const { assetId, versionId, completedAt, ...retained } = slot;
    return {
      ...retained,
      status: "failed",
      providerStatus: "failed",
      failureCategory: "validation",
      errorMessage: slot.lastErrorMessage
    };
  });
  const repairedJob = { ...records.job, slots, ...summarizeSlots(slots) };
  const database = {
    ...db,
    assets: db.assets.filter((item) => item.id !== target.assetId),
    generatedVersions: db.generatedVersions.filter((item) => item.id !== target.versionId),
    generationJobs: db.generationJobs.map((item) => item.id === target.jobId ? repairedJob : item),
    tasks: db.tasks.map((item) => item.id === target.taskId
      ? { ...item, status: "generation_failed", updatedAt: now }
      : item)
  };
  return {
    database,
    changed: true,
    objectKey: records.asset.objectKey,
    summary: { status: "repaired", ...target }
  };
}

async function main() {
  if (process.env.FRAME_ENV_FILE) loadEnvFile(process.env.FRAME_ENV_FILE);
  const apply = process.argv.includes("--apply");
  if (!apply) {
    const preview = repairDatabase(await readDatabase(), TARGET);
    console.log(JSON.stringify({ ok: true, mode: "dry-run", changed: preview.changed, ...preview.summary }, null, 2));
    return;
  }

  let applied;
  await updateDatabase((db) => {
    applied = repairDatabase(db, TARGET);
    return applied.database;
  });
  if (applied.changed && applied.objectKey) {
    await createObjectStorage().deleteObject({ key: applied.objectKey });
  }
  console.log(JSON.stringify({ ok: true, mode: "applied", changed: applied.changed, ...applied.summary }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, message: error.message }, null, 2));
    process.exit(1);
  });
}

module.exports = { TARGET, repairDatabase };
