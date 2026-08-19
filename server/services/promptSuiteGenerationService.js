const { readDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");
const { assertPipelineExecutionEnabled, getPromptPipeline, resolvePipelineVersion } = require("./promptPipelineRegistry");
const { findTaskForAccess, normalizeActor } = require("./workspaceAccessService");

function jobForRead(job) {
  return job?.pipelineVersion ? job : { ...job, pipelineVersion: "legacy_v5" };
}

function creativeRevision(record) {
  const value = Number(record?.creativeRevision);
  return Number.isInteger(value) && value > 0 ? value : 1;
}

async function startPromptSuiteGeneration(planId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((entry) => entry.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  findTaskForAccess(db, plan.taskId, actor, "write");
  if (plan.status !== "confirmed") {
    throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before suite generation");
  }
  assertPipelineExecutionEnabled(resolvePipelineVersion({ pipelineVersion: plan.pipelineVersion || "legacy_v5" }));

  const suiteSlots = Array.isArray(plan.suiteSlots) && plan.suiteSlots.length
    ? plan.suiteSlots
    : (plan.selectedSlotIds || []).map((slotType, index) => ({
        slotInstanceId: slotType,
        slotIndex: index + 1,
        slotType
      }));
  const planItems = db.promptOptimizationItems.filter((item) => item.planId === planId);
  const items = (plan.pipelineVersion === "identity_creative_v1"
    ? planItems.filter((item) => creativeRevision(item) === creativeRevision(plan) && item.status !== "stale")
    : planItems)
    .sort((left, right) => Number(left.slotIndex || 0) - Number(right.slotIndex || 0));
  if (items.length !== suiteSlots.length) {
    throw createHttpError(409, "PLAN_INCOMPLETE", "Every suite slot requires one compiled Prompt item");
  }

  const requestedRegenerations = [...new Set((input.regenerateSlotIds || []).map(String))];
  const knownIds = new Set(items.map((item) => item.slotInstanceId || item.slotId));
  const unknownIds = requestedRegenerations.filter((slotInstanceId) => !knownIds.has(slotInstanceId));
  if (unknownIds.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Regeneration references an unknown suite slot", { unknownIds });
  }
  const selectedItems = requestedRegenerations.length
    ? items.filter((item) => requestedRegenerations.includes(item.slotInstanceId || item.slotId))
    : items;

  const jobs = [];
  const pipeline = getPromptPipeline(resolvePipelineVersion({ pipelineVersion: plan.pipelineVersion || "legacy_v5" }));
  for (const item of selectedItems) {
    const latestItemJob = db.generationJobs
      .filter((job) => job.promptOptimizationItemId === item.id)
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))[0];
    const explicitlyRequested = requestedRegenerations.includes(item.slotInstanceId || item.slotId);
    const retryPersistedFailure = !requestedRegenerations.length && ["failed", "partial_failed"].includes(latestItemJob?.status);
    const reuseLatestAttempt = !requestedRegenerations.length && latestItemJob && !retryPersistedFailure;
    const started = reuseLatestAttempt
      ? { job: jobForRead(latestItemJob) }
      : await pipeline.startItemGeneration({
          itemId: item.id,
          input: {
            modelConfig: input.modelConfig,
            regenerate: explicitlyRequested || retryPersistedFailure
          },
          actorInput: actor
        });
    jobs.push({
      slotInstanceId: item.slotInstanceId || item.slotId,
      slotIndex: Number(item.slotIndex || 1),
      slotType: item.slotType || item.slotId,
      job: started.job
    });
  }
  return { planId, jobs };
}

module.exports = { startPromptSuiteGeneration };
