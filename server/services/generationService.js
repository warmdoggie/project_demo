const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const generationProvider = require("../providers/generationProvider");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

const IMAGE_TYPES = new Set(["main", "selling_point", "scene", "model", "detail", "sku"]);

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringArray(value) {
  return Array.isArray(value)
    ? value.map(normalizeString).filter(Boolean)
    : [];
}

function normalizeRequestedCount(value, workflowType) {
  const fallback = workflowType === "suite" ? 6 : 1;
  const count = Number(value || fallback);

  if (!Number.isInteger(count) || count < 1 || count > 12) {
    throw createHttpError(400, "VALIDATION_ERROR", "requestedCount must be an integer from 1 to 12");
  }

  return count;
}

function normalizePrompt(input) {
  const prompt = input && typeof input === "object" ? input : {};
  const userPrompt = normalizeString(prompt.userPrompt);

  if (!userPrompt) {
    throw createHttpError(400, "VALIDATION_ERROR", "prompt.userPrompt is required");
  }

  return {
    userPrompt,
    systemInstruction: normalizeString(prompt.systemInstruction),
    negativePrompt: normalizeString(prompt.negativePrompt),
    preservedElements: normalizeStringArray(prompt.preservedElements),
    assistScopes: normalizeStringArray(prompt.assistScopes)
  };
}

function normalizeModelConfig(input) {
  const config = input && typeof input === "object" ? input : {};

  return {
    provider: normalizeString(config.provider) || "mock",
    model: normalizeString(config.model),
    size: normalizeString(config.size) || "1:1",
    quality: normalizeString(config.quality) || "draft",
    seed: Number.isFinite(Number(config.seed)) ? Number(config.seed) : undefined
  };
}

function normalizeGenerationInput(task, input) {
  const imageType = normalizeString(input?.imageType) || task.imageTypes?.[0] || "main";

  if (!IMAGE_TYPES.has(imageType)) {
    throw createHttpError(400, "VALIDATION_ERROR", "imageType is not supported");
  }

  return {
    inputAssetIds: normalizeStringArray(input?.inputAssetIds),
    prompt: normalizePrompt(input?.prompt),
    modelConfig: normalizeModelConfig(input?.modelConfig),
    requestedCount: normalizeRequestedCount(input?.requestedCount, task.workflowType),
    imageType
  };
}

function validateInputAssets(db, taskId, inputAssetIds) {
  const invalidAssetIds = inputAssetIds.filter((assetId) => (
    !db.assets.some((asset) => asset.id === assetId && asset.taskId === taskId)
  ));

  if (invalidAssetIds.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "inputAssetIds must belong to the task", {
      invalidAssetIds
    });
  }
}

function nextVersionNumber(existingVersions, taskId, imageType, parentVersionId) {
  if (parentVersionId) {
    const parentVersion = existingVersions.find((version) => version.id === parentVersionId);
    return (parentVersion?.versionNumber || 1) + 1;
  }

  const numbers = existingVersions
    .filter((version) => version.taskId === taskId && version.imageType === imageType)
    .map((version) => Number(version.versionNumber) || 0);

  return Math.max(0, ...numbers) + 1;
}

