const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const generationService = require("./generationService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

const clean = (value) => typeof value === "string" ? value.trim() : "";
const uniqueStrings = (value) => Array.isArray(value) ? [...new Set(value.map(clean).filter(Boolean))] : [];

async function createRevisionBatch(input = {}) {
  const versionIds = uniqueStrings(input.versionIds);
  const instruction = clean(input.instruction);
  if (!versionIds.length || versionIds.length > 6) throw createHttpError(400, "VALIDATION_ERROR", "versionIds must contain from 1 to 6 unique versions");
  if (!instruction) throw createHttpError(400, "VALIDATION_ERROR", "instruction is required");
  const db = await readDatabase();
  const versions = versionIds.map((id) => db.generatedVersions.find((version) => version.id === id));
  if (versions.some((version) => !version)) throw createHttpError(404, "NOT_FOUND", "One or more versions were not found");
  if (new Set(versions.map((version) => version.taskId)).size !== 1) throw createHttpError(400, "VALIDATION_ERROR", "All versions must belong to one task");

  const now = new Date().toISOString();
  const batchId = createId("revision_batch");
  const targetScopes = uniqueStrings(input.targetScopes);
  const taskReferenceAssetIds = db.assets
    .filter((asset) => asset.taskId === versions[0].taskId && asset.type !== "generated_output")
    .map((asset) => asset.id);
  const jobs = [];
  const requests = [];
  const items = [];
  for (const original of versions) {
    const created = await generationService.createGenerationJob(original.taskId, {
      parentVersionId: original.id,
      canvasSlotId: original.slotId,
      inputAssetIds: taskReferenceAssetIds.length
        ? taskReferenceAssetIds
        : [original.assetId].filter(Boolean),
      imageType: original.imageType || "main",
      requestedCount: 1,
      prompt: { userPrompt: instruction, assistScopes: targetScopes },
      modelConfig: input.modelConfig || { provider: "mock" },
      createdBy: input.createdBy
    });
    const request = {
      id: createId("revision"), batchId, taskId: original.taskId,
      versionId: original.id, originalVersionId: original.id, jobId: created.job.id,
      targetScopes, instruction, status: "running",
      createdBy: clean(input.createdBy) || "local-user", createdAt: now
    };
    jobs.push(created.job);
    requests.push(request);
    items.push({ revisionId: request.id, originalVersionId: original.id, jobId: created.job.id });
  }
  const batch = {
    id: batchId, taskId: versions[0].taskId, instruction, targetScopes,
    status: "running", requestedCount: versions.length,
    createdBy: clean(input.createdBy) || "local-user", createdAt: now
  };
  await updateDatabase((current) => ({
    ...current,
    revisionBatches: [batch, ...current.revisionBatches],
    revisionRequests: [...requests, ...current.revisionRequests]
  }));
  return { batch, items, jobs };
}

module.exports = { createRevisionBatch };
