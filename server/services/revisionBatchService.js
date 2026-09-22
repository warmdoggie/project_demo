const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const generationService = require("./generationService");
const generationProvider = require("../providers/generationProvider");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { normalizeActor, ownershipInconsistent, requireOwnerWrite } = require("./workspaceAccessService");
const { REVISION_BUDGET_MS } = require("./revisionDeadline");

const clean = (value) => typeof value === "string" ? value.trim() : "";
const uniqueStrings = (value) => Array.isArray(value) ? [...new Set(value.map(clean).filter(Boolean))] : [];

async function createRevisionBatch(input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const versionIds = uniqueStrings(input.versionIds);
  const instruction = clean(input.instruction);
  if (!versionIds.length || versionIds.length > 6) throw createHttpError(400, "VALIDATION_ERROR", "versionIds must contain from 1 to 6 unique versions");
  if (!instruction) throw createHttpError(400, "VALIDATION_ERROR", "instruction is required");
  const db = await readDatabase();
  const versions = versionIds.map((id) => db.generatedVersions.find((version) => version.id === id));
  if (versions.some((version) => !version)) throw createHttpError(404, "NOT_FOUND", "One or more versions were not found");
  if (versions.some((version) => version.status === "deletion_pending")) {
    throw createHttpError(409, "VERSION_DELETION_PENDING", "An image is pending permanent deletion");
  }
  for (const version of versions) {
    const parent = db.tasks.find((candidate) => candidate.id === version.taskId);
    if (!parent) ownershipInconsistent(actor, "Revision batch parent task is missing");
    requireOwnerWrite(actor, parent.ownerUserId);
  }
  if (new Set(versions.map((version) => version.taskId)).size !== 1) throw createHttpError(400, "VALIDATION_ERROR", "All versions must belong to one task");

  const now = new Date().toISOString();
  const batchId = createId("revision_batch");
  const targetScopes = uniqueStrings(input.targetScopes);
  const task = db.tasks.find((candidate) => candidate.id === versions[0].taskId);
  const isPrecision = task?.workflowType === "precision";
  if (isPrecision && !["admin", "designer"].includes(actor.role)) {
    throw createHttpError(403, "FORBIDDEN", "Strict precision editing requires a designer or administrator role");
  }
  const selectedReferenceAssets = uniqueStrings(input.referenceAssetIds)
    .map((id) => db.assets.find((asset) => asset.id === id && asset.taskId === versions[0].taskId))
    .filter(Boolean);
  const hasExplicitSingleReferences = !isPrecision && Array.isArray(input.referenceAssetIds);
  const taskReferenceAssetIds = hasExplicitSingleReferences
    ? selectedReferenceAssets.map((asset) => asset.id)
    : db.assets
      .filter((asset) => asset.taskId === versions[0].taskId && asset.type !== "generated_output")
      .map((asset) => asset.id);
  const jobs = [];
  const requests = [];
  const items = [];
  const precisionOperations = [];
  const precisionModelConfig = { provider: "apimart", model: clean(process.env.APIMART_IMAGE_MODEL) };
  for (const original of versions) {
    const originalJob = db.generationJobs.find((candidate) => candidate.id === original.jobId);
    const precisionOperationId = isPrecision ? createId("precision_operation") : undefined;
    const assetRoles = isPrecision ? {
      sourceImageId: original.assetId,
      replacementReferenceIds: selectedReferenceAssets.filter((asset) => asset.type === "replacement_reference").map((asset) => asset.id),
      referenceIds: selectedReferenceAssets.filter((asset) => asset.type !== "replacement_reference").map((asset) => asset.id)
    } : {
      sourceImageId: original.assetId
    };
    const inputAssetIds = isPrecision
      ? [original.assetId, ...selectedReferenceAssets.map((asset) => asset.id)]
      : uniqueStrings([original.assetId, ...taskReferenceAssetIds]);
    if (isPrecision) {
      generationProvider.assertSupports({
        operationMode: "exact_edit",
        modelConfig: precisionModelConfig,
        assetRoles,
        editRegion: input.editRegion
      });
      precisionOperations.push({
        id: precisionOperationId,
        precisionItemId: original.precisionItemId,
        taskId: original.taskId,
        type: "exact_edit",
        status: "queued",
        sourceImageId: original.assetId,
        replacementReferenceIds: assetRoles.replacementReferenceIds,
        referenceIds: assetRoles.referenceIds,
        instruction,
        editRegion: input.editRegion,
        lockedElements: uniqueStrings(input.lockedElements),
        allowedChanges: uniqueStrings(input.allowedChanges),
        createdBy: actor.id,
        createdAt: now
      });
    }
    const created = await generationService.createGenerationJob(original.taskId, {
      parentVersionId: original.id,
      canvasSlotId: original.slotId,
      inputAssetIds,
      operationMode: isPrecision ? "exact_edit" : "generate",
      precisionOperationId,
      assetRoles,
      editRegion: input.editRegion,
      lockedElements: isPrecision ? uniqueStrings(input.lockedElements) : undefined,
      allowedChanges: isPrecision ? uniqueStrings(input.allowedChanges) : undefined,
      revisionBudgetMs: isPrecision ? undefined : REVISION_BUDGET_MS,
      idempotencyKey: `revision-batch:${batchId}:version:${original.id}`,
      imageType: original.imageType || "main",
      requestedCount: 1,
      prompt: {
        userPrompt: instruction,
        systemInstruction: isPrecision ? "" : [
          "Revise Image 1 according to the user's instruction.",
          "Image 1 is the current generated image and the sole revision baseline; it is the only image to edit.",
          input.editRegion
            ? `The user's annotation identifies the normalized image region x=${input.editRegion.x}, y=${input.editRegion.y}, width=${input.editRegion.width}, height=${input.editRegion.height}. Treat this region as the semantic focus of the requested change and preserve pixels outside it as closely as the model permits.`
            : "",
          "Preserve its composition, framing, subject placement, background, lighting, typography, copy, and every visual detail that the user did not explicitly ask to change as closely as possible.",
          "Do not redesign or regenerate the scene from scratch. Use all other images only to verify product identity and details; never use them to replace Image 1's layout."
        ].filter(Boolean).join(" "),
        assistScopes: targetScopes
      },
      modelConfig: isPrecision ? precisionModelConfig : (input.modelConfig || originalJob?.modelConfig),
      createdBy: actor.id
    }, actor);
    const request = {
      id: createId("revision"), batchId, taskId: original.taskId,
      versionId: original.id, originalVersionId: original.id, jobId: created.job.id,
      targetScopes, instruction, editRegion: created.job.editRegion || null, status: "running",
      createdBy: actor.id, createdAt: now
    };
    jobs.push(created.job);
    requests.push(request);
    items.push({ revisionId: request.id, originalVersionId: original.id, jobId: created.job.id });
  }
  const batch = {
    id: batchId, taskId: versions[0].taskId, instruction, targetScopes,
    editRegion: jobs[0]?.editRegion || null,
    status: "running", requestedCount: versions.length,
    createdBy: actor.id, createdAt: now
  };
  await updateDatabase((current) => ({
    ...current,
    revisionBatches: [batch, ...current.revisionBatches],
    revisionRequests: [...requests, ...current.revisionRequests],
    precisionOperations: [...precisionOperations, ...current.precisionOperations]
  }));
  return { batch, items, jobs };
}

module.exports = { createRevisionBatch };
