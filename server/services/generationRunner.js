const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const generationProvider = require("../providers/generationProvider");
const generationService = require("./generationService");
const { summarizeSlots } = require("./generationState");

const activeJobs = new Map();

async function jobContext(jobId) {
  const db = await readDatabase();
  const job = db.generationJobs.find((item) => item.id === jobId);
  if (!job) throw new Error(`Generation job ${jobId} was not found`);
  return {
    job,
    task: db.tasks.find((item) => item.id === job.taskId),
    assets: db.assets.filter((asset) => job.inputAssetIds.includes(asset.id))
  };
}

async function runSlot(jobId, slotId) {
  const { job, task, assets } = await jobContext(jobId);
  const slot = job.slots.find((item) => item.id === slotId);
  if (!slot || slot.status !== "queued") return;
  // Measure the complete slot attempt so diagnostics show Provider + persistence time, not just the upstream call.
  const startedAt = Date.now();
  try {
    await generationService.markSlotRunning(jobId, slotId);
    const providerResult = await generationProvider.generate({
      task, assets, prompt: job.prompt, modelConfig: job.modelConfig,
      requestedCount: 1, imageType: job.imageType, slotIndex: slot.index
    });
    await generationService.markSlotSaving(jobId, slotId);
    await generationService.completeSlot(jobId, slotId, providerResult.outputs[0]);
  } catch (error) {
    await generationService.failSlot(jobId, slotId, error, { elapsedMs: Date.now() - startedAt });
  }
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  async function consume() {
    while (cursor < items.length) await worker(items[cursor++]);
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, consume));
}

async function runJob(jobId) {
  const { job } = await jobContext(jobId);
  const queued = job.slots.filter((slot) => slot.status === "queued");
  await runWithConcurrency(queued, Math.max(1, Number(process.env.GENERATION_CONCURRENCY || 2)), (slot) => runSlot(jobId, slot.id));
}

function enqueueGenerationJob(jobId) {
  if (activeJobs.has(jobId)) return activeJobs.get(jobId);
  const running = new Promise((resolve) => queueMicrotask(resolve))
    .then(() => runJob(jobId))
    .catch((error) => console.error(`[generation-runner] ${jobId}`, error))
    .finally(() => activeJobs.delete(jobId));
  activeJobs.set(jobId, running);
  return running;
}

async function retryGenerationSlot(jobId, slotId) {
  const job = await generationService.resetSlot(jobId, slotId);
  const active = activeJobs.get(jobId);
  if (active) active.finally(() => enqueueGenerationJob(jobId));
  else enqueueGenerationJob(jobId);
  return { job };
}

async function recoverInterruptedJobs() {
  const recovered = [];
  const resumable = [];
  await updateDatabase((db) => {
    const generationJobs = db.generationJobs.map((job) => {
      const hasInterruptedSlot = job.slots?.some((slot) => ["running", "saving"].includes(slot.status));
      const hasQueuedSlot = job.slots?.some((slot) => slot.status === "queued");
      if (!hasInterruptedSlot && !hasQueuedSlot) return job;
      if (hasInterruptedSlot) recovered.push(job.id);
      if (hasQueuedSlot) resumable.push(job.id);
      const slots = job.slots.map((slot) => ["running", "saving"].includes(slot.status)
          ? { ...slot, status: "failed", errorCode: "RUNNER_INTERRUPTED", errorMessage: "Generation was interrupted and can be retried", completedAt: new Date().toISOString() }
          : slot);
      return { ...job, slots, ...summarizeSlots(slots) };
    });
    const recoveredJobs = new Map(generationJobs.filter((job) => recovered.includes(job.id)).map((job) => [job.taskId, job]));
    return {
      ...db,
      generationJobs,
      tasks: db.tasks.map((task) => {
        const job = recoveredJobs.get(task.id);
        if (!job) return task;
        return { ...task, status: job.status === "partial_failed" ? "generation_partial_failed" : "generation_failed", updatedAt: new Date().toISOString() };
      })
    };
  });
  resumable.forEach((jobId) => enqueueGenerationJob(jobId));
  return recovered;
}

module.exports = { enqueueGenerationJob, recoverInterruptedJobs, retryGenerationSlot };
