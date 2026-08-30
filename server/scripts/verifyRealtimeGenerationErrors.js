const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "frame-realtime-generation-"));

const { ensureDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createSlots, patchSlot } = require("../services/generationState");
const { failSlot } = require("../services/generationService");
const { subscribeErrorEvents } = require("../services/errorEventStream");

async function main() {
  await ensureDatabase();
  const task = { id: "task_live_generation", status: "generating", ownerUserId: "operator_1" };
  let slots = createSlots("job_live_generation", 1);
  slots = patchSlot(slots, slots[0].id, { status: "running", startedAt: new Date().toISOString() });
  const job = {
    id: "job_live_generation",
    taskId: task.id,
    createdBy: "operator_1",
    status: "running",
    modelConfig: { provider: "mock", model: "mock-image" },
    slots
  };
  await updateDatabase((db) => ({ ...db, tasks: [task], generationJobs: [job] }));

  let resolveEvent;
  const liveEvent = new Promise((resolve) => { resolveEvent = resolve; });
  const unsubscribe = subscribeErrorEvents(resolveEvent);
  try {
    await failSlot(job.id, slots[0].id, Object.assign(new Error("provider timed out"), {
      code: "GENERATION_TIMEOUT",
      failureCategory: "timeout"
    }));
    const event = await Promise.race([
      liveEvent,
      new Promise((_, reject) => setTimeout(() => reject(new Error("generation live event timed out")), 250))
    ]);
    assert.equal(event.source, "generation");
    assert.equal(event.taskId, task.id);
    assert.equal(event.jobId, job.id);
    assert.equal(event.slotId, slots[0].id);
    assert.equal(event.message, "provider timed out");
    console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
  } finally {
    unsubscribe();
    fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