async function createGenerationJob(taskId, input) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);

  if (!task) {
    throw createHttpError(404, "NOT_FOUND", "Task was not found");
  }

  const normalizedInput = normalizeGenerationInput(task, input);
  validateInputAssets(db, taskId, normalizedInput.inputAssetIds);

  const jobId = createId("job");
  const now = new Date().toISOString();
  const inputAssets = db.assets.filter((asset) => normalizedInput.inputAssetIds.includes(asset.id));
  const runningJob = {
    id: jobId,
    taskId,
    workflowType: task.workflowType,
    status: "running",
    inputAssetIds: normalizedInput.inputAssetIds,
    prompt: normalizedInput.prompt,
    modelConfig: normalizedInput.modelConfig,
    requestedCount: normalizedInput.requestedCount,
    createdBy: normalizeString(input?.createdBy),
    startedAt: now,
    createdAt: now
  };

  await updateDatabase((currentDb) => appendAuditLog({
    ...currentDb,
    tasks: currentDb.tasks.map((item) => (
      item.id === taskId
        ? {
            ...item,
            status: "generating",
            updatedAt: now
          }
        : item
    )),
    generationJobs: [runningJob, ...currentDb.generationJobs]
  }, {
    actorId: runningJob.createdBy,
    action: "generation.started",
    entityType: "generationJob",
    entityId: runningJob.id,
    metadata: {
      taskId,
      requestedCount: runningJob.requestedCount,
      imageType: normalizedInput.imageType
    },
    createdAt: now
  }));

  let providerResult;
  try {
    providerResult = await generationProvider.generate({
      task,
      assets: inputAssets,
      prompt: normalizedInput.prompt,
      modelConfig: normalizedInput.modelConfig,
      requestedCount: normalizedInput.requestedCount,
      imageType: normalizedInput.imageType
    });
  } catch (error) {
    const failedAt = new Date().toISOString();
    const failedJob = {
      ...runningJob,
      status: "failed",
      errorMessage: error.message || "Generation provider failed",
      completedAt: failedAt
    };

    await updateDatabase((currentDb) => appendAuditLog({
      ...currentDb,
      tasks: currentDb.tasks.map((item) => (
        item.id === taskId
          ? {
              ...item,
              status: "generation_failed",
              updatedAt: failedAt
            }
          : item
      )),
      generationJobs: currentDb.generationJobs.map((job) => (
        job.id === jobId ? failedJob : job
      ))
    }, {
      actorId: runningJob.createdBy,
      action: "generation.failed",
      entityType: "generationJob",
      entityId: jobId,
      metadata: {
        taskId,
        errorMessage: failedJob.errorMessage
      },
      createdAt: failedAt
    }));

    throw createHttpError(502, "PROVIDER_ERROR", failedJob.errorMessage);
  }

  const completedAt = new Date().toISOString();
  const versionNumber = nextVersionNumber(
    db.generatedVersions,
    taskId,
    normalizedInput.imageType,
    input?.parentVersionId
  );
  const generatedAssets = providerResult.outputs.map((output, index) => ({
    id: createId("asset"),
    taskId,
    type: "generated_output",
    storageType: output.storageType || "local",
    fileName: output.fileName,
    mimeType: output.mimeType || "image/png",
    size: Number(output.size) || 0,
    url: output.url,
    thumbnailUrl: output.thumbnailUrl || output.url,
    width: output.width,
    height: output.height,
    sortOrder: index,
    metadata: output.metadata || {},
    createdAt: completedAt
  }));
  const versions = generatedAssets.map((asset, index) => ({
    id: createId("version"),
    taskId,
    jobId,
    parentVersionId: normalizeString(input?.parentVersionId) || undefined,
    versionNumber,
    candidateIndex: index + 1,
    sortOrder: index,
    imageType: normalizedInput.imageType,
    assetId: asset.id,
    status: "generated",
    isSelected: false,
    title: `${task.title} V${versionNumber}-${index + 1}`,
    promptSnapshot: normalizedInput.prompt,
    createdAt: completedAt
  }));
  const completedJob = {
    ...runningJob,
    status: "succeeded",
    completedAt
  };

  await updateDatabase((currentDb) => appendAuditLog({
    ...currentDb,
    tasks: currentDb.tasks.map((item) => (
      item.id === taskId
        ? {
            ...item,
            status: "generated",
            updatedAt: completedAt
          }
        : item
    )),
    assets: [...generatedAssets, ...currentDb.assets],
    generationJobs: currentDb.generationJobs.map((job) => (
      job.id === jobId ? completedJob : job
    )),
    generatedVersions: [...versions, ...currentDb.generatedVersions]
  }, {
    actorId: runningJob.createdBy,
    action: "generation.succeeded",
    entityType: "generationJob",
    entityId: jobId,
    metadata: {
      taskId,
      versionIds: versions.map((version) => version.id),
      assetIds: generatedAssets.map((asset) => asset.id)
    },
    createdAt: completedAt
  }));

  return {
    job: completedJob,
    versions,
    assets: generatedAssets
  };
}

async function getGenerationJob(id) {
  const db = await readDatabase();
  const job = db.generationJobs.find((item) => item.id === id);

  if (!job) {
    throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
  }

  return {
    job,
    versions: db.generatedVersions.filter((version) => version.jobId === id),
    assets: db.assets.filter((asset) => (
      db.generatedVersions.some((version) => version.jobId === id && version.assetId === asset.id)
    ))
  };
}

module.exports = {
  createGenerationJob,
  getGenerationJob
};
